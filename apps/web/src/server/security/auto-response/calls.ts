import 'server-only';

/**
 * How automatic response's modules call the database (CONTRACT 4,
 * requirements 8 and 9). The functions have no time bound of their own
 * (a statement_timeout set on a function does not bound the call it is in),
 * so every call here has a client time limit, and its fail-safe answer is the
 * caller's: "did not act" for a decision, "not in force" for a restriction.
 *
 * Every call is a plain .rpc(name, args) with no options: supabase-js sends
 * it as a POST to the primary (never `get: true`, never a read replica, where
 * the database's epoch reads as null). This module names no function; each
 * caller writes its own name out, so the guards can see which it is.
 */

/** A database answer, or why there is none. Never a database's text. */
export type AutoResponseCall =
  { ok: true; data: unknown } | { ok: false; failure: AutoResponseCallFailure; code: string };

/**
 * busy: 55P03, a lock waited 2 s (the function's own lock_timeout). timeout:
 * the client's limit passed. missing: the function is not there (42883,
 * PGRST202). not_allowed: 42501. error: anything else.
 */
export type AutoResponseCallFailure = 'busy' | 'timeout' | 'missing' | 'not_allowed' | 'error';

/** A database error's code, as a short code only; never its text. */
export function autoResponseErrorCode(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? (error as { code: unknown }).code
      : null;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : 'no_code';
}

function failureOf(code: string): AutoResponseCallFailure {
  if (code === '55P03') return 'busy';
  if (code === '42501') return 'not_allowed';
  if (code === '42883' || code === 'PGRST202') return 'missing';
  return 'error';
}

/**
 * Runs one call with a time limit: past `ms` its signal is aborted and the
 * answer is a timeout. Never throws.
 */
export async function callAutoResponse(
  ms: number,
  start: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<AutoResponseCall> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('late');
    }, ms);
  });
  try {
    const work = Promise.resolve(start(controller.signal));
    work.catch(() => undefined);
    const answer = await Promise.race([work, late]);
    if (answer === 'late' || controller.signal.aborted) {
      return { ok: false, failure: 'timeout', code: 'timeout' };
    }
    if (answer.error) {
      const code = autoResponseErrorCode(answer.error);
      return { ok: false, failure: failureOf(code), code };
    }
    return { ok: true, data: answer.data };
  } catch (e) {
    if (controller.signal.aborted) return { ok: false, failure: 'timeout', code: 'timeout' };
    return { ok: false, failure: 'error', code: autoResponseErrorCode(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** A step's answer within its time limit, or why there is none. */
export type AutoResponseLimited<T> = { ok: true; value: T } | { ok: false; why: 'late' | 'failed' };

/**
 * Waits for work that has no abort of its own (an Auth read, a session
 * check), at most `ms`: past it the answer is 'late' and the caller goes on
 * without it (the work is left to finish on its own). A rejection is
 * 'failed'. Never throws. The off press awaits nothing but this and
 * callAutoResponse (auto-response.guard.test.ts).
 */
export async function withinAutoResponseLimit<T>(
  ms: number,
  work: PromiseLike<T>,
): Promise<AutoResponseLimited<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; why: 'late' }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, why: 'late' }), Math.max(0, ms));
  });
  const done = Promise.resolve(work).then(
    (value): AutoResponseLimited<T> => ({ ok: true, value }),
    (): AutoResponseLimited<T> => ({ ok: false, why: 'failed' }),
  );
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The platform-admin allowlist as the database takes it (decide and in_force
 * read it at every call, CONTRACT 4 requirement 2): the addresses of the
 * deploy-time list, lowered and trimmed. Null when the list cannot be read;
 * the database then answers cannot_tell for a restriction (not in force,
 * nothing acts). An empty list, or more than 20, is passed as it is: the
 * database answers the same.
 */
export function autoResponseAdminList(read: () => string | undefined): string[] | null {
  let raw: string | undefined;
  try {
    raw = read();
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return [];
  return [
    ...new Set(
      raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/**
 * Whether an allowlist entry is one the database takes as an address (0484's
 * rule in decide and in_force: 3 to 320 characters, and `x@y` with no more
 * than the one `@` and no white space). The database answers cannot_tell for
 * a list holding any entry that is not, so a decision about an account is
 * not asked with one: asking again can never change that answer.
 */
export function autoResponseAdminEntryWellFormed(entry: string): boolean {
  const length = [...entry].length;
  return length >= 3 && length <= 320 && /^[^@\s]+@[^@\s]+$/.test(entry);
}

/** True when the list holds at least one entry the database would not take. */
export function autoResponseAdminListMalformed(list: readonly string[]): boolean {
  return list.some((e) => !autoResponseAdminEntryWellFormed(e));
}
