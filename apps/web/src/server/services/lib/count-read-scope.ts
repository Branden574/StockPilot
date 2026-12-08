import 'server-only';

import { isManagerOrAbove } from '@stockpilot/core';

import { countReadScope, type CountReadScope } from '@/lib/auth/count-read-scope';
import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { ForbiddenError, getWarehouseAccess } from '@/lib/auth/warehouse';

import type { ServiceContext } from '../context';

/**
 * Which cycle counts this caller reads: the one rule of
 * lib/auth/count-read-scope.ts, resolved for a service context. Asked by the
 * count service (the list, the count page and the count sheet) and by the
 * Exception Center's read of one count's linked exceptions.
 *
 * Managers and above see every count by ROLE alone, the first rule in
 * getWarehouseAccess (isManagerOrAbove), so no warehouse read is made for
 * them: on the Bearer path that read was a round trip whose answer went
 * unused. Everyone else is decided by their assignments. An access read that
 * FAILED is never a scope: its empty id list would read as a member with no
 * warehouse. It is refused as assertWarehouseAccess refuses it, a
 * ForbiddenError marked `accessUnreadable`, so a route answers the retryable
 * 503 (server/lib/api-error-response.ts forbiddenOrInternalResponse), a
 * Server Action its retryable result, and a page can show the sentence the
 * error carries instead of a list or a count.
 */
export async function readCountScope(ctx: ServiceContext): Promise<CountReadScope> {
  const access = isManagerOrAbove(ctx.role) ? null : await getWarehouseAccess(ctx);
  if (access && !access.hasAllAccess && access.unreadable) {
    throw new ForbiddenError(WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE, { accessUnreadable: true });
  }
  return countReadScope(access, ctx.userId);
}
