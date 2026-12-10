import { NextResponse, type NextRequest } from 'next/server';

import { can, rentalItemsPredicate } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { answerModuleState } from '@/server/lib/api-error-response';
import { CATALOG_ROW_CEILING } from '@/server/loaders/orders-new-catalog';
import { isModuleEnabled, ServiceError, type ServiceContext } from '@/server/services/context';
import { ItemImagesService } from '@/server/services/item-images';
import { fetchAllRows } from '@/server/services/lib/paginate';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Returns a map of `itemId → thumbnailUrl` for all orderable items in
 * a warehouse. Powers deferred thumbnail loading on the orders/new v2
 * picker — the page server-renders cards with `null` images so first
 * paint is instant, then this endpoint streams the URLs in.
 *
 * The 5-second cold-load on /dashboard/orders/new came from signing
 * 272 transformed Supabase signed URLs in parallel on the server
 * (each = one HTTPS call to /storage/v1/object/sign). Moving that
 * work behind a client-side fetch means the HTML ships immediately;
 * the images progressively appear once this returns.
 *
 * Once warm (per-URL unstable_cache hits the 25-day TTL on later
 * visits) this is sub-100ms. First call after a deploy is still
 * ~2-3s — but it no longer blocks first paint.
 *
 * WHICH ITEMS: `rentalsOnly=1` is required, and it means ONLY rental items,
 * exactly the rows the New rental page lists (/dashboard/rentals/new: active,
 * is_rental, not deleted, by name then id, every row up to
 * CATALOG_ROW_CEILING, read in 1000-row pages). The rentals form is the one
 * caller left, and it always sends it.
 *
 * Any other request is a 400. The route used to answer two more shapes that
 * nothing sends any more, each of which signed a photo for every orderable
 * item in the warehouse (up to 500) per request:
 *   - the default (no flag): the orders picker's set (active, non-bundle,
 *     not rentals). Its caller, the pre-storefront picker OrdersNewV2, stopped
 *     rendering on 2026-07-01 (7523e9ffc) and was deleted on 2026-07-21
 *     (086c41982); the storefront ships its photos with the catalog.
 *   - `includeRentals=1`: what the rentals form sent before rentalsOnly
 *     (#266, 2026-09-26). It only dropped the is_rental=false filter, the
 *     ~5 s wait for rental photos on L4L.
 * Neither web nor phone sends either one, and a tab still running a bundle
 * that old only keeps its placeholders.
 *
 * ORDERING VISIBILITY (0413): the orders picker's set must never include an
 * item hidden from new ordering. Answering it would mean filtering
 * order_catalog_visible = true next to is_rental = false; refusing it signs
 * no photo for any item, hidden or shown. The New rental page is not
 * ordering: rentalsOnly=1 repeats that page's read, which has no visibility
 * filter.
 *
 * WHO (B20a): the New rental page's own gates, the Rentals module and
 * rentals:create (rentals/new/page.tsx), checked right after the session and
 * before the parameters, the rate limit and any read, so a refused caller
 * spends none of the limit (api/orders/export.csv's rule). Before, a member
 * without either could still sign the rental photos of any warehouse they
 * read. The page's hook retries a failure three times; a 403 here costs
 * nothing.
 *
 * RATE LIMIT: 60 requests a minute per user (`catalog-thumbnails:user:<id>`),
 * checked before any read. The page asks once per warehouse it shows, and its
 * hook (lib/use-catalog-thumbnails.ts) retries a failure three times with
 * backoff, so a person never comes near it; a script signing photos in a
 * loop does. Open on a limiter outage, like the other signed-in routes.
 */
const PER_USER_PER_MINUTE = 60;

export async function GET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  // New rental's own gates, first (see WHO above).
  let rentalsOn: boolean;
  try {
    rentalsOn = isModuleEnabled(ctx, 'rentals');
  } catch (e) {
    // A module state that could not be read (docket S81): the fixed
    // try-again answer, never module_disabled.
    return answerModuleState(e, 'orders.catalog-thumbnails.module_state');
  }
  if (!rentalsOn) {
    return NextResponse.json({ error: 'module_disabled' }, { status: 403 });
  }
  if (!can(ctx, 'rentals:create')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const url = new URL(req.url);
  const warehouseId = url.searchParams.get('warehouseId');
  if (!warehouseId) {
    return NextResponse.json(
      { error: 'validation_error', message: 'warehouseId is required' },
      { status: 400 },
    );
  }
  if (url.searchParams.get('rentalsOnly') !== '1') {
    return NextResponse.json(
      { error: 'validation_error', message: 'rentalsOnly=1 is required' },
      { status: 400 },
    );
  }

  const rl = await checkRateLimit(
    `catalog-thumbnails:user:${ctx.userId}`,
    PER_USER_PER_MINUTE,
    60_000,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many photo requests. Try again in a minute.' },
      {
        status: 429,
        headers: {
          'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  // The New rental page's own item query, repeated filter for filter
  // (pattern #10: a client refetch repeats every filter the server render
  // applied), so this signs photos for the items on that page and no
  // others. Bundles are NOT excluded here because that page does not
  // exclude them either.
  //
  // Every row, paged past PostgREST's 1000-row max_rows, to the same ceiling
  // as the page: a 500-row limit here left photos off whatever sorted after
  // row 500 (the Orders catalog lost 65 Warehouse A items to its own 500-row limit,
  // 2026-09-25).
  let rentalRows: Array<{ id: string }>;
  try {
    rentalRows = await fetchAllRows<{ id: string }>(
      (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select('id')
          .eq('organization_id', ctx.organizationId)
          .eq('warehouse_id', warehouseId)
          .eq('status', 'active')
          .eq('is_rental', rentalItemsPredicate.isRental)
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: CATALOG_ROW_CEILING },
    );
  } catch (e) {
    // A failed read is not "no photos": answer an error so the page's hook
    // retries (lib/use-catalog-thumbnails.ts), instead of keeping an empty
    // map for the session. Never the error's own text (S13): the detail
    // goes to the reporter.
    void reportError(e instanceof ServiceError ? new Error(e.internalDetail ?? e.message) : e, {
      tag: 'orders.catalog-thumbnails.rentals',
      organizationId: ctx.organizationId,
      extra: { warehouseId },
    });
    return NextResponse.json(
      { error: 'internal_error', message: 'Could not load rental item photos.' },
      { status: 500 },
    );
  }
  return signedUrlsFor(
    ctx,
    rentalRows.map((i) => i.id),
  );
}

/** `{ urls: { itemId: signedMasterUrl } }` for `itemIds`. */
async function signedUrlsFor(ctx: ServiceContext, itemIds: string[]): Promise<NextResponse> {
  if (itemIds.length === 0) {
    return NextResponse.json({ urls: {} }, { status: 200 });
  }

  const imagesSvc = new ItemImagesService(ctx);
  // Sign the SHARP master (not the 200px thumb): the orders/rentals cards
  // render through next/image (item-card.tsx), whose optimizer downscales the
  // master to the exact retina cell + AVIF/WebP + 24h edge cache. Feeding the
  // 200px thumb made next/image upscale it (blurry on retina) — same fix as
  // the public catalog. Book covers fall back to custom_fields.thumbnail_url
  // inside primaryMasterUrlsForItems.
  const urlMap = await imagesSvc.primaryMasterUrlsForItems(itemIds);

  const urls: Record<string, string> = {};
  for (const [itemId, signedUrl] of urlMap) {
    urls[itemId] = signedUrl;
  }

  return NextResponse.json({ urls }, { status: 200 });
}
