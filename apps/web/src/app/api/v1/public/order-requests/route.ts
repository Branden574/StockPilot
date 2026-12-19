import { createHash, randomBytes } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { clientIpFromRequest } from '@/lib/client-ip';
import { sendOrderRequestEmail } from '@/lib/email/order-requests';
import { reportError } from '@/lib/error-reporter';
import {
  PAYLOAD_TOO_LARGE,
  PUBLIC_FORM_BODY_LIMIT,
  readJsonLimited,
} from '@/lib/http/read-json-limited';
import { hasArrayLongerThan } from '@/lib/oversized-array';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/token-hash';
import { fetchAllRowsByIds } from '@/server/services/lib/fetch-by-ids';
import { isLinkOpen } from '@/server/services/public-catalog';

import type { OrderRequestRow } from '@/server/services/order-requests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public order-request submit endpoint.
 *
 * Called from `/r/<token>` — anonymous external requesters. Authenticates
 * the *org*, not the user, via the persistent `public_request_token`
 * stored on `organizations`. Uses the service-role admin client because
 * the writer has no Supabase JWT; the input validation below is the
 * only thing standing between a stranger and our DB, so each step
 * runs BEFORE any write.
 *
 * Rate-limited via three independent Supabase-backed buckets (migration
 * 0048, see `lib/rate-limit.ts`), all in fail-CLOSED mode: per-IP
 * (10/hr), per-email (5/hr), and per-token (60/hr). A denial returns 429
 * and is metered through `reportError` at warning level so abuse is
 * observable.
 */

/** The most lines one request may carry; the longest array the body accepts. */
const MAX_LINES = 100;

const lineSchema = z.object({
  itemId: z.string().uuid(),
  // I14: integer-only quantities here too. Mirrors the internal create
  // schema so the public surface can't slip a fractional order past
  // the internal validators.
  //
  // Only a JSON number or a short string reaches the coercion. zod 3's
  // z.coerce.number() calls Number(input) before it checks the type, and this
  // body is unauthenticated and validated before the rate limiter. Number() on
  // an array joins every nested element into one string: a deep nest of short
  // arrays passes the over-long-array check, its cost grows faster than its
  // size, and past a few thousand levels the join overflows the stack. Number()
  // on an object whose valueOf and toString are not functions throws a
  // TypeError. Either error escaped safeParse, and the route answered 500. The
  // public cart sends a number (public-cart-rail.tsx); a numeric string still
  // works, as it did with the plain coercion.
  quantity: z
    .union([z.number(), z.string().max(12)])
    .pipe(z.coerce.number().int().positive().max(10_000)),
  notes: z.string().max(500).nullish(),
});

const bodySchema = z.object({
  token: z.string().min(16).max(128),
  warehouseId: z.string().uuid(),
  requesterName: z.string().trim().min(1).max(120),
  requesterEmail: z.string().trim().email().max(254),
  requesterOrgLabel: z.string().trim().max(160).nullish(),
  notes: z.string().max(2000).nullish(),
  lines: z.array(lineSchema).min(1).max(MAX_LINES),
  // Rolling-deploy safety: default to 'pickup' when an old-bundle
  // client posts without the field. The DB column also defaults to
  // 'delivery' (migration 0109), so worst case a legacy submission
  // lands as 'pickup' here and gets recorded faithfully — no 400 on
  // tabs left open across the deploy boundary.
  fulfillmentType: z.enum(['pickup', 'delivery']).default('pickup'),
  requesterPhone: z.string().trim().max(40).nullish(),
  deliveryCharterId: z.string().uuid().nullish(),
  pickupLocationNotes: z.string().trim().max(2000).nullish(),
  // I13: hidden honeypot field. Real submitters never fill it in
  // (it's not visible to humans); naive form-fillers fill every
  // visible+invisible field. Reject when it's non-empty so we can
  // drop the most casual bot traffic before it even hits validation.
  // The field is intentionally permissive on the schema (`optional`,
  // any string) so blocks happen at the explicit check below, not
  // via schema-rejection that would leak its purpose in error text.
  hp: z.string().max(500).optional(),
});

