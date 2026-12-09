import 'server-only';

import type { OverviewPart } from '@/components/dashboard/widgets/parts';
import { isControlFlow } from '@/lib/control-flow';
import { reportError } from '@/lib/error-reporter';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { isSessionEndedError } from '@/lib/auth/session-ended';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { ServiceError } from '@/server/services/context';

/**
 * Await one of the Overview's reads so that a failed read marks its part and
 * gives the stand-in value, instead of failing the page.
 *
 * ONLY A FAILED READ COUNTS. A refusal (a ForbiddenError or a service
 * "forbidden"), an access check that could not be read, an ended session and
 * Next's own redirect and not-found signals are the page's to answer exactly
 * as before: they are thrown again here, never turned into a quiet gap.
 * A failed part is reported as a warning (the person is told on the page).
 */
export async function settlePart<T>(
  failed: Set<OverviewPart>,
  part: OverviewPart,
  read: Promise<T>,
  standIn: T,
): Promise<T> {
  try {
    return await read;
  } catch (e) {
    if (
      isControlFlow(e) ||
      isSessionEndedError(e) ||
      e instanceof ForbiddenError ||
      e instanceof ModulesUnavailableError ||
      e instanceof OrganizationRowUnavailableError ||
      (e instanceof ServiceError && e.code !== 'internal_error')
    ) {
      throw e;
    }
    failed.add(part);
    void reportError(e, { tag: 'dashboard.overview_part', level: 'warning', extra: { part } });
    return standIn;
  }
}
