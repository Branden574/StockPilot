import 'server-only';

import { z } from 'zod';

import { checkPlatformAdmin, isPlatformAdmin } from '@/lib/auth/platform-admin';
import { carriesBridgeName } from '@/lib/auth/passkey-bridge-name';
import { accountIdHash } from '@/lib/auth/passkey-bridge';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { removeFactors, type FactorRemoval } from '@/server/security/account-factors';
import { sendPlatformAccessRecoveredEmail } from '@/server/security/platform-recovery-email';
import { emitAuthAudit, resolveDefaultOrgAndRole } from '@/server/services/auth-audit';

import { recordPlatformAudit } from './audit';
import { revokeAllSessionsForUser } from './sessions';

import { isUuid } from '@stockpilot/core';

/**
 * RECOVER ACCOUNT ACCESS: the rule is that when a person can no longer pass
 * the code step, a platform administrator can clear the account's
 * authenticators, so the person signs in with their password and sets up
 * again. Pressed by hand on the console's Users tab, never by anything
 * automatic.
 *
 * EVERY PRESS, IN THIS ORDER, each step only after the one before it; nothing
 * is changed until all of 1 to 6 passed:
 *   1. checkPlatformAdmin({ requireStepUp: true }): the same gate as the
 *      console's most sensitive presses (account disable, the session tools):
 *      an allowlisted, verified account on a session whose authenticator code
 *      is at most 15 minutes old, no passkey bridge. A stale code answers
 *      `not_authorized` with `stepUp`, so the dialog asks for the code in
 *      place and presses again. The actor is the pair Auth verified.
 *   2. The input: the account id is a uuid, the typed address a string.
 *   3. The administrator's own account is refused, before anything is read.
 *   4. The per-administrator limit: 5 presses in 15 minutes, closed (a
 *      limiter that cannot answer refuses).
 *   5. The account's address as AUTH has it, read for the id the press acts
 *      on; an allowlisted address is refused (a platform administrator's
 *      account is never recovered here).
 *   6. The typed address is that address (trimmed, case aside).
 *   7. What the account has is read: its authenticators at Auth and its
 *      active passkeys. None of either: answered, and NOTHING is changed (no
 *      sign-out, no email, no record).
 * Then the recovery, in this order:
 *   a. the passkey records (passkey_remove_all, reason 'support', which also
 *      deletes the passkey bridge row), only when the account had a passkey or
 *      a factor carrying the bridge's reserved name. When it is refused,
 *      nothing else is changed.
 *   b. the authenticators at Auth: removeFactors (server/security/
 *      account-factors.ts), the SAME removal a used recovery code runs, the
 *      bridge's own factor included. When no authenticator could be removed
 *      AND the passkey records did not change either (none removed, or no
 *      removal ran), the press stops there: nothing is signed out, deleted,
 *      mailed or recorded. When the passkey records DID change but no
 *      authenticator could be removed, the press goes on (the passkeys are
 *      already gone; stopping would hide that), with `authenticatorLeft`
 *      true: sessions are ended and both records are written, but NO email
 *      is sent (step e) and the answer says so.
 *   c. the account's recovery codes, deleted: with no authenticator
 *      they open nothing, and a code issued before the clearing must not
 *      become a way past the authenticator the person sets up next (setting
 *      up recovery codes again also replaces the whole set).
 *   d. every session of the account ended (revokeAllSessionsForUser).
 *   e. the one email to the person (awaited; a failure is reported and
 *      recorded, and never undoes the recovery). NOT sent while an
 *      authenticator is left: it says to sign in with the password and set up
 *      again, which is not true while the person is still asked for a code.
 *      Both records carry email_sent false with email_not_sent_reason
 *      'authenticator_left'; the press that finishes the removal sends the
 *      one email.
 *   f. the records: ONE platform_admin_audit row (the console's trail) and
 *      ONE audit_logs row in the account's own organization (what its
 *      organization's administrators see). Neither holds a secret.
 * A step that failed after the first change is said (`complete: false` in the
 * action's answer), never hidden.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** Presses allowed per administrator in the window. */
export const RECOVERY_PRESSES = 5;
export const RECOVERY_WINDOW_MS = 15 * 60_000;

export type AccountRecoveryRefusal =
  /** The console's gate said no; with `stepUp`, a fresh code would do. */
  | 'not_authorized'
  /** An id or the typed address is malformed. */
  | 'invalid'
  /** The administrator's own account. */
  | 'own_account'
  /** The target is a platform administrator. */
  | 'protected_admin'
  /** The per-administrator limit is spent. */
  | 'rate_limited'
  /** A read before the change failed: nothing was changed. */
  | 'not_checked'
  /** The account has no address to confirm with. */
  | 'no_email'
  /** The typed address is not the account's sign-in address. */
  | 'email_mismatch'
  /** The passkey records could not be removed: nothing else was changed. */
  | 'passkeys_not_removed'
  /** No authenticator could be removed: nothing was signed out. */
  | 'authenticators_not_removed';

export interface AccountRecoveryRefused {
  ok: false;
  code: AccountRecoveryRefusal;
  /** With `not_authorized`: the administrator's code is stale; a fresh one would do. */
  stepUp?: true;
}

