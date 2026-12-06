import 'server-only';

import { randomBytes } from 'node:crypto';

import { z } from 'zod';

import { checkPlatformAdmin, isPlatformAdmin } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { cancelEmailChangeAfterPasswordSet } from '@/server/services/email-change';
import { broadcastEndedSessions } from '@/server/services/sessions';

import { recordPlatformAudit } from './audit';
import {
  findMemberInOrganization,
  readAccountSessions,
  SESSION_REF_LENGTH,
  type MemberSessionHandle,
} from './member-security';
import { revokeAllSessionsForUser } from './sessions';
import { sendPasswordResetForUser } from './users';

import { isUuid } from '@stockpilot/core';

/**
 * THE CONSOLE'S SESSION TOOLS (security tools part 5, stage 5, release
 * S5-R2b; design 3.2 T2 and T3): pressed by hand by the platform admin on one
 * member's security details (components/platform/member-session-tools.tsx),
 * never by anything automatic. Three presses:
 *
 *   endOneMemberSession        T2a: end ONE session of the member.
 *   endAllMemberSessions       T2b: end every session of the member.
 *   forceMemberPasswordReset   T3:  replace the password with one nobody
 *                              knows, end every session, send the reset email.
 *
 * EVERY PRESS, IN THIS ORDER, each step only after the one before it; nothing
 * is written and no Auth admin change is made until all of 1 to 7 passed:
 *   1. checkPlatformAdmin({ requireStepUp: true }): the allowlisted, verified
 *      account on a session whose authenticator code is at most 15 minutes
 *      old, no passkey bridge. A stale code answers `not_authorized` with
 *      `stepUp`, so the dialog asks for the code in place and presses again.
 *      The actor is the pair Auth verified, and must be the session's account.
 *   2. The input: both ids are uuids; T2a's row handle is a ref of 8 hex
 *      characters and a time; T2b and T3 carry the typed address.
 *   3. The admin's own account is refused (before anything is read).
 *   4. The member is an accepted member of the organization the view was
 *      opened from, not an act-as seat (the view's own lookup).
 *   5. The account's address as AUTH has it (never the profile column, which
 *      can differ for an older account), read for the SAME id the press acts on; an
 *      allowlisted address is refused (ruling M4, account-status.ts's rule).
 *   6. T2b and T3: the address the admin TYPED is that address (trimmed,
 *      case aside). The reset email of T3 goes to that same address, as read
 *      here and checked in this press: the profile's column is not read.
 *   7. The database has migration 0485 (its list function answers): T2a reads
 *      the list anyway; T2b and T3 ask, because the words they record are
 *      0485's and an older database would refuse the record after the press.
 * Then the press itself, its ONE platform_admin_audit row (never a row in
 * the automatic response record: ruling M1), and the answer. A record that
 * could not be written is said (`recorded: false`), never hidden.
 *
 * WHAT NEVER LEAVES THE SERVER: a session's full id. A press names its row by
 * the row's first 8 characters and its sign-in time (both shown on the row);
 * the account's list is read again here and the one session matching both is
 * the one ended, or none. Only those 8 characters are ever recorded or
 * answered (ruling M3). No address, agent, device name or session id goes
 * into an error report or a log line: a failure is reported by its step and
 * its code only (ruling S5).
 *
 * ENDING A SESSION (M5): the session can no longer be renewed. A device that
 * already holds an access token keeps it until it expires (the project's JWT
 * expiry, a setting not readable here); a tab that is open and listening is told at
 * once and checks with Auth before it signs out.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** Why a press did not act, or did not finish. */
