/**
 * THE ACCOUNT'S OWN PROFILE ROW, AS A CHECK OF WHETHER IT IS DISABLED: the
 * account check (set-up-inputs-source.ts checkAccountNow) and the check made
 * when the auth server refuses the phone's session (session-refusal.ts).
 * Both read `user_profiles` (`id, disabled_at`) for the account, with its own
 * access token: every account may read its own row, disabled or not
 * (user_profiles_select_self, 0003; `disabled_at` is in the column grant to
 * signed-in users, 0311 and 0402), and the database answers without asking
 * the auth server, so a token whose session the auth server has ended is
 * still read as long as it has not expired.
 *
 * A LEAF: no imports.
 */

/** What the check found (classifyOwnProfileRead). */
export type AccountCheckFinding = 'live' | 'disabled' | 'unknown';

/** A read of the row: `{ data, error }`, as `.maybeSingle()` gives it. */
export interface OwnProfileAnswer {
  data?: unknown;
  error?: unknown;
}

/**
 * The account's own profile row as the check read it: `{ data, error }` from
 * `.maybeSingle()`, or null when no answer came in time.
 *   'live'     the row is this account's and `disabled_at` is null;
 *   'disabled' the row is this account's and `disabled_at` holds a time;
 *   'unknown'  anything else: no answer, an error (a refused or expired
 *              token, a 5xx), no row (a read that did not go out as this
 *              account reads none), another account's row, or a value of
 *              another type. Nothing is decided on it.
 */
export function classifyOwnProfileRead(
  res: OwnProfileAnswer | null | undefined,
  userId: string,
): AccountCheckFinding {
  if (!res || res.error) return 'unknown';
  const row = res.data as { id?: unknown; disabled_at?: unknown } | null | undefined;
  if (!row || typeof row !== 'object' || row.id !== userId) return 'unknown';
  if (row.disabled_at === null) return 'live';
  return typeof row.disabled_at === 'string' && row.disabled_at ? 'disabled' : 'unknown';
}

/**
 * A plain PostgREST answer for the row (a JSON array, read without the
 * client: session-refusal.ts) in `.maybeSingle()`'s shape: a refusal or a
 * body that is not one row or none is an error.
 */
export async function ownProfileAnswer(res: Response): Promise<OwnProfileAnswer> {
  if (!res.ok) return { data: null, error: { status: res.status } };
  let rows: unknown;
  try {
    rows = await res.json();
  } catch {
    return { data: null, error: { unreadable: true } };
  }
  if (!Array.isArray(rows) || rows.length > 1) return { data: null, error: { unexpected: true } };
  return { data: rows[0] ?? null, error: null };
}
