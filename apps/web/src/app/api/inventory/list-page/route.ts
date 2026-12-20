import { NextResponse, type NextRequest } from 'next/server';

import { can } from '@stockpilot/core';

import { checkRateLimit } from '@/lib/rate-limit';
import { KEYSET_START_AGAIN_TEXT } from '@/lib/inventory/keyset-read';
import { keysetRequestSchema } from '@/lib/inventory/keyset-request';
import { getActiveWarehouseFilterFor } from '@/lib/warehouse-filter';
import { apiReadContext } from '@/server/lib/api-read-context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { InventoryService } from '@/server/services/inventory';
import { ItemImagesService } from '@/server/services/item-images';
import {
  KeysetCursorRefusedError,
  KeysetUnavailableError,
  readKeysetPageRows,
} from '@/server/services/lib/keyset-page';
import { keysetViewFilters } from '@/server/services/lib/keyset-view-filters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * The next page of an Items or Books list that is past the web cap (F11-6 step b). SECURITY: the member's OWN
 * client reads everything (never the admin client); the sort, filters and cursor are validated first; the page
 * size is not the caller's to choose; the cursor is opaque and carries no scope (the function takes the
 * organization, the warehouses and a viewer's category grants from the session every call), so a cursor taken by
 * one member, replayed by another, gives the second member only their own rows.
 *
 *   400 validation_error   the request is not the documented shape
 *   400 cursor_refused     the function refused the cursor: start again from the top (plain words in `message`)
 *   503 unavailable        the function is not in the database: the page keeps today's slices on its next load
 * NOT A SNAPSHOT: a row edited between two pages can move across the cursor; the table drops an item it
 * already shows.
 */
export async function POST(request: NextRequest) {
  try {
    const read = await apiReadContext(request, 'read');
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(request, { error: 'unauthenticated' });
    if (!can(ctx, 'items:read')) {
      return NextResponse.json({ error: 'forbidden', message: 'You cannot read items.' }, { status: 403 });
    }
    const rl = await checkRateLimit(`list-page:${ctx.userId}`, 1200, 60 * 60 * 1000, 'open');
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', message: 'Too many requests. Please wait a moment.' },
        { status: 429 },
      );
    }
    const json = await request.json().catch(() => null);
    const parsed = keysetRequestSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid request' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const { view, sort, cursor, filters } = parsed.data;
    const warehouseId = await getActiveWarehouseFilterFor(ctx);
    const page = await readKeysetPageRows({
      ctx,
      inventorySvc: new InventoryService(ctx),
      imagesSvc: new ItemImagesService(ctx),
      viewFilters: keysetViewFilters(filters, view, sort, warehouseId),
      view,
      sort,
      cursor,
    });
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof KeysetCursorRefusedError) {
      return NextResponse.json(
        { error: 'cursor_refused', message: KEYSET_START_AGAIN_TEXT },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (e instanceof KeysetUnavailableError) {
      console.warn('[inventory list-page] the paged read is not available:', e.message);
      return NextResponse.json(
        { error: 'unavailable', message: 'Reload the page to see this list.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return serviceErrorResponse(e, 'inventory.list-page');
  }
}
