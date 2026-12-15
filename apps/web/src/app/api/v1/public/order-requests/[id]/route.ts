import { NextResponse, type NextRequest } from 'next/server';

import { clientIpFromRequest } from '@/lib/client-ip';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { secretsEqual } from '@/lib/secrets-equal';
import { sha256Hex } from '@/lib/token-hash';
import { ensureReturnToken, readOrderSecrets, resolveReturnToken } from '@/server/lib/order-secrets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Public order-request status read.
 *
 * Three independent checks must all pass before we return a payload:
 *   1. The request id exists.
 *   2. The `?token=` query authorizes the read: it is either the request's
 *      OWN `public_track_token` (mig 0330 — what status emails embed), or a
 *      live org/link catalog token, verified by comparing sha256(token)
 *      against `organizations.public_request_token_hash` /
 *      `public_request_links.token_hash` (the plaintext is no longer at
 *      rest anywhere).
 *   3. The stored `requester_email` matches `?email=` (case-insensitive).
 *
 * Any failure returns a single generic 404 — we never leak which check
 * failed, because that would let an attacker enumerate valid IDs.
 *
 * The shape is deliberately redacted: no internal_notes, no unit costs,
 * no requester_user_id. Only what a requester needs to track progress.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const url = new URL(req.url);
  const email = (url.searchParams.get('email') ?? '').trim().toLowerCase();
  const token = (url.searchParams.get('token') ?? '').trim();
  if (!email || !token) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // Rate-limit BEFORE the DB lookups so a brute-forcer guessing the
  // token+id+email triad can't hammer this for free. Closed mode (deny on a
  // limiter outage) since this is unauthenticated. Limits are generous for real
  // humans — incl. a shared office/NAT IP — but a scripted loop trips fast.
  const ip = clientIpFromRequest(req);
  // Bucket key is the token's sha256 — rate_limit_buckets rows persist the
  // key, and a raw token there is a credential at rest (mig 0330 posture).
  const tokenBucketKey = sha256Hex(token);
  const [ipLimit, tokenLimit] = await Promise.all([
    checkRateLimit(`public-order-read:ip:${ip}`, 120, ONE_HOUR_MS, 'closed'),
    checkRateLimit(`public-order-read:token:${tokenBucketKey}`, 600, ONE_HOUR_MS, 'closed'),
  ]);
  const denied = !ipLimit.allowed ? ipLimit : !tokenLimit.allowed ? tokenLimit : null;
  if (denied) {
    const retryAfter = Math.max(1, Math.ceil((denied.resetAt - Date.now()) / 1000));
    void reportError(new Error('public order-read rate limit hit'), {
      tag: 'public.order-read.rate-limited',
      level: 'warning',
      extra: {
        bucket: !ipLimit.allowed ? 'ip' : 'token',
        count: denied.count,
        // Prefix of the HASH, never of the presented credential.
        tokenPrefix: tokenBucketKey.slice(0, 8),
      },
    });
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'retry-after': String(retryAfter) } },
    );
  }

  const admin = createAdminClient();

  const { data: header } = await admin
    .from('order_requests')
    .select(
      `id, status, requester_email, requester_name, notes, denied_reason,
       created_at, approved_at, packing_slip_generated_at, staged_at,
       in_transit_at, signed_at, completed_at, cancelled_at,
       organization_id, warehouse_id, fulfillment_type`,
    )
    .eq('id', id)
    .maybeSingle();
  if (!header) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  const h = header as {
    id: string;
    status: string;
    requester_email: string | null;
    requester_name: string | null;
    notes: string | null;
    denied_reason: string | null;
    created_at: string;
    approved_at: string | null;
    packing_slip_generated_at: string | null;
    staged_at: string | null;
    in_transit_at: string | null;
    signed_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
    organization_id: string;
    warehouse_id: string;
    fulfillment_type: 'pickup' | 'delivery';
  };
  const orgId = h.organization_id;

  // The request's own track and return tokens live in the service-only
  // order_request_secrets (written there since 0389; 0392 moved every older
  // one, same value, and nulled the order columns). A failed side read means
  // no own token: the read can still be authorized by a catalog or link
  // token below, and otherwise is the one 404.
  const side = await readOrderSecrets(admin, h.id);
  const trackToken = side.ok ? (side.secrets?.publicTrackToken ?? null) : null;
  const returnToken = side.ok ? (side.secrets?.returnToken ?? null) : null;

  // Token authorization (mig 0330) — three accepted credentials, all
  // scoped to the request's own org, all failing to the same generic 404:
  //   a) the request's per-request track token (what status emails embed) —
  //      NULL-guarded so a row without one can never match an empty/na
  //      probe (a null <> anything the schema allowed through);
  //   b) the org's catalog token, compared as sha256(token) against the
  //      hashed at-rest column;
  //   c) any of the org's public_request_links tokens, likewise by hash —
  //      the submit flow hands out link-token track URLs, so a link token
  //      must keep authorizing the read exactly like the legacy org token.
  const tokenHash = sha256Hex(token);
  // Whether the caller holds the request's OWN credential (not a catalog or
  // link token many people share): only then is the return link handed out.
  const byOwnTrackToken = trackToken !== null && secretsEqual(token, trackToken);
  let authorized = byOwnTrackToken;
  if (!authorized) {
    const { data: orgMatch } = await admin
      .from('organizations')
      .select('id')
      .eq('id', orgId)
      .eq('public_request_token_hash', tokenHash)
      .maybeSingle();
    authorized = orgMatch != null;
  }
  if (!authorized) {
    // DELIBERATELY NOT filtered on active/expires_at, unlike catalog
    // resolution. A requester who submitted through a link that was later
    // disabled or expired must still be able to track the order they already
    // placed — revoking a link is meant to stop NEW submissions, not to
    // orphan in-flight orders. The blast radius stays one order: the caller
    // must also know the order id AND present the matching requester email
    // (checked immediately below), and the payload is the redacted
    // single-order shape. The legacy org token never had an active flag
    // either, so this preserves the pre-hash behavior rather than widening
    // it. If link revocation is ever required to kill tracking too, add
    // .eq('active', true) here AND state the product decision.
    const { data: linkMatch } = await admin
      .from('public_request_links')
      .select('id')
      .eq('organization_id', orgId)
      .eq('token_hash', tokenHash)
      .maybeSingle();
    authorized = linkMatch != null;
  }
  if (!authorized) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (!h.requester_email || h.requester_email.toLowerCase() !== email) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const [linesRes, whRes] = await Promise.all([
    admin
      .from('order_request_lines')
      .select(
        `id, quantity_requested, quantity_fulfilled, returned_quantity,
         item:inventory_items!item_id (name)`,
      )
      .eq('order_request_id', id),
    admin.from('warehouses').select('name').eq('id', h.warehouse_id).maybeSingle(),
  ]);

  type LineRow = {
    id: string;
    quantity_requested: number | string;
    quantity_fulfilled: number | string;
    /** 0153: units applied against closed returns (the requester made them). */
    returned_quantity: number | string | null;
    item: { name?: string } | { name?: string }[] | null;
  };
  const lines = ((linesRes.data ?? []) as LineRow[]).map((row) => {
    const itemField = row.item;
    const item = Array.isArray(itemField) ? (itemField[0] ?? null) : itemField;
    return {
      itemName: item?.name ?? 'Item',
      quantityRequested: Number(row.quantity_requested) || 0,
      quantityFulfilled: Number(row.quantity_fulfilled) || 0,
      // Rendered BESIDE fulfilled ("1 / 1 · 1 returned"), never subtracted:
      // the shipped count is history, a return is a later event.
      returnedQuantity: Number(row.returned_quantity) || 0,
    };
  });

  const warehouseName = (whRes.data as { name?: string } | null)?.name ?? null;

  // I9: don't leak the manager-typed `denied_reason` to the public
  // requester. The reason often contains internal-only context
  // ("we're saving these for Lincoln Elementary", "this teacher
  // hasn't returned their last batch", etc.) and the public-facing
  // page is the wrong audience for it. Replace with a stock string
  // that gives the requester closure without exposing the rationale.
  // Future enhancement: per-request `share_denied_reason_with_requester`
  // opt-in flag on the manager actions panel — until then, default
  // private.
  const sanitizedDeniedReason = h.status === 'denied' ? 'Your request was not approved.' : null;

  // Returns-access Unit A: surface the requester's own self-service return
  // link on the tracking page. Only when the order is terminal-fulfilled —
  // 'completed', or the legacy 'delivered' status every other returns surface
  // also treats as returnable — with at least one fulfilled unit, a
  // return_token was minted (0156 — happens on completion when the returns
  // module is on), AND the org still has the module enabled (the portal 404s
  // without it — never render a dead link). Only for a read authorized by the
  // request's OWN track token (what the status emails embed): the return
  // token files a return as the requester, while a catalog or link token is
  // shared by everyone the link reached and the order id and requester email
  // are known to every member. A read by a catalog or link token still shows
  // the order, with no return link; the requester also gets the link by email
  // (the return prompt). Review finding 4 (0389 had kept 0330's rule).
  //
  // A module state that could not be read is not "off". supabase-js resolves
  // a failed read as `{ data: null, error }`, the shape of "no enabled row",
  // so the read's error is checked. On a failed read the link is not handed
  // out (nothing was confirmed), the order is still shown, and
  // `returnPathUnavailable` tells the page to say the link could not be
  // checked and to offer another try. Set only for the caller who would
  // otherwise get the link.
  //
  // An order handed over with Returns on and no stored link gets one here, for
  // the same caller (the order's own track token), once every gate above and
  // the module read below has passed: the link is created through
  // order_return_token_ensure, which returns a live code unchanged, never
  // replaces one, sends no email and claims no marker. When it cannot be
  // created the link is left out and the page offers "Check again".
  let returnPath: string | null = null;
  let returnPathUnavailable = false;
  if (
    byOwnTrackToken &&
    (h.status === 'completed' || h.status === 'delivered') &&
    lines.some((l) => l.quantityFulfilled > 0)
  ) {
    const { data: returnsMod, error: returnsModError } = await admin
      .from('organization_modules')
      .select('module_id')
      .eq('organization_id', orgId)
      .eq('module_id', 'returns')
      .eq('enabled', true)
      .maybeSingle();
    if (returnsModError) {
      // Told to the page only for an order that has a link to hand out.
      if (returnToken) returnPathUnavailable = true;
      void reportError(new Error('public order-read: returns module state unreadable'), {
        tag: 'public.order-read.returns-module',
        level: 'warning',
        organizationId: orgId,
        // The code only: a message can quote request details.
        extra: { code: returnsModError.code ?? null },
      });
    } else if (returnsMod) {
      let created = true;
      if (!returnToken) {
        created = (await ensureReturnToken(admin, h.id)) !== null;
        if (!created) {
          returnPathUnavailable = true;
          void reportError(new Error('public order-read: return link could not be created'), {
            tag: 'public.order-read.return-link-create',
            level: 'warning',
            organizationId: orgId,
          });
        }
      }
      if (created) {
        // The link handed out is a live one (0552): the stored code while it
        // opens, a new code when the stored one no longer does.
        const live = await resolveReturnToken(admin, h.id);
        if (live) returnPath = `/returns/request/${live}`;
        else returnPathUnavailable = true;
      }
    }
  }

  // Same reasoning as denied_reason: the `notes` field is a
  // requester-typed message at submission time, but staff may
  // overwrite it from the manager panel with internal context
  // ("backorder this week", "swap with cheaper SKU"). The public
  // tracker is the wrong audience for that — return null until/unless
  // we add a dedicated "shareable to requester" notes field.
  // Their original requester-typed notes still live in the DB and the
  // confirmation email they got at submit time.
  return NextResponse.json({
    id: h.id,
    status: h.status,
    requesterName: h.requester_name,
    warehouseName,
    fulfillmentType: h.fulfillment_type,
    lines,
    createdAt: h.created_at,
    approvedAt: h.approved_at,
    packingSlipGeneratedAt: h.packing_slip_generated_at,
    stagedAt: h.staged_at,
    inTransitAt: h.in_transit_at,
    signedAt: h.signed_at,
    completedAt: h.completed_at,
    cancelledAt: h.cancelled_at,
    deniedReason: sanitizedDeniedReason,
    notes: null,
    returnPath,
    ...(returnPathUnavailable ? { returnPathUnavailable: true } : {}),
  });
}
