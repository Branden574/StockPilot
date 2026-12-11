import 'server-only';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { isSessionEndedError } from '@/lib/auth/session-ended';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { isControlFlow } from '@/lib/control-flow';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { ServiceError } from '@/server/services/context';

/**
 * True for an error that is NOT a failed read: it must reach the page (and the
 * dashboard's error boundary) exactly as before, never turn into an in-page
 * "could not load" or a quiet gap. These are Next's redirect and not-found
 * signals, an ended session, a refusal (ForbiddenError, or a ServiceError
 * other than internal_error), and every access check that could not be made:
 * the account status (#229), the organization row (#226), the permissions
 * (S19), the membership and the module state. None of them is a page's own
 * failed state. The organization row and the module state carry the access
 * digest and show the "We couldn't check your access just now" card; the other
 * three carry none and reach the dashboard's crash card (the root card when a
 * layout throws them).
 *
 * ONE LIST for readInPage (a page's reads) and settlePart (the Overview's
 * parts), so the two cannot drift apart again (N156).
 */
export function mustReachPage(e: unknown): boolean {
  return (
    isControlFlow(e) ||
    isSessionEndedError(e) ||
    e instanceof AccountStatusUnavailableError ||
    e instanceof OrganizationRowUnavailableError ||
    e instanceof PermissionsUnavailableError ||
    e instanceof MembershipUnavailableError ||
    e instanceof ModulesUnavailableError ||
    e instanceof ForbiddenError ||
    (e instanceof ServiceError && e.code !== 'internal_error')
  );
}
