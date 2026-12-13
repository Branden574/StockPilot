import { isAtLeast } from '@stockpilot/core';

import { audit } from './audit';
import { ServiceContext, ServiceError, assertPermission } from './context';
import { LOOKUP_ROW_CEILING } from './lib/lookup-ceiling';
import { fetchAllRows, PAGE_SIZE } from './lib/paginate';
import { aal2DatabaseRefusal } from './lib/aal2-database-refusal';

/**
 * Service for managing per-viewer category visibility grants.
 *
 * Background: viewer accounts can be restricted to a subset of
 * categories via rows in `user_category_assignments`. The Postgres
 * RLS policies `inventory_items_select` and `categories_select`
 * enforce the restriction at the database level (0128 added it as two
 * separate policies; 0129 folded it into these two) — this service is
 * defense-in-depth + the management surface for grants.
 *
 * Truth table:
 *   - manager+ (or staff)            → always sees all categories
 *   - viewer with no rows            → unrestricted (back-compat default)
 *   - viewer with rows               → only sees those categories
 *   - viewer + null category         → never visible to restricted viewers
 */

/** The most ids each audit list of a Category access save keeps (B90). */
const AUDIT_ID_LIST_MAX = 1000;

/** set_user_category_access's message for a category of another organization (0462). */
const CATEGORY_NOT_IN_ORG_MESSAGE = 'A category is not part of this organization.';

export class UserCategoriesService {
  constructor(private readonly ctx: ServiceContext) {}

  /**
   * Every category grant of one member in this organization, page by page by
   * id (docket B90, part 4), up to LOOKUP_ROW_CEILING plus one row. Each
   * reader was one unranged read, cut at PostgREST's max_rows (1000) with no
   * error. `complete` is false past the ceiling (the ids are then the first
   * by id, never all). `onePage` is true when the whole answer came in ONE
   * request (fewer than PAGE_SIZE rows): one statement is one snapshot. Past
   * one page, a grant removed between pages shifts the offsets and can skip a
   * row, so a multi-page answer is never exact. A failed page, or one that is
   * not a list, throws ServiceError('internal_error') with the cause in
   * internalDetail.
   */
  private async readGrants(
    userId: string,
  ): Promise<{ ids: string[]; complete: boolean; onePage: boolean }> {
    const ceiling = LOOKUP_ROW_CEILING;
    const rows = await fetchAllRows<{ id: string; category_id: string }>(
      (from, to) =>
        this.ctx.supabase
          .from('user_category_assignments')
          .select('id, category_id')
          .eq('user_id', userId)
          .eq('organization_id', this.ctx.organizationId)
          .order('id', { ascending: true })
          .range(from, to),
      { cap: ceiling + 1, requireList: 'user_category_assignments' },
    );
    const complete = rows.length <= ceiling;
    return {
      ids: rows.slice(0, ceiling).map((r) => r.category_id),
      complete,
      onePage: rows.length < PAGE_SIZE,
    };
  }