type Body = z.infer<typeof bodySchema>;

const RATE_LIMIT_PER_HOUR = 10;
/**
 * Per-email cap to stop Resend-spam-via-public-form. Five confirmation
 * emails per hour to a single address is plenty for any legitimate
 * submitter (resubmit-after-typo, multi-warehouse split) and small
 * enough that an attacker fanning attacker-controlled `requesterEmail`
 * out of a single domain can't burn our Resend allotment to send abuse
 * to third parties.
 */
const RATE_LIMIT_PER_EMAIL_PER_HOUR = 5;
/**
 * Per-org-token cap. Caps the total submission volume against a single
 * org so a single leaked or guessed token can't be used to flood that
 * org's manager inbox or DB write surface. 60/hr is well above
 * legitimate large-school use (a teacher placing rolling orders) but
 * keeps a runaway client from generating thousands of pending_approval
 * rows that a manager would then have to sweep.
 */
const RATE_LIMIT_PER_TOKEN_PER_HOUR = 60;
/**
 * F1 soft-flag threshold. When a single requester email + org token
 * is seen from more than this many distinct IPs in one hour, log a
 * console.warn (does NOT block). Useful breadcrumb for spam-pattern
 * investigation; legitimate cross-device use (mobile + desktop + home
 * wifi) plausibly hits 2-3 IPs in a session.
 */
const IP_FANOUT_FLAG = 3;
const ONE_HOUR_MS = 60 * 60 * 1000;
/**
 * Hard cap on total units per public submission. Mirrors `MAX_TOTAL_QTY`
 * in `server/actions/order-requests.ts` so a public submitter can't
 * file a request that's larger than what an authenticated team member
 * could file in-app.
 */
const MAX_TOTAL_QTY = 10_000;

