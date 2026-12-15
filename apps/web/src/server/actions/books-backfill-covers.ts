'use server';

import { revalidatePath } from 'next/cache';

import { revalidateInventoryListForCurrentOrg } from '@/server/loaders/inventory-list';
import { BooksImportService } from '@/server/services/books-import';
import { withContext } from '@/server/services/context';
import { expireOrdersPhotoMaps } from '@/server/services/lib/orders-photo-map-expiry';
import { actionErrorResult } from '@/server/lib/action-error-result';

import { ok, type ActionResult } from '@stockpilot/core';

interface BackfillResult {
  rehosted: number;
  alreadyHadPrimary: number;
  noUrlOnRow: number;
  failed: number;
  scanned: number;
}

/**
 * One-shot rehost of every book in the org that has a third-party
 * cover URL but no `item_images` row. Existing books imported before
 * the rehost flow landed need this to recover from broken
 * archive.org redirects in their custom_fields.thumbnail_url. Future
 * imports already rehost as part of execute() so this is idempotent
 * and safe to re-run any time.
 *
 * BooksImportService.backfillCovers asks for items:create first (with the
 * authenticator answer before it).
 */
export async function backfillBookCoversAction(): Promise<ActionResult<BackfillResult>> {
  try {
    const ctx = await withContext();
    const svc = new BooksImportService(ctx);
    const result = await svc.backfillCovers({ limit: 500 });
    revalidatePath('/dashboard/books');
    revalidatePath('/dashboard/inventory');
    await revalidateInventoryListForCurrentOrg();
    // Each rehosted cover is a book's main photo row: the organization's order
    // photo maps show it from the next read.
    if (result.rehosted > 0) expireOrdersPhotoMaps(ctx.organizationId, 'books.backfill_covers');
    return ok(result);
  } catch (e) {
    return actionErrorResult(e, 'actions.books_backfill_covers.backfill_book_covers');
  }
}
