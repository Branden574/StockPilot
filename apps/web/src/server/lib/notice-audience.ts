import 'server-only';

import { reportError } from '@/lib/error-reporter';
import type { createAdminClient } from '@/lib/supabase/admin';
import { fetchAllRowsByIds } from '@/server/services/lib/fetch-by-ids';
import { ListReadError, listRows } from '@/server/services/lib/list-rows';
import { fetchAllRows } from '@/server/services/lib/paginate';
import {
  postgrestErrorText,
  type PostgrestLikeError,
  type PostgrestLikeStatus,
} from '@/server/services/lib/postgrest-error';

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

/** A read that answered with an error; `failure` carries postgrestErrorText's
 *  words, for the report only. */
class AudienceReadError extends Error {
  constructor(readonly failure: Error) {
    super('A notice audience read failed');
    this.name = 'AudienceReadError';
  }
}

type ReadAnswer = PostgrestLikeStatus & { data?: unknown; error: PostgrestLikeError | null };

/**
 * One page (or one whole read) checked before anything uses it: an error
 * throws an AudienceReadError, and `rows` is the caller's
 * `listRows('<table>', res)`, which throws the ListReadError naming the table
 * for an answer that is not a list (docket S27). The paging helpers then only
 * ever see a list, so a page that came back full is followed by the next page.
 */
async function checked<Row>(
  query: PromiseLike<ReadAnswer>,
  rows: (res: ReadAnswer) => Row[],
): Promise<{ data: Row[]; error: null }> {
  const res = await query;
  // postgrestErrorText: a gateway's 502 with an empty body has an empty message.
  if (res.error) throw new AudienceReadError(new Error(postgrestErrorText(res.error, res)));
  return { data: rows(res), error: null };
}

/**
 * The user ids of the organization's accepted members (never an Act-as
 * seat: a member row with an expiry) who hold every one of `permissions`
 * now, as the request gate resolves it: the role's defaults, then the
 * organization's role overrides, then the member's own overrides (the owner
 * always holds everything; core effectivePermissions). `roles` and `userIds`
 * narrow who is considered; a permission never adds anyone outside them.
 *
 * Three reads, none of them cut short by the 1000-row answer cap:
 *   - the members (narrowed to `roles` and `userIds`), paged in 1000-row
 *     pages ordered by user_id (one row per user in an organization), and
 *     with `userIds` sent in batches of at most 100 ids;
 *   - the organization's role overrides of `permissions`, read whole: one row
 *     per role and permission at most (its primary key), so five roles times
 *     the few keys asked, far under the cap;
 *   - the own overrides of `permissions` of the members just read, after that
 *     read (none when there are no members), in batches of at most 100 member
 *     ids, each paged and ordered by user_id and permission (its primary key).
 * The first two are made together.
 *
 * FAILS CLOSED. When any read (any page or batch) answers with an error, or
 * with something that is not a list (an empty body, docket S27), the failure
 * is reported once under `tag` (level warning) and the answer is nobody:
 * without the overrides nobody can tell whose permission was taken away, and
 * a notice that reaches nobody is better than one that reaches the wrong
 * people. Any other exception is the caller's to handle, as before.
 */
export async function noticeAudience(
  admin: ReturnType<typeof createAdminClient>,
  args: NoticeAudienceArgs,
): Promise<string[]> {
  const { organizationId, permissions, roles, userIds, tag } = args;
  if (userIds && userIds.length === 0) return [];

  type MemberRow = { user_id: string; role: Role };
  const membersQuery = () => {
    const query = admin
      .from('organization_members')
      .select('user_id, role')
      .eq('organization_id', organizationId)
      .not('accepted_at', 'is', null)
      .is('impersonation_expires_at', null);
    // in-list-bound: the roles named by the caller, at most the five roles
    return roles ? query.in('role', [...roles]) : query;
  };

  try {
    const [members, roleOv] = await Promise.all([
      userIds
        ? fetchAllRowsByIds<MemberRow>(
            userIds,
            (batch) => (from, to) =>
              checked(membersQuery().in('user_id', batch).order('user_id').range(from, to), (res) =>
                listRows<MemberRow>('organization_members', res),
              ),
          )
        : fetchAllRows<MemberRow>((from, to) =>
            checked(membersQuery().order('user_id').range(from, to), (res) =>
              listRows<MemberRow>('organization_members', res),
            ),
          ),
      checked(
        admin
          .from('role_permission_overrides')
          .select('role, permission, granted')
          .eq('organization_id', organizationId)
          // in-list-bound: the caller's permission keys, a handful
          .in('permission', [...permissions]),
        (res) => listRows<PermissionOverride & { role: Role }>('role_permission_overrides', res),
      ).then((res) => res.data),
    ]);
    if (members.length === 0) return [];

    const userOv = await fetchAllRowsByIds<PermissionOverride & { user_id: string }>(
      members.map((m) => m.user_id),
      (batch) => (from, to) =>
        checked(
          admin
            .from('user_permission_overrides')
            .select('user_id, permission, granted')
            .eq('organization_id', organizationId)
            // in-list-bound: the caller's permission keys, a handful
            .in('permission', [...permissions])
            .in('user_id', batch)
            .order('user_id')
            .order('permission')
            .range(from, to),
          (res) =>
            listRows<PermissionOverride & { user_id: string }>('user_permission_overrides', res),
        ),
    );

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
  } catch (err) {
    if (err instanceof AudienceReadError) {
      void reportError(err.failure, { tag, level: 'warning', extra: { orgId: organizationId } });
      return [];
    }
    if (err instanceof ListReadError) {
      void reportError(err, {
        tag,
        level: 'warning',
        extra: { orgId: organizationId, table: err.table, status: err.status },
      });
      return [];
    }
    throw err;
  }
}
