import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { formatOrderNumber } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { refusesCrossSiteCookieWrite } from '@/lib/auth/cross-site-request';
import { clientIpForRecord } from '@/lib/client-ip';
import { sendOrderRequestEmail } from '@/lib/email/order-requests';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/token-hash';
import { maybeSendReturnPrompt } from '@/server/email/return-prompt';
import { NOT_SET_UP_MESSAGE } from '@/server/lib/action-error-result';
import { answerModuleState } from '@/server/lib/api-error-response';
import { checkUploadBytes } from '@/server/security/upload-checks';
import {
  notifyRequesterBackordered,
  notifyRequesterBackorderShipped,
  sendPartialReceiptEmail,
} from '@/server/lib/order-handover-notify';
import {
  LINK_SIGN_LIMIT_PER_HOUR,
  mayHandOverOrder,
  MEMBER_SIGN_LIMIT_PER_HOUR,
  resolveSignatureToken,
  SIGNATURE_TOKEN_RE,
  type SignatureTokenVia,
} from '@/server/lib/order-secrets';
import {
  requesterEmailOptedOut as readRequesterEmailOptOut,
  resolveRequesterContact,
} from '@/server/lib/requester-contact';
import { insertAuditRowReported } from '@/server/services/audit';
import { isModuleEnabled, mfaGateError, type ServiceContext } from '@/server/services/context';
import { dispatchEvent } from '@/server/services/integration-events';
import { keepAlive } from '@/server/services/lib/defer';
import { expireOrdersCatalogAfterOrderWrite } from '@/server/services/lib/orders-catalog-expiry';
import { syncOrderScheduleEvent } from '@/server/services/order-requests';

// Why a route handler instead of a Server Action: the public sign page
// renders <SignatureCollector /> only while `signed_at IS NULL`. A
// Server Action automatically triggers an RSC re-fetch of the calling
// route after returning — that re-render sees the row is now signed
// and swaps the collector for the "already signed" panel, unmounting
// the client component and obliterating its success state. A regular
// fetch() to this route handler is silent on the page tree, so the
// client component keeps showing its "Thank you" panel.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DATA_URL_RE = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=]+$/;

const submitSchema = z.object({
  token: z.string().regex(SIGNATURE_TOKEN_RE),
  signerName: z.string().trim().min(1).max(120),
  signerEmail: z.string().trim().email().max(254),
  signatureDataUrl: z
    .string()
    .min(64)
    .max(500_000)
    .regex(DATA_URL_RE, 'Invalid signature image'),
});

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * THE one answer for a token this route will not act on: unknown, cleared,
 * or a digest presented without an entitled session (no session, another
 * organization, a viewer, a disabled account). Byte-identical in every case,
 * so the answer never says which.
 */
const NOT_FOUND_BODY = {
  ok: false,
  error: { code: 'not_found', message: 'This signature link is invalid or expired.' },
} as const;

function notFound() {
  return NextResponse.json(NOT_FOUND_BODY, { status: 404 });
}

function rateLimited() {
  return NextResponse.json(
    {
      ok: false,
      error: {
        code: 'rate_limited',
        message: 'Too many attempts. Try again in a few minutes.',
      },
    },
    { status: 429 },
  );
}

/** The order columns the route reads before the hand-over. */
const ORDER_COLUMNS =
  'id, organization_id, warehouse_id, requester_user_id, requester_name, requester_email, ' +
  'requester_deleted_at, fulfillment_type, assigned_delivery_user_id';

interface SignOrderRow {
  id: string;
  organization_id: string;
  warehouse_id: string | null;
  requester_user_id: string | null;
  requester_name: string | null;
  requester_email: string | null;
  /** 0388: set when the requester's account was deleted (never emailed, A3). */
  requester_deleted_at: string | null;
  fulfillment_type: 'pickup' | 'delivery';
  assigned_delivery_user_id: string | null;
}