export type SessionToolRefusal =
  /** The console's gate said no; with `stepUp`, a fresh code would do. */
  | 'not_authorized'
  /** An id, the row handle or the typed address is malformed. */
  | 'invalid'
  /** The target is a platform administrator (allowlisted), or the admin's own account. */
  | 'protected_admin'
  /** Not an accepted member of the organization the view was opened from. */
  | 'not_member'
  /** A read before the change failed: nothing was changed. */
  | 'not_checked'
  /** The account has no address to confirm with. */
  | 'no_email'
  /** The typed address is not the account's sign-in address. */
  | 'email_mismatch'
  /** The database is older than migration 0485 (the function is missing). */
  | 'not_available'
  /** T2a: no single session of the account matches the row any more. */
  | 'session_not_listed'
  /** T2a: the database ended nothing: the session had already ended. */
  | 'already_ended'
  /** T2a: the session's row was busy (a 2 s lock wait): nothing ended. */
  | 'busy'
  /** The end itself was refused (an error answer): nothing ended. */
  | 'end_failed'
  /** The end got NO ANSWER (timeout, network): it may or may not have happened. */
  | 'end_unknown'
  /** T2a: the database's answer named another account. Reported, not recorded. */
  | 'other_account'
  /** T3: Auth refused the password step (an error answer): nothing was changed. */
  | 'password_not_replaced'
  /** T3: the password step got NO ANSWER: it may or may not have happened. */
  | 'password_unknown';

export interface SessionToolRefused {
  ok: false;
  code: SessionToolRefusal;
  /** With `not_authorized`: the admin's code is stale; a fresh one would do. */
  stepUp?: true;
  /** With `end_unknown` and `password_unknown`: whether the attempt's record was written. */
  recorded?: boolean;
}

export type EndOneSessionResult = { ok: true; recorded: boolean } | SessionToolRefused;

export type EndAllSessionsResult =
  | {
      ok: true;
      /** How many sessions ended. None ended is answered, and not recorded. */
      ended: number;
      recorded: boolean;
    }
  | SessionToolRefused;

/** What T3 did, step by step (step 1 always, or it answers `password_not_replaced` or `password_unknown`). */
export interface ForcedResetSteps {
  passwordReplaced: true;
  /** Every session of the account is ended (checked again when the end step failed). */
  sessionsEnded: boolean;
  /**
   * How many sessions the account had when the press began (the list read
   * before the password step: Auth's own password update ends them, so the
   * end step alone would count none). Null: not known (the list could not be
   * read, and the end step counted none).
   */
  sessionsCount: number | null;
  /** The list's cap was reached: the account had `sessionsCount` or more. */
  sessionsCapped: boolean;
  /** The end step itself answered, so open tabs were told. False: they sign out the next time they load a page. */
  devicesTold: boolean;
  /** With `sessionsEnded` false: how many remain (null: could not be checked). */
  sessionsRemaining: number | null;
  resetEmailSent: boolean;
}

export type ForceResetResult =
  { ok: true; steps: ForcedResetSteps; email: string; recorded: boolean } | SessionToolRefused;

type Tool = 'end_one' | 'end_all' | 'force_reset';

const uuid = z
  .string()
  .max(36)
  .refine((v) => isUuid(v));

const oneInput = z
  .object({
    organizationId: uuid,
    userId: uuid,
    session: z
      .object({
        ref: z.string().regex(/^[0-9a-f]{8}$/),
        signedInAt: z.string().min(1).max(64).nullable(),
      })
      .strict(),
  })
  .strict();

const accountInput = z
  .object({
    organizationId: uuid,
    userId: uuid,
    confirmEmail: z.string().max(320),
  })
  .strict();

/** The functions' "older than 0485" answers: Postgres's and PostgREST's. */
const FUNCTION_MISSING = new Set(['42883', 'PGRST202']);

function codeOf(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { code?: unknown; status?: unknown };
  if (typeof e.code === 'string' && e.code.length > 0) return e.code;
  if (typeof e.status === 'number') return String(e.status);
  return null;
}

/**
 * A database function's failed answer: a REFUSAL when the database itself
 * answered (its error carries a SQLSTATE or PostgREST code: the statement did
 * not commit), NO ANSWER otherwise (timeout, network failure, abort: the
 * statement may or may not have run).
 */
export function databaseAnswered(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0;
}

