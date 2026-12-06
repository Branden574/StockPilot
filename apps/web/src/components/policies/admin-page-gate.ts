import 'server-only';

import { redirect } from 'next/navigation';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';
import { ServiceError } from '@/server/services/context';

/**
 * A refusal on an owner's or admin's policies page, turned into where the
 * person is sent (the sign-in alerts page's rule): to set-up when an
 * authenticator is owed, to the code page (coming back to `here`) when this
 * session has not given its code, otherwise to `elsewhere` (a member who is
 * not an owner or admin never sees the page). Anything that is not a refusal
 * is thrown on: a policy that could not be read (OrganizationRowUnavailableError)
 * reaches the dashboard's "couldn't check your access" card.
 */
export function sendAwayFromPolicyAdmin(e: unknown, here: string, elsewhere: string): never {
  if (e instanceof ServiceError && e.code === 'forbidden') {
    const reason = e.details?.reason;
    if (reason === 'mfa_required') redirect(AUTHENTICATOR_SET_UP_URL);
    if (reason === 'aal2_required') redirect(`/signin/mfa?redirect=${encodeURIComponent(here)}`);
    redirect(elsewhere);
  }
  throw e;
}
