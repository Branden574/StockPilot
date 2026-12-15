import 'server-only';

import { accountIdHash } from '@/lib/auth/account-id-hash';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * The app's permission to confirm a factor.
 *
 * Before the server asks the sign-in service to confirm a factor it
 * enrolled, it writes a short-lived, one-use permission naming that factor
 * and its account (public.factor_confirm_permissions); the confirmation is
 * then made only while the permission is live, and the database removes it
 * when it is used. The server removes what is left after the answer.
 *
 * The service role holds INSERT and DELETE on the table and nothing else (no
 * SELECT, no UPDATE), so a write is a delete of the factor's old row and then
 * an insert; neither asks for the row back. Nothing here throws.
 *
 * A table that is not there (PGRST205 from the API's schema cache, 42P01 from
 * Postgres) answers 'not_installed': the caller goes on without a permission,
 * which keeps every set-up working where the table does not exist yet. Any
 * other failure answers 'failed', and the caller must not ask for the
 * confirmation.
 */

/** How long a permission lives: longer than the span from the write to the confirmation. */
export const FACTOR_CONFIRM_LIFETIME_MS = 90_000;
/** The retention sweep removes rows this long after their expiry. */
const SWEEP_AFTER_EXPIRY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

const MISSING = new Set(['PGRST205', '42P01']);

type Err = { code?: unknown } | null | undefined;
type Filtered = PromiseLike<{ error: Err }> & {
  eq: (column: string, value: string) => Filtered;
  lte: (column: string, value: string) => Filtered;
  lt: (column: string, value: string) => Filtered;
};
/** The table's two privileges as the API reaches them (its types are generated later). */
interface PermissionTable {
  delete: () => Filtered;
  insert: (row: {
    factor_id: string;
    user_id: string;
    expires_at: string;
  }) => PromiseLike<{ error: Err }>;
}
const admin = () =>
  createAdminClient() as unknown as {
    from: (name: 'factor_confirm_permissions') => PermissionTable;
  };

const codeOf = (error: Err): string => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code !== '' ? code : 'none';
};
const isMissing = (error: Err) => MISSING.has(codeOf(error));

export type FactorConfirmWrite = 'written' | 'not_installed' | 'failed';

async function reportWriteFailed(userId: string, step: string, code: string): Promise<void> {
  try {
    const paced = await checkRateLimit(`factor-confirm-report:${userId}`, 1, HOUR_MS, 'closed');
    if (!paced.allowed) return;
    void reportError(new Error('Factor confirmation: the permission was not written'), {
      tag: 'factor_confirm.write_failed',
      level: 'error',
      extra: { userIdHash: accountIdHash(userId), step, code },
    });
  } catch {
    // A report never changes the answer.
  }
}

/** Writes the permission for one factor of one account. Never throws. */
export async function allowFactorConfirm(
  userId: string,
  factorId: string,
): Promise<FactorConfirmWrite> {
  try {
    const now = Date.now();
    // Best effort: this account's expired rows. Its failure changes nothing.
    try {
      await admin()
        .from('factor_confirm_permissions')
        .delete()
        .eq('user_id', userId)
        .lte('expires_at', new Date(now).toISOString());
    } catch {
      // Left for the next write or the retention job.
    }
    const cleared = await admin()
      .from('factor_confirm_permissions')
      .delete()
      .eq('factor_id', factorId);
    if (cleared.error) {
      if (isMissing(cleared.error)) return 'not_installed';
      await reportWriteFailed(userId, 'replace', codeOf(cleared.error));
      return 'failed';
    }
    const written = await admin()
      .from('factor_confirm_permissions')
      .insert({
        factor_id: factorId,
        user_id: userId,
        expires_at: new Date(now + FACTOR_CONFIRM_LIFETIME_MS).toISOString(),
      });
    if (written.error) {
      if (isMissing(written.error)) return 'not_installed';
      await reportWriteFailed(userId, 'insert', codeOf(written.error));
      return 'failed';
    }
    return 'written';
  } catch {
    await reportWriteFailed(userId, 'thrown', 'none');
    return 'failed';
  }
}

/** Removes what is left of a factor's permission after the answer. Best effort; never throws. */
export async function dropFactorConfirm(factorId: string): Promise<void> {
  try {
    await admin().from('factor_confirm_permissions').delete().eq('factor_id', factorId);
  } catch {
    // The row expires on its own.
  }
}

/**
 * One report: the confirmation failed on the service's side after a
 * permission was written (not a wrong code). At most once an hour per account,
 * a hash of the account and a site word, never an id. Never throws.
 */
export async function reportRefusedAfterPermission(userId: string, site: 'set_up'): Promise<void> {
  try {
    const paced = await checkRateLimit(
      `factor-confirm-refused-report:${userId}`,
      1,
      HOUR_MS,
      'closed',
    );
    if (!paced.allowed) return;
    void reportError(new Error('Factor confirmation: refused after the permission was written'), {
      tag: 'factor_confirm_refused_after_permission',
      level: 'error',
      extra: { userIdHash: accountIdHash(userId), site },
    });
  } catch {
    // A report never changes the answer.
  }
}

/**
 * The retention job's step: rows a day past their expiry go. A table that is
 * not there is tolerated (nothing to remove, no report); any other failure is
 * reported (its code only) and answered, never thrown.
 */
export async function sweepFactorConfirmPermissions(): Promise<{ ok: boolean; missing: boolean }> {
  try {
    const cutoff = new Date(Date.now() - SWEEP_AFTER_EXPIRY_MS).toISOString();
    const { error } = await admin()
      .from('factor_confirm_permissions')
      .delete()
      .lt('expires_at', cutoff);
    if (!error) return { ok: true, missing: false };
    if (isMissing(error)) return { ok: false, missing: true };
    await reportError(new Error('Factor confirmation: the retention sweep failed'), {
      tag: 'factor_confirm.sweep_failed',
      level: 'error',
      extra: { code: codeOf(error) },
    });
    return { ok: false, missing: false };
  } catch {
    await reportError(new Error('Factor confirmation: the retention sweep failed'), {
      tag: 'factor_confirm.sweep_failed',
      level: 'error',
      extra: { code: 'none' },
    });
    return { ok: false, missing: false };
  }
}