/**
 * Auth's failed answer: a REFUSAL only for a 4xx answer (Auth looked at the
 * request and said no; 408 is a timeout, not a refusal). A 5xx, a gateway
 * answer, a retryable fetch error or no status at all is NO ANSWER: Auth may
 * have committed before it failed.
 */
export function authRefused(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
}

/** Report one failed step, once, by its tool, its step and its code only. */
function reportToolFailure(tool: Tool, step: string, error: unknown): void {
  const code = codeOf(error);
  void reportError(
    new Error(`platform session tools: ${tool} ${step} failed (${code ?? 'no code'})`),
    { tag: 'platform.session-tools', level: 'warning', extra: { tool, step, code } },
  );
}

const normalEmail = (email: string) => email.trim().toLowerCase();

const refused = (code: SessionToolRefusal): SessionToolRefused => ({ ok: false, code });

/**
 * A press that got NO ANSWER from the step that changes things: the ONE
 * record of the attempt, so the incident trail shows the press, saying only
 * that the outcome is not known and which step it was.
 */
async function recordUnknown(
  gated: { actor: { userId: string; email: string } },
  action: 'user_sessions_ended' | 'user_password_reset_forced',
  organizationId: string,
  userId: string,
  step: 'end_one' | 'end_all' | 'password',
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  return recordPlatformAudit({
    actorUserId: gated.actor.userId,
    actorEmail: gated.actor.email,
    action,
    targetOrganizationId: organizationId,
    targetUserId: userId,
    detail: { outcome: 'unknown', step, ...extra },
  });
}

/** Step 1: the console's gate with a fresh code, and the verified actor. */
async function gate(): Promise<
  { ok: true; actor: { userId: string; email: string } } | SessionToolRefused
> {
  const check = await checkPlatformAdmin({ requireStepUp: true });
  if (!check.ok) {
    return check.reason === 'aal2_required'
      ? { ok: false, code: 'not_authorized', stepUp: true }
      : refused('not_authorized');
  }
  // The actor is the pair Auth verified, and it must be the session's account.
  if (!check.verifiedUserId || check.verifiedUserId !== check.session.userId) {
    return refused('not_authorized');
  }
  if (!check.verifiedEmail) return refused('not_authorized');
  return {
    ok: true,
    actor: { userId: check.verifiedUserId.toLowerCase(), email: check.verifiedEmail },
  };
}

interface Target {
  admin: Admin;
  /** The account's address as Auth has it (null: none). */
  authEmail: string | null;
}

/** Steps 3 to 5: not the admin, a member of the organization, not allowlisted (by Auth's address). */
async function checkTarget(
  tool: Tool,
  actorId: string,
  organizationId: string,
  userId: string,
): Promise<({ ok: true } & Target) | SessionToolRefused> {
  // The admin's own account, before anything is read.
  if (userId === actorId) return refused('protected_admin');

  let admin: Admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    reportToolFailure(tool, 'client', e);
    return refused('not_checked');
  }

  try {
    const found = await findMemberInOrganization(admin, organizationId, userId);
    if (found === null) return refused('not_member');
  } catch (e) {
    reportToolFailure(tool, 'membership', e);
    return refused('not_checked');
  }

  // Auth's own address for the SAME id the press acts on (ruling M4).
  let authEmail: string | null;
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error || !data?.user) {
      reportToolFailure(tool, 'account', error);
      return refused('not_checked');
    }
    authEmail = data.user.email ?? null;
  } catch (e) {
    reportToolFailure(tool, 'account', e);
    return refused('not_checked');
  }
  // Every allowlisted account: no peer platform admin, and never the last one.
  if (isPlatformAdmin(authEmail)) return refused('protected_admin');

  return { ok: true, admin, authEmail };
}

/** Step 6: the typed address is the account's sign-in address. */
function checkTypedEmail(typed: string, authEmail: string | null): SessionToolRefused | null {
  if (!authEmail || normalEmail(authEmail).length === 0) return refused('no_email');
  if (normalEmail(typed) !== normalEmail(authEmail)) return refused('email_mismatch');
  return null;
}

