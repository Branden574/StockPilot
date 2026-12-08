import 'server-only';

import { forcedWarehouseForPage } from '@/lib/auth/page-warehouse';
import { requireOrgContext } from '@/lib/auth/session';

/**
 * True only for a staff member forcedWarehouseForPage answers as having no
 * warehouse: New item and Import CSV would only tell them so, so the page
 * does not offer them (B96). A failed access read, or any failure, answers
 * false: the buttons stay, and the pages behind them say what went wrong.
 * Anyone not narrowed to one warehouse resolves without a read.
 *
 * Shared by the Items, Books and Rentals pages, so the three decide alike.
 */
export async function hasNoWarehouseToAddTo(): Promise<boolean> {
  // Asks for the member context first (request-cached, so no second read):
  // nothing is read for a session the context turns away, and its redirect
  // is the page's own (it is asked beside this in the same Promise.all).
  const ctx = await requireOrgContext();
  try {
    const answer = await forcedWarehouseForPage(ctx);
    return answer.blocked && answer.reason === 'none';
  } catch {
    return false;
  }
}
