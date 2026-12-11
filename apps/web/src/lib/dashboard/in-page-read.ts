import 'server-only';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { isSessionEndedError } from '@/lib/auth/session-ended';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { isControlFlow } from '@/lib/control-flow';
import { reportError } from '@/lib/error-reporter';
import { ServiceError } from '@/server/services/context';

/**
 * Await one of a page's own reads (its list, its racks, its hub's module
 * state) so that a FAILED read is an answer the page can draw in place, as
 * Orders and Purchase orders draw theirs, instead of a throw that reaches the
 * dashboard's crash card ("Something broke loading this page") and takes the
 * page's title with it.
 *
 * ONLY A FAILED READ COUNTS. Everything the page must keep answering exactly
 * as before is thrown again: Next's own redirect and not-found signals, an
 * ended session, a refusal (a ForbiddenError or a service "forbidden"), and
 * the shell's fail-closed read (AccountStatusUnavailableError, #229), and an
 * access check that could not be made on the organization row, the permissions
 * or the membership (#226, S19), which keep their own "We couldn't check your
 * access" card and never become a page's failed read. A module state that
 * could not be read stays a failed read here (the Reports hub and the
 * Overview answer it in place, decision 2026-12-11). (The layout reads the
 * shell before any page runs; this keeps a page from swallowing the same
 * class if it ever surfaces here.)
 *
 * The failure is reported as a warning (the person is told on the page).
 * Pair it with <ReadFailedPanel> (components/patterns/read-failed-panel).
 */
export type InPageRead<T> = { ok: true; value: T } | { ok: false };

export async function readInPage<T>(tag: string, read: Promise<T>): Promise<InPageRead<T>> {
  try {
    return { ok: true, value: await read };
  } catch (e) {
    if (
      isControlFlow(e) ||
      isSessionEndedError(e) ||
      e instanceof AccountStatusUnavailableError ||
      e instanceof OrganizationRowUnavailableError ||
      e instanceof PermissionsUnavailableError ||
      e instanceof MembershipUnavailableError ||
      e instanceof ForbiddenError ||
      (e instanceof ServiceError && e.code !== 'internal_error')
    ) {
      throw e;
    }
    void reportError(e, { tag, level: 'warning' });
    return { ok: false };
  }
}