export async function POST(req: NextRequest) {
  // 1. Parse + validate body BEFORE touching the admin client. A body over
  // PUBLIC_FORM_BODY_LIMIT is refused before it is parsed.
  const read = await readJsonLimited(req, PUBLIC_FORM_BODY_LIMIT);
  if (!read.ok) {
    return read.reason === 'too_large'
      ? NextResponse.json(PAYLOAD_TOO_LARGE, { status: 413 })
      : NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const raw = read.value;
  // GHSA-mrhx-c7xc-m3w5, a second layer behind the zod patch
  // (lib/oversized-array.ts): a body with any array longer than MAX_LINES, at
  // any depth, is refused before safeParse. The form (public-cart-rail.tsx)
  // sends no array but `lines`. The words are the ones zod gives an over-long
  // `lines`, which is what the form shows today for a cart of more than 100
  // items.
  //
  // Checking a body must never answer 500: this runs before the rate limiter,
  // for anyone. The check walks without recursion and the schema hands
  // Number() only a number or a short string (see `quantity`), so nothing here
  // is known to throw. If a later change makes it throw, the body is refused
  // like any other invalid body. Nothing is reported, because a report sent
  // from here would be one per anonymous request, before any limit.
  let parsed: ReturnType<typeof bodySchema.safeParse>;
  try {
    if (hasArrayLongerThan(raw, MAX_LINES)) {
      return NextResponse.json(
        { error: `Array must contain at most ${MAX_LINES} element(s)` },
        { status: 400 },
      );
    }
    parsed = bodySchema.safeParse(raw);
  } catch {
    return NextResponse.json({ error: 'validation_error' }, { status: 400 });
  }
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'validation_error' },
      { status: 400 },
    );
  }
  const body: Body = parsed.data;

  if (body.fulfillmentType === 'delivery' && !body.deliveryCharterId) {
    return NextResponse.json(
      { error: 'delivery_charter_required', message: 'Delivery orders need a site.' },
      { status: 400 },
    );
  }

  // I13: honeypot trip — silently 200 so bots can't distinguish
  // success from failure and tune around it. (We don't actually
  // persist anything; the request just looks accepted from outside.)
  if (typeof body.hp === 'string' && body.hp.trim().length > 0) {
    return NextResponse.json({ id: 'ok' });
  }

  // 1b. Dedupe lines by itemId BEFORE the total-qty check so a
  // submitter can't trip the cap with duplicate rows that we'd
  // collapse anyway. (I5: dedup-before-total ordering swap.)
  // Then enforce the total-quantity cap. Mirrors `MAX_TOTAL_QTY`
  // in `server/actions/order-requests.ts`.
  const byItem = new Map<string, { quantity: number; notes: string | null }>();
  for (const l of body.lines) {
    const prev = byItem.get(l.itemId);
    const qty = (prev?.quantity ?? 0) + (Number(l.quantity) || 0);
    // Keep the first non-null note we see for an itemId — collapses
    // duplicates without dropping line-level context the submitter
    // attached. Empty/null notes from a later dup don't overwrite.
    const notes = prev?.notes ?? l.notes ?? null;
    byItem.set(l.itemId, { quantity: qty, notes });
  }
  const dedupedLines = Array.from(byItem.entries()).map(([itemId, v]) => ({
    itemId,
    quantity: v.quantity,
    notes: v.notes,
  }));
  const totalQty = dedupedLines.reduce(
    (sum, l) => sum + (Number(l.quantity) || 0),
    0,
  );
  if (totalQty > MAX_TOTAL_QTY) {
    return NextResponse.json(
      {
        error: 'too_many_units',
        message: `Total quantity exceeds ${MAX_TOTAL_QTY.toLocaleString()} units per request.`,
      },
      { status: 400 },
    );
  }

  // 2. Rate limit per IP, by the one rule in lib/client-ip.ts:
  // x-forwarded-for on Vercel, where the platform sets it; elsewhere
  // x-real-ip, or the unknown bucket. (C7)
  const ip = clientIpFromRequest(req);
  // `mode: 'closed'` — this is an unauthenticated endpoint, so a DB
  // outage that makes the rate-limiter fall back to fail-open would
  // grant unlimited submissions. Prefer to 429 during the outage.
  //
  // H1: three independent buckets — per-IP (existing), per-email,
  // per-token. Per-email caps Resend-spam fan-out where an attacker
  // rotates IPs but reuses an attacker-supplied `requesterEmail`.
  // Per-token caps the total volume against a single org so a leaked
  // link can't be used to flood one tenant. All three use the same
  // window and closed mode. Email is keyed on the lowercased value
  // so case rotation can't create a new bucket per submission.
  const emailKey = body.requesterEmail.trim().toLowerCase();
  // Bucket key is the token's sha256, never the raw value: rate_limit_buckets
  // rows persist their key, and a raw token there is a working credential at
  // rest (the same GC 27 posture as the /m share-link buckets). The digest
  // keys the same one bucket per token.
  const tokenKey = sha256Hex(body.token);
  const [ipLimit, emailLimit, tokenLimit] = await Promise.all([
    checkRateLimit(
      `public-order-request:${ip}`,
      RATE_LIMIT_PER_HOUR,
      ONE_HOUR_MS,
      'closed',
    ),
    checkRateLimit(
      `public-order-request:email:${emailKey}`,
      RATE_LIMIT_PER_EMAIL_PER_HOUR,
      ONE_HOUR_MS,
      'closed',
    ),
    checkRateLimit(
      `public-order-request:token:${tokenKey}`,
      RATE_LIMIT_PER_TOKEN_PER_HOUR,
      ONE_HOUR_MS,
      'closed',
    ),
  ]);
  const denied = !ipLimit.allowed
    ? ipLimit
    : !emailLimit.allowed
      ? emailLimit
      : !tokenLimit.allowed
        ? tokenLimit
        : null;
  if (denied) {
    const retryAfter = Math.max(1, Math.ceil((denied.resetAt - Date.now()) / 1000));
    // Meter the HIT so abuse is observable. This is the load-bearing
    // signal for "someone is hammering the public form" — without it a
    // sustained attack is invisible until a manager notices the missing
    // submissions (or the absence of complaints). `reportError` at
    // `warning` level routes to the same webhook/console sink as the
    // rest of the app. Extras are non-PII: which bucket tripped, the
    // current count, and the first 8 characters of the token's sha256
    // (the same digest the token bucket is keyed on, so repeated hits on
    // one link still line up), never the token itself or any part of it,
    // the requester email, or the raw IP. Best-effort — never let the
    // metric throw and turn a clean 429 into a 500.
    const trippedBucket = !ipLimit.allowed
      ? 'ip'
      : !emailLimit.allowed
        ? 'email'
        : 'token';
    void reportError(new Error(`public order-request rate limit hit (${trippedBucket})`), {
      tag: 'public.order-requests.rate-limited',
      level: 'warning',
      extra: {
        bucket: trippedBucket,
        count: denied.count,
        retryAfterSeconds: retryAfter,
        // Prefix of the HASH, never of the presented credential.
        tokenPrefix: tokenKey.slice(0, 8),
      },
    });
    return NextResponse.json(
      {
        error: 'rate_limited',
        message:
          "You've hit the request limit. Please wait an hour and try again, or email us directly.",
      },
      { status: 429, headers: { 'retry-after': String(retryAfter) } },
    );
  }

  // F1 soft-flag: track distinct IPs per (email, token) over the same
  // hour window. We DO NOT block here — co-workers on a shared inbox
  // switching mobile → desktop → home wifi can easily trip 2-3 IPs in a
  // single session. Past IP_FANOUT_FLAG we just console.warn so the
  // pattern surfaces in logs for manual review.
  //
  // Implementation: a high-limit 'open' bucket per (email|token|ip)
  // tuple. First touch in the hour increments to 1, telling us "this IP
  // is new for this (email, token) this hour"; we then bump a separate
  // (email|token) counter and check it against the threshold. Open
  // mode + try/catch ensures a DB blip here NEVER fails the submission.
  try {
    const fanoutTuple = await checkRateLimit(
      `public-order-request:fanout:${emailKey}|${tokenKey}|${ip}`,
      9999,
      ONE_HOUR_MS,
      'open',
    );
    if (fanoutTuple.count === 1) {
      const distinctIps = await checkRateLimit(
        `public-order-request:fanout-distinct:${emailKey}|${tokenKey}`,
        9999,
        ONE_HOUR_MS,
        'open',
      );
      if (distinctIps.count > IP_FANOUT_FLAG) {
        console.warn(
          '[public order-requests] suspected IP fanout',
          JSON.stringify({
            email: emailKey,
            tokenPrefix: tokenKey.slice(0, 8),
            distinctIpsThisHour: distinctIps.count,
            ip,
          }),
        );
      }
    }
  } catch {
    // Non-fatal — logging-only path; do not bubble.
  }

  const admin = createAdminClient();

  // 3. Resolve the token: public_request_links FIRST (migration 0261 moved
  // every org's legacy token onto its "General request link", so existing
  // URLs land here), then the organizations.public_request_token fallback
  // for tokens that predate/escaped the backfill. Unknown token AND a
  // closed link both return the same 404 so we leak neither which orgs use
  // the feature nor a link's enabled/expired state.
  type PublicLinkRow = {
    id: string;
    organization_id: string;
    active: boolean;
    expires_at: string | null;
    available_from: string | null;
    available_until: string | null;
    default_max_qty: number | null;
  };
  // Mig 0330: only sha256(token) is at rest — hash the presented plaintext
  // and match on the hash column (DB equality on a digest of a 256-bit
  // random input; see sha256Hex()'s doc comment for the timing rationale).
  const { data: linkRowRaw, error: linkErr } = await admin
    .from('public_request_links')
    .select(
      'id, organization_id, active, expires_at, available_from, available_until, default_max_qty',
    )
    .eq('token_hash', sha256Hex(body.token))
    .maybeSingle();
  if (linkErr) {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  const link = (linkRowRaw as PublicLinkRow | null) ?? null;

  let organizationId: string;
  if (link) {
    if (
      !isLinkOpen({
        active: link.active,
        expiresAt: link.expires_at,
        availableFrom: link.available_from,
        availableUntil: link.available_until,
      })
    ) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    organizationId = link.organization_id;
  } else {
    // Legacy fallback — org token without a links row (droppable once
    // verified unused; plan, locked decision 1).
    const { data: org, error: orgErr } = await admin
      .from('organizations')
      .select('id')
      .eq('public_request_token_hash', sha256Hex(body.token))
      .maybeSingle();
    if (orgErr) {
      return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    }
    if (!org) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    organizationId = (org as { id: string }).id;
  }

  // Module gate — public order requests are an optional module. The
  // service layer's assertModuleEnabled can't run here (no
  // ServiceContext on this anonymous path), so check enablement
  // directly against organization_modules. A 404 (not 403) so we
  // don't leak that the org exists but has the feature off — same
  // posture as the unknown-token branch above. `public_requests` is
  // optional (not core), so an explicit enabled row is required.
  const { data: modRow, error: modErr } = await admin
    .from('organization_modules')
    .select('module_id')
    .eq('organization_id', organizationId)
    .eq('module_id', 'public_requests')
    .eq('enabled', true)
    .maybeSingle();
  if (modErr) {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  if (!modRow) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // 4. Verify the warehouse is in the org and is publicly orderable.
  const { data: wh, error: whErr } = await admin
    .from('warehouses')
    .select('id, is_public_orderable, organization_id')
    .eq('id', body.warehouseId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (whErr) {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  if (!wh || !(wh as { is_public_orderable?: boolean }).is_public_orderable) {
    return NextResponse.json(
      { error: 'warehouse_not_orderable' },
      { status: 400 },
    );
  }

  // 4b. For delivery orders, verify the picked charter is one this
  // warehouse actually services. The FK + CHECK constraint enforce this
  // at the DB level, but a friendlier 400 here saves a generic 23-error.
  if (body.fulfillmentType === 'delivery' && body.deliveryCharterId) {
    const { data: pair } = await admin
      .from('warehouse_charters')
      .select('charter_id')
      .eq('organization_id', organizationId)
      .eq('warehouse_id', body.warehouseId)
      .eq('charter_id', body.deliveryCharterId)
      .maybeSingle();
    if (!pair) {
      return NextResponse.json(
        { error: 'invalid_charter', message: 'That site is not serviced by the chosen warehouse.' },
        { status: 400 },
      );
    }
  }

  // 5. Validate every line item against the SAME eligibility predicate the
  // catalog renders from — `public.public_link_eligible_items` (mig 0261):
  // item active + not deleted + this publicly-orderable warehouse + not
  // 'hidden' + on this link's catalog (explicit entry or public pool) +
  // link open + per-type toggle. Always FRESH — never the 60s-cached
  // catalog — so an item pulled from the link mid-session is rejected
  // here even if the visitor's page still shows it. Also enforces the
  // per-line qty cap (entry cap ?? link default ?? unlimited) and
  // snapshots unit_cost. Operates on `dedupedLines` so the validation set
  // matches what we'll actually insert.
  const itemIds = [...new Set(dedupedLines.map((l) => l.itemId))];
  const itemMap = new Map<string, { unitCost: number }>();
  // Lines on a kit's pre-assembled stock, refused below whichever branch
  // validated the lines.
  const kitStockNames: string[] = [];
  const noteKitStock = (row: { name?: string | null; is_bundle?: boolean | null }) => {
    if (row.is_bundle === true) kitStockNames.push(row.name?.trim() || 'One of the items');
  };
  // Lines on a rental item (lent through Rentals, never ordered), refused
  // below after the kit refusal and before anything is written.
  const rentalNames: string[] = [];
  const noteRental = (row: { name?: string | null; is_rental?: boolean | null }) => {
    if (row.is_rental === true) rentalNames.push(row.name?.trim() || 'One of the items');
  };

  if (link) {
    // Asked about EXACTLY the submitted ids (a filter on the function's own
    // answer), never the link's whole catalog: the data API answers at most
    // 1,000 rows to one read, and a request for an item past them would be
    // refused although the page shows it. At most MAX_LINES (100) ids, one
    // batch; the helper batches a longer list under the address limit, and a
    // batch that fails fails the submit (an unread item is never eligible).
    let eligibleRows: Array<{ item_id: string; max_qty: number | null }>;
    try {
      eligibleRows = await fetchAllRowsByIds<{ item_id: string; max_qty: number | null }>(
        itemIds,
        (batch) => (from, to) =>
          admin
            .rpc('public_link_eligible_items', { p_link_id: link.id, p_warehouse_id: body.warehouseId })
            .in('item_id', batch)
            .order('item_id', { ascending: true })
            .range(from, to) as unknown as PromiseLike<{
            data: Array<{ item_id: string; max_qty: number | null }> | null;
            error: { message: string } | null;
          }>,
        { requireList: 'public_link_eligible_items' },
      );
    } catch {
      return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    }
    const maxQtyByItem = new Map<string, number | null>(
      eligibleRows.map((r) => [r.item_id, r.max_qty]),
    );
    for (const line of dedupedLines) {
      if (!maxQtyByItem.has(line.itemId)) {
        return NextResponse.json(
          {
            error: 'invalid_line',
            message:
              'This item is no longer available through this request form. Please remove it and submit again.',
          },
          { status: 400 },
        );
      }
      const cap = maxQtyByItem.get(line.itemId) ?? null;
      if (cap !== null && line.quantity > cap) {
        return NextResponse.json(
          {
            error: 'invalid_line',
            message: `One of the items exceeds this form's limit of ${cap} per request. Please lower the quantity and submit again.`,
          },
          { status: 400 },
        );
      }
    }
    // unit_cost snapshot for the eligible lines (internal bookkeeping —
    // never returned to the requester).
    const { data: items, error: itemsErr } = await admin
      .from('inventory_items')
      .select('id, name, unit_cost, is_bundle, is_rental')
      .eq('organization_id', organizationId)
      // in-list-bound: a request's distinct items; lineSchema caps lines at 100
      .in('id', itemIds);
    if (itemsErr) {
      return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    }
    for (const row of (items ?? []) as Array<{
      id: string;
      name: string | null;
      unit_cost: number | string | null;
      is_bundle: boolean | null;
      is_rental: boolean | null;
    }>) {
      itemMap.set(row.id, { unitCost: Number(row.unit_cost) || 0 });
      noteKitStock(row);
      noteRental(row);
    }
  } else {
    // Legacy fallback (org token without a links row): the pre-0261 checks —
    // belongs to this org + warehouse, item_type='book', not soft-deleted,
    // status='active' — and, since 0413, not hidden from new ordering.
    const { data: items, error: itemsErr } = await admin
      .from('inventory_items')
      .select(
        'id, name, warehouse_id, unit_cost, item_type, status, deleted_at, is_bundle, is_rental, order_catalog_visible',
      )
      .eq('organization_id', organizationId)
      // in-list-bound: a request's distinct items; lineSchema caps lines at 100
      .in('id', itemIds);
    if (itemsErr) {
      return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    }
    type ItemRow = {
      id: string;
      name: string | null;
      warehouse_id: string | null;
      unit_cost: number | string | null;
      item_type: string;
      status: string;
      deleted_at: string | null;
      is_bundle: boolean | null;
      is_rental?: boolean | null;
      order_catalog_visible?: boolean | null;
    };
    for (const row of (items ?? []) as ItemRow[]) {
      noteKitStock(row);
      if (row.deleted_at) continue;
      if (row.status !== 'active') continue;
      // Hidden from new ordering (0413, Manage order items).
      if (row.order_catalog_visible === false) continue;
      if (row.item_type !== 'book') continue;
      if (row.warehouse_id !== body.warehouseId) continue;
      itemMap.set(row.id, { unitCost: Number(row.unit_cost) || 0 });
      noteRental(row);
    }
    for (const line of dedupedLines) {
      if (!itemMap.has(line.itemId)) {
        return NextResponse.json(
          { error: 'invalid_line', message: 'One of the books is no longer available.' },
          { status: 400 },
        );
      }
    }
  }

  // 5b. A kit's pre-assembled stock (is_bundle) can never be picked for an
  // order: assembled kits sit in Staging and picking draws placed stock. The
  // New order page's service refuses it; these lines go in with the
  // service-role client, and neither the eligibility function nor the
  // database line guard refuses kit stock yet (next migration), so it is
  // refused here, before anything is written (review F10, 2026-09-27).
  if (kitStockNames.length > 0) {
    return NextResponse.json(
      {
        error: 'invalid_line',
        message: `${kitStockNames[0]} is a pre-assembled kit and can't be put on an order. Please remove it and order the kit's items instead.`,
      },
      { status: 400 },
    );
  }

  // 5c. A rental item is lent and returned through Rentals, not ordered. The
  // eligibility function does not leave it out, so it is refused here, whole,
  // before anything is written, in the same shape as the kit refusal.
  if (rentalNames.length > 0) {
    return NextResponse.json(
      {
        error: 'invalid_line',
        message: `${rentalNames[0]} is a rental item and can't be put on an order. Please remove it and submit again.`,
      },
      { status: 400 },
    );
  }

  // C8: normalize the requester email to lowercase on insert so the
  // public track route's case-insensitive match (`lower(stored) ===
  // lower(query)`) never has to coerce stored values at read time.
  // Also collapses "Alice@Foo.com" vs "alice@foo.com" duplicates
  // into a single canonical address for downstream dedupe / lookup.
  const requesterEmail = body.requesterEmail.toLowerCase();

  // Anti-spam double opt-in: every public submit lands as
  // `pending_confirmation` and only becomes visible to the manager
  // queue once the requester clicks the link in the confirmation
  // email. This converts our threat model from "anyone with the org
  // token can spam Resend / the manager inbox" to "anyone with the org
  // token can prompt the listed email with one click-to-confirm
  // message" — much narrower. The token below is 256 bits of randomness;
  // we store ONLY its sha256 hash and email the plaintext.
  const plaintextToken = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(plaintextToken).digest('hex');
  // Per-request tracking token (mig 0330): the catalog token the requester
  // submitted with is hashed at rest now, so later status emails cannot
  // rebuild a /r/track `&t=` from it — this per-request token is what they
  // embed instead. Since 0389 it is written to the service-only
  // order_request_secrets, not to the order row every member reads.
  const trackToken = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  // Cheap reaper — clear stale unconfirmed rows so the table doesn't
  // accumulate junk over time. Best-effort; never fail the submit on
  // it. Supabase's RPC builder is a PromiseLike (no .catch), so we
  // await it inside a try/catch and swallow any error.
  try {
    await admin.rpc('cleanup_expired_unconfirmed_order_requests');
  } catch {
    /* non-fatal */
  }

  // 6. Write the order: the header, the track token's side row (0389: the
  // service-only order_request_secrets, never the order row every member
  // reads) and the lines, in ONE transaction (0413 review fix round). They
  // used to be three calls with compensating deletes, so a failure after the
  // header (a hide that won the race, a side-row error) could strand it.
  // Lines go in item-id order: the lock order of every gated writer of new
  // demand (0413: the ordering-visibility gate takes each item's key-share
  // lock as its line goes in, and a hide locks the same rows in id order), so
  // a multi-line request never deadlocks with a bulk hide.
  const linePayload = [...dedupedLines]
    .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0))
    .map((l) => ({
      item_id: l.itemId,
      quantity_requested: l.quantity,
      unit_cost_at_request: itemMap.get(l.itemId)?.unitCost ?? 0,
      notes: l.notes ?? null,
    }));
  const { data: headerRow, error: writeErr } = await admin.rpc('insert_order_request_with_lines', {
    p_header: {
      organization_id: organizationId,
      warehouse_id: body.warehouseId,
      status: 'pending_confirmation',
      source: 'public_link',
      requester_user_id: null,
      requester_email: requesterEmail,
      requester_name: body.requesterName,
      requester_org_label: body.requesterOrgLabel ?? null,
      notes: body.notes ?? null,
      fulfillment_type: body.fulfillmentType,
      requester_phone: body.requesterPhone ?? null,
      delivery_charter_id: body.deliveryCharterId ?? null,
      pickup_location_notes: body.pickupLocationNotes ?? null,
      confirmation_token_hash: tokenHash,
      confirmation_token_expires_at: expiresAt,
    },
    p_lines: linePayload,
    p_track_token: trackToken,
  });
  if (writeErr || !headerRow || typeof (headerRow as { id?: unknown }).id !== 'string') {
    // The ordering-visibility gate (0413): an item hidden after the
    // eligibility read above. The same 400 the pre-check gives, which never
    // says why; not a fault. Nothing was written.
    if ((writeErr as { hint?: string | null } | null)?.hint === 'order_item_hidden') {
      return NextResponse.json(
        {
          error: 'invalid_line',
          message: link
            ? 'This item is no longer available through this request form. Please remove it and submit again.'
            : 'One of the books is no longer available.',
        },
        { status: 400 },
      );
    }
    // The database's line ceiling (10,000 units, integrator D2). The total
    // cap above refuses first; this is the same 400 should it ever be reached.
    if ((writeErr as { hint?: string | null } | null)?.hint === 'order_lines_invalid') {
      return NextResponse.json(
        {
          error: 'too_many_units',
          message: `Total quantity exceeds ${MAX_TOTAL_QTY.toLocaleString()} units per request.`,
        },
        { status: 400 },
      );
    }
    await reportError(writeErr ?? new Error('order write answered no row'), {
      tag: 'public.order-requests.insert',
    });
    return NextResponse.json(
      { error: 'internal_error', message: 'Order could not be submitted. Please try again.' },
      { status: 500 },
    );
  }
  const header = headerRow as OrderRequestRow;

  // No support-ticket event here: the request's public_request.created event
  // (a Zendesk ticket) is recorded when the request is confirmed, by the
  // confirm route (app/r/confirm/submit/route.ts).

  // 7. Send the confirm-click email. The row is sitting at
  // `pending_confirmation`; until the recipient clicks the link the
  // manager queue does not see it (the notify trigger skips the
  // INSERT broadcast for that status; see migration 0108). Send is
  // best-effort but a hard failure here means the row CAN'T be
  // confirmed — log and let the user reach out by other means.
  try {
    await sendOrderRequestEmail({
      kind: 'confirm_request',
      request: header,
      recipientEmail: requesterEmail,
      recipientName: body.requesterName,
      appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com',
      // Plaintext token goes ONLY in the email. The DB stores the
      // sha256 hash so a DB leak alone doesn't grant confirm
      // power.
      confirmationToken: plaintextToken,
      // publicRequestToken is unused for confirm_request (the
      // CTA points at /r/confirm, not /r/track) but pass it for
      // future flexibility.
      publicRequestToken: body.token,
    });
  } catch (e) {
    console.warn('[public order-requests] confirm-email send failed', e);
  }

  return NextResponse.json({
    id: header.id,
    // Include `t=` so the URL is self-contained — the GET track route
    // requires the token to scope the lookup. Since mig 0330 the `t` is the
    // request's OWN track token, not the catalog token: it survives a
    // catalog-token rotation and grants only this one order's status view.
    trackUrl:
      `/r/track?id=${header.id}` +
      `&email=${encodeURIComponent(requesterEmail)}` +
      `&t=${encodeURIComponent(trackToken)}`,
  });
}
