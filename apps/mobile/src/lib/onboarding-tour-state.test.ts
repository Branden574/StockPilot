import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE TOUR READS ITS SAVED STATE FOR THE ACCOUNT THE APP IS OPEN FOR (S69).
 *
 * getTourState (onboarding.ts) reads the account's user_onboarding row. It
 * asks the same questions as the snapshot pull (sync.ts pullSnapshot): whose
 * stored session this is, whether it still owes its authenticator code, and
 * whether the authenticator set-up hold is up. It reads only for an account
 * that is signed in, has entered its code and is not held; otherwise it
 * answers "nothing seen" without a request.
 *
 * Executed against fakes of the stored-session scope, the hold and the
 * Supabase client; the function itself runs as shipped.
 */

const scope = vi.hoisted(() => ({
  live: { orgId: 'org-1' as string | null, userId: 'user-1' as string | null, stepUpOwed: false },
}));
vi.mock('./session-scope', () => ({
  liveOutboxScope: vi.fn(async () => ({ ...scope.live })),
}));

const hold = vi.hoisted(() => ({ value: null as 'owed' | 'unknown' | null }));
const setUpHoldIn = vi.hoisted(() => vi.fn((_userId: string | null | undefined) => hold.value));
vi.mock('./set-up-hold', () => ({ setUpHoldIn }));

const db = vi.hoisted(() => ({
  row: null as { completed_tours: unknown; dismissed_tours: unknown } | null,
  fail: false,
  calls: [] as string[],
}));
const supabaseMock = vi.hoisted(() => ({
  auth: { getUser: vi.fn() },
  from: vi.fn(),
}));
vi.mock('./supabase', () => ({ supabase: supabaseMock }));

beforeEach(() => {
  scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: false };
  hold.value = null;
  db.row = null;
  db.fail = false;
  db.calls = [];
  setUpHoldIn.mockClear();
  supabaseMock.auth.getUser.mockReset();
  supabaseMock.auth.getUser.mockImplementation(async () => ({
    data: { user: { id: scope.live.userId } },
    error: null,
  }));
  supabaseMock.from.mockReset();
  supabaseMock.from.mockImplementation((table: string) => {
    db.calls.push(`from:${table}`);
    const chain = {
      select: (cols: string) => {
        db.calls.push(`select:${cols}`);
        return chain;
      },
      eq: (col: string, value: unknown) => {
        db.calls.push(`eq:${col}=${String(value)}`);
        return chain;
      },
      maybeSingle: async () => {
        if (db.fail) throw new Error('network');
        return { data: db.row, error: null };
      },
    };
    return chain;
  });
});

const NOTHING_SEEN = { completed: {}, dismissed: {} };

describe('getTourState', () => {
  it('an account that has entered its code and is not held: its own row, read once', async () => {
    db.row = {
      completed_tours: { 'mobile-home': { v: 1 } },
      dismissed_tours: { 'mobile-orders': { v: 1 } },
    };
    const { getTourState } = await import('./onboarding');
    await expect(getTourState()).resolves.toEqual({
      completed: { 'mobile-home': { v: 1 } },
      dismissed: { 'mobile-orders': { v: 1 } },
    });
    expect(db.calls).toEqual([
      'from:user_onboarding',
      'select:completed_tours, dismissed_tours',
      'eq:user_id=user-1',
    ]);
    expect(setUpHoldIn).toHaveBeenCalledWith('user-1');
  });

  it('a session that still owes its authenticator code: nothing is read', async () => {
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: true };
    const { getTourState } = await import('./onboarding');
    await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('the authenticator set-up hold is up: nothing is read', async () => {
    for (const held of ['owed', 'unknown'] as const) {
      hold.value = held;
      const { getTourState } = await import('./onboarding');
      await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
    }
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('nobody signed in: nothing is read', async () => {
    scope.live = { orgId: null, userId: null, stepUpOwed: false };
    const { getTourState } = await import('./onboarding');
    await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('a read that fails, or finds no row: nothing seen, as before', async () => {
    const { getTourState } = await import('./onboarding');
    await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
    db.fail = true;
    await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
  });
});
