import 'server-only';

import { isDeletedPerson } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';

/**
 * Platform-admin audit trail (migration 0175 — `platform_admin_audit`).
 *
 * Every god-mode action in the Super-Admin Console records a row here:
 * who did it (actor), what (action), against which org/user, and any
 * detail. The table has RLS ON with NO policies, so it's written/read
 * ONLY through the service-role admin client behind the platform-admin
 * gate — never reachable by the anon/authed clients.
 *
 * Best-effort but NOT silent: a failed audit insert is reported and never
 * throws, so it can't break the action it's logging, but `recordPlatformAudit`
 * RETURNS whether the row landed. The owner's account-disable brief requires
 * every disable, revocation and re-enable to be auditable, so a caller that
 * carries that guarantee (account-status.ts) must be able to tell that the row
 * is missing and report the operation as partial rather than as a clean
 * success. Callers that don't care simply ignore the boolean — the pre-existing
 * `await recordPlatformAudit(...)` sites behave exactly as before.
 * (Reads for the Audit screen live in `listPlatformAudit` below and DO surface
 * errors.)
 */

export type PlatformAuditAction =
  | 'viewed_org'
  | 'acted_as_start'
  | 'acted_as_end'
  | 'billing_changed'
  | 'password_reset_sent'
  | 'org_provisioned'
  | 'ticket_updated'
  | 'deletion_passphrase_set'
  | 'org_deleted'
  /** Temporary platform-wide account disable (migration 0308). */
  | 'user_disabled'
  | 'user_reenabled'
  /**
   * A platform-managed permission exception (orders:manage_catalog_visibility,
   * migration 0413). Written ONLY by platform_set_permission_exception itself,
   * in the same transaction as the change (never through recordPlatformAudit):
   * detail {permission, before, after, target_role}.
   */
  | 'permission_exception_changed'
  /**
   * The passkey switches (part 2, plan 2.6 H; server/actions/platform/passkeys.ts).
   * passkeys_switched: a platform-wide setting, detail {setting: 'passkeys_on' |
   * 'passkey_adds_on', from, to}. org_passkeys_switched: one organization's
   * switch, target organization, detail {from, to}. The database accepts these
   * two words only once the migration adding them to
   * platform_admin_audit_action_check is live; until then the insert is
   * refused, and the console refuses every ON before it switches anything
   * (an ON never stands unrecorded), while an OFF still proceeds and says its
   * record could not be written.
   */
  | 'passkeys_switched'
  | 'org_passkeys_switched'
  /**
   * The words of the console's next tools and presses (migration 0485). The
   * database accepts them from 0485 on; nothing writes them yet. Each tool's
   * own release writes its words and says what its detail holds.
   * The one-tap tools (security tools part 5, stage 5, design 3.2), S5-R2b:
   */
  | 'user_sessions_ended'
  | 'user_password_reset_forced'
  | 'api_key_paused'
  | 'api_key_released'
  | 'api_key_revoked_by_platform'
  | 'org_mfa_required'
  | 'org_mfa_requirement_restored'
  /** S5-R2c: */
  | 'org_form_closed'
  | 'org_form_reopened'
  | 'user_sign_in_method_removed'
  | 'org_webhooks_paused'
  | 'org_webhooks_released'
  | 'org_signed_out'
  | 'org_locked_down'
  | 'org_lockdown_released'
  | 'member_notified'
  /** T13 (after S5-R3b): one endpoint family's limit tightened, and restored. */
  | 'limiter_family_tightened'
  | 'limiter_family_restored'
  /** The held files' Release and Remove (migration 0483). */
  | 'held_file_released'
  | 'held_file_removed'
  /** Automatic response's presses (migration 0484): a setting changed, an undo. */
  | 'automatic_response_changed'
  | 'automatic_response_undone'
  /**
   * The console's "Make missing thumbnails" (docket B31; server/services/
   * platform/item-thumbnails-backfill.ts): one batch, recorded before it reads
   * a photo, target the organization asked for (null: every organization),
   * detail {dryRun, organizationId, limit, afterId, rowCount, rowIds}.
   */
  | 'item_thumbnails_made';