/**
 * T2b and T3, before their first write: migration 0485 is in place, and the
 * account's sessions are counted from the same read (T3 needs the count
 * from BEFORE its password step). Their own
 * functions are older (0308, Auth's admin update), but the words they record
 * are 0485's, so on an older database they would act and then fail to record.
 * 0485's list function answers for it: missing (42883, PGRST202) refuses
 * `not_available`, reported. Any other failure of this read does not stop
 * the press (the press does not need the list); the count is then null.
 */
async function checkToolsInPlace(
  tool: Tool,
  admin: Admin,
  userId: string,
): Promise<{ refused: SessionToolRefused | null; before: SessionsBefore | null }> {
  const probe = await readAccountSessions(admin, userId);
  if (probe.ok) {
    return { refused: null, before: { count: probe.sessions.length, capped: probe.capped } };
  }
  if (probe.code === null || !FUNCTION_MISSING.has(probe.code)) {
    return { refused: null, before: null };
  }
  reportToolFailure(tool, 'not_in_place', { code: probe.code });
  return { refused: refused('not_available'), before: null };
}

/** The account's sessions as the list read them before any change. */
interface SessionsBefore {
  count: number;
  capped: boolean;
}

/**
 * T2a: end ONE session of a member. The press names the row (its ref and
 * sign-in time); the session is found in the account's list read again here,
 * then ended by admin_revoke_session(session, account), which ends it only if
 * it is that account's and answers the account (null: nothing ended).
 */
export async function endOneMemberSession(raw: unknown): Promise<EndOneSessionResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = oneInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const userId = parsed.data.userId.toLowerCase();
  const handle: MemberSessionHandle = parsed.data.session;

  const target = await checkTarget('end_one', gated.actor.userId, organizationId, userId);
  if (!target.ok) return target;

  // The account's list again: a session that is not in it is never ended.
  const listed = await readAccountSessions(target.admin, userId);
  if (!listed.ok) {
    reportToolFailure('end_one', 'list', { code: listed.code });
    if (listed.code !== null && FUNCTION_MISSING.has(listed.code)) return refused('not_available');
    if (listed.code === '55P03') return refused('busy');
    return refused('not_checked');
  }
  const matches = listed.sessions.filter(
    (s) => s.row.ref === handle.ref && s.row.signedInAt === handle.signedInAt,
  );
  const only = matches.length === 1 ? matches[0] : undefined;
  if (!only || !isUuid(only.id)) return refused('session_not_listed');
  const sessionId = only.id;

  // No answer from the database: the end may or may not have happened. One
  // record of the attempt; the answer says so (never "nothing was changed").
  const unknownEndOne = async (): Promise<SessionToolRefused> => ({
    ok: false,
    code: 'end_unknown',
    recorded: await recordUnknown(gated, 'user_sessions_ended', organizationId, userId, 'end_one', {
      session: sessionId.slice(0, SESSION_REF_LENGTH),
    }),
  });

  let answer: unknown;
  try {
    const { data, error } = await target.admin.rpc('admin_revoke_session', {
      p_session_id: sessionId,
      p_user_id: userId,
    });
    if (error) {
      reportToolFailure('end_one', 'end', error);
      const code = codeOf(error);
      if (code === '55P03') return refused('busy');
      if (code !== null && FUNCTION_MISSING.has(code)) return refused('not_available');
      if (databaseAnswered(error)) return refused('end_failed');
      return await unknownEndOne();
    }
    answer = data;
  } catch (e) {
    reportToolFailure('end_one', 'end', e);
    return await unknownEndOne();
  }
  // Null: nothing was ended (already gone, or not that account's). No message, no record.
  if (answer === null || answer === undefined) return refused('already_ended');
  if (typeof answer !== 'string' || answer.toLowerCase() !== userId) {
    reportToolFailure('end_one', 'answer', { code: 'other_account' });
    return refused('other_account');
  }

  // Only now: that device's tab, if open and listening, checks with Auth and
  // signs out. It names the ended session only (a dead id is not a handle).
  await broadcastEndedSessions(userId, [sessionId], '');

  const recorded = await recordPlatformAudit({
    actorUserId: gated.actor.userId,
    actorEmail: gated.actor.email,
    action: 'user_sessions_ended',
    targetOrganizationId: organizationId,
    targetUserId: userId,
    detail: { scope: 'one', session: sessionId.slice(0, SESSION_REF_LENGTH) },
  });
  return { ok: true, recorded };
}