/**
 * The IP for the hand-over's audit row, as every other audit row takes it:
 * the one rule (lib/client-ip.ts clientIpForRecord), only when it is an IP
 * literal. audit_logs.ip is inet: a value such as the rate-limit helper's
 * "unknown" bucket fails the insert (22P02) and the row, and with it the
 * timeline's "Signature collected", is lost.
 */
function auditIp(req: Request): string | null {
  return clientIpForRecord(req.headers);
}

/**
 * The caller's context IN THE ORDER'S ORGANIZATION (bearer or cookie), or
 * null. The organization header is set to the order's: withApiContext then
 * verifies an accepted membership there, so a member of several
 * organizations is judged where the order lives, and anyone else gets null.
 * A context that cannot be built (an unreadable account status) is also null:
 * the caller answers the one not-found, never a different status.
 *
 * The request keeps the post's own method, URL and headers, so withApiContext
 * judges it as the cookie write it is (docket S14); a GET would never be judged.
 */
async function memberContextFor(req: Request, organizationId: string): Promise<ServiceContext | null> {
  try {
    const headers = new Headers(req.headers);
    headers.set('x-organization-id', organizationId);
    return await withApiContext(new Request(req.url, { method: req.method, headers }));
  } catch (e) {
    void reportError(e, { tag: 'orders.sign.member_context', level: 'warning' });
    return null;
  }
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: { code: 'validation_error', message: 'Invalid request body' } },
      { status: 400 },
    );
  }

  const parsed = submitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: 'validation_error',
          message: parsed.error.issues[0]?.message ?? 'Invalid input',
        },
      },
      { status: 400 },
    );
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    // Only a server without the service-role key throws here. The signing
    // page and the phone read that the feature is not set up, never the
    // setting's name (S31); the report names it.
    void reportError(e, { tag: 'orders.sign.admin_client', level: 'warning' });
    return NextResponse.json(
      { ok: false, error: { code: 'internal_error', message: NOT_SET_UP_MESSAGE } },
      { status: 500 },
    );
  }

  // Which order, and by what right (migrations 0389 and 0392,
  // server/lib/order-secrets):
  //   link        sha256(presented) is the order's column: the raw token of a
  //               printed QR or the panel's link (0392 hashed every older raw
  //               column in place, so a QR printed before 0389 is a link too).
  //               No session needed, as before.
  //   member      the presented value IS the column and is a DIGEST, which
  //               every member can read. It completes the hand-over only for
  //               a signed-in member of the order's organization who may hand
  //               it over today: effective orders:approve (the web panel's
  //               gate, and the permission the phone's manager rank carries)
  //               with the mint's warehouse rule below manager rank, or the
  //               order's assigned driver (mayHandOverOrder); the orders
  //               module on; a cookie session only from this site. Installed
  //               phones post the column with their bearer, so they keep
  //               working unchanged.
  // Every refusal is the same 404 an unknown token gets.
  //
  // The limits are applied AFTER the match, each keyed to whoever can reach
  // it, so nobody can use up someone else's (desk check F3):
  //   - a link counts against its token: 10 an hour,
  //     keyed by sha256(presented). Only a holder of that value (the printed
  //     QR, the panel's link) can fill it. Closed mode: a DB outage denies
  //     rather than unlocks unlimited submissions on a public endpoint. The
  //     key is the hash, never the token: rate_limit_buckets persists its
  //     keys, and a raw token there is a credential at rest (the 0330
  //     posture).
  //   - the member path never touches a per-token bucket. Every member reads
  //     the digest, so a token-keyed bucket would let a viewer post it ten
  //     times and lock every installed phone's Collect signature out of that
  //     order for an hour. An entitled member counts against their OWN
  //     bucket (60 an hour); a refusal counts against nothing and is the one
  //     404, so no refusal changes what anyone else gets.
  const match = await resolveSignatureToken<SignOrderRow>(
    admin,
    parsed.data.token,
    ORDER_COLUMNS,
  );
  if (!match) return notFound();
  const order = match.order;
  const via: SignatureTokenVia = match.via;
  let memberUserId: string | null = null;
  if (via !== 'member') {
    const rl = await checkRateLimit(
      `order-sign:${sha256Hex(parsed.data.token)}`,
      LINK_SIGN_LIMIT_PER_HOUR,
      ONE_HOUR_MS,
      'closed',
    );
    if (!rl.allowed) return rateLimited();
  } else {
    // A cookie session is an ambient credential: only this site's own page
    // (the sign page's collector) may spend it here (review finding 8). The
    // shared rule (lib/auth/cross-site-request.ts): a browser's Sec-Fetch-Site
    // other than same-origin, an Origin naming another host, `null` or an
    // unreadable one, or neither header at all (fail closed: the sign page's
    // fetch always sends its Origin) is the one 404, before any context is
    // built. A Bearer caller (the phone) is not judged. withApiContext applies
    // the same rule.
    if (refusesCrossSiteCookieWrite(req)) return notFound();
    const ctx = await memberContextFor(req, order.organization_id);
    let ordersOn = false;
    if (ctx && ctx.organizationId === order.organization_id) {
      try {
        ordersOn = isModuleEnabled(ctx, 'orders');
      } catch (e) {
        // A module state that could not be read (docket S81): the fixed
        // try-again answer, never the not-found an off module gets.
        return answerModuleState(e, 'orders.sign.module_state');
      }
    }
    if (
      !ctx ||
      ctx.organizationId !== order.organization_id ||
      // The orders module off: the mint and the lookup refuse it too (review 9).
      !ordersOn ||
      // The mint's warehouse rule for an approver below manager rank (review 1).
      !(await mayHandOverOrder(ctx, order))
    ) {
      return notFound();
    }
    // An entitled member already reads this order, so telling them to step up
    // discloses nothing (R3); everyone else got the 404 above.
    if (ctx.mfaRequired && !ctx.mfaSatisfied) {
      const gate = mfaGateError(ctx);
      const reason = (gate.details?.reason as string | undefined) ?? 'aal2_required';
      return NextResponse.json(
        {
          ok: false,
          error: { code: reason, message: gate.message },
          message: gate.message,
          details: { reason },
        },
        { status: 403 },
      );
    }
    const memberLimit = await checkRateLimit(
      `order-sign:member:${ctx.userId}`,
      MEMBER_SIGN_LIMIT_PER_HOUR,
      ONE_HOUR_MS,
      'closed',
    );
    if (!memberLimit.allowed) return rateLimited();
    memberUserId = ctx.userId;
  }

  // Part 6: the signature picture, decoded and read by the one upload check
  // before it is recorded. The schema only pins the data URL's SHAPE (a PNG
  // or JPEG label and base64 text); nothing had read what the base64 holds,
  // and the stored URL is later drawn on the order, its PDF and the phone. It
  // must be a PNG or a JPEG (whatever its label says: both clients send a
  // PNG) with nothing hidden after the picture. After the token match and
  // its limits, so only someone who may sign this order reaches it; a
  // refusal is recorded as a security event in the order's organization
  // and nothing is signed.
  const signatureBase64 = parsed.data.signatureDataUrl.slice(
    parsed.data.signatureDataUrl.indexOf(',') + 1,
  );
  const signature = await checkUploadBytes(new Uint8Array(Buffer.from(signatureBase64, 'base64')), {
    surface: 'order_signature',
    accept: ['png', 'jpeg'],
    organizationId: order.organization_id,
    headers: req.headers,
    wrongTypeMessage: 'The signature could not be read. Clear it, sign again and send.',
  });
  if (!signature.ok) {
    return NextResponse.json(
      { ok: false, error: { code: 'validation_error', message: signature.message } },
      { status: 400 },
    );
  }

  // Before the hand-over: how much had ALREADY shipped. >0 means a prior batch
  // went out (i.e. this order was resumed from backordered), so a completion now
  // is the "backordered remainder shipped" case rather than a first delivery.
  let priorFulfilled = 0;
  {
    const { data: priorLines } = await admin
      .from('order_request_lines')
      .select('quantity_fulfilled')
      .eq('order_request_id', order.id);
    priorFulfilled = ((priorLines ?? []) as { quantity_fulfilled: number | null }[]).reduce(
      (s, l) => s + (Number(l.quantity_fulfilled) || 0),
      0,
    );
  }

  const { data: confirmed, error } = await admin.rpc('confirm_order_signature', {
    p_id: order.id,
    // The column value (the digest, for a link and for a member): the frozen
    // body compares the column with it.
    p_signature_token: match.columnToken,
    p_signer_name: parsed.data.signerName,
    p_signer_email: parsed.data.signerEmail,
    p_signature_data_url: parsed.data.signatureDataUrl,
  });
  if (error) {
    await reportError(error, {
      tag: 'orders.sign.rpc',
      extra: { orderId: order.id },
    });
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: 'internal_error',
          message: 'Signature could not be recorded. Please try again.',
        },
      },
      { status: 500 },
    );
  }
  if (!confirmed) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: 'not_found',
          message: 'This order is already signed, expired, or cannot be signed.',
        },
      },
      { status: 409 },
    );
  }

  // Every digital hand-over is on the order's timeline (it was not before
  // 0389). Who: the member on the member path; nobody signed in on a link.
  // Never the token. Written before any read below can return early.
  await insertAuditRowReported({
    organization_id: order.organization_id,
    user_id: memberUserId,
    event: 'order.signature_collected',
    ip: auditIp(req),
    user_agent: req.headers.get('user-agent'),
    metadata: {
      entity_type: 'order_request',
      entity_id: order.id,
      warehouse_id: order.warehouse_id ?? null,
      before: null,
      after: null,
      reason: null,
      signatureMethod: 'digital',
      via,
    },
  });

  // Hand-over decrements on-hand + consumes reservations — bust the
  // storefront catalog so the Place-an-Order avail pills update immediately.
  // Only the catalog of this order's warehouse in its organization (the row
  // read above by its token), expired now (orders-catalog-expiry.ts).
  expireOrdersCatalogAfterOrderWrite(order.organization_id, order);

  // Live tracking: purge the driver's live GPS point after this leg (best-effort).
  // Ahead of the status read below: the leg is over whatever the status is,
  // and a failed status read returns early.
  try {
    await admin.from('delivery_locations').delete().eq('order_request_id', order.id);
  } catch {
    /* non-fatal */
  }

  // The hand-over either COMPLETED the order (owed 0) or forked it to
  // BACKORDERED (still owed units) — the 0244 fork. Read the resulting status
  // + line totals once and branch every downstream side effect on it: a
  // backordered hand-over is NOT a completion, so it must not mint a return
  // token, send a "completed" email, or fire order.completed.
  //
  // The signature is already recorded, so a failed re-read never fails the
  // signer. It is retried once (a transient blip is the realistic cause), and
  // if it still fails we report it and skip every status-dependent follow-up:
  // guessing the status would send a completion receipt for a backordered
  // order, or the reverse.
  const readStatusRow = () => admin.from('order_requests').select('*').eq('id', order.id).single();
  let statusRead = await readStatusRow();
  if (statusRead.error) statusRead = await readStatusRow();
  if (statusRead.error) {
    await reportError(statusRead.error, {
      tag: 'orders.sign.post_status_read',
      level: 'warning',
      extra: { orderId: order.id },
    });
    // The status is unknown, so none is claimed (L87: the sign page's words
    // follow the status it is given).
    return NextResponse.json({ ok: true, data: { id: order.id, status: null } }, { status: 200 });
  }
  const fullRow = statusRead.data;
  const newStatus = (fullRow as { status?: string } | null)?.status ?? null;
  // The number the app shows (SO-000049) for the hand-over notices (L91);
  // null for an order without one, and the notices fall back to the short id.
  const orderNumber = formatOrderNumber(
    (fullRow as { order_number?: number | null } | null)?.order_number ?? null,
  );
  const isCompleted = newStatus === 'completed';
  const isBackordered = newStatus === 'backordered';

  // Line totals for the notices. Retried once, like the status read. A read
  // that still fails leaves them null (not 0), and every notice that would
  // print them is sent without them or skipped: "0 of 0 provided" is a wrong
  // statement, not a degraded one.
  const readLineTotals = () =>
    admin
      .from('order_request_lines')
      .select('quantity_requested, quantity_fulfilled')
      .eq('order_request_id', order.id);
  let totalsRead = await readLineTotals();
  if (totalsRead.error) totalsRead = await readLineTotals();
  const { data: aggLines, error: aggErr } = totalsRead;
  let totals: { requested: number; fulfilled: number; owed: number } | null = null;
  if (aggErr) {
    await reportError(aggErr, {
      tag: 'orders.sign.line_totals_read',
      level: 'warning',
      extra: { orderId: order.id },
    });
  } else {
    const aggRows = (aggLines ?? []) as {
      quantity_requested: number | null;
      quantity_fulfilled: number | null;
    }[];
    const requested = aggRows.reduce((s, l) => s + (Number(l.quantity_requested) || 0), 0);
    const fulfilled = aggRows.reduce((s, l) => s + (Number(l.quantity_fulfilled) || 0), 0);
    totals = { requested, fulfilled, owed: Math.max(0, requested - fulfilled) };
  }

  // WHO the requester is, resolved ONCE (see resolveRequesterContact): the
  // row's own columns for an external/on-behalf-of order, else the member's
  // user_profiles row, and that one only while they are a current member of
  // the order's organization (docket S36). Every requester-facing notice
  // below uses THIS, never the raw column — internal requesters have a NULL
  // email column.
  const requester = await resolveRequesterContact(admin, order, {
    tag: 'orders.sign.requester_member_check',
    orderId: order.id,
  });
  // A3: a requester who deleted their account is never emailed again. The
  // phone pre-fills the signer email with the address the order kept (every
  // installed bundle does), so a signer email equal to that kept address gets
  // no signer receipt either: the server cannot tell an accepted default from
  // a typed one, and the rule is "never".
  const signerIsDeletedRequester =
    Boolean(order.requester_deleted_at) &&
    (order.requester_email ?? '').trim().toLowerCase() !== '' &&
    parsed.data.signerEmail.trim().toLowerCase() ===
      (order.requester_email ?? '').trim().toLowerCase();
  // Docket S36, the same rule for a requester who is no longer a member: their
  // own address was withheld from every requester notice, and the sign page
  // offers it as the default signer email, so a signer email equal to it gets
  // no signer receipt either (otherwise the order would still reach that
  // address, as a receipt instead of a notice). When that address could not
  // be read (withheldEmailUnknown; resolveRequesterContact reported it under
  // the tag above), no signer email can be told apart from it, so no signer
  // receipt goes out: a receipt lost to a read error is acceptable (every
  // email here is best-effort), one to a former member's own address is not.
  const signerMayBeWithheldRequester =
    requester.withheldEmailUnknown ||
    (requester.withheldEmail !== null &&
      parsed.data.signerEmail.trim().toLowerCase() ===
        requester.withheldEmail.trim().toLowerCase());
  const signerGetsNoReceipt = signerIsDeletedRequester || signerMayBeWithheldRequester;

  // Requester email opt-out (notification_preferences.email_order_completed,
  // 0113), computed ONCE and honored by BOTH the completion receipt and the
  // backorder notices — a requester who muted order emails stays muted for the
  // partial / backorder-shipped notices too. External requesters (no user row)
  // can't opt out and always get transactional mail.
  // SP-020: gated on requester_user_id ALONE. The old `&& order.requester_email`
  // conjunct made this a dead branch for exactly the population that CAN opt
  // out (internal members, whose email column is always NULL).
  // A failed read counts as OPTED OUT (fail closed): these emails are optional
  // for a member, and mailing someone who muted them is worse than one missed
  // notice. The in-app notices and the signer's receipt are unaffected.
  const requesterEmailOptedOut = await readRequesterEmailOptOut(admin, order.requester_user_id, {
    tag: 'orders.sign.pref_read',
    orderId: order.id,
  });

  // Returns Phase B (B4) + returns-access Unit A: ONLY a completed order is
  // RETURNABLE. A backordered hand-over must NOT mint a return token or email
  // a return link. The shared helper owns the whole flow — module gate,
  // guarded token mint (never rotates an issued token), fulfilled-qty guard,
  // and the 0278 `return_prompt_sent_at` marker claimed before the send, so
  // an order that crosses multiple completion paths gets exactly ONE prompt.
  // Best-effort: never throws, never fails the sign.
  if (isCompleted) {
    // Close the linked auto-created Schedule event (order fulfilled). Kept
    // alive past the response (lib/defer.ts keepAlive): a bare `void` held
    // nothing once the sign answered, and the event stayed scheduled.
    keepAlive(syncOrderScheduleEvent(order.id, 'completed', order.organization_id));
    await maybeSendReturnPrompt(admin, order.id, { appUrl: env.NEXT_PUBLIC_APP_URL });
  }

  // Backordered fork: the customer took what we had; the order stays open owing
  // `owed`. Tell the REQUESTER (in-app + email), fire a status_changed event,
  // and stop here — none of the completion side effects apply.
  if (isBackordered) {
    // AWAIT — this is the ONLY customer comms for the fork, and a fire-and-forget
    // promise can be dropped when the serverless function returns. It's internally
    // best-effort (never throws), so awaiting is safe.
    // Sent with or without the line totals: the requester must hear that the
    // order is backordered even when the counts could not be read (the read
    // failure is reported above). Without them the notice carries no numbers.
    await notifyRequesterBackordered({
      organizationId: order.organization_id,
      orderId: order.id,
      requesterUserId: order.requester_user_id,
      requesterEmail: requester.email,
      requesterName: requester.name,
      appUrl: env.NEXT_PUBLIC_APP_URL,
      provided: totals?.fulfilled ?? null,
      requested: totals?.requested ?? null,
      owed: totals?.owed ?? null,
      emailOptedOut: requesterEmailOptedOut,
      orderNumber,
      // Returns RX-2: an exchange replacement's notices are reworded.
      ...replacementFactsOf(fullRow),
    });
    // The signer's receipt below IS its counts ("received 2 of 5"), so it is
    // skipped without them rather than sent with zeros.
    if (totals) {
      // The physical SIGNER gets a transactional receipt of what they just signed
      // for — parity with the completed path, where the signer is always emailed.
      // Deduped against the requester notice — but only when that notice was
      // actually SENT: an opted-out requester who signs still gets their
      // transactional receipt (matching the completed path's semantics).
      const signerIsRequester =
        parsed.data.signerEmail.toLowerCase() === (requester.email ?? '').toLowerCase();
      if (!signerGetsNoReceipt && (!signerIsRequester || requesterEmailOptedOut)) {
        try {
          // es `partial-receipt` template: external-recipient receipt from
          // "<supplier> via StockPilot" — the signer may not be a StockPilot
          // user, so it carries receipt language and an explainer footer
          // (no unsubscribe: one-time transactional record).
          await sendPartialReceiptEmail({
            organizationId: order.organization_id,
            orderId: order.id,
            to: parsed.data.signerEmail,
            signerName: parsed.data.signerName,
            unitsReceived: totals.fulfilled,
            unitsTotal: totals.requested,
            unitsPending: totals.owed,
            appUrl: env.NEXT_PUBLIC_APP_URL,
            orderNumber,
          });
        } catch {
          /* best-effort — receipt failure never fails the fulfillment */
        }
      }
    }
    void dispatchEvent(order.organization_id, 'order.status_changed', {
      id: order.id,
      orderNumber: order.id.slice(0, 8).toUpperCase(),
      status: 'backordered',
    });
    return NextResponse.json(
      { ok: true, data: { id: order.id, status: 'backordered' } },
      { status: 200 },
    );
  }

  if (isCompleted && fullRow) {
    // A previously-backordered order whose remainder just shipped — tell the
    // requester their wait is over (in-app + email), on top of the receipt.
    if (priorFulfilled > 0) {
      // AWAIT — see the backordered branch; don't let the "your backorder
      // shipped" notice get dropped on function return.
      await notifyRequesterBackorderShipped({
        organizationId: order.organization_id,
        orderId: order.id,
        requesterUserId: order.requester_user_id,
        requesterEmail: requester.email,
        requesterName: requester.name,
        appUrl: env.NEXT_PUBLIC_APP_URL,
        emailOptedOut: requesterEmailOptedOut,
        // Display-only: how many units the remainder batch carried. Null (the
        // notice omits the count) when the line totals could not be read.
        unitsShipped: totals ? Math.max(0, totals.fulfilled - priorFulfilled) : null,
        orderNumber,
        ...replacementFactsOf(fullRow),
      });
    }
    try {
      // Completion receipt. Honors the requester's email_order_completed opt-out
      // (computed once above); the physical signer always gets a transactional
      // receipt of the signature they just submitted.
      // Keyed by LOWERCASED address so a requester who signs her own delivery
      // but types a differently-cased address gets exactly ONE receipt — a
      // plain Set of raw strings treated "Alice@Site.org" and "alice@site.org"
      // as two people. The stored value keeps the original casing for the send.
      const recipients = new Map<string, { email: string; name: string | null }>();
      if (requester.email && !requesterEmailOptedOut) {
        recipients.set(requester.email.toLowerCase(), {
          email: requester.email,
          name: requester.name,
        });
      }
      if (!signerGetsNoReceipt && !recipients.has(parsed.data.signerEmail.toLowerCase())) {
        recipients.set(parsed.data.signerEmail.toLowerCase(), {
          email: parsed.data.signerEmail,
          name: parsed.data.signerName,
        });
      }
      for (const recipient of recipients.values()) {
        await sendOrderRequestEmail({
          kind: 'completed',
          request: fullRow as Parameters<typeof sendOrderRequestEmail>[0]['request'],
          recipientEmail: recipient.email,
          recipientName: recipient.name,
          appUrl: env.NEXT_PUBLIC_APP_URL,
        });
      }
    } catch {
      /* email failure is non-fatal; the row is completed */
    }
  }

  // Dispatch order.completed integration event (best-effort, fire-and-forget).
  // Only a genuine completion — the backordered fork returned above.
  if (isCompleted) {
    void dispatchEvent(order.organization_id, 'order.completed', {
      id: order.id,
      orderNumber: order.id.slice(0, 8).toUpperCase(),
      signerName: parsed.data.signerName,
      signerEmail: parsed.data.signerEmail,
    });
  }

  // The resulting status, so the sign page says what happened (L87), and
  // whether the signer's address was sent the completion receipt above (B98):
  // the page promises "A digital receipt is on its way" only then.
  const signerReceipt = isCompleted && !signerGetsNoReceipt;
  return NextResponse.json(
    { ok: true, data: { id: order.id, status: newStatus, signerReceipt } },
    { status: 200 },
  );
}

/**
 * Returns RX-2: the hand-over notices' replacement facts from the re-read
 * row (select '*'), so they need no read of their own. An unexpected shape
 * passes nothing and the notice reads the order itself.
 */
function replacementFactsOf(row: unknown): { replacementForReturnId?: string | null; orderSource?: string | null } {
  if (!row || typeof row !== 'object') return {};
  const r = row as { replacement_for_return_id?: unknown; source?: unknown };
  if (r.replacement_for_return_id === undefined || typeof r.source !== 'string') return {};
  return {
    replacementForReturnId: typeof r.replacement_for_return_id === 'string' ? r.replacement_for_return_id : null,
    orderSource: r.source,
  };
}