/** What the press did, step by step. */
export interface AccountRecoverySteps {
  /** Authenticators removed at Auth (the passkey's own factor and apps; never a factor never set up). */
  authenticatorsRemoved: number;
  /** Passkey records removed (null: not read). */
  passkeysRemoved: number | null;
  /** A verified authenticator (app or the passkey's own factor) could not be removed. */
  authenticatorLeft: boolean;
  /** Unused recovery codes deleted (null: they could not be deleted). */
  recoveryCodesCleared: number | null;
  /** Every session of the account ended. */
  sessionsEnded: boolean;
  emailSent: boolean;
  /** Why no email went: an authenticator is left, or the send failed. Null when it was sent. */
  emailNotSentReason: 'authenticator_left' | 'send_failed' | null;
  /** The console's own record landed. */
  recorded: boolean;
  /** The account's organization log row landed. */
  accountLogged: boolean;
}

export type AccountRecoveryResult =
  | { ok: true; changed: false }
  | { ok: true; changed: true; email: string; steps: AccountRecoverySteps }
  | AccountRecoveryRefused;

const input = z
  .object({
    targetUserId: z
      .string()
      .max(36)
      .refine((v) => isUuid(v)),
    confirmEmail: z.string().max(320),
  })
  .strict();

const refused = (code: AccountRecoveryRefusal): AccountRecoveryRefused => ({ ok: false, code });
const normalEmail = (email: string) => email.trim().toLowerCase();

/** Report one failed step, once, by its step and its code only. */
function reportStep(step: string, error: unknown): void {
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : null;
  void reportError(new Error(`platform account recovery: ${step} failed (${code ?? 'no code'})`), {
    tag: 'platform.account-recovery',
    level: 'warning',
    extra: { step, code },
  });
}

/** A table an older database lacks (before the passkey migration). */
const MISSING = new Set(['PGRST205', '42P01']);
const isMissing = (error: unknown): boolean => {
  const code =
    error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && MISSING.has(code);
};

/** Step 7: what the account has now. Null when it could not be read. */
async function readAuthenticators(
  admin: Admin,
  userId: string,
): Promise<{ verifiedFactors: number; bridgeNamed: boolean; passkeys: number } | null> {
  let verifiedFactors = 0;
  let bridgeNamed = false;
  try {
    const listed = await admin.auth.admin.mfa.listFactors({ userId });
    if (listed.error || !listed.data) throw new Error('list');
    for (const f of listed.data.factors ?? []) {
      if (f.factor_type !== 'totp') continue;
      if (carriesBridgeName(f)) bridgeNamed = true;
      if ((f as { status?: string }).status !== 'unverified') verifiedFactors += 1;
    }
  } catch (e) {
    reportStep('factors_read', e);
    return null;
  }
  let passkeys = 0;
  try {
    const { count, error } = await admin
      .from('member_passkeys')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('removed_at', null);
    if (error) {
      if (!isMissing(error)) {
        reportStep('passkeys_read', error);
        return null;
      }
    } else {
      passkeys = count ?? 0;
    }
  } catch (e) {
    reportStep('passkeys_read', e);
    return null;
  }
  return { verifiedFactors, bridgeNamed, passkeys };
}

/** How many passkey records passkey_remove_all removed, or null when it did not answer with its row. */
function removedCount(data: unknown): number | null {
  const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
  const removed =
    row && typeof row === 'object' ? (row as { removed?: unknown }).removed : undefined;
  return Number.isInteger(removed) ? (removed as number) : null;
}

/** The account's recovery codes (the unused ones are what matters), deleted: how many, or null when that failed. */
async function clearRecoveryCodes(admin: Admin, userId: string): Promise<number | null> {
  try {
    const { data, error } = await admin
      .from('mfa_recovery_codes')
      .delete()
      .eq('user_id', userId)
      .select('id');
    if (error) {
      reportStep('recovery_codes', error);
      return null;
    }
    return Array.isArray(data) ? data.length : 0;
  } catch (e) {
    reportStep('recovery_codes', e);
    return null;
  }
}

