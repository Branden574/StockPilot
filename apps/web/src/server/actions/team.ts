'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';

import {
  INVITE_ACCOUNT_EXISTS_COPY,
  INVITE_CODE_EXPIRED_COPY,
  INVITE_CODE_INVALID_COPY,
  INVITE_CODE_LIMIT_COPY,
  INVITE_CODE_SEND_FAILED_COPY,
} from '@/app/invite/[token]/invite-copy';
import { rethrowControlFlow } from '@/lib/control-flow';
import {
  assertCurrentAal2,
  assertPermission,
  mfaGateError,
  ServiceError,
  withContext,
} from '@/server/services/context';
import { audit } from '@/server/services/audit';
import {
  TeamService,
  acceptInviteWithToken,
  type MemberOpenWorkResult,
} from '@/server/services/team';
import { sendPasswordResetEmail } from '@/lib/auth/password-reset-email';
import { factorsOf, readMfaFactorList, type MfaFactor } from '@/lib/auth/mfa-factors';
import { isPlatformAdmin } from '@/lib/auth/platform-admin';
import { requireSession } from '@/lib/auth/session';
import { verifyPasswordSideChannel } from '@/lib/auth/verify-password';
import { reportError } from '@/lib/error-reporter';
import { inviteIsClosed } from '@/lib/people/invite-closed';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import {
  confirmInviteSignupCode,
  sendInviteSignupCode,
} from '@/server/lib/invite-signup-credential';
import {
  actionErrorResult,
  NOT_SET_UP_MESSAGE,
  unexpectedActionError,
} from '@/server/lib/action-error-result';
import {
  PASSWORD_BREACHED_COPY,
  PASSWORD_RULES_COPY,
  classifyPasswordUpdateError,
} from '@/server/actions/auth-error-classify';
import { SESSION_CHANGED } from '@/server/services/step-up-held';

import {
  acceptInviteSchema,
  err,
  inviteMemberSchema,
  ok,
  passwordSchema,
  setMemberChartersSchema,
  setMemberWarehouseAccessSchema,
  updateMemberRoleSchema,
  type AcceptInviteInput,
  type ActionResult,
  type InviteMemberInput,
  type Role,
  type SetMemberChartersInput,
  type SetMemberWarehouseAccessInput,
  type UpdateMemberRoleInput,
} from '@stockpilot/core';
import { z } from 'zod';

function toResult<T>(error: unknown): ActionResult<T> {
  rethrowControlFlow(error);
  // An invitation email limit (services/lib/invite-mail-limits.ts): the typed
  // rate_limited refusal, with its own sentence.
  if (
    error instanceof ServiceError &&
    (error.details as { reason?: string } | undefined)?.reason === 'rate_limited'
  ) {
    return err('rate_limited', error.message);
  }
  return actionErrorResult(error, 'actions.team');
}

export async function inviteMemberAction(
  input: InviteMemberInput,
): Promise<ActionResult<{ acceptUrl: string }>> {
  const parsed = inviteMemberSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  // Note: `inviteMemberSchema.role` is restricted to INVITEABLE_ROLES, so
  // `parsed.data.role` cannot be 'owner'. The schema is the single source
  // of truth — owner is only reassigned via the ownership-transfer flow.

  try {
    // The invitation is created in the organization the context resolves from
    // the inviter's accepted memberships, and the email names that same
    // organization (never the profile's default read on its own).
    const ctx = await withContext();
    const svc = new TeamService(ctx);
    const session = await requireSession();
    // The inviter's name and email come from this second load: it must be the
    // account the context resolved, or the action is refused.
    if (session.userId !== ctx.userId) {
      return err('unauthenticated', SESSION_CHANGED, { reason: 'session_changed' });
    }

    const { data: orgRow } = await ctx.supabase
      .from('organizations')
      .select('name')
      .eq('id', ctx.organizationId)
      .maybeSingle();
    const orgName = (orgRow?.name as string | undefined) ?? 'StockPilot';
    const inviter = session.fullName ?? session.email;

    const result = await svc.invite({
      email: parsed.data.email,
      role: parsed.data.role as Exclude<Role, 'owner'>,
      organizationName: orgName,
      inviterName: inviter,
      inviterEmail: session.email,
      charterId: parsed.data.charterId ?? null,
      charterIds: parsed.data.charterIds,
      warehouseId: parsed.data.warehouseId ?? null,
      allWarehouses: parsed.data.allWarehouses ?? false,
      message: parsed.data.message,
    });
    revalidatePath('/dashboard/team');
    revalidatePath('/dashboard/admin/audit');
    return ok({ acceptUrl: result.acceptUrl });
  } catch (e) {
    return toResult(e);
  }
}

