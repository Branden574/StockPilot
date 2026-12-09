import 'server-only';

import { NO_WAREHOUSE_ASSIGNED_MESSAGE } from '@/lib/warehouse-scope';

import { ForbiddenError, forcedWarehouseId } from './warehouse';

/**
 * Shown on an add or edit page to a staff member who has no warehouse: the
 * same sentence the Items page already shows them (lib/warehouse-scope.ts).
 */
export const NO_WAREHOUSE_PAGE_MESSAGE = NO_WAREHOUSE_ASSIGNED_MESSAGE;

/** Shown on the same pages when their own warehouse access could not be read. */
export const WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE =
  "We couldn't check your warehouse access. Try again in a moment.";

export type PageForcedWarehouse =
  | { blocked: false; forced: string | null }
  | { blocked: true; reason: 'none' | 'unreadable'; message: string };

/**
 * forcedWarehouseId for a page that renders a form (New item, New book, both
 * imports, both Edit pages, New rental item). forcedWarehouseId refuses a
 * staff member with no warehouse, and one whose access read failed, by
 * throwing ForbiddenError; thrown while a page renders, that reached the
 * dashboard error card ("Something broke loading this page"), whose
 * suggestions do not help. This answers the same decision as a value: the
 * warehouse to force (null for anyone not narrowed to one), or the sentence to
 * show instead of the form. It decides nothing itself: every answer is
 * forcedWarehouseId's own, and the writes behind these forms keep its refusal.
 * Any other failure still throws.
 */
export async function forcedWarehouseForPage(
  ctx?: Parameters<typeof forcedWarehouseId>[0],
): Promise<PageForcedWarehouse> {
  try {
    // retryableWhenUnreadable marks the refusal for a failed read, so the two
    // refusals can be told apart without reading their words.
    return {
      blocked: false,
      forced: await forcedWarehouseId(ctx, { retryableWhenUnreadable: true }),
    };
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e;
    return e.accessUnreadable
      ? { blocked: true, reason: 'unreadable', message: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE }
      : { blocked: true, reason: 'none', message: NO_WAREHOUSE_PAGE_MESSAGE };
  }
}
