import { NextResponse, type NextRequest } from 'next/server';

import { can } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { lookupIsbn, normalizeIsbn } from '@/lib/books/lookup';
import { modelFallbackBound } from '@/lib/books/lookup-model-limits';
import { checkRateLimit } from '@/lib/rate-limit';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Mobile flow: scanner saw an ISBN that's not in inventory. Hit this
 * to resolve title/author/cover/publisher via the existing Google
 * Books → Open Library → ISBNDB chain. The mobile app then renders an
 * AddBookCard that one-taps the result into inventory_items.
 *
 * Query: ?isbn=<isbn-10 or isbn-13>
 */
export async function GET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }

  // The permission the Books page's scan lookup asks. Asked here because the
  // answer says whether the ISBN is already an item of the organization.
  if (!can(ctx, 'items:read')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // Per-user throttle: calls paid/quota external APIs (Google Books, Open
  // Library, etc.). 60/min covers rapid book scanning; caps a runaway loop.
  const rl = await checkRateLimit(`isbn-lookup:user:${ctx.userId}`, 60, 60_000, 'closed');
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many lookups — slow down a moment.' },
      { status: 429, headers: { 'retry-after': String(retryAfter) } },
    );
  }

  const url = new URL(req.url);
  const raw = (url.searchParams.get('isbn') ?? '').trim();
  if (!raw) {
    return NextResponse.json({ error: 'isbn is required' }, { status: 400 });
  }
  const normalized = normalizeIsbn(raw);
  if (!normalized) {
    return NextResponse.json({ error: 'invalid_isbn' }, { status: 400 });
  }

  // Already in inventory? Surface that so mobile can route to the existing
  // item card instead of offering "Add new."
  const { data: existing } = await ctx.supabase
    .from('inventory_items')
    .select('id, sku, name, quantity_on_hand')
    .eq('organization_id', ctx.organizationId)
    .eq('barcode', normalized)
    .is('deleted_at', null)
    .limit(1)
    .maybeSingle();

  if (existing) {
    return NextResponse.json({
      isbn: normalized,
      existingItem: {
        id: existing.id,
        sku: existing.sku,
        name: existing.name,
        quantityOnHand: Number(existing.quantity_on_hand) || 0,
      },
      metadata: null,
    });
  }

  try {
    // The model answer is bounded per member and per organization per day
    // (lib/books/lookup-model-limits.ts); when reached this is the same miss
    // the free sources gave: metadata null.
    const meta = await lookupIsbn(normalized, {
      modelFallback: modelFallbackBound(ctx.userId, ctx.organizationId),
    });
    return NextResponse.json({
      isbn: normalized,
      existingItem: null,
      metadata: meta,
    });
  } catch (e) {
    // Still a 200 with no metadata: the phone offers a blank add card. The
    // failure's own text (a failed request's address among it) is reported,
    // never answered (S16).
    return internalErrorResponse(e, 'api.v1.books.isbn_lookup', {
      organizationId: ctx.organizationId,
      status: 200,
      code: 'lookup_failed',
      body: { isbn: normalized, existingItem: null, metadata: null },
      level: 'warning',
    });
  }
}
