import 'server-only';

import { checkRateLimit } from '@/lib/rate-limit';

import { ServiceError, type ServiceContext } from '../context';

/**
 * The limits on an email an admin sends to any address they type: a team
 * invitation, its resend and a portal customer's invitation. One count per
 * acting admin and one per organization, closed (a limiter that cannot count
 * refuses), asked after the caller's permission and the request's own checks
 * and before anything is written or sent. The admin's own count is asked
 * first, so an admin over it does not spend the organization's allowance.
 *
 * The numbers leave room for a real onboarding day: one admin inviting a
 * whole staff of sixty in a sitting uses well under the per-admin count, and
 * several admins together stay under the organization's.
 */
export const INVITE_MAILS_PER_ADMIN_PER_HOUR = 100;
export const INVITE_MAILS_PER_ORGANIZATION_PER_HOUR = 300;
const WINDOW_MS = 60 * 60_000;

export const INVITE_MAIL_ADMIN_LIMIT_COPY =
  'You have sent too many invitations. Try again in an hour.';
export const INVITE_MAIL_ORGANIZATION_LIMIT_COPY =
  'Too many invitations have been sent for this organization. Try again in an hour.';

export async function assertInviteMailAllowed(
  ctx: Pick<ServiceContext, 'userId' | 'organizationId'>,
): Promise<void> {
  const adminRl = await checkRateLimit(
    `invite-mail-admin-by:${ctx.userId}`,
    INVITE_MAILS_PER_ADMIN_PER_HOUR,
    WINDOW_MS,
    'closed',
  );
  if (!adminRl.allowed) {
    throw new ServiceError('conflict', INVITE_MAIL_ADMIN_LIMIT_COPY, { reason: 'rate_limited' });
  }
  const orgRl = await checkRateLimit(
    `invite-mail-org:${ctx.organizationId}`,
    INVITE_MAILS_PER_ORGANIZATION_PER_HOUR,
    WINDOW_MS,
    'closed',
  );
  if (!orgRl.allowed) {
    throw new ServiceError('conflict', INVITE_MAIL_ORGANIZATION_LIMIT_COPY, {
      reason: 'rate_limited',
    });
  }
}
