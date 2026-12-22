import 'server-only';

import { randomBytes } from 'node:crypto';

import { env } from '@/lib/env';
import {
  renderInviteReminderEmail,
  renderTeamInviteEmail,
} from '@/lib/email/es/families/invites';
import { sendEmail } from '@/lib/email/resend';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { revokeAllSessionsForUser } from '@/server/services/platform/sessions';
import { assertInviteMailAllowed } from '@/server/services/lib/invite-mail-limits';
import { fetchAllRowsByIds } from '@/server/services/lib/fetch-by-ids';
import { LOOKUP_ROW_CEILING } from '@/server/services/lib/lookup-ceiling';
import { inviteIsClosed } from '@/lib/people/invite-closed';
import { orderBusyRefusal } from '@/server/services/lib/order-busy';
import { postgrestErrorText } from '@/server/services/lib/postgrest-error';

import {
  canSeeAuthenticatorSetUp,
  readAuthenticatorSetUpRows,
  type AuthenticatorSetUpState,
  type Role,
} from '@stockpilot/core';
import { z } from 'zod';

import { audit, insertAuditRowReported } from './audit';
import { dispatchEvent } from './integration-events';
import {
  assertPermission,
  assertRoleUnchanged,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { assertOwnerOrAdminHolding } from './lib/organization-setup-gate';

/** setMemberCharterAssignments for a caller below admin: the database lets
 *  only owners and admins write a member's charter rows. */
export const MEMBER_CHARTERS_OWNER_ADMIN_ONLY_COPY =
  "Only owners and admins can change a member's charters.";

/** An invite, a revoke or a resend by a member below admin who holds
 *  members:invite: the invite rules ask the admin role beside the permission. */
export const TEAM_INVITES_OWNER_ADMIN_ONLY_COPY = 'Only owners and admins can manage invitations.';

/** A role or delivery driver change by a member below admin who holds
 *  members:update_role: the member update rule asks the admin role. */
export const TEAM_ROLE_OWNER_ADMIN_ONLY_COPY =
  "Only owners and admins can change a member's role or delivery driver setting.";

/** A removal by a member below admin who holds members:remove. */
export const TEAM_REMOVE_OWNER_ADMIN_ONLY_COPY = 'Only an owner or admin can remove a member.';

/** A warehouse access change by a member below admin who holds members:invite. */
export const TEAM_WAREHOUSE_ACCESS_OWNER_ADMIN_ONLY_COPY =
  "Only owners and admins can change a member's warehouse access.";

/** setMemberCharterAssignments when its delete removed none of the rows it
 *  was asked to remove: they were already gone. Nothing is audited. */
export const MEMBER_CHARTERS_NOT_FOUND_COPY =
  'Those charters were already removed from this member. Reload the page and try again.';

/** "Wed, Jun 3" — the invite-email expiry date format (registry sample world). */
function formatInviteExpiry(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

const INVITE_CANNOT_BE_RESENT = 'This invite can no longer be resent. Send a new invite.';
const INVITE_COULD_NOT_BE_RENEWED = 'Could not renew this invite, so nothing was sent. Try again.';

/**
 * B94 review: a withdrawn invitation (revoked_at set by a removal, 0515, or
 * an account deletion, 0393) is terminal, whatever its expiry says. Resend
 * refuses it with this answer.
 */
const WITHDRAWN_INVITE_MESSAGE =
  'This invite was withdrawn when the person who sent it left the workspace. Send a new invite instead.';

/**
 * B94: what removing one member releases in this organization, per kind, as
 * public.member_open_work (migration 0515) counts it with the release's own
 * predicates, and how many invitations they sent there that are still
 * pending: not accepted, not withdrawn and not expired, as Pending invites
 * lists them (the removal withdraws them, as account deletion does, and the
 * expired ones too). The
 * Remove dialog names the first three, and the maintenance requests,
 * warehouses and invitations when there are any.
 */
export interface MemberOpenWork {
  cycleCounts: number;
  picks: number;
  deliveries: number;
  scheduleEvents: number;
  maintenanceRequests: number;
  escalationClaims: number;
  warehouses: number;
  pendingInvites: number;
}

/**
 * The dialog's read: the numbers, a refusal, a read that failed, or no read
 * function at all ("unavailable": migration 0515 not pushed yet, or rolled
 * back; its trigger and its read are created and dropped together, so then
 * removing releases nothing and the dialog must not say it does).
 */
export type MemberOpenWorkResult =
  | { kind: 'ok'; counts: MemberOpenWork }
  | { kind: 'forbidden' }
  | { kind: 'failed' }
  | { kind: 'unavailable' };

const openWorkCount = z.number().int().nonnegative();
const memberOpenWorkSchema = z.object({
  cycleCounts: openWorkCount,
  picks: openWorkCount,
  deliveries: openWorkCount,
  scheduleEvents: openWorkCount,
  maintenanceRequests: openWorkCount,
  escalationClaims: openWorkCount,
  warehouses: openWorkCount,
  pendingInvites: openWorkCount,
});

export class TeamService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new TeamService(await withContext());
  }

  async listMembers() {
    const { data, error } = await this.ctx.supabase
      .from('organization_members')
      .select(
        `
        id, role, invited_at, accepted_at, created_at, user_id, is_delivery_driver, all_warehouses,
        user:user_id (id, email, full_name, avatar_url, disabled_at)
      `,
      )
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new ServiceError('internal_error', error.message);

    const members = (data ?? []).map((m: Record<string, unknown>) => {
      const userField = m.user;
      const userObj = Array.isArray(userField) ? userField[0] : userField;
      return {
        id: m.id as string,
        role: m.role as Role,
        invited_at: (m.invited_at as string | null) ?? null,
        accepted_at: (m.accepted_at as string | null) ?? null,
        created_at: m.created_at as string,
        user_id: m.user_id as string,
        is_delivery_driver: Boolean(m.is_delivery_driver),
        // May access every warehouse in the org (0280). When true, the
        // per-warehouse assignment rows below are a materialization detail —
        // the Team UI shows "All warehouses" instead of the primary one.
        all_warehouses: Boolean(m.all_warehouses),
        user:
          userObj && typeof userObj === 'object'
            ? {
                id: (userObj as { id: string }).id,
                email: (userObj as { email: string }).email,
                full_name: ((userObj as { full_name?: string | null }).full_name ?? null) as string | null,
                avatar_url: ((userObj as { avatar_url?: string | null }).avatar_url ?? null) as string | null,
                // Status-only (mig 0308 + 0311): WHEN the account was
                // disabled, never why or by whom — disabled_reason/
                // disabled_by are dropped from the authenticated column
                // grant by 0311, but disabled_at stays readable so org-mates
                // (via user_profiles_select_orgmates RLS) can see this.
                disabled_at: ((userObj as { disabled_at?: string | null }).disabled_at ?? null) as
                  | string
                  | null,
              }
            : null,
        // Populated below from user_warehouse_assignments. A member's charters
        // are warehouse-scoped, so each member surfaces a single primary
        // warehouse + the charter_ids they oversee there (empty = all charters,
        // i.e. a lone null-charter row). null warehouse = no assignment.
        warehouse_id: null as string | null,
        charter_ids: [] as string[],
      };
    });

    // Second query: per-member warehouse assignments for THIS org. Keyed by
    // (org, user, warehouse, charter); a member may have rows for multiple
    // warehouses. We surface the primary warehouse (is_primary) — or the first
    // by assignment order if none is flagged — and the charter_ids at it.
    //
    // Batched and paged: an org's members have no cap (one `.in()` past ~215
    // ids fails), and the unpaged read was cut at 1000 assignment rows with
    // no error, so a large team showed members with no warehouse. Grants feed
    // access, so a failed batch throws.
    const userIds = members.map((m) => m.user_id);
    if (userIds.length > 0) {
      const ctx = this.ctx;
      const assignRows = await fetchAllRowsByIds<{
        user_id: string;
        warehouse_id: string;
        charter_id: string | null;
        is_primary: boolean | null;
      }>(
        userIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('user_warehouse_assignments')
            .select('user_id, warehouse_id, charter_id, is_primary')
            .eq('organization_id', ctx.organizationId)
            .in('user_id', batch)
            // assigned_at first: "first by assignment order" is the fallback
            // pick below. id keeps the paging stable.
            .order('assigned_at', { ascending: true })
            .order('id')
            .range(from, to),
      );

      // Group rows by user, then pick the primary warehouse (or first seen).
      const byUser = new Map<
        string,
        Array<{ warehouse_id: string; charter_id: string | null; is_primary: boolean }>
      >();
      for (const row of assignRows) {
        const list = byUser.get(row.user_id) ?? [];
        list.push({
          warehouse_id: row.warehouse_id,
          charter_id: row.charter_id,
          is_primary: row.is_primary ?? false,
        });
        byUser.set(row.user_id, list);
      }

      for (const m of members) {
        const rows = byUser.get(m.user_id);
        if (!rows || rows.length === 0) continue;
        const primaryWarehouse =
          rows.find((r) => r.is_primary)?.warehouse_id ?? rows[0]?.warehouse_id;
        if (!primaryWarehouse) continue;
        m.warehouse_id = primaryWarehouse;
        // charter_ids at the primary warehouse (drop the null-charter
        // sentinel → empty list = "all charters").
        m.charter_ids = rows
          .filter((r) => r.warehouse_id === primaryWarehouse && r.charter_id)
          .map((r) => r.charter_id as string);
      }
    }

    return members;
  }

  async listPendingInvites() {
    // C10: gate explicitly on `members:invite` (admin+). RLS already
    // blocks non-admins from selecting `organization_invites`, so the
    // observable behavior is identical — the assert just makes intent
    // explicit and gives non-admins a clean forbidden instead of an
    // empty list.
    assertPermission(this.ctx, 'members:invite');
    const { data, error } = await this.ctx.supabase
      .from('organization_invites')
      .select('id, email, role, token, expires_at, created_at')
      .eq('organization_id', this.ctx.organizationId)
      .is('accepted_at', null)
      // A withdrawn invitation (revoked_at: a removal, 0515, or an account
      // deletion, 0393) is never pending, whatever its expiry says.
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false });
    if (error) throw new ServiceError('internal_error', error.message);
    return data ?? [];
  }

  /**
   * The Authenticator set-up list of the Team page: the members with no
   * verified authenticator, and whether the organization's setting asks their
   * role for one (migration 0628, members_without_authenticator). Offered only
   * to an owner or admin who holds members:invite (core
   * canSeeAuthenticatorSetUp, from the role and effective permissions the
   * request context already holds): the permission is asserted first, as the
   * pending invitations do, and for anyone else the answer is undefined, the
   * database function is not called and nothing is reported. Decided here so
   * the page keeps its single Promise.all wave. Read through the member's own
   * client with the context's organization and nothing else. An error or an
   * answer that is not a list is a failed read, reported by its code only: the
   * page shows "could not load" for this section and keeps the rest.
   */
  async listMembersWithoutAuthenticator(): Promise<AuthenticatorSetUpState | undefined> {
    assertPermission(this.ctx, 'members:invite');
    if (!canSeeAuthenticatorSetUp(this.ctx.role, this.ctx.permissions)) return undefined;
    const { data, error } = await this.ctx.supabase.rpc('members_without_authenticator', {
      p_organization_id: this.ctx.organizationId,
    });
    if (error) {
      const code = (error as { code?: string | null }).code ?? '';
      void reportError(new Error(`members_without_authenticator failed (${code || 'no code'})`), {
        tag: 'team.authenticator-set-up',
        organizationId: this.ctx.organizationId,
        extra: { code: code || null },
      });
      return { kind: 'failed' };
    }
    const rows = readAuthenticatorSetUpRows(data);
    if (rows === null) {
      void reportError(new Error('members_without_authenticator answered an unreadable list'), {
        tag: 'team.authenticator-set-up',
        organizationId: this.ctx.organizationId,
      });
      return { kind: 'failed' };
    }
    return { kind: 'ok', rows };
  }

  async invite(params: {
    email: string;
    role: Exclude<Role, 'owner'>;
    organizationName: string;
    inviterName: string;
    /** Optional; enriches the invite email's body + footer copy. */
    inviterEmail?: string | null;
    charterId?: string | null;
    /**
     * Multi-charter invite: the charters this user will oversee for the
     * assigned warehouse. Takes precedence over the single `charterId`
     * when non-empty. On accept, one assignment row is created per charter.
     */
    charterIds?: string[];
    warehouseId?: string | null;
    /**
     * All-warehouse access: on accept, the member gets
     * organization_members.all_warehouses=true plus one assignment row per
     * current warehouse (future warehouses are covered by the 0280 trigger).
     * Takes precedence over warehouseId/charter scoping — both are nulled
     * when set, since charter scoping is warehouse-scoped.
     */
    allWarehouses?: boolean;
    message?: string;
  }) {
    assertOwnerOrAdminHolding(this.ctx, 'members:invite', TEAM_INVITES_OWNER_ADMIN_ONLY_COPY);

    const normalizedEmail = params.email.toLowerCase().trim();
    const allWarehouses = params.allWarehouses === true;
    const warehouseId = allWarehouses ? null : (params.warehouseId ?? null);

    // Normalize the charter list: prefer the explicit multi list, else
    // fall back to the single charterId (back-compat), else empty (= all
    // charters). filter(Boolean) drops nulls/empties. All-warehouse invites
    // ignore charter scoping entirely (charters are warehouse-scoped).
    const charterIds = allWarehouses
      ? []
      : ((
          params.charterIds ?? (params.charterId ? [params.charterId] : [])
        ).filter(Boolean) as string[]);

    // For warehouse-scoped roles (staff/viewer), either a specific warehouse
    // or all-warehouse access is required.
    if (
      (params.role === 'staff' || params.role === 'viewer') &&
      !warehouseId &&
      !allWarehouses
    ) {
      throw new ServiceError(
        'validation_error',
        'Assign a warehouse (or all warehouses) for Warehouse User and Viewer roles.',
      );
    }

    // Already a member?
    const { data: existingMember } = await this.ctx.supabase
      .from('user_profiles')
      .select('id')
      .eq('email', normalizedEmail)
      .maybeSingle();
    if (existingMember) {
      const { data: existingMembership } = await this.ctx.supabase
        .from('organization_members')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', existingMember.id as string)
        .maybeSingle();
      if (existingMembership) {
        throw new ServiceError('conflict', 'That email is already a member.');
      }
    }

    // Already invited, not withdrawn and not yet expired?
    const { data: existingInvite } = await this.ctx.supabase
      .from('organization_invites')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('email', normalizedEmail)
      .is('accepted_at', null)
      .is('revoked_at', null)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    if (existingInvite) {
      throw new ServiceError('conflict', 'An active invite already exists for that email.');
    }

    await assertInviteMailAllowed(this.ctx);

    // 16 bytes = 22 base64url chars (~128 bits of entropy). Matches the
    // 256-bit standard used elsewhere (order-requests public_request_token)
    // and removes the brute-forceable narrowness of an 8-byte token. Still
    // short enough that /i/<token> fits on a single line in Teams/Slack/iMessage.
    const token = randomBytes(16).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const { data: invite, error } = await this.ctx.supabase
      .from('organization_invites')
      .insert({
        organization_id: this.ctx.organizationId,
        email: normalizedEmail,
        role: params.role,
        token,
        expires_at: expiresAt,
        invited_by: this.ctx.userId,
        warehouse_id: warehouseId,
        // All-warehouse access (0280): accept sets the member flag + one
        // assignment row per current warehouse. warehouse_id/charters stay
        // null on such invites.
        all_warehouses: allWarehouses,
        // Multi-charter list (preferred) + single charter_id (back-compat
        // for older accept paths / readers). charter_ids takes precedence
        // on accept when set.
        charter_ids: charterIds.length > 0 ? charterIds : null,
        charter_id: charterIds[0] ?? null,
        message: params.message ?? null,
      })
      .select('id, token')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);

    const { organizationName, inviterName } = params;

    // Short alias /i/<token> redirects to /invite/<token>; keeps the URL
    // on one line in chat clients so the entire link stays clickable.
    const acceptUrl = `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/i/${token}`;
    // sendEmail returns its failures ({ ok: false, error } on a non-2xx
    // Resend response or a network failure, lib/email/resend.ts). Discarding
    // that made "Invite sent" a lie: the row existed, the admin was told it
    // was delivered, and the person was never contacted. The invite is real,
    // so the row stays and the message hands the admin the link. Anything
    // thrown while the message is built or sent counts as an unsent email
    // too, so the invitation below is recorded on every path.
    let sent: Awaited<ReturnType<typeof sendEmail>>;
    let thrown: unknown;
    try {
      const message = renderTeamInviteEmail({
        email: normalizedEmail,
        org: organizationName,
        inviterName,
        inviterEmail: params.inviterEmail ?? null,
        role: params.role,
        acceptUrl,
        expiresOn: formatInviteExpiry(expiresAt),
        window: '7 days',
        appUrl: env.NEXT_PUBLIC_APP_URL,
      });
      sent = await sendEmail({
        to: normalizedEmail,
        subject: message.subject,
        html: message.html,
        text: message.text,
        from: message.from,
      });
    } catch (e) {
      // The thrown error goes to the report below as it is; the result keeps
      // a fixed sentence.
      thrown = e;
      sent = { ok: false, error: 'The invitation email could not be built or sent.' };
    }
    // The invite row exists whether or not the email went out (its link can
    // be copied from Pending invites), so it is recorded either way.
    // email_sent says which, so the row never claims a message that was not
    // sent. Same entity and address as the resend row below; the access the
    // invite offers is recorded as the acceptance row records it.
    await audit(
      {
        event: 'user.invited',
        entityType: 'org_invite',
        entityId: invite.id as string,
        after: {
          email: normalizedEmail,
          role: params.role,
          all_warehouses: allWarehouses,
          warehouse_id: warehouseId,
          // null when the invite names no charter (all charters), as the
          // invite row stores it.
          charter_ids: charterIds.length > 0 ? charterIds : null,
          email_sent: sent.ok,
        },
      },
      this.ctx,
    );
    if (!sent.ok) {
      void reportError(thrown ?? new Error(String(sent.error)), {
        tag: 'team.invite.email',
        organizationId: this.ctx.organizationId,
      });
      // NOT `internal_error`: that code's public message is genericised on
      // purpose (S13 anti-recon), which would hide the one thing the admin
      // needs — how to finish the job. `conflict` is the honest shape for a
      // partially-completed write the caller must reconcile.
      throw new ServiceError(
        'conflict',
        'The invite was created but the email could not be sent. Copy the invite link from Pending invites, or use Resend.',
        { acceptUrl },
      );
    }

    return { id: invite.id as string, token: invite.token as string, acceptUrl };
  }

  async revokeInvite(inviteId: string) {
    assertOwnerOrAdminHolding(this.ctx, 'members:invite', TEAM_INVITES_OWNER_ADMIN_ONLY_COPY);
    // The deleted row is asked back (S41): a filtered delete that matches no
    // row is not an error, so only the returned row proves an invite of this
    // organization was revoked. Its address and role go into the audit row,
    // since the invite itself is gone once this returns.
    const { data: row, error } = await this.ctx.supabase
      .from('organization_invites')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', inviteId)
      .select('id, email, role')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Invite not found');
    await audit(
      {
        event: 'user.invite.revoked',
        entityType: 'org_invite',
        entityId: row.id as string,
        before: {
          email: (row.email as string | null) ?? null,
          role: (row.role as string | null) ?? null,
        },
      },
      this.ctx,
    );
  }

  /**
   * Re-sends the invite email for an existing pending invite. Same
   * token, same accept URL — the recipient still uses the link they
   * would've gotten the first time. Useful when the original email
   * was lost in spam, deleted, or never delivered. Bumps expires_at
   * to a fresh 7 days from now so a stale invite doesn't expire mid-
   * onboarding.
   */
  async resendInvite(inviteId: string): Promise<{ acceptUrl: string }> {
    assertOwnerOrAdminHolding(this.ctx, 'members:invite', TEAM_INVITES_OWNER_ADMIN_ONLY_COPY);

    const { data: invite, error: fetchErr } = await this.ctx.supabase
      .from('organization_invites')
      .select(
        `id, email, role, token, accepted_at, revoked_at, organizations:organization_id (name)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', inviteId)
      .maybeSingle();
    if (fetchErr) throw new ServiceError('internal_error', fetchErr.message);
    if (!invite) throw new ServiceError('not_found', 'Invite not found');
    if (invite.accepted_at) {
      throw new ServiceError(
        'conflict',
        'This invite has already been accepted — no need to resend.',
      );
    }
    // A withdrawn invitation is terminal (0098): removing the member who sent
    // it (0515) or deleting their account (0393) set revoked_at and moved
    // expires_at into the past. Renewing the expiry here would bring it back
    // with the role and warehouse the removed person chose, so a Team page
    // loaded before the removal must not be able to.
    if (invite.revoked_at) {
      throw new ServiceError('conflict', WITHDRAWN_INVITE_MESSAGE);
    }

    await assertInviteMailAllowed(this.ctx);

    // Refresh the expiry so a recipient who acts on a re-sent email
    // doesn't immediately hit "invite expired". The reminder email states
    // this NEW expiry (registry: invite-reminder). The renewed row is asked
    // back (pattern #2): the database renews only an open invite of this
    // organization, for an admin who holds members:invite (S11-A,
    // organization_invites_update; the same permission asked above), and a
    // filtered update that matches no row is not an error. With no row back,
    // nothing is sent and nothing is audited.
    const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data: renewed, error: updErr } = await this.ctx.supabase
      .from('organization_invites')
      .update({
        expires_at: newExpiresAt,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', inviteId)
      // Only a row still open: the write itself decides, so an invite
      // accepted or revoked between the read above and this write is not
      // renewed (no row back).
      .is('accepted_at', null)
      .is('revoked_at', null)
      .select('id, expires_at')
      .maybeSingle();
    // No database text reaches the admin on any error of this write. A
    // refusal by the database's rules (42501: the row is not this admin's to
    // renew, or the change is more than the expiry; 22023: the expiry is out
    // of range) answers the same fixed sentence as no row back; a 42501 is
    // also reported as a warning, so a privilege denial is recorded. Any
    // other error is reported and answers that nothing was sent.
    if (updErr && (updErr.code === '42501' || updErr.code === '22023')) {
      if (updErr.code === '42501') {
        void reportError(new Error(`invite renew refused: ${postgrestErrorText(updErr)}`), {
          tag: 'team.invite.resend_renew',
          level: 'warning',
          organizationId: this.ctx.organizationId,
          extra: { inviteId },
        });
      }
      throw new ServiceError('conflict', INVITE_CANNOT_BE_RESENT);
    }
    if (updErr) {
      void reportError(new Error(`invite renew failed: ${postgrestErrorText(updErr)}`), {
        tag: 'team.invite.resend_renew',
        organizationId: this.ctx.organizationId,
        extra: { inviteId },
      });
      throw new ServiceError('conflict', INVITE_COULD_NOT_BE_RENEWED);
    }
    if (!renewed) {
      throw new ServiceError('conflict', INVITE_CANNOT_BE_RESENT);
    }
    const renewedExpiresAt = (renewed.expires_at as string | null) ?? newExpiresAt;

    // Inviter name: prefer current user's full_name, fallback to email.
    const { data: profile } = await this.ctx.supabase
      .from('user_profiles')
      .select('full_name, email')
      .eq('id', this.ctx.userId)
      .maybeSingle();
    const inviterName =
      (profile?.full_name as string | null) ??
      (profile?.email as string | null) ??
      'Your teammate';

    // organizations is returned as either an object or an array depending
    // on whether the embed is one-or-many — flatten.
    const orgField = invite.organizations as
      | { name: string }
      | { name: string }[]
      | null;
    const organizationName =
      (Array.isArray(orgField) ? orgField[0]?.name : orgField?.name) ??
      'StockPilot';

    const acceptUrl = `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/i/${invite.token as string}`;
    const message = renderInviteReminderEmail({
      email: invite.email as string,
      org: organizationName,
      inviterName,
      inviterEmail: (profile?.email as string | null) ?? null,
      role: (invite.role as Role | null) ?? 'staff',
      acceptUrl,
      expiresOn: formatInviteExpiry(renewedExpiresAt),
      appUrl: env.NEXT_PUBLIC_APP_URL,
    });
    const sent = await sendEmail({
      to: invite.email as string,
      subject: message.subject,
      html: message.html,
      text: message.text,
      from: message.from,
    });
    // Checked BEFORE the audit row: 'user.invited resent:true' is a claim that
    // a message went out, and an audit trail that records sends which never
    // happened is worse than no trail.
    if (!sent.ok) {
      void reportError(new Error(String(sent.error)), {
        tag: 'team.invite.resend',
        organizationId: this.ctx.organizationId,
      });
      throw new ServiceError(
        'conflict',
        'The invite could not be re-sent. Copy the invite link from Pending invites and share it directly.',
        { acceptUrl },
      );
    }
    await audit(
      {
        event: 'user.invited',
        entityType: 'org_invite',
        entityId: invite.id as string,
        after: { resent: true, email: invite.email },
      },
      this.ctx,
    );
    return { acceptUrl };
  }

  async updateMemberRole(memberId: string, role: Role) {
    assertOwnerOrAdminHolding(this.ctx, 'members:update_role', TEAM_ROLE_OWNER_ADMIN_ONLY_COPY);
    await assertRoleUnchanged(this.ctx);
    if (role === 'owner') {
      throw new ServiceError('forbidden', 'Use transferOwnership to assign owner');
    }

    // Self-mod block: a user cannot change their own role even if they
    // hold members:update_role. Prevents the only-admin from accidentally
    // demoting themselves and locking the org.
    const { data: target } = await this.ctx.supabase
      .from('organization_members')
      .select('user_id, role')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .maybeSingle();
    if (!target) throw new ServiceError('not_found', 'Member not found');
    if ((target.role as string) === 'owner') {
      throw new ServiceError(
        'forbidden',
        'The owner role can only be reassigned via a separate ownership-transfer flow.',
      );
    }
    if ((target.user_id as string) === this.ctx.userId) {
      throw new ServiceError(
        'forbidden',
        'You cannot change your own role. Ask another admin.',
      );
    }
    // A save of the role the member already has changes nothing: no update,
    // no audit row, no security event. Every check above has run.
    if ((target.role as string) === role) return;

    const { data: row, error } = await this.ctx.supabase
      .from('organization_members')
      .update({ role })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail closed: a 0-row update means the member vanished between the read
    // above and the write — don't audit/dispatch a role change that didn't land.
    if (!row) throw new ServiceError('conflict', 'Member not found or already changed.');

    await audit(
      {
        event: 'user.role.changed',
        entityType: 'organization_member',
        entityId: memberId,
        before: { role: target.role },
        after: { role },
      },
      this.ctx,
    );
    // Security feed: privilege changes (especially escalations to admin) are
    // forensic-relevant. Best-effort, off the response path.
    void dispatchEvent(this.ctx.organizationId, 'security.member_role_changed', {
      from: target.role as string,
      to: role,
    });
  }

  /**
   * Mark/unmark a member as a delivery driver. Only marked drivers appear in
   * the Assign-delivery picker (with an all-staff fallback while an org has
   * none marked). Same permission as role management — it changes who can be
   * handed deliveries. Unlike updateMemberRole there is no self-mod block:
   * marking yourself a driver is harmless and common for small teams.
   */
  async setDeliveryDriver(memberId: string, isDriver: boolean) {
    assertOwnerOrAdminHolding(this.ctx, 'members:update_role', TEAM_ROLE_OWNER_ADMIN_ONLY_COPY);
    const { data: row, error } = await this.ctx.supabase
      .from('organization_members')
      .update({ is_delivery_driver: isDriver })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .select('id, user_id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail closed on 0-row updates (member vanished / RLS filtered).
    if (!row) throw new ServiceError('not_found', 'Member not found');

    await audit(
      {
        event: isDriver ? 'user.driver.marked' : 'user.driver.unmarked',
        entityType: 'organization_member',
        entityId: memberId,
        before: { is_delivery_driver: !isDriver },
        after: { is_delivery_driver: isDriver },
      },
      this.ctx,
    );
  }

  async removeMember(memberId: string) {
    assertOwnerOrAdminHolding(this.ctx, 'members:remove', TEAM_REMOVE_OWNER_ADMIN_ONLY_COPY);
    await assertRoleUnchanged(this.ctx);
    const { data: target } = await this.ctx.supabase
      .from('organization_members')
      .select('role, user_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .maybeSingle();
    if (!target) throw new ServiceError('not_found', 'Member not found');
    if ((target.role as string) === 'owner') {
      throw new ServiceError('forbidden', 'Cannot remove the owner');
    }
    if ((target.user_id as string) === this.ctx.userId) {
      throw new ServiceError(
        'forbidden',
        'You cannot remove your own membership. Ask another admin.',
      );
    }
    const removedUserId = target.user_id as string;
    // B94: the delete also releases the person's open work in this
    // organization (migration 0515's trigger, in the same statement), so it
    // can wait on a count or order row another request holds: lock_timeout
    // 5 s gives 55P03, nothing is kept, and the same press is safe to repeat.
    // It returns the row it removed, because 0 rows is not a success
    // (pattern #2): the row policy refused it (members:remove granted below
    // admin; 0140's delete policy needs admin), or another admin removed the
    // person first. Both answers come before any side effect below.
    const { data: deleted, error } = await this.ctx.supabase
      .from('organization_members')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', memberId)
      .select('id');
    if (error) throw orderBusyRefusal(error) ?? new ServiceError('internal_error', error.message);
    if ((deleted ?? []).length === 0) {
      const { data: still, error: stillError } = await this.ctx.supabase
        .from('organization_members')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', memberId)
        .maybeSingle();
      // A re-read that failed answers neither question: never tell an admin
      // only an owner or admin can remove a member because a read failed.
      // Nothing was written, so busy is safe to repeat (orderBusyRefusal).
      if (stillError) {
        const detail = `[team.removeMember] the delete removed no row and the re-read failed for ${memberId}: ${postgrestErrorText(stillError)}`;
        console.error(detail);
        throw orderBusyRefusal(stillError) ?? new ServiceError('internal_error', detail);
      }
      if (!still) {
        throw new ServiceError('not_found', 'This member was already removed.');
      }
      // The Remove dialog says the same when its read is refused
      // (REMOVE_MEMBER_COPY.forbidden).
      throw new ServiceError('forbidden', TEAM_REMOVE_OWNER_ADMIN_ONLY_COPY);
    }

    // Belt-and-braces cleanup of per-warehouse access grants for the
    // removed user inside THIS organization. Most other org-scoped
    // rows are already locked down by RLS once the membership row is
    // gone, but `user_warehouse_assignments` is keyed only by
    // (user_id, warehouse_id) and we don't want a stale assignment
    // resurfacing if the same user is re-invited later. Best-effort:
    // a failure here doesn't undo the membership removal, but we
    // surface it through the audit trail.
    let assignmentsCleared = 0;
    let sessionRevoked = false;
    let sessionsRevokedCount = 0;
    let sessionRevokeSkipped: string | null = null;
    try {
      const admin = createAdminClient();

      // Warehouses in this org
      const { data: orgWarehouses } = await admin
        .from('warehouses')
        .select('id')
        .eq('organization_id', this.ctx.organizationId);
      const warehouseIds = (orgWarehouses ?? []).map(
        (w) => w.id as string,
      );
      if (warehouseIds.length > 0) {
        const { data: cleared, error: clearErr } = await admin
          .from('user_warehouse_assignments')
          .delete()
          .eq('user_id', removedUserId)
          // in-list-bound: the org's warehouses (a handful of sites)
          .in('warehouse_id', warehouseIds)
          .select('warehouse_id');
        if (!clearErr) {
          assignmentsCleared = (cleared ?? []).length;
        }
      }

      // Drop the removed user's stale default-org preference. Leaving it set
      // to an org they are no longer in is what let requireOrgContext build a
      // context for THIS org out of a membership somewhere else (fixed in
      // lib/auth/session.ts). Belt to that braces: the session resolver no
      // longer trusts the column, and the column no longer lies. Best-effort
      // and scoped — only this org, only this user.
      const { error: defaultOrgErr } = await admin
        .from('user_profiles')
        .update({ default_organization_id: null })
        .eq('id', removedUserId)
        .eq('default_organization_id', this.ctx.organizationId);
      if (defaultOrgErr) {
        console.warn(
          `[team.removeMember] could not clear default_organization_id for ${removedUserId}: ${defaultOrgErr.message}`,
        );
      }

      // Kill the removed user's auth sessions — but ONLY when this org was
      // their last one.
      //
      // This used to call `admin.auth.admin.signOut(removedUserId, 'global')`,
      // which could never have worked: auth-js's signOut takes a JWT, not a
      // user id, so the call errored and the audit row recorded
      // session_revoked=false every time. The real revoke (0308's
      // admin_revoke_user_sessions) replaced it — and in doing so made a
      // dormant piece of collateral live for the first time.
      //
      // PER-ORG SESSION SCOPING IS NOT POSSIBLE, and this is not a limitation
      // we can engineer around here. A GoTrue session belongs to a USER: the
      // auth.sessions row carries a user_id and nothing else, the access token
      // it mints names no organization, and 0308's function is necessarily
      // `delete from auth.sessions where user_id = $1`. There is no narrower
      // revocation to call. Revoking unconditionally therefore signs a
      // multi-org user out of every OTHER tenant, on every device, mid-task,
      // at the press of an admin who has no authority in those tenants.
      //
      // Nothing is lost by skipping it, because the session was never what
      // kept this org's data reachable:
      //
      //   * org context is re-derived from organization_members on EVERY
      //     request (lib/auth/session.ts loadSessionAndContext), so the
      //     deleted row above removes this org from the user's switcher and
      //     from requireOrgContext on their very next request;
      //   * every org-scoped table's RLS resolves membership per statement,
      //     so their existing access token can no longer read or write a
      //     single row of this org's data either.
      //
      // So the revoke's only remaining job is the one case where it costs
      // nobody anything: the user has no other org left, and forcing a fresh
      // sign-in is strictly tidier than letting a contextless session idle to
      // expiry. `.neq(this org)` is deliberate — the membership row we just
      // deleted must never be able to count as "belongs elsewhere" and
      // suppress that. A probe that ERRORS revokes, because an unreadable
      // answer must not silently buy the user a session this code cannot
      // justify.
      const { data: otherOrgs, error: otherOrgsError } = await admin
        .from('organization_members')
        .select('organization_id')
        .eq('user_id', removedUserId)
        .neq('organization_id', this.ctx.organizationId)
        .not('accepted_at', 'is', null)
        .is('impersonation_expires_at', null) // real memberships, not "act as"
        .limit(1);

      if (!otherOrgsError && (otherOrgs ?? []).length > 0) {
        sessionRevokeSkipped = 'user_belongs_to_other_orgs';
      } else {
        const revoked = await revokeAllSessionsForUser(removedUserId);
        sessionRevoked = revoked.ok;
        sessionsRevokedCount = revoked.sessionIds.length;
      }
    } catch {
      // No admin client (missing SUPABASE_SERVICE_ROLE_KEY) or
      // network failure. Membership row deletion already happened,
      // so the user is logically out; they just keep their existing
      // session cookie until it expires naturally.
    }

    await audit(
      {
        event: 'user.deactivated',
        entityType: 'organization_member',
        entityId: memberId,
        before: { user_id: removedUserId, role: target.role },
        extra: {
          assignments_cleared: assignmentsCleared,
          session_revoked: sessionRevoked,
          sessions_revoked_count: sessionsRevokedCount,
          // WHY there was no revocation, when there was none. Without this,
          // a deliberate multi-org skip and a failed revoke are the same
          // `session_revoked: false` in the trail.
          session_revoke_skipped: sessionRevokeSkipped,
        },
      },
      this.ctx,
    );

    if (sessionRevoked) {
      // Emit a dedicated session-invalidation audit row so the audit
      // log clearly shows the kicked user's sessions were revoked
      // (separate from the membership removal entry above).
      await audit(
        {
          event: 'user.session.invalidated',
          entityType: 'user',
          entityId: removedUserId,
          extra: { reason: 'member_removed' },
        },
        this.ctx,
      );
    }
  }

  /**
   * B94: what Remove would release, read when the dialog opens. The database
   * decides who may ask (an admin holding members:remove in the row's
   * organization, as the removal itself needs), so a refusal is its own
   * answer. A missing function (PGRST202 from PostgREST's schema cache, 42883
   * from Postgres) is "unavailable": migration 0515 is not there (the web
   * live before the push, or a rollback, which drops the read and the release
   * trigger together), so removing releases nothing and the dialog says
   * nothing about releasing. Any other failure (a network error, an answer of
   * the wrong shape) fails closed (pattern #1): logged, "failed", never a
   * throw and never a zero.
   */
  async openWork(memberId: string): Promise<MemberOpenWorkResult> {
    const { data, error } = await this.ctx.supabase.rpc('member_open_work', {
      p_member_id: memberId,
    });
    if (error) {
      if (error.code === '42501' && error.message === 'forbidden') return { kind: 'forbidden' };
      if (error.code === 'PGRST202' || error.code === '42883') {
        console.warn('[team.openWork] member_open_work is missing (migration 0515 not applied)');
        return { kind: 'unavailable' };
      }
      console.error(
        `[team.openWork] member_open_work failed for ${memberId}: ${postgrestErrorText(error)}`,
      );
      return { kind: 'failed' };
    }
    const parsed = memberOpenWorkSchema.safeParse(data);
    if (!parsed.success) {
      console.error(
        `[team.openWork] member_open_work answered an unexpected shape for ${memberId}`,
      );
      return { kind: 'failed' };
    }
    return { kind: 'ok', counts: parsed.data };
  }

  /**
   * Replaces the set of charters an existing member oversees for a single
   * warehouse. Reconciles `user_warehouse_assignments`:
   *   - target set = deduped `charterIds`, or `[null]` (all-charters) when empty;
   *   - DELETE assignment rows whose charter_id is NOT in the target set;
   *   - INSERT rows for target charters that are missing;
   *   - leave exactly one remaining row flagged `is_primary`.
   *
   * Gated on `members:invite` — the same permission `invite()` requires to
   * create these rows — and on the owner or admin role. `members:invite` can
   * be granted below admin, while the `uwa_admin_write` RLS policy on
   * `user_warehouse_assignments` lets only owners and admins write (and a
   * member below admin read only their own rows), so for such a grantee the
   * delete below removed nothing and the save was still audited. The role is
   * now checked first, in the database's own terms; who may write is
   * unchanged. The user-scoped (ctx) client still writes with RLS enforced as
   * defense-in-depth.
   *
   * The delete asks for its rows back. A delete that removed none of the rows
   * it was asked to remove answers not_found and writes no audit row; the
   * audit row records the charters the rows that were actually removed had.
   */
  async setMemberCharterAssignments(params: {
    userId: string;
    warehouseId: string;
    charterIds: string[]; // empty = "all charters" (a single null-charter row)
  }): Promise<void> {
    assertPermission(this.ctx, 'members:invite');
    if (this.ctx.role !== 'owner' && this.ctx.role !== 'admin') {
      throw new ServiceError('forbidden', MEMBER_CHARTERS_OWNER_ADMIN_ONLY_COPY);
    }

    if (!params.warehouseId) {
      throw new ServiceError('validation_error', 'A warehouse is required.');
    }

    // Defense in depth: confirm the target is a member of THIS org (RLS
    // would also block cross-org assignment writes, but this gives a
    // friendlier error).
    const { data: member } = await this.ctx.supabase
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .maybeSingle();
    if (!member) {
      throw new ServiceError('not_found', 'User is not a member of this organization.');
    }

    // Defense in depth: confirm the warehouse belongs to THIS org.
    const { data: warehouse } = await this.ctx.supabase
      .from('warehouses')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', params.warehouseId)
      .maybeSingle();
    if (!warehouse) {
      throw new ServiceError('not_found', 'Warehouse not found in this organization.');
    }

    // Target set of charter_ids. Empty input means "all charters", which is
    // represented as a single row with charter_id = null. Dedupe input.
    const deduped = Array.from(new Set(params.charterIds.filter(Boolean)));
    const target: Array<string | null> =
      deduped.length > 0 ? deduped : [null];

    // Read existing assignment rows for (org, user, warehouse).
    const { data: existingRows, error: readErr } = await this.ctx.supabase
      .from('user_warehouse_assignments')
      .select('id, charter_id, is_primary')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .eq('warehouse_id', params.warehouseId);
    if (readErr) throw new ServiceError('internal_error', readErr.message);

    const existing = (existingRows ?? []) as Array<{
      id: string;
      charter_id: string | null;
      is_primary: boolean | null;
    }>;
    const targetKey = (c: string | null) => c ?? '__null__';
    const targetSet = new Set(target.map(targetKey));
    const existingSet = new Set(existing.map((r) => targetKey(r.charter_id)));

    // DELETE rows whose charter isn't in the target set.
    const toDelete = existing.filter((r) => !targetSet.has(targetKey(r.charter_id)));
    // Before any write: a save that removes a member's charter refuses while
    // the dialog's lists may be cut (B47 decisions round).
    if (toDelete.some((r) => r.charter_id !== null)) {
      await this.assertMemberChartersListsComplete(params.warehouseId);
    }
    // Rows this save was asked to remove that were already gone when it ran
    // (a save made at the same time removed them): left out of the audit
    // row's `before`, so the row records only what this save removed.
    const alreadyGone = new Set<string>();
    if (toDelete.length > 0) {
      const { data: deletedRows, error: delErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .delete()
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', params.userId)
        .eq('warehouse_id', params.warehouseId)
        // in-list-bound: one user's charter rows at one warehouse (one per charter)
        .in(
          'id',
          toDelete.map((r) => r.id),
        )
        .select('id');
      if (delErr) throw new ServiceError('internal_error', delErr.message);
      const deletedIds = new Set(((deletedRows ?? []) as Array<{ id: string }>).map((r) => r.id));
      if (deletedIds.size === 0) {
        throw new ServiceError('not_found', MEMBER_CHARTERS_NOT_FOUND_COPY);
      }
      for (const r of toDelete) if (!deletedIds.has(r.id)) alreadyGone.add(r.id);
    }

    // INSERT rows for target charters that don't already exist.
    const toInsert = target.filter((c) => !existingSet.has(targetKey(c)));
    if (toInsert.length > 0) {
      const now = new Date().toISOString();
      const { error: insErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .insert(
          toInsert.map((charterId) => ({
            organization_id: this.ctx.organizationId,
            user_id: params.userId,
            warehouse_id: params.warehouseId,
            charter_id: charterId,
            is_primary: false,
            assigned_by: this.ctx.userId,
            assigned_at: now,
          })),
        );
      if (insErr) throw new ServiceError('internal_error', insErr.message);
    }

    // Ensure exactly one remaining row is flagged primary. Re-read the
    // surviving rows; if none is primary, promote the first.
    const { data: finalRows } = await this.ctx.supabase
      .from('user_warehouse_assignments')
      .select('id, charter_id, is_primary')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .eq('warehouse_id', params.warehouseId)
      .order('assigned_at', { ascending: true });
    const surviving = (finalRows ?? []) as Array<{
      id: string;
      charter_id: string | null;
      is_primary: boolean | null;
    }>;
    const primaryCandidate = surviving[0];
    if (primaryCandidate && !surviving.some((r) => r.is_primary)) {
      const { error: primErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .update({ is_primary: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', primaryCandidate.id);
      if (primErr) throw new ServiceError('internal_error', primErr.message);
    }

    await audit(
      {
        event: 'user.warehouse.changed',
        entityType: 'user',
        entityId: params.userId,
        warehouseId: params.warehouseId,
        before: {
          charterIds: existing.filter((r) => !alreadyGone.has(r.id)).map((r) => r.charter_id),
        },
        after: { charterIds: target },
      },
      this.ctx,
    );
  }

  /**
   * Team's member Charters dialog is built from ChartersService.list (the
   * active charters) and WarehouseChartersService.listPairs (every warehouse
   * charter link of the organization), and both stop at LOOKUP_ROW_CEILING
   * (B47). With either list cut, a member's charter the dialog cannot show
   * drops out of its selection, so a save that changed nothing would remove
   * it, or turn a member whose only charters it cannot show into "all
   * charters" at that warehouse. So while either list is at the ceiling, a
   * save that removes a member's charter refuses, in plain words, before any
   * write. A count that cannot be read refuses too. Adding charters, and
   * narrowing "all charters" to some, never depend on what the dialog could
   * not show, so they go ahead.
   */
  private async assertMemberChartersListsComplete(warehouseId: string): Promise<void> {
    const [charters, links] = await Promise.all([
      this.ctx.supabase
        .from('charters')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('status', 'active'),
      this.ctx.supabase
        .from('warehouse_charters')
        .select('charter_id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId),
    ]);
    for (const [check, res] of [
      ['charters', charters],
      ['links', links],
    ] as const) {
      if (res.error || typeof res.count !== 'number') {
        void reportError(
          new Error(
            `member charters ${check} count failed: ${res.error ? postgrestErrorText(res.error, res) : 'no count in the answer'}`,
          ),
          { tag: 'team.member_charters.save_check', extra: { warehouseId, check } },
        );
        throw new ServiceError(
          'conflict',
          "Could not check this organization's charters, so nothing was changed. Try again.",
        );
      }
    }
    if ((charters.count ?? 0) >= LOOKUP_ROW_CEILING || (links.count ?? 0) >= LOOKUP_ROW_CEILING) {
      throw new ServiceError(
        'conflict',
        `This organization has ${LOOKUP_ROW_CEILING.toLocaleString('en-US')} or more charters or warehouse charter links, more than this page can list, so a member's charters cannot be removed here. Nothing was changed.`,
      );
    }
  }

  /**
   * Sets an existing member's warehouse access (Team page "Warehouse
   * access" editor). Two modes:
   *
   *   - allWarehouses=true: flips organization_members.all_warehouses on and
   *     inserts a null-charter assignment row for every CURRENT warehouse the
   *     member doesn't already cover (future warehouses are handled by the
   *     0280 warehouse-insert trigger). Existing rows — including
   *     charter-scoped ones — are left untouched.
   *   - allWarehouses=false + warehouseId: flips the flag off and reconciles
   *     `user_warehouse_assignments` to exactly that warehouse: rows at every
   *     OTHER warehouse are deleted (this intentionally re-scopes charter
   *     assignments made elsewhere), and the target warehouse keeps its
   *     existing rows or gains a null-charter one.
   *
   * Either way exactly one surviving row ends up flagged is_primary.
   * Gated on `members:invite`, mirroring setMemberCharterAssignments — same
   * admin+ floor as the uwa_admin_write RLS policy, so the user-scoped (ctx)
   * client writes with RLS as defense-in-depth.
   */
  async setMemberWarehouseAccess(params: {
    userId: string;
    allWarehouses: boolean;
    warehouseId?: string | null;
  }): Promise<void> {
    assertOwnerOrAdminHolding(
      this.ctx,
      'members:invite',
      TEAM_WAREHOUSE_ACCESS_OWNER_ADMIN_ONLY_COPY,
    );

    if (!params.allWarehouses && !params.warehouseId) {
      throw new ServiceError(
        'validation_error',
        'Pick a warehouse or choose all warehouses.',
      );
    }

    // Defense in depth: confirm the target is a member of THIS org and grab
    // the current flag for the audit diff.
    const { data: member } = await this.ctx.supabase
      .from('organization_members')
      .select('id, user_id, role, all_warehouses')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .maybeSingle();
    if (!member) {
      throw new ServiceError('not_found', 'User is not a member of this organization.');
    }
    // Warehouse access is only meaningful for warehouse-SCOPED roles. The UI
    // hides the editor for manager+ rows, but the server must refuse too —
    // otherwise an admin could delete an owner's/manager's assignment +
    // charter rows through this reconcile path.
    if (member.role !== 'staff' && member.role !== 'viewer') {
      throw new ServiceError(
        'validation_error',
        'Warehouse access applies only to Warehouse User and Viewer roles.',
      );
    }
    const before = { allWarehouses: Boolean(member.all_warehouses) };

    if (params.allWarehouses) {
      // Flag first — fail closed on 0-row updates (.select().maybeSingle()
      // so an RLS-filtered write surfaces instead of silently no-oping).
      const { data: flagged, error: flagErr } = await this.ctx.supabase
        .from('organization_members')
        .update({ all_warehouses: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', params.userId)
        .select('id')
        .maybeSingle();
      if (flagErr) throw new ServiceError('internal_error', flagErr.message);
      if (!flagged) {
        throw new ServiceError('conflict', 'Member not found or already changed.');
      }

      // Every warehouse in the org vs the member's existing coverage.
      const { data: whRows, error: whErr } = await this.ctx.supabase
        .from('warehouses')
        .select('id')
        .eq('organization_id', this.ctx.organizationId);
      if (whErr) throw new ServiceError('internal_error', whErr.message);
      const warehouseIds = ((whRows ?? []) as Array<{ id: string }>).map((w) => w.id);

      const { data: existingRows, error: readErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .select('id, warehouse_id, is_primary')
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', params.userId);
      if (readErr) throw new ServiceError('internal_error', readErr.message);
      const existing = (existingRows ?? []) as Array<{
        id: string;
        warehouse_id: string;
        is_primary: boolean | null;
      }>;
      const covered = new Set(existing.map((r) => r.warehouse_id));
      const hasPrimary = existing.some((r) => r.is_primary);

      // Insert a null-charter row only for warehouses with NO coverage —
      // keeps charter scoping at already-assigned warehouses intact. The
      // pre-read makes this conflict-safe; the 0008 partial unique index is
      // the belt-and-braces backstop.
      const missing = warehouseIds.filter((id) => !covered.has(id));
      if (missing.length > 0) {
        const now = new Date().toISOString();
        const { error: insErr } = await this.ctx.supabase
          .from('user_warehouse_assignments')
          .insert(
            missing.map((warehouseId, idx) => ({
              organization_id: this.ctx.organizationId,
              user_id: params.userId,
              warehouse_id: warehouseId,
              charter_id: null,
              is_primary: !hasPrimary && idx === 0,
              assigned_by: this.ctx.userId,
              assigned_at: now,
            })),
          );
        if (insErr) throw new ServiceError('internal_error', insErr.message);
      }

      await audit(
        {
          event: 'user.warehouse.changed',
          entityType: 'user',
          entityId: params.userId,
          before,
          after: { allWarehouses: true, warehouseIds },
        },
        this.ctx,
      );
      return;
    }

    // Single-warehouse mode. Confirm the warehouse belongs to THIS org.
    const warehouseId = params.warehouseId as string;
    const { data: warehouse } = await this.ctx.supabase
      .from('warehouses')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', warehouseId)
      .maybeSingle();
    if (!warehouse) {
      throw new ServiceError('not_found', 'Warehouse not found in this organization.');
    }

    const { data: cleared, error: clearErr } = await this.ctx.supabase
      .from('organization_members')
      .update({ all_warehouses: false })
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .select('id')
      .maybeSingle();
    if (clearErr) throw new ServiceError('internal_error', clearErr.message);
    if (!cleared) {
      throw new ServiceError('conflict', 'Member not found or already changed.');
    }

    // Reconcile: drop every assignment at OTHER warehouses. This re-scopes
    // charter assignments made elsewhere — by design: the member is now
    // locked to a single warehouse.
    const { error: delErr } = await this.ctx.supabase
      .from('user_warehouse_assignments')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .neq('warehouse_id', warehouseId);
    if (delErr) throw new ServiceError('internal_error', delErr.message);

    // Keep/insert the target row and ensure exactly one primary.
    const { data: targetRows, error: readErr } = await this.ctx.supabase
      .from('user_warehouse_assignments')
      .select('id, is_primary')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', params.userId)
      .eq('warehouse_id', warehouseId)
      .order('assigned_at', { ascending: true });
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    const surviving = (targetRows ?? []) as Array<{
      id: string;
      is_primary: boolean | null;
    }>;

    const firstSurvivor = surviving[0];
    if (!firstSurvivor) {
      const { error: insErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .insert({
          organization_id: this.ctx.organizationId,
          user_id: params.userId,
          warehouse_id: warehouseId,
          charter_id: null,
          is_primary: true,
          assigned_by: this.ctx.userId,
          assigned_at: new Date().toISOString(),
        });
      if (insErr) throw new ServiceError('internal_error', insErr.message);
    } else if (!surviving.some((r) => r.is_primary)) {
      const { error: primErr } = await this.ctx.supabase
        .from('user_warehouse_assignments')
        .update({ is_primary: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', firstSurvivor.id);
      if (primErr) throw new ServiceError('internal_error', primErr.message);
    }

    await audit(
      {
        event: 'user.warehouse.changed',
        entityType: 'user',
        entityId: params.userId,
        warehouseId,
        before,
        after: { allWarehouses: false, warehouseId },
      },
      this.ctx,
    );
  }
}

/**
 * Claims an invite for this acceptance: marks it used so its link cannot be
 * pressed again, in one write that matches the invite only while it is still
 * open (not accepted, not revoked, not expired), with the row asked back
 * (pattern #2). It runs before anything else is written, so an invite that
 * was withdrawn or accepted after it was read gives no row, and the
 * acceptance stops with the closed-invite answer. A failed write refuses too:
 * nothing has been written yet, so trying again is safe.
 */
async function claimInvite(
  admin: ReturnType<typeof createAdminClient>,
  inviteId: string,
  organizationId: string,
  now: string,
): Promise<void> {
  const res = await admin
    .from('organization_invites')
    .update({ accepted_at: now })
    .eq('id', inviteId)
    .is('accepted_at', null)
    .is('revoked_at', null)
    .gt('expires_at', now)
    .select('id')
    .maybeSingle();
  if (res.error) {
    void reportError(
      new Error(`invite mark used failed: ${postgrestErrorText(res.error, res)}`),
      { tag: 'team.invite.accept_mark_used', organizationId, extra: { inviteId } },
    );
    throw new ServiceError('internal_error', res.error.message);
  }
  if (!res.data) throw new ServiceError('validation_error', 'Invite has expired');
}

/**
 * Gives a claim back when the membership could not be written, so the link
 * can be pressed again. Only this acceptance's own claim is cleared
 * (accepted_at equal to the claim time), only accepted_at is written, and
 * only on a row that is still not revoked, not expired and still names the
 * sender it was read with, asked back (pattern #2). The sender must still
 * have a membership row in the organization; when they have none the claim
 * is kept. 'closed': no such row or no such sender, so the invite stays
 * claimed and is never reopened by this write. 'failed': a read or the write
 * itself failed (reported); the invite stays claimed.
 *
 * No count bounds the give-backs: one happens only when no membership was
 * written, and it leaves the invite exactly as it was before the attempt
 * (same expiry, same token), so the link is no more usable afterwards.
 */
async function releaseInviteClaim(
  admin: ReturnType<typeof createAdminClient>,
  inviteId: string,
  organizationId: string,
  claimedAt: string,
  sender: string | null,
): Promise<'released' | 'closed' | 'failed'> {
  if (sender) {
    const senderRow = await admin
      .from('organization_members')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('user_id', sender)
      .maybeSingle();
    if (senderRow.error) {
      void reportError(
        new Error(`invite claim release failed: ${postgrestErrorText(senderRow.error, senderRow)}`),
        { tag: 'team.invite.accept_release_claim', organizationId, extra: { inviteId } },
      );
      return 'failed';
    }
    if (!senderRow.data) return 'closed';
  }
  const nowIso = new Date().toISOString();
  // Two whole chains, one per sender shape, so each select reads from its
  // own .from().
  const res = sender
    ? await admin
        .from('organization_invites')
        .update({ accepted_at: null })
        .eq('id', inviteId)
        .eq('accepted_at', claimedAt)
        .is('revoked_at', null)
        .gt('expires_at', nowIso)
        .eq('invited_by', sender)
        .select('id')
        .maybeSingle()
    : await admin
        .from('organization_invites')
        .update({ accepted_at: null })
        .eq('id', inviteId)
        .eq('accepted_at', claimedAt)
        .is('revoked_at', null)
        .gt('expires_at', nowIso)
        .is('invited_by', null)
        .select('id')
        .maybeSingle();
  if (res.error) {
    void reportError(
      new Error(`invite claim release failed: ${postgrestErrorText(res.error, res)}`),
      { tag: 'team.invite.accept_release_claim', organizationId, extra: { inviteId } },
    );
    return 'failed';
  }
  return res.data ? 'released' : 'closed';
}

/**
 * Validates and consumes an invite token, then creates the membership.
 * Uses the admin client because the recipient may not yet have RLS access
 * to organization_invites for this org.
 *
 * A person who is already an accepted member of the invite's organization,
 * or whose row there is the owner's, keeps their membership exactly as it is:
 * the invite is only marked used and the result says `alreadyMember: true`.
 */
export async function acceptInviteWithToken(
  token: string,
  userId: string,
): Promise<{ organizationId: string; alreadyMember: boolean }> {
  const admin = createAdminClient();

  const { data: invite, error: inviteErr } = await admin
    .from('organization_invites')
    .select(
      'id, organization_id, email, role, expires_at, accepted_at, revoked_at, warehouse_id, charter_id, charter_ids, all_warehouses, invited_by',
    )
    .eq('token', token)
    .maybeSingle();
  if (inviteErr) throw new ServiceError('internal_error', inviteErr.message);
  if (!invite) throw new ServiceError('not_found', 'Invite not found');
  if (invite.accepted_at) throw new ServiceError('conflict', 'Invite already accepted');
  // Withdrawn (revoked_at) or past its expiry: both answer as expired, as
  // the invite page shows them (inviteIsClosed).
  if (inviteIsClosed(invite)) {
    throw new ServiceError('validation_error', 'Invite has expired');
  }

  // Get user email to confirm match.
  const { data: profile } = await admin
    .from('user_profiles')
    .select('email')
    .eq('id', userId)
    .maybeSingle();
  if (!profile) throw new ServiceError('not_found', 'User profile missing');
  if ((profile.email as string).toLowerCase() !== (invite.email as string).toLowerCase()) {
    throw new ServiceError('forbidden', 'Invite is for a different email address');
  }

  const orgId = invite.organization_id as string;
  const role = invite.role as Role;
  const warehouseId = (invite.warehouse_id as string | null) ?? null;
  const charterId = (invite.charter_id as string | null) ?? null;
  const allWarehouses = invite.all_warehouses === true;
  const now = new Date().toISOString();

  // Charters to assign: prefer the multi list (charter_ids) if present;
  // else the single charter_id; else [null] (= all-charters, today's
  // behavior). One assignment row is created per entry below.
  const inviteCharterIds: Array<string | null> = (
    (invite.charter_ids as string[] | null) ?? []
  ).filter(Boolean);
  const charters: Array<string | null> =
    inviteCharterIds.length > 0 ? inviteCharterIds : [charterId];

  // An accepted member, and an owner row whatever its accepted_at, keep their
  // role, flags, warehouse access and default organization: nothing below is
  // written for them. A failed read refuses (it is never read as "no
  // membership"). Any other row that is not accepted yet is completed by the
  // upsert below, as before.
  const { data: existingMembership, error: existingErr } = await admin
    .from('organization_members')
    .select('id, role, accepted_at')
    .eq('organization_id', orgId)
    .eq('user_id', userId)
    .maybeSingle();
  if (existingErr) throw new ServiceError('internal_error', existingErr.message);
  // The invite is claimed before anything is written (see claimInvite).
  await claimInvite(admin, invite.id as string, orgId, now);

  if (existingMembership?.accepted_at || existingMembership?.role === 'owner') {
    await insertAuditRowReported({
      organization_id: orgId,
      user_id: userId,
      event: 'user.invite.accepted',
      metadata: {
        invite_id: invite.id,
        already_member: true,
        invite_role: role,
        member_role: existingMembership.role as string,
      },
    });
    return { organizationId: orgId, alreadyMember: true };
  }

  // Create membership (idempotent on unique constraint). all_warehouses is
  // only included when TRUE so a re-accept of a plain invite that completes
  // a not-yet-accepted row never clears a previously granted flag.
  const { error: memberErr } = await admin
    .from('organization_members')
    .upsert(
      {
        organization_id: orgId,
        user_id: userId,
        role,
        invited_by: invite.invited_by as string | null,
        accepted_at: now,
        ...(allWarehouses ? { all_warehouses: true } : {}),
      },
      { onConflict: 'organization_id,user_id' },
    );
  if (memberErr) {
    // 23503: a row the membership names (the person, the organization or
    // the invite's sender) is gone. The claim is kept, never given back.
    const release =
      memberErr.code === '23503'
        ? 'closed'
        : await releaseInviteClaim(
            admin,
            invite.id as string,
            orgId,
            now,
            (invite.invited_by as string | null) ?? null,
          );
    if (release === 'closed') {
      // Closed since the claim, or not to be given back: it stays claimed, and
      // the answer is the closed-invite one. The membership failure is still
      // reported.
      void reportError(
        new Error(`invite membership write failed: ${postgrestErrorText(memberErr)}`),
        { tag: 'team.invite.accept_membership', organizationId: orgId, extra: { inviteId: invite.id } },
      );
      throw new ServiceError('validation_error', 'Invite has expired');
    }
    // internal_error: the person reads ServiceError's fixed sentence; the
    // database's words stay server-side as internalDetail, for the report.
    throw new ServiceError('internal_error', memberErr.message);
  }

  // For warehouse-scoped roles, create the user_warehouse_assignment row.
  // For manager+ roles, the assignment is informational (they have implicit
  // access to all warehouses anyway) but we still record the "home" warehouse.
  //
  // Migration 0008 dropped the (user, warehouse) unique constraint and added
  // partial uniques per charter. If the exact (user, warehouse, charter) row
  // already exists we treat the invite as a no-op assignment.
  if (allWarehouses) {
    // All-warehouse invite (0280): one null-charter assignment row per
    // CURRENT warehouse. Future warehouses are covered by the
    // trg_warehouses_all_warehouse_access trigger reading the member flag
    // set above. Same select-then-insert idempotency + best-effort error
    // posture as the single-warehouse branch below.
    const { data: orgWarehouses } = await admin
      .from('warehouses')
      .select('id')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: true });
    const warehouseIds = ((orgWarehouses ?? []) as Array<{ id: string }>).map(
      (w) => w.id,
    );

    let primaryAssigned = false;
    for (const whId of warehouseIds) {
      const { data: existing } = await admin
        .from('user_warehouse_assignments')
        .select('id')
        .eq('user_id', userId)
        .eq('warehouse_id', whId)
        .is('charter_id', null)
        .maybeSingle();
      if (existing) continue;

      const { error: assignErr } = await admin
        .from('user_warehouse_assignments')
        .insert({
          organization_id: orgId,
          user_id: userId,
          warehouse_id: whId,
          charter_id: null,
          is_primary: !primaryAssigned,
          assigned_by: invite.invited_by as string | null,
          assigned_at: now,
        });
      if (assignErr) {
        console.error('[acceptInvite] failed to create warehouse assignment', assignErr);
        // Non-fatal — membership + flag exist; the admin can repair, and the
        // 0280 trigger keeps future warehouses covered regardless.
      } else {
        primaryAssigned = true;
      }
    }

    // Explicit ctx: the acceptor may already belong to OTHER orgs, and a
    // ctx-less audit() resolves their default org — stamping this grant into
    // the wrong tenant's audit log. The invite's org is the only correct one.
    await audit(
      {
        event: 'user.warehouse.changed',
        entityType: 'user',
        entityId: userId,
        after: { allWarehouses: true, warehouseIds },
      },
      { organizationId: orgId, userId } as Parameters<typeof audit>[1],
    );
  } else if (warehouseId) {
    // One assignment row per charter. is_primary is set true only on the
    // FIRST row we actually create (rest false). Best-effort per charter:
    // a single insert failure is logged and skipped (membership already
    // exists, an admin can repair assignments later).
    let primaryAssigned = false;
    for (const thisCharter of charters) {
      let existingQuery = admin
        .from('user_warehouse_assignments')
        .select('id')
        .eq('user_id', userId)
        .eq('warehouse_id', warehouseId);
      existingQuery =
        thisCharter === null
          ? existingQuery.is('charter_id', null)
          : existingQuery.eq('charter_id', thisCharter);
      const { data: existing } = await existingQuery.maybeSingle();

      if (!existing) {
        const { error: assignErr } = await admin.from('user_warehouse_assignments').insert({
          organization_id: orgId,
          user_id: userId,
          warehouse_id: warehouseId,
          charter_id: thisCharter,
          is_primary: !primaryAssigned,
          assigned_by: invite.invited_by as string | null,
          assigned_at: now,
        });
        if (assignErr) {
          console.error('[acceptInvite] failed to create warehouse assignment', assignErr);
          // Non-fatal — membership exists, admin can fix assignment later.
        } else {
          primaryAssigned = true;
        }
      }
    }

    // Explicit ctx for the same wrong-default-org reason as the
    // all-warehouses branch above.
    await audit(
      {
        event: 'user.warehouse.changed',
        entityType: 'user',
        entityId: userId,
        warehouseId,
        after: { warehouseId, charterIds: charters },
      },
      { organizationId: orgId, userId } as Parameters<typeof audit>[1],
    );
  }

  // If user has no default org, set this as default.
  const { data: prof2 } = await admin
    .from('user_profiles')
    .select('default_organization_id')
    .eq('id', userId)
    .maybeSingle();
  if (prof2 && !(prof2.default_organization_id as string | null)) {
    await admin
      .from('user_profiles')
      .update({ default_organization_id: orgId })
      .eq('id', userId);
  }

  // Audit log — invite accepted. insertAuditRowReported reads the INSERT's
  // own result: supabase-js returns a refused write as { error } rather than
  // throwing, so this row used to be lost without a trace.
  await insertAuditRowReported({
    organization_id: orgId,
    user_id: userId,
    event: 'user.invite.accepted',
    metadata: {
      invite_id: invite.id,
      role,
      warehouse_id: warehouseId,
      charter_id: charterId,
      charter_ids: charters,
      all_warehouses: allWarehouses,
    },
  });

  return { organizationId: orgId, alreadyMember: false };
}