/**
 * T2b: end EVERY session of a member (revokeAllSessionsForUser, migration
 * 0308's function, which also tells the account's open tabs). The password is
 * not changed. None ended is answered and not recorded.
 */
export async function endAllMemberSessions(raw: unknown): Promise<EndAllSessionsResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = accountInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const userId = parsed.data.userId.toLowerCase();

  const target = await checkTarget('end_all', gated.actor.userId, organizationId, userId);
  if (!target.ok) return target;
  const typed = checkTypedEmail(parsed.data.confirmEmail, target.authEmail);
  if (typed) return typed;
  const inPlace = await checkToolsInPlace('end_all', target.admin, userId);
  if (inPlace.refused) return inPlace.refused;

  let ended: { ok: boolean; sessionIds: string[]; noAnswer?: boolean };
  try {
    ended = await revokeAllSessionsForUser(userId);
  } catch (e) {
    reportToolFailure('end_all', 'end', e);
    ended = { ok: false, sessionIds: [], noAnswer: true };
  }
  // A failed end is reported by revokeAllSessionsForUser itself. An error
  // answer means nothing ended; NO ANSWER means it may have.
  if (!ended.ok) {
    if (!ended.noAnswer) return refused('end_failed');
    return {
      ok: false,
      code: 'end_unknown',
      recorded: await recordUnknown(
        gated,
        'user_sessions_ended',
        organizationId,
        userId,
        'end_all',
      ),
    };
  }
  const count = ended.sessionIds.length;
  if (count === 0) return { ok: true, ended: 0, recorded: false };

  const recorded = await recordPlatformAudit({
    actorUserId: gated.actor.userId,
    actorEmail: gated.actor.email,
    action: 'user_sessions_ended',
    targetOrganizationId: organizationId,
    targetUserId: userId,
    detail: { scope: 'all', count },
  });
  return { ok: true, ended: count, recorded };
}

/**
 * A new password nobody knows: 32 bytes from the operating system's secure
 * random source (43 characters of base64url), and a fixed tail that meets
 * any character rule the project's Auth settings may set (a lower-case and
 * an upper-case letter, a digit, a symbol). 47 characters, inside Auth's
 * 72-byte limit. It goes straight into Auth's admin update and is kept
 * nowhere: no variable outlives that call, and it is never logged, reported,
 * recorded or answered.
 */
function unknowablePassword(): string {
  return `${randomBytes(32).toString('base64url')}aA1!`;
}

/**
 * T3: sign the member out everywhere and require a new password, in this
 * order, each step's failure answered as it is (the sessions are counted from
 * the list read BEFORE step 1, because Auth's admin password update itself
 * ends every session of the account):
 *   1. replace the password with one nobody knows (Auth's admin update), so
 *      the old password stops working. If Auth REFUSES it, NOTHING else is
 *      done and nothing is recorded. If it gives NO ANSWER, nothing else is
 *      done, ONE record of the attempt says the outcome is unknown, and the
 *      answer says it may or may not have happened;
 *   2. end every session (as T2b; a failure is checked by reading the list
 *      again, so the answer says how many remain, or that none do);
 *   3. send the password-reset email (sendPasswordResetForUser, the console's
 *      "Send password reset", without its own record) to the sign-in address
 *      read and checked in this press, so the member can set a new password
 *      from the link.
 * One record, `user_password_reset_forced`, says which steps happened.
 *
 * The account's authenticator, passkeys and recovery codes are not touched:
 * the reset asks for its second step as any reset does.
 */