export async function recoverAccountAccess(raw: unknown): Promise<AccountRecoveryResult> {
  // 1. The console's gate, with a fresh code.
  const check = await checkPlatformAdmin({ requireStepUp: true });
  if (!check.ok) {
    return check.reason === 'aal2_required'
      ? { ok: false, code: 'not_authorized', stepUp: true }
      : refused('not_authorized');
  }
  if (!check.verifiedUserId || check.verifiedUserId !== check.session.userId) {
    return refused('not_authorized');
  }
  if (!check.verifiedEmail) return refused('not_authorized');
  const actor = { userId: check.verifiedUserId.toLowerCase(), email: check.verifiedEmail };

  // 2. The input.
  const parsed = input.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const userId = parsed.data.targetUserId.toLowerCase();

  // 3. Never the administrator's own account.
  if (userId === actor.userId) return refused('own_account');

  // 4. The per-administrator limit. Closed: a limiter that cannot answer refuses.
  const limit = await checkRateLimit(
    `platform-account-recovery:${actor.userId}`,
    RECOVERY_PRESSES,
    RECOVERY_WINDOW_MS,
    'closed',
  );
  if (!limit.allowed) return refused('rate_limited');

  let admin: Admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    reportStep('client', e);
    return refused('not_checked');
  }

  // 5. The account's address as Auth has it.
  let authEmail: string | null;
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error || !data?.user) {
      reportStep('account', error);
      return refused('not_checked');
    }
    authEmail = data.user.email ?? null;
  } catch (e) {
    reportStep('account', e);
    return refused('not_checked');
  }
  if (isPlatformAdmin(authEmail)) return refused('protected_admin');

  // 6. The typed address is that address.
  if (!authEmail || normalEmail(authEmail).length === 0) return refused('no_email');
  if (normalEmail(parsed.data.confirmEmail) !== normalEmail(authEmail)) {
    return refused('email_mismatch');
  }

  // 7. What the account has. Nothing: nothing is changed.
  const has = await readAuthenticators(admin, userId);
  if (!has) return refused('not_checked');
  if (has.verifiedFactors === 0 && has.passkeys === 0) return { ok: true, changed: false };

  // a. The passkey records, and the bridge row (the same function a used
  // recovery code runs; reason 'support').
  let passkeysRemoved: number | null = null;
  const ranPasskeyRemoval = has.passkeys > 0 || has.bridgeNamed;
  if (ranPasskeyRemoval) {
    try {
      const { data, error } = await admin.rpc('passkey_remove_all', {
        p_user_id: userId,
        p_reason: 'support',
      });
      if (error) {
        reportStep('passkey_remove_all', error);
        return refused('passkeys_not_removed');
      }
      passkeysRemoved = removedCount(data);
    } catch (e) {
      reportStep('passkey_remove_all', e);
      return refused('passkeys_not_removed');
    }
  }

  // b. The authenticators at Auth: the existing removal, the bridge's own
  // factor included.
  const removal: FactorRemoval = await removeFactors(admin, userId);
  const authenticatorsRemoved = removal.methodsRemoved;
  const authenticatorLeft = removal.unchecked || removal.appLeft || removal.passkeyFactorLeft;
  // Nothing changed so far and nothing could be removed: nothing is signed out
  // (the person would be signed out and still asked for a code they cannot give).
  const passkeysChanged = ranPasskeyRemoval && (passkeysRemoved === null || passkeysRemoved > 0);
  if (removal.unenrolled === 0 && !passkeysChanged) {
    void reportError(new Error('platform account recovery: no authenticator removed'), {
      tag: 'platform.account-recovery',
      level: 'error',
      userIdHash: accountIdHash(userId),
      extra: { step: 'factors', unchecked: removal.unchecked, failed: removal.failed },
    });
    return refused('authenticators_not_removed');
  }
  if (authenticatorLeft) {
    void reportError(new Error('platform account recovery: an authenticator was left'), {
      tag: 'platform.account-recovery',
      level: 'error',
      userIdHash: accountIdHash(userId),
      extra: { step: 'factors', unchecked: removal.unchecked, failed: removal.failed },
    });
  }

  // c. The unused recovery codes.
  const recoveryCodesCleared = await clearRecoveryCodes(admin, userId);

  // d. Every session of the account.
  let sessionsEnded = false;
  try {
    sessionsEnded = (await revokeAllSessionsForUser(userId)).ok;
  } catch (e) {
    reportStep('sessions', e);
  }

  // e. The one email. Never throws; never undoes the recovery.
  const emailSent = authenticatorLeft
    ? false
    : await sendPlatformAccessRecoveredEmail(authEmail, userId, {
        signedOutEverywhere: sessionsEnded,
      });
  const emailNotSentReason = emailSent
    ? null
    : authenticatorLeft
      ? ('authenticator_left' as const)
      : ('send_failed' as const);

  // f. The records.
  const detail = {
    scope: 'authenticators_cleared',
    authenticators_removed: authenticatorsRemoved,
    ...(passkeysRemoved === null ? {} : { passkeys_removed: passkeysRemoved }),
    authenticator_left: authenticatorLeft,
    recovery_codes_cleared: recoveryCodesCleared,
    sessions_ended: sessionsEnded,
    email_sent: emailSent,
    ...(emailNotSentReason ? { email_not_sent_reason: emailNotSentReason } : {}),
  };
  const recorded = await recordPlatformAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: 'user_sign_in_method_removed',
    targetUserId: userId,
    detail,
  });
  let accountLogged = false;
  try {
    const { organizationId } = await resolveDefaultOrgAndRole(userId);
    accountLogged = await emitAuthAudit({
      event: 'mfa.recovery.platform_cleared',
      userId,
      organizationId,
      extra: { actor_user_id: actor.userId, ...detail },
    });
  } catch (e) {
    reportStep('account_log', e);
  }

  return {
    ok: true,
    changed: true,
    email: authEmail,
    steps: {
      authenticatorsRemoved,
      passkeysRemoved,
      authenticatorLeft,
      recoveryCodesCleared,
      sessionsEnded,
      emailSent,
      emailNotSentReason,
      recorded,
      accountLogged,
    },
  };
}