  /**
   * Returns the category_ids the given user is allowed to see.
   *   - `null` = unrestricted (sees every category — manager+, staff,
   *     or a viewer with zero grants)
   *   - `Set<string>` = explicit allow-list (restricted viewer)
   *
   * Mirrors the truth table RLS applies through
   * `rls_cat_unrestricted_org_ids` and `rls_cat_allowed_category_ids`
   * (read by `categories_select` and `inventory_items_select`). Used
   * by the orders/new picker cache-key hash and by `InventoryService.list`
   * for defense-in-depth filtering.
   */
  /**
   * The category grants of a caller ALREADY KNOWN to be a viewer in this
   * organization (ctx.role, from the request context's membership read under
   * the caller's own RLS). Same answer as getAccessibleCategoryIds for a
   * viewer, without re-reading the membership row: one read instead of two in
   * series, so the list's defensive filter can be read alongside the warehouse
   * access instead of after it. A failed read THROWS (never "no grants", which
   * would mean unrestricted); callers that treat this filter as
   * defense-in-depth catch it and leave visibility to RLS.
   *
   * Every grant, paged (B90). Past LOOKUP_ROW_CEILING grants it THROWS too:
   * a cut list would narrow the viewer's lists, while RLS, which has every
   * grant, gives the exact answer when the caller leaves it to RLS.
   */
  async getGrantedCategoryIdsForViewer(userId: string): Promise<Set<string> | null> {
    let grants: { ids: string[]; complete: boolean };
    try {
      grants = await this.readGrants(userId);
    } catch (e) {
      const cause = e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e);
      throw new Error(`user_category_assignments read failed: ${cause}`, { cause: e });
    }
    if (!grants.complete) {
      throw new Error('user_category_assignments read failed: more grants than the lookup ceiling');
    }
    if (grants.ids.length === 0) return null; // viewer with no grants = unrestricted
    return new Set(grants.ids);
  }

  async getAccessibleCategoryIds(userId: string): Promise<Set<string> | null> {
    const { data: member } = await this.ctx.supabase
      .from('organization_members')
      .select('role')
      .eq('user_id', userId)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    const role = (member as { role?: string } | null)?.role;
    // If we can't find a membership row, defer to RLS / upstream auth.
    // In production this shouldn't happen because ctx.organizationId is
    // only set after auth has verified org membership; returning null
    // here means "no extra service-layer filter" while RLS still
    // enforces the visibility boundary (categories_select and
    // inventory_items_select read rls_cat_unrestricted_org_ids and
    // rls_cat_allowed_category_ids, which hold nothing for a user with
    // no membership row in the requested org).
    if (!role) return null;
    if (role !== 'viewer') return null;    // unrestricted by role

    // org-scoped — a user may be a viewer here AND in another org;
    // we MUST only consider grants for THIS org. Mirrors RLS, which
    // matches the (organization_id, category_id) pairs
    // rls_cat_allowed_category_ids returns. Every grant, paged (B90); a
    // failed read THROWS instead of reading as "no grants" (unrestricted).
    return this.getGrantedCategoryIdsForViewer(userId);
  }

  /**
   * Atomic-replace: clear the target user's existing assignments and
   * insert the new set. Caller must have `members:assign_categories`
   * permission (manager+) AND the target must be in the calling user's
   * organization.
   *
   * Empty array = remove all grants → viewer becomes unrestricted.
   *
   * Delegates to the `set_user_category_access` RPC (migration 0129)
   * which performs the DELETE+INSERT in a single transaction. The
   * previous two-step JS implementation had a window where a failed
   * INSERT after a successful DELETE would silently elevate the
   * viewer from restricted to unrestricted (zero rows = unrestricted
   * per the truth table).
   */
  async setUserCategoryAccess(
    targetUserId: string,
    categoryIds: string[],
  ): Promise<void> {
    assertPermission(this.ctx, 'members:assign_categories');
    // set_user_category_access asks the manager role as well (0462), so a
    // member below manager who holds the permission is refused here, before
    // any read, with the sentence the database's refusal maps to.
    if (!isAtLeast(this.ctx.role, 'manager')) {
      throw new ServiceError('forbidden', 'Manager role required to assign categories.');
    }

    // Verify target user is in OUR org (defense in depth — the RPC
    // checks again, but a friendlier error message is nice).
    const { data: member } = await this.ctx.supabase
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', targetUserId)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    if (!member) {
      throw new ServiceError(
        'not_found',
        'User is not a member of this organization.',
      );
    }

    // Capture the previous set BEFORE replacing so the audit can
    // record the delta — useful when an auditor needs to know which
    // categories were granted vs revoked, not just the final count.
    //
    // Every page of it (B90). It was one read, cut at 1000 rows and with its
    // error ignored: past 1000 grants an unticked grant past the cut made the
    // sets look equal, the write was skipped and the viewer KEPT the category;
    // and a failed read was "no grants", so Clear all wrote nothing and still
    // answered ok. A failed read now throws, and nothing is written.
    const priorRead = await this.readGrants(targetUserId);
    const prior = new Set(priorRead.ids);
    const next = new Set(categoryIds);

    // No-op short-circuit: identical sets = skip the RPC + audit so
    // accidental double-clicks don't pollute the audit log. ONLY when the
    // prior set came in one page, one snapshot (review 1, S1): past one page
    // a grant removed by someone else between the pages can make the save
    // miss a grant it is revoking and see "no difference", and the viewer
    // would keep it. Then the save always writes: the RPC replaces the whole
    // set (it never needs the prior one) and since 0503 changes only what
    // differs, with the table trigger logging only real changes. Past the
    // ceiling the audit also says the prior set was incomplete. It never
    // refuses, which would leave the web unable to reduce or clear a viewer.
    if (
      priorRead.onePage &&
      prior.size === next.size &&
      [...prior].every((id) => next.has(id))
    ) {
      return;
    }

    const { error } = await this.ctx.supabase.rpc('set_user_category_access', {
      p_org_id: this.ctx.organizationId,
      p_user_id: targetUserId,
      p_caller_id: this.ctx.userId,
      p_category_ids: categoryIds,
    });
    if (error) {
      // A session that owes its authenticator code: the step-up refusal,
      // before the 42501 arms below read it as a missing role.
      const owesCode = aal2DatabaseRefusal(error);
      if (owesCode) throw owesCode;
      if (error.code === 'P0002') {
        throw new ServiceError('not_found', 'User is not a member of this organization.');
      }
      // The database's own refusal of a category outside this organization
      // (set_user_category_access, 0462): a stale list, not a missing role.
      if (error.code === '42501' && error.message === CATEGORY_NOT_IN_ORG_MESSAGE) {
        throw new ServiceError(
          'validation_error',
          'One of these categories is not part of this organization. Reload the page and try again.',
        );
      }
      if (error.code === '42501') {
        throw new ServiceError('forbidden', 'Manager role required to assign categories.');
      }
      throw new ServiceError('internal_error', error.message);
    }

    const granted = [...next].filter((id) => !prior.has(id));
    const revoked = [...prior].filter((id) => !next.has(id));

    // A write that changed nothing this save can see (the multi-page case
    // above) adds no app-level audit row; the table trigger has the truth.
    if (granted.length === 0 && revoked.length === 0 && priorRead.complete) return;

    // Up to 10,000 ids each way: the lists are kept to AUDIT_ID_LIST_MAX ids,
    // with the full counts and a flag saying they were cut.
    void audit(
      {
        event: 'user.category_access.updated',
        entityType: 'user_profile',
        entityId: targetUserId,
        extra: {
          category_count: categoryIds.length,
          granted_count: granted.length,
          revoked_count: revoked.length,
          granted_ids: granted.slice(0, AUDIT_ID_LIST_MAX),
          revoked_ids: revoked.slice(0, AUDIT_ID_LIST_MAX),
          ids_truncated: granted.length > AUDIT_ID_LIST_MAX || revoked.length > AUDIT_ID_LIST_MAX,
          prior_complete: priorRead.complete,
        },
      },
      this.ctx,
    );
  }

  /**
   * Grants or revokes ONE category for ONE member of the caller's
   * organization, named by the membership id (organization_members.id). The
   * /api/v1/members/[id]/category-access route calls it, once per category.
   *
   * ONE ROW, NEVER THE SET. A grant inserts the one row (organization, the
   * member's account, the category); a revoke deletes that one row. Nothing
   * here reads a list from the caller or rewrites the member's other grants,
   * and set_user_category_access (the whole-set replace above) is not called.
   * So two people changing different categories of one member at once both
   * land, whatever either screen showed when it was opened. For the same
   * category, the table's unique (user_id, category_id) lets one of two
   * grants in, and the other is answered as already granted; a grant and a
   * revoke land in the order the database commits them. Each is one
   * statement, atomic on its own: a failure leaves the member's grants as
   * they were.
   *
   * The table's truth is unchanged: a viewer with no rows left sees every
   * category. A revoke of the last grant does that here as it does through
   * the whole-set replace with an empty list.
   *
   * Checks, in order, all before the write:
   *   - members:assign_categories (after the authenticator rule), as above;
   *   - the manager role. The table's write rule and
   *     set_user_category_access both ask for it. Said here because a delete
   *     that the rule filters answers "no row" instead of a refusal;
   *   - the member, read in the caller's organization (not_found otherwise);
   *   - for a grant, the category, read in the caller's organization.
   *
   * A change writes one user.category_access.updated audit row, in the shape
   * of the whole-set row: the count after the change and the one id granted
   * or revoked. A request that changes nothing (the grant is already there,
   * or there is nothing to revoke) writes no row and answers changed false.
   *
   * Returns the member's grants as read after the write, for the caller to
   * show; null when that read failed (the change is saved and audited).
   */
  async setMemberCategoryGrant(
    memberId: string,
    categoryId: string,
    granted: boolean,
  ): Promise<{ changed: boolean; categoryIds: string[] | null }> {
    assertPermission(this.ctx, 'members:assign_categories');
    if (!isAtLeast(this.ctx.role, 'manager')) {
      throw new ServiceError('forbidden', 'Manager role required to assign categories.');
    }

    const { data: member, error: memberError } = await this.ctx.supabase
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw new ServiceError('internal_error', memberError.message);
    if (!member) throw new ServiceError('not_found', 'Member not found');
    const targetUserId = (member as { user_id: string }).user_id;

    let changed: boolean;
    /** The insert was refused as a duplicate: the grant should already be there. */
    let duplicate = false;
    if (granted) {
      const { data: category, error: categoryError } = await this.ctx.supabase
        .from('categories')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', categoryId)
        .maybeSingle();
      if (categoryError) throw new ServiceError('internal_error', categoryError.message);
      if (!category) throw new ServiceError('not_found', 'Category not found');

      const { error } = await this.ctx.supabase.from('user_category_assignments').insert({
        organization_id: this.ctx.organizationId,
        user_id: targetUserId,
        category_id: categoryId,
        assigned_by: this.ctx.userId,
      });
      if (error) {
        if (error.code === '42501') {
          throw new ServiceError('forbidden', 'Manager role required to assign categories.');
        }
        // The member's account or the category was removed since the reads above.
        if (error.code === '23503') {
          throw new ServiceError('not_found', 'Member or category not found');
        }
        // 23505: unique (user_id, category_id). The row is already there.
        if (error.code !== '23505') throw new ServiceError('internal_error', error.message);
        duplicate = true;
      }
      changed = !error;
    } else {
      const { data: removed, error } = await this.ctx.supabase
        .from('user_category_assignments')
        .delete()
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', targetUserId)
        .eq('category_id', categoryId)
        .select('id');
      if (error) throw new ServiceError('internal_error', error.message);
      changed = ((removed ?? []) as Array<{ id: string }>).length > 0;
    }

    // The member's grants now, in this organization: the count for the audit
    // row and the list the caller shows.
    const { data: rows, error: readError } = await this.ctx.supabase
      .from('user_category_assignments')
      .select('category_id')
      .eq('user_id', targetUserId)
      .eq('organization_id', this.ctx.organizationId);
    const categoryIds = readError
      ? null
      : ((rows ?? []) as Array<{ category_id: string }>).map((r) => r.category_id);

    // Refused as a duplicate, yet the member does not hold the grant when it
    // is read back: it changed in between. Nothing was changed here; say so
    // instead of "already granted".
    if (duplicate && categoryIds && !categoryIds.includes(categoryId)) {
      throw new ServiceError(
        'conflict',
        'That category access changed meanwhile. Reload and try again.',
      );
    }

    if (changed) {
      // Awaited, with the caller's context: a Bearer caller has no cookie
      // context for audit() to fall back to.
      await audit(
        {
          event: 'user.category_access.updated',
          entityType: 'user_profile',
          entityId: targetUserId,
          extra: {
            category_count: categoryIds ? categoryIds.length : null,
            granted_ids: granted ? [categoryId] : [],
            revoked_ids: granted ? [] : [categoryId],
          },
        },
        this.ctx,
      );
    }
    return { changed, categoryIds };
  }
}