/**
 * Who acted. Normally a live account. For a record written on behalf of an
 * admin whose account is gone (the timed release of a pause they set), the
 * row carries no id and the deletion stamp 0393 requires, copied from the
 * record that already names them (never made up): `actorDeletedAt` is the
 * time on that record's `deleted_users.actor_user_id`.
 */
export type PlatformAuditActor =
  | { actorUserId: string; actorDeletedAt?: undefined }
  | { actorUserId: null; actorDeletedAt: string };

export type RecordPlatformAuditInput = PlatformAuditActor & {
  actorEmail: string;
  action: PlatformAuditAction;
  targetOrganizationId?: string | null;
  targetUserId?: string | null;
  detail?: Record<string, unknown>;
  /**
   * Told how the insert ended: the row landed, the database refused it (its
   * error carries a code: nothing was written), or no answer came back (a
   * timeout or a dropped connection: the row may or may not exist). For a
   * caller that must NOT act before its record exists and tells the two
   * failures apart (the console's key and rule tools).
   */
  onOutcome?: (outcome: PlatformAuditOutcome) => void;
};

/** How an audit insert ended. */
export type PlatformAuditOutcome = 'written' | 'refused' | 'no_answer';

/** @returns true when the audit row landed, false when it was reported instead. */
export async function recordPlatformAudit(input: RecordPlatformAuditInput): Promise<boolean> {
  let answered = false;
  let outcome: PlatformAuditOutcome = 'no_answer';
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('platform_admin_audit').insert({
      actor_user_id: input.actorUserId,
      actor_email: input.actorEmail,
      action: input.action,
      target_organization_id: input.targetOrganizationId ?? null,
      target_user_id: input.targetUserId ?? null,
      detail: input.detail ?? {},
      // Only for a gone actor: the stamp 0393's check requires with a null id
      // (its insert trigger keeps a service-role stamp for a null column).
      ...(input.actorUserId === null
        ? { deleted_users: { actor_user_id: input.actorDeletedAt } }
        : {}),
    });
    if (error) {
      const code = (error as { code?: unknown }).code;
      answered = typeof code === 'string' && code.length > 0;
      throw new Error(error.message);
    }
    outcome = 'written';
  } catch (e) {
    await reportError(e, {
      tag: 'platform-audit.record',
      extra: { action: input.action, targetOrg: input.targetOrganizationId ?? null },
    });
    outcome = answered ? 'refused' : 'no_answer';
  }
  // Outside the try: a callback that throws cannot make a written row read as failed.
  try {
    input.onOutcome?.(outcome);
  } catch {
    // The callback is the caller's; the row's own answer stands.
  }
  return outcome === 'written';
}

export interface PlatformAuditRow {
  id: string;
  actorEmail: string;
  /** The acting admin deleted their account (0393): actor_user_id is null and
   *  stamped; actorEmail still names them. */
  actorDeleted: boolean;
  action: PlatformAuditAction;
  targetOrganizationId: string | null;
  targetUserId: string | null;
  /**
   * The target's email, resolved at read time. Null when the row names no user
   * or the lookup could not answer — the screen falls back to the uuid, which
   * is still reviewable.
   *
   * Resolved rather than denormalised into the row: `platform_admin_audit` is
   * append-only, and copying an email into it would freeze a value that can
   * legitimately change afterwards.
   */
  targetUserEmail: string | null;
  /** The target deleted their account (0393): target_user_id null and stamped. */
  targetDeleted: boolean;
  detail: Record<string, unknown>;
  createdAt: string;
}

/**
 * The human-readable reason a row carries, or null.
 *
 * `detail` is free-form jsonb written by a dozen different callers, so the cell
 * that renders it needs one predicate rather than an inline
 * `detail.reason as string` that would print `undefined` or `[object Object]`
 * the first time a caller writes something else in that key.
 */