export async function forceMemberPasswordReset(raw: unknown): Promise<ForceResetResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = accountInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const userId = parsed.data.userId.toLowerCase();

  const target = await checkTarget('force_reset', gated.actor.userId, organizationId, userId);
  if (!target.ok) return target;
  const typed = checkTypedEmail(parsed.data.confirmEmail, target.authEmail);
  if (typed) return typed;
  const authEmail = target.authEmail ?? '';
  const inPlace = await checkToolsInPlace('force_reset', target.admin, userId);
  if (inPlace.refused) return inPlace.refused;
  const before = inPlace.before;

  // 1. The password.
  let replaced = false;
  let answered = false;
  try {
    const { error } = await target.admin.auth.admin.updateUserById(userId, {
      password: unknowablePassword(),
    });
    if (error) {
      reportToolFailure('force_reset', 'password', error);
      answered = authRefused(error);
    } else {
      replaced = true;
    }
  } catch (e) {
    reportToolFailure('force_reset', 'password', e);
  }
  if (!replaced) {
    if (answered) return refused('password_not_replaced');
    return {
      ok: false,
      code: 'password_unknown',
      recorded: await recordUnknown(
        gated,
        'user_password_reset_forced',
        organizationId,
        userId,
        'password',
      ),
    };
  }

  // 2. Every session (a failure is reported by revokeAllSessionsForUser itself).
  let stepEnded = false;
  let stepCount = 0;
  try {
    const ended = await revokeAllSessionsForUser(userId);
    stepEnded = ended.ok;
    stepCount = ended.ok ? ended.sessionIds.length : 0;
  } catch (e) {
    reportToolFailure('force_reset', 'sessions', e);
  }
  let sessionsEnded = stepEnded;
  let sessionsRemaining: number | null = null;
  if (!stepEnded) {
    // Not told, so look: Auth's password update may have ended them already.
    const now = await readAccountSessions(target.admin, userId);
    if (now.ok) {
      sessionsEnded = now.sessions.length === 0;
      sessionsRemaining = sessionsEnded ? null : now.sessions.length;
    }
  }
  // The count when the press began: the earlier read, or the end step's own.
  const sessionsCount = before
    ? Math.max(before.count, stepCount)
    : stepCount > 0
      ? stepCount
      : null;
  const sessionsCapped = before?.capped === true && sessionsCount === before.count;

  // A pending email change ends with the old password (docket S121 N2): the
  // Auth server keeps its address, which whoever knew the old password may
  // have chosen. Never throws; a failure is reported by the call itself and
  // changes nothing below; its answer goes into the record.
  const emailChange = await cancelEmailChangeAfterPasswordSet({
    userId,
    reason: 'password_reset_forced',
  });

  // 3. The reset email, to the address read and checked above.
  let resetEmailSent = false;
  try {
    const sent = await sendPasswordResetForUser({
      targetUserId: userId,
      actorUserId: gated.actor.userId,
      actorEmail: gated.actor.email,
      recordAudit: false,
      email: authEmail,
    });
    resetEmailSent = sent.ok;
    if (!sent.ok) reportToolFailure('force_reset', 'email', { code: sent.reason });
  } catch (e) {
    reportToolFailure('force_reset', 'email', e);
  }

  const steps: ForcedResetSteps = {
    passwordReplaced: true,
    sessionsEnded,
    sessionsCount,
    sessionsCapped,
    devicesTold: stepEnded,
    sessionsRemaining,
    resetEmailSent,
  };
  const recorded = await recordPlatformAudit({
    actorUserId: gated.actor.userId,
    actorEmail: gated.actor.email,
    action: 'user_password_reset_forced',
    targetOrganizationId: organizationId,
    targetUserId: userId,
    detail: {
      password_replaced: true,
      sessions_ended: sessionsEnded,
      sessions_count: sessionsCount,
      sessions_capped: sessionsCapped,
      sessions_remaining: sessionsRemaining,
      devices_told: stepEnded,
      reset_email_sent: resetEmailSent,
      email_change: emailChange,
    },
  });
  return { ok: true, steps, email: authEmail, recorded };
}