export async function revokeInviteAction(inviteId: string): Promise<ActionResult<void>> {
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.revokeInvite(inviteId);
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

export async function resendInviteAction(
  inviteId: string,
): Promise<ActionResult<{ acceptUrl: string }>> {
  try {
    const svc = await TeamService.forCurrentUser();
    const result = await svc.resendInvite(inviteId);
    revalidatePath('/dashboard/team');
    return ok(result);
  } catch (e) {
    return toResult(e);
  }
}

export async function updateMemberRoleAction(
  input: UpdateMemberRoleInput,
): Promise<ActionResult<void>> {
  const parsed = updateMemberRoleSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.updateMemberRole(parsed.data.memberId, parsed.data.role);
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

const setMemberDriverSchema = z.object({
  memberId: z.string().uuid(),
  isDriver: z.boolean(),
});

/** Mark/unmark a member as a delivery driver (drives the Assign-delivery picker). */
export async function setMemberDriverAction(
  input: z.infer<typeof setMemberDriverSchema>,
): Promise<ActionResult<void>> {
  const parsed = setMemberDriverSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', 'Invalid input');
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.setDeliveryDriver(parsed.data.memberId, parsed.data.isDriver);
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

const removeMemberSchema = z.object({ memberId: z.string().uuid() });

export async function removeMemberAction(memberId: string): Promise<ActionResult<void>> {
  const parsed = removeMemberSchema.safeParse({ memberId });
  if (!parsed.success) return err('validation_error', 'Invalid member id');
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.removeMember(parsed.data.memberId);
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

/**
 * B94: what Remove would release (counts in progress, picks, deliveries, and
 * the rest), for the Remove dialog when it opens. Read only; the database
 * decides who may ask (TeamService.openWork).
 */
export async function getMemberOpenWorkAction(
  memberId: string,
): Promise<ActionResult<MemberOpenWorkResult>> {
  const parsed = removeMemberSchema.safeParse({ memberId });
  if (!parsed.success) return err('validation_error', 'Invalid member id');
  try {
    const svc = await TeamService.forCurrentUser();
    return ok(await svc.openWork(parsed.data.memberId));
  } catch (e) {
    return toResult(e);
  }
}

const sendMemberPasswordResetSchema = z.object({ targetUserId: z.string().uuid() });

/**
 * Org-admin action: email an accepted member a password-reset link.
 *
 * Gated on `members:invite` (admin+) — the same permission the invite /
 * resend-invite flows use for "send this member an account email". The
 * target is resolved STRICTLY from the caller's org membership: we never
 * accept a raw email from the client, because a recovery link is an
 * account-takeover primitive — org membership is the security boundary.
 *
 * Rate limits have keys of their own, apart from the self-serve forgot-password
 * form's shared per-address key (`pwreset-req:<email>`), so a stranger typing a
 * member's address there cannot use up this action, and this action cannot
 * use up the member's own request. Both are closed (a DB outage refuses):
 * `pwreset-admin:<org id>:<member user id>` 3/15min for one member of one organization,
 * and `pwreset-admin-by:<admin user id>` 20/15min for one acting admin. They
 * are checked only AFTER the caller is authorized for this member. Unlike the public form
 * there is NO anti-enumeration theater here — the admin already knows the
 * member exists, so rate-limit and send failures are surfaced verbatim.
 */
export async function sendMemberPasswordResetAction(
  targetUserId: string,
): Promise<ActionResult<{ email: string }>> {
  const parsed = sendMemberPasswordResetSchema.safeParse({ targetUserId });
  if (!parsed.success) return err('validation_error', 'Invalid user id');
  try {
    const ctx = await withContext();
    assertPermission(ctx, 'members:invite');

    const { data: member, error: memberErr } = await ctx.supabase
      .from('organization_members')
      .select('user_id, accepted_at')
      .eq('organization_id', ctx.organizationId)
      .eq('user_id', parsed.data.targetUserId)
      .maybeSingle();
    if (memberErr) {
      return unexpectedActionError(memberErr, 'actions.team.send_member_password_reset');
    }
    if (!member) return err('not_found', 'Member not found in this organization.');
    if (!member.accepted_at) {
      return err(
        'validation_error',
        'This member has not accepted their invite yet — resend the invite instead.',
      );
    }

    const { data: profile, error: profileErr } = await ctx.supabase
      .from('user_profiles')
      .select('email')
      .eq('id', parsed.data.targetUserId)
      .maybeSingle();
    if (profileErr) {
      return unexpectedActionError(profileErr, 'actions.team.send_member_password_reset');
    }
    const email = (profile?.email as string | null | undefined) ?? null;
    if (!email) return err('validation_error', 'That member has no email on file.');

    // The acting admin's own limit first, so an admin over it does not spend
    // the member's allowance; then the member's, per organization and by user
    // id (no address in the key).
    const adminRl = await checkRateLimit(
      `pwreset-admin-by:${ctx.userId}`,
      20,
      15 * 60_000,
      'closed',
    );
    if (!adminRl.allowed) {
      return err(
        'rate_limited',
        'You have sent too many reset emails. Try again in a few minutes.',
      );
    }
    const targetRl = await checkRateLimit(
      `pwreset-admin:${ctx.organizationId}:${parsed.data.targetUserId}`,
      3,
      15 * 60_000,
      'closed',
    );
    if (!targetRl.allowed) {
      return err('rate_limited', 'Too many reset emails for this member. Try again in 15 minutes.');
    }

    const sent = await sendPasswordResetEmail(email);
    if (!sent) return err('internal_error', 'Email failed to send — check Resend.');

    await audit(
      {
        event: 'member.password_reset_sent',
        entityType: 'user',
        entityId: parsed.data.targetUserId,
        extra: { email },
      },
      ctx,
    );

    return ok({ email });
  } catch (e) {
    return toResult(e);
  }
}

/**
 * Replaces the set of charters an existing member oversees for one
 * warehouse. Empty `charterIds` = "all charters" (a single null-charter
 * assignment row). Gated inside the service on `members:invite` (admin+).
 */
export async function setMemberChartersAction(
  input: SetMemberChartersInput,
): Promise<ActionResult<void>> {
  const parsed = setMemberChartersSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.setMemberCharterAssignments({
      userId: parsed.data.userId,
      warehouseId: parsed.data.warehouseId,
      charterIds: parsed.data.charterIds,
    });
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

/**
 * Sets an existing member's warehouse access: all warehouses (flag + one
 * assignment row per current warehouse; the 0280 trigger covers future
 * ones) or exactly one warehouse (rows reconciled to it — assignments at
 * other warehouses, including charter scoping there, are removed by
 * design). Gated inside the service on `members:invite` (admin+).
 */
export async function setMemberWarehouseAccessAction(
  input: SetMemberWarehouseAccessInput,
): Promise<ActionResult<void>> {
  const parsed = setMemberWarehouseAccessSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }
  try {
    const svc = await TeamService.forCurrentUser();
    await svc.setMemberWarehouseAccess({
      userId: parsed.data.userId,
      allWarehouses: parsed.data.allWarehouses,
      warehouseId: parsed.data.warehouseId ?? null,
    });
    revalidatePath('/dashboard/team');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}

const transferOwnershipSchema = z.object({
  targetMemberId: z.string().uuid('Invalid member id'),
  password: z.string().min(1, 'Confirm your password').max(128),
});

const TRANSFER_NOT_OWNER = 'Only the current owner can transfer ownership.';
const TRANSFER_TARGET_NOT_FOUND = 'Target member not found in this organization.';
const TRANSFER_TO_SELF = 'You cannot transfer ownership to yourself.';
const TRANSFER_ALREADY_OWNER = 'That member is already the owner.';

/**
 * transfer_org_ownership's own refusals (0393), matched on SQLSTATE and the
 * exact text it raises, as the action's own sentences; null for anything
 * else. Never the function's text itself (S31).
 */
function transferRefusal(error: { code?: string; message?: string }): ActionResult<never> | null {
  const raised = error.message ?? '';
  if (error.code === '42501' && raised === 'caller is not the current owner') {
    return err('forbidden', TRANSFER_NOT_OWNER);
  }
  if (error.code !== '22023') return null;
  switch (raised) {
    case 'cannot transfer ownership to yourself':
      return err('validation_error', TRANSFER_TO_SELF);
    case 'target user is not an active member of this organization':
      return err('not_found', TRANSFER_TARGET_NOT_FOUND);
    case 'target is already the owner':
      return err('validation_error', TRANSFER_ALREADY_OWNER);
    default:
      return null;
  }
}

/**
 * Transfers organization ownership from the calling user to another
 * active member. This is the ONLY supported path to change the owner
 * — the DB role-guard trigger blocks every other route (direct UPDATE
 * from an admin or even a non-bypassing definer function).
 *
 * Defense-in-depth gates the action layer enforces BEFORE the swap:
 *   0. Under a policy that requires an authenticator, a session that has
 *      not satisfied it gets the answer assertPermission gives
 *      (mfaGateError), before anything else is checked.
 *   1. Caller must currently hold the `owner` role in the request's org.
 *   2. Caller's session MUST satisfy AAL2 (proven MFA this session) if
 *      they have any verified MFA factor. Stripping/handing off the
 *      owner role is among the most-destructive admin mutations.
 *   3. Caller must re-confirm their password out-of-band. Even with a
 *      stolen AAL2 cookie an attacker doesn't know the password.
 *   4. Rate-limited (5 attempts / 15min, closed mode) so a leaked
 *      cookie can't brute-force the password gate.
 *   5. Target must be an accepted member of the same org and NOT the
 *      caller (the DB function also enforces this — belt + braces).
 *
 * The actual swap runs in a SECURITY DEFINER RPC so it's atomic and
 * bypasses the role-guard trigger via the service-role branch.
 */
export async function transferOwnershipAction(input: {
  targetMemberId: string;
  password: string;
}): Promise<ActionResult<{ newOwnerUserId: string }>> {
  const parsed = transferOwnershipSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  try {
    const ctx = await withContext();
    // The authenticator answer first, as assertPermission gives it: under a
    // policy that requires an authenticator, a session that has not satisfied
    // it is refused before the role, the rate limit and the password check.
    if (ctx.mfaRequired && !ctx.mfaSatisfied) throw mfaGateError(ctx);
    if (ctx.role !== 'owner') {
      return err('forbidden', TRANSFER_NOT_OWNER);
    }

    const session = await requireSession();
    // The password below is checked for this second load's email: it must be
    // the account the context resolved, or the action is refused.
    if (session.userId !== ctx.userId) {
      return err('unauthenticated', SESSION_CHANGED, { reason: 'session_changed' });
    }

    // Rate-limit BEFORE the password verify so a leaked cookie can't
    // brute-force the password.
    const rl = await checkRateLimit(
      `owner-transfer:${session.userId}`,
      5,
      15 * 60_000,
      'closed',
    );
    if (!rl.allowed) {
      return err(
        'rate_limited',
        'Too many ownership-transfer attempts. Try again in a few minutes.',
      );
    }

    // AAL2 step-up. If caller has any verified factor, they must have
    // completed the MFA challenge this session.
    //
    // Decided from THIS owner's factor list only (S43a, review round s43ar).
    // The list is read after the context settled the owner, and the read
    // loads the cookie session again: a load refreshes it with the cookie's
    // own refresh token when the cookie's own `expires_at` says so, and
    // nothing signs either field. The owner's password-only (aal1) token beside
    // the refresh token of an account with no factor (an insider's own) made
    // this list come back empty, the step-up was skipped, the password check
    // passed, and the organization moved to the insider. Unreadable, or the
    // list of another account, is not "not enrolled": refuse rather than skip
    // the step-up.
    let ownFactors: MfaFactor[] | null = null;
    try {
      ownFactors = factorsOf(await readMfaFactorList(ctx.supabase), ctx.userId);
    } catch {
      ownFactors = null;
    }
    if (!ownFactors) {
      return err('internal_error', 'Could not check your two-factor status. Please try again.');
    }
    const hasVerifiedFactor = ownFactors.some((f) => f.status === 'verified');
    if (hasVerifiedFactor) {
      await assertCurrentAal2(ctx);
    }

    // Password re-confirm.
    const pwRes = await verifyPasswordSideChannel(
      session.email,
      parsed.data.password,
      session.userId,
    );
    if (!pwRes.ok) {
      return err(
        pwRes.reason === 'invalid_password' ? 'forbidden' : 'internal_error',
        pwRes.message,
      );
    }

    // Look up the target member, sanity-check before invoking the RPC
    // (gives a friendlier error than a raw 'invalid_parameter_value'
    // from Postgres).
    const admin = createAdminClient();
    const { data: target, error: targetErr } = await admin
      .from('organization_members')
      .select('id, user_id, role, accepted_at')
      .eq('organization_id', ctx.organizationId)
      .eq('id', parsed.data.targetMemberId)
      .maybeSingle();
    if (targetErr) {
      return unexpectedActionError(targetErr, 'actions.team.transfer_ownership', {
        organizationId: ctx.organizationId,
      });
    }
    if (!target) return err('not_found', TRANSFER_TARGET_NOT_FOUND);
    if ((target.user_id as string) === ctx.userId) {
      return err('validation_error', TRANSFER_TO_SELF);
    }
    if (!target.accepted_at) {
      return err(
        'validation_error',
        'Target has not accepted their invite yet. Wait until they finish onboarding.',
      );
    }
    if ((target.role as string) === 'owner') {
      return err('validation_error', TRANSFER_ALREADY_OWNER);
    }

    const { error: rpcErr } = await admin.rpc('transfer_org_ownership', {
      p_organization_id: ctx.organizationId,
      p_caller_user_id: ctx.userId,
      p_target_user_id: target.user_id as string,
    });
    if (rpcErr) {
      // The function's own refusals (0393): the checks above, lost to a race
      // (another tab transferred first, the member left). They say the
      // action's sentences and are not reported; anything else is unexpected.
      return (
        transferRefusal(rpcErr) ??
        unexpectedActionError(rpcErr, 'actions.team.transfer_ownership', {
          organizationId: ctx.organizationId,
        })
      );
    }

    await audit(
      {
        event: 'organization.ownership.transferred',
        entityType: 'organization',
        entityId: ctx.organizationId,
        before: { owner_user_id: ctx.userId },
        after: { owner_user_id: target.user_id as string },
        extra: { previous_owner_member_id: target.id as string },
      },
      ctx,
    );

    revalidatePath('/dashboard/team');
    revalidatePath('/dashboard');
    return ok({ newOwnerUserId: target.user_id as string });
  } catch (e) {
    return toResult(e);
  }
}

export async function acceptInviteAction(
  input: AcceptInviteInput,
): Promise<ActionResult<{ organizationId: string; alreadyMember: boolean }>> {
  const parsed = acceptInviteSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', 'Invalid token');
  try {
    const session = await requireSession();
    const result = await acceptInviteWithToken(parsed.data.token, session.userId);
    revalidatePath('/dashboard');
    // alreadyMember: the person was already a member, and their membership
    // was left as it was (the button says so instead of "Welcome").
    return ok({ organizationId: result.organizationId, alreadyMember: result.alreadyMember });
  } catch (e) {
    return toResult(e);
  }
}

const acceptInviteWithSignupSchema = z.object({
  token: z.string().min(1),
  // The shared rule (packages/core schemas/common.ts), as the reset and the
  // change: the invite form checks the same schema before it sends.
  password: passwordSchema,
  fullName: z.string().min(1).max(120).optional(),
  // The emailed sign-up code and the challenge that came with it
  // (lib/auth/invite-signup-code.ts). Left unparsed here: a missing or
  // malformed one answers the invalid-code sentence, as a wrong one does.
  code: z.unknown().optional(),
  challenge: z.unknown().optional(),
});

type InviteSignupStart =
  | { ok: false; result: ActionResult<never> }
  | {
      ok: true;
      invite: { id: string; organization_id: string };
      /** The invite's address, lowercase. */
      email: string;
    };

/**
 * The checks before an invite sign-up does anything, shared by the action
 * that sends the code and the one that makes the account, so both answer the
 * same way in the same order:
 *   1. Validates the invite token, expiry, and `accepted_at`, and refuses an
 *      address that already has an account or is on the platform-admin
 *      allowlist (the same answer for both).
 * Nothing is created, sent or counted here.
 */
async function checkInviteForSignup(
  admin: ReturnType<typeof createAdminClient>,
  token: string,
): Promise<InviteSignupStart> {
  // Validate the invite first so we never create an auth user we'll have
  // to clean up later.
  const { data: invite, error: inviteErr } = await admin
    .from('organization_invites')
    .select('id, organization_id, email, accepted_at, expires_at, revoked_at')
    .eq('token', token)
    .maybeSingle();
  if (inviteErr) {
    return { ok: false, result: unexpectedActionError(inviteErr, 'actions.team.invite_signup') };
  }
  if (!invite) return { ok: false, result: err('not_found', 'Invite not found') };
  if (invite.accepted_at) return { ok: false, result: err('conflict', 'Invite already accepted') };
  // Withdrawn (revoked_at) or past its expiry: both answer as expired
  // (inviteIsClosed), before any account is created.
  if (inviteIsClosed(invite)) {
    return { ok: false, result: err('validation_error', 'Invite has expired') };
  }

  const email = (invite.email as string).toLowerCase();

  // Check if an auth user already exists for this email. If so, this is
  // actually the "I have an account, sign me in" path — return a clear
  // error directing them to the invite page's Sign in link.
  //
  // Implemented via the SECURITY DEFINER function
  // `public.auth_user_exists_by_email` (migration 0097), which does a single
  // indexed lookup against `auth.users`. Replaces the previous O(n) paginated
  // `listUsers` loop that scanned up to 100k users per invite acceptance.
  const { data: existsData, error: existsErr } = await admin.rpc(
    'auth_user_exists_by_email',
    { p_email: email },
  );
  if (existsErr) {
    return {
      ok: false,
      result: unexpectedActionError(existsErr, 'actions.team.invite_signup', {
        organizationId: invite.organization_id as string,
      }),
    };
  }
  const alreadyExists = existsData === true;
  if (alreadyExists) {
    return { ok: false, result: err('conflict', INVITE_ACCOUNT_EXISTS_COPY) };
  }

  // Never create the account of a platform admin. The allowlist gives the
  // Platform console, and creating workspaces, to whoever holds an account
  // with that verified email, and the sign-up creates one confirmed, with a
  // password the token holder chooses. The token is not proof of the mailbox:
  // TeamService.invite returns it to the inviter and the Team page lists it
  // under Pending invites. So any workspace admin could invite an allowlisted
  // address that has no account yet and claim it here. An allowlisted
  // address gets its account from the operator before it goes on the list.
  // The answer is the existing-account answer, word for word, so the token
  // holder cannot tell an allowlisted address from one that has an account.
  // An existing account still accepts an invite through acceptInviteAction.
  if (isPlatformAdmin(email)) {
    void reportError(new Error('Invite sign-up refused for a platform-admin address'), {
      tag: 'team.invite_signup.platform_admin_address',
      level: 'warning',
      organizationId: invite.organization_id as string,
    });
    return { ok: false, result: err('conflict', INVITE_ACCOUNT_EXISTS_COPY) };
  }

  return {
    ok: true,
    invite: { id: invite.id as string, organization_id: invite.organization_id as string },
    email,
  };
}

const sendInviteSignupCodeSchema = z.object({ token: z.string().min(1) });

/**
 * Sends the six-digit code that confirms an invite sign-up to the invite's
 * address, and answers the challenge that goes with it. The invite is checked
 * as acceptInviteWithSignupAction checks it, in the same order with the same
 * answers, and no code is sent for an invite it refuses; then the send limits;
 * then the email. The answer says nothing the invite page does not (the
 * address is on the page already). The code is in the email only.
 */
export async function sendInviteSignupCodeAction(input: {
  token: string;
}): Promise<ActionResult<{ challenge: string; expiresAt: number }>> {
  const parsed = sendInviteSignupCodeSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return unexpectedActionError(e, 'actions.team.invite_signup', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }

  const start = await checkInviteForSignup(admin, parsed.data.token);
  if (!start.ok) return start.result;

  const sent = await sendInviteSignupCode({ admin, invite: start.invite, email: start.email });
  if (!sent.ok) {
    return sent.kind === 'rate_limited'
      ? err('rate_limited', INVITE_CODE_LIMIT_COPY)
      : err('internal_error', INVITE_CODE_SEND_FAILED_COPY);
  }
  return ok({ challenge: sent.challenge, expiresAt: sent.expiresAt });
}

/**
 * Combined sign-up + invite-acceptance flow.
 *
 * Public signup is disabled. A brand-new auth user is created in this app in
 * three places, each gated: here (a single-use invite token AND the code
 * emailed to the invited address), Platform > Provision
 * (createOrgForCustomerAction in actions/platform-admin.ts, platform
 * admins only) and the B2B portal invite (CustomersService.inviteUser in
 * services/customers.ts, customers:manage). The action:
 *   1. Checks the invite (checkInviteForSignup).
 *   2. Checks the emailed code for this invite and this invite's address
 *      (sendInviteSignupCodeAction sends it), before any account is made.
 *   3. Creates a Supabase auth user via the admin client (bypasses the
 *      org-level `enable_signup=false` setting because invites are gated by
 *      a single-use token and the mailbox's code).
 *   4. Signs that user in via password (so the cookie session is set).
 *   5. Calls acceptInviteWithToken to add the membership + warehouse
 *      assignment + audit log.
 */
export async function acceptInviteWithSignupAction(input: {
  token: string;
  password: string;
  fullName?: string;
  code?: string;
  challenge?: string;
}): Promise<ActionResult<{ organizationId: string }>> {
  const parsed = acceptInviteWithSignupSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    // Only a server without the service-role key throws here: the invitee
    // reads that the feature is not set up, never the setting (S31).
    return unexpectedActionError(e, 'actions.team.invite_signup', {
      message: NOT_SET_UP_MESSAGE,
      level: 'warning',
    });
  }

  // 1. The invite.
  const start = await checkInviteForSignup(admin, parsed.data.token);
  if (!start.ok) return start.result;
  const { invite, email } = start;

  // 2. The emailed code, before any account is made.
  const confirmed = await confirmInviteSignupCode({
    inviteId: invite.id,
    email,
    code: parsed.data.code,
    challenge: parsed.data.challenge,
  });
  if (!confirmed.ok) {
    if (confirmed.kind === 'rate_limited') return err('rate_limited', INVITE_CODE_LIMIT_COPY);
    return err(
      'validation_error',
      confirmed.kind === 'expired' ? INVITE_CODE_EXPIRED_COPY : INVITE_CODE_INVALID_COPY,
    );
  }

  // 3. Create the auth user (admin path bypasses enable_signup=false).
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password: parsed.data.password,
    email_confirm: true,
    user_metadata: parsed.data.fullName ? { full_name: parsed.data.fullName } : {},
  });
  if (createErr || !created?.user) {
    // GoTrue's refusal in plain words, read by its code only (the reset's
    // classifier, auth-error-classify.ts), never its text (S31): a password the
    // provider's rules or breach check refuse says the reset's sentences; an
    // address that got an account since the check above says the
    // existing-account answer; anything else is reported and says the fixed
    // sentence.
    const code = (createErr as { code?: unknown } | null)?.code;
    if (code === 'email_exists' || code === 'user_already_exists') {
      return err('conflict', INVITE_ACCOUNT_EXISTS_COPY);
    }
    const refusal = classifyPasswordUpdateError(createErr);
    if (refusal?.kind === 'weak') {
      return err(
        'validation_error',
        refusal.breached ? PASSWORD_BREACHED_COPY : PASSWORD_RULES_COPY,
      );
    }
    return unexpectedActionError(
      createErr ?? new Error('createUser returned no user'),
      'actions.team.invite_signup',
      { organizationId: invite.organization_id as string },
    );
  }

  // 4. Optionally create a user_profiles row matching the new auth user. The
  //    schema may already have a trigger that does this; the upsert is safe.
  await admin
    .from('user_profiles')
    .upsert(
      {
        id: created.user.id,
        email,
        full_name: parsed.data.fullName ?? null,
      },
      { onConflict: 'id' },
    );

  // 5. Sign the user in so subsequent server actions have a session cookie.
  const supabase = await createClient({
    rememberSession: true,
    userAgent: (await headers()).get('user-agent'),
  });
  const { error: signInErr } = await supabase.auth.signInWithPassword({
    email,
    password: parsed.data.password,
  });
  if (signInErr) {
    return unexpectedActionError(signInErr, 'actions.team.invite_signup', {
      organizationId: invite.organization_id as string,
    });
  }

  // 6. Accept the invite (creates membership + assignment + audits).
  try {
    const result = await acceptInviteWithToken(parsed.data.token, created.user.id);
    revalidatePath('/dashboard');
    return ok({ organizationId: result.organizationId });
  } catch (e) {
    return toResult(e);
  }
}