export function auditDetailReason(detail: Record<string, unknown>): string | null {
  const reason = detail.reason;
  if (typeof reason !== 'string') return null;
  const trimmed = reason.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Whether this row records a press that lost the race to a peer admin's
 * concurrent transition (see account-status.ts CONVERGENCE). `action` alone
 * (e.g. `user_disabled`) cannot tell that apart from a real disable — both
 * write the same action value — so a query or a screen that wants to
 * exclude superseded presses needs this predicate rather than reaching into
 * `detail.superseded` ad hoc, the same reasoning `auditDetailReason` above
 * already applies to `detail.reason`.
 */
export function auditDetailSuperseded(detail: Record<string, unknown>): boolean {
  return detail.superseded === true;
}

/**
 * Reads the audit feed for the Audit screen (Phase 4). Optionally filter by
 * target org. Service-role read; the caller must already have passed
 * `requirePlatformAdmin()`.
 *
 * The owner's account-disable brief requires a disable and a re-enable to be
 * REVIEWABLE by a god admin, not merely recorded. The end-to-end run found the
 * screen showing neither the target user nor the reason even though the row
 * carried both, so an operator could see that someone had disabled someone. The
 * target email is resolved here, in ONE batched lookup for the whole page, so
 * the page component stays a renderer.
 */
export async function listPlatformAudit(
  opts: { organizationId?: string; limit?: number } = {},
): Promise<PlatformAuditRow[]> {
  const admin = createAdminClient();
  let q = admin
    .from('platform_admin_audit')
    .select(
      'id, actor_user_id, actor_email, action, target_organization_id, target_user_id, detail, created_at, deleted_users',
    )
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  if (opts.organizationId) q = q.eq('target_organization_id', opts.organizationId);

  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const targetIds = [
    ...new Set(
      rows
        .map((r) => r.target_user_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  const emailById = await targetEmails(admin, targetIds);

  return rows.map((r) => {
    const targetUserId = (r.target_user_id as string | null) ?? null;
    return {
      id: r.id as string,
      actorEmail: r.actor_email as string,
      actorDeleted: isDeletedPerson(
        (r.actor_user_id as string | null) ?? null,
        r.deleted_users,
        'actor_user_id',
      ),
      action: r.action as PlatformAuditAction,
      targetOrganizationId: (r.target_organization_id as string | null) ?? null,
      targetUserId,
      targetUserEmail: targetUserId ? (emailById.get(targetUserId) ?? null) : null,
      targetDeleted: isDeletedPerson(targetUserId, r.deleted_users, 'target_user_id'),
      detail: (r.detail as Record<string, unknown> | null) ?? {},
      createdAt: r.created_at as string,
    };
  });
}

/**
 * One batched read for the whole page, never one lookup per row (batched
 * because a page's distinct targets are not capped below the URL limit).
 *
 * Degrades to an empty map rather than throwing: a name column that cannot be
 * filled must never blank out the audit trail itself. The page renders the uuid
 * in that case, which is what it did before this existed.
 */
async function targetEmails(
  admin: ReturnType<typeof createAdminClient>,
  ids: string[],
): Promise<Map<string, string>> {
  const byId = new Map<string, string>();
  if (ids.length === 0) return byId;

  let data: Array<{ id?: unknown; email?: unknown }>;
  try {
    data = await fetchAllRowsByIds<{ id?: unknown; email?: unknown }>(
      ids,
      (batch) => (from, to) =>
        admin.from('user_profiles').select('id, email').in('id', batch).order('id').range(from, to),
    );
  } catch (err) {
    await reportError(new Error(rawErrorText(err)), {
      tag: 'platform-audit.target-emails',
      extra: { count: ids.length },
    });
    return byId;
  }
  for (const row of data) {
    if (typeof row.id === 'string' && typeof row.email === 'string') byId.set(row.id, row.email);
  }
  return byId;
}
