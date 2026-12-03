import 'server-only';

import { reportError } from '@/lib/error-reporter';
import type { createAdminClient } from '@/lib/supabase/admin';
import { ListReadError, listRows } from '@/server/services/lib/list-rows';
import { postgrestErrorText } from '@/server/services/lib/postgrest-error';

import {
  effectivePermissions,
  type Permission,
  type PermissionOverride,
  type Role,
} from '@stockpilot/core';

/**
 * Who an in-app notice about purchase orders goes to: the accepted owners and
 * admins who can still open and change purchase orders. The role keeps the
 * audience it always had (no manager or staff member is added by a grant);
 * an override that takes either permission away removes that person. The
 * owner always holds both.
 */
export const PURCHASE_ORDER_NOTICE_AUDIENCE = {
  roles: ['owner', 'admin'],
  permissions: ['purchase_orders:manage', 'purchase_orders:read'],
} as const satisfies { roles: readonly Role[]; permissions: readonly Permission[] };

export interface NoticeAudienceArgs {
  organizationId: string;
  /** Every one of these, as the member holds it now. */
  permissions: readonly Permission[];
  /** Only members with one of these roles. Omitted: any role. */
  roles?: readonly Role[];
  /** Only these members. Omitted: every member. Empty: nobody (no read). */
  userIds?: readonly string[];
  /** The error report's tag, the caller's own. */
  tag: string;
}

/**
 * The user ids of the organization's accepted members (never an Act-as
 * seat: a member row with an expiry) who hold every one of `permissions`
 * now, as the request gate resolves it: the role's defaults, then the
 * organization's role overrides, then the member's own overrides (the owner
 * always holds everything; core effectivePermissions). `roles` and `userIds`
 * narrow who is considered; a permission never adds anyone outside them.
 *
 * Three reads, made together: the members, the organization's role overrides
 * and the members' own overrides, each narrowed to `permissions`.
 *
 * FAILS CLOSED. When any of the three reads answers with an error, or with
 * something that is not a list (an empty body, docket S27), the failure is
 * reported once under `tag` (level warning) and the answer is nobody: without
 * the overrides nobody can tell whose permission was taken away, and a notice
 * that reaches nobody is better than one that reaches the wrong people. Any
 * other exception is the caller's to handle, as before.
 */
export async function noticeAudience(
  admin: ReturnType<typeof createAdminClient>,
  args: NoticeAudienceArgs,
): Promise<string[]> {
  const { organizationId, permissions, roles, userIds, tag } = args;
  if (userIds && userIds.length === 0) return [];

  let membersQuery = admin
    .from('organization_members')
    .select('user_id, role')
    .eq('organization_id', organizationId);
  // in-list-bound: the roles named by the caller, at most the five roles
  if (roles) membersQuery = membersQuery.in('role', [...roles]);
  // in-list-bound: the caller's own short list, at most the org's members
  if (userIds) membersQuery = membersQuery.in('user_id', [...userIds]);

  let userOverridesQuery = admin
    .from('user_permission_overrides')
    .select('user_id, permission, granted')
    .eq('organization_id', organizationId)
    // in-list-bound: the caller's permission keys, a handful
    .in('permission', [...permissions]);
  // in-list-bound: the same members
  if (userIds) userOverridesQuery = userOverridesQuery.in('user_id', [...userIds]);

  const [membersRes, roleOvRes, userOvRes] = await Promise.all([
    membersQuery.not('accepted_at', 'is', null).is('impersonation_expires_at', null),
    admin
      .from('role_permission_overrides')
      .select('role, permission, granted')
      .eq('organization_id', organizationId)
      // in-list-bound: the caller's permission keys, a handful
      .in('permission', [...permissions]),
    userOverridesQuery,
  ]);

  const failedRead = [membersRes, roleOvRes, userOvRes].find((res) => res.error);
  if (failedRead?.error) {
    // postgrestErrorText: a gateway's 502 with an empty body has an empty message.
    void reportError(new Error(postgrestErrorText(failedRead.error, failedRead)), {
      tag,
      level: 'warning',
      extra: { orgId: organizationId },
    });
    return [];
  }

  let members: Array<{ user_id: string; role: Role }>;
  let roleOv: Array<PermissionOverride & { role: Role }>;
  let userOv: Array<PermissionOverride & { user_id: string }>;
  try {
    members = listRows('organization_members', membersRes);
    roleOv = listRows('role_permission_overrides', roleOvRes);
    userOv = listRows('user_permission_overrides', userOvRes);
  } catch (err) {
    if (!(err instanceof ListReadError)) throw err;
    void reportError(err, {
      tag,
      level: 'warning',
      extra: { orgId: organizationId, table: err.table, status: err.status },
    });
    return [];
  }

  return members
    .filter((m) => {
      const held = effectivePermissions(
        m.role,
        roleOv
          .filter((o) => o.role === m.role)
          .map(({ permission, granted }) => ({ permission, granted })),
        userOv
          .filter((o) => o.user_id === m.user_id)
          .map(({ permission, granted }) => ({ permission, granted })),
      );
      return permissions.every((p) => held.has(p));
    })
    .map((m) => m.user_id);
}
