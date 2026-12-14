import 'server-only';

import { permissionRefusal, ServiceError, type ServiceContext } from './context';

/**
 * The attachment rows (public.po_attachments, public.order_request_attachments)
 * are written only by the server, with the service-role client, after the
 * server's own checks of the caller and of the stored file. The service role
 * skips the database's insert rule, so every term of the rule is asked in the
 * service before the write (each add() lists its terms beside the check that
 * covers it).
 *
 * The terms a request context cannot answer for the moment of the write are
 * asked of the database here, as the CALLER (their own client, their own
 * session), right before the row is written: the rule ran at that moment, and
 * the context was built before the stored file was verified. The helpers the
 * rule used are the helpers asked, so the answer is the rule's: the account is
 * an accepted member of the organization, is not disabled, its act-as seat has
 * not ended, and the permission is granted (role defaults and overrides).
 */
export async function assertCallerStillHolds(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  permission: string,
): Promise<void> {
  const { data, error } = await ctx.supabase.rpc('has_permission', {
    org_id: ctx.organizationId,
    perm: permission,
  });
  if (error) throw new ServiceError('internal_error', error.message);
  if (data !== true) throw permissionRefusal(permission);
}
