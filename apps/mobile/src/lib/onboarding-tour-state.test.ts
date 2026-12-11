import { readFileSync } from 'node:fs';
import * as path from 'node:path';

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

const store = vi.hoisted(() => ({ items: new Map<string, string>(), failWrite: false }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => store.items.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      if (store.failWrite) throw new Error('disk');
      store.items.set(k, v);
    },
    removeItem: async (k: string) => {
      store.items.delete(k);
    },
  },
}));

const db = vi.hoisted(() => ({
  row: null as { completed_tours: unknown; dismissed_tours: unknown } | null,
  fail: false,
  /** The answer carries an error (supabase-js resolves; no connection, or refused). */
  answerError: null as { message: string } | null,
  calls: [] as string[],
}));
const supabaseMock = vi.hoisted(() => ({
  auth: { getUser: vi.fn() },
  from: vi.fn(),
}));
vi.mock('./supabase', () => ({ supabase: supabaseMock }));

beforeEach(() => {
  store.items.clear();
  store.failWrite = false;
  scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: false };
  hold.value = null;
  db.row = null;
  db.fail = false;
  db.answerError = null;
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
        if (db.answerError) return { data: null, error: db.answerError };
        return { data: db.row, error: null };
      },
      upsert: async (row: { user_id: unknown }, _opts: unknown) => {
        db.calls.push(`upsert:user_id=${String(row.user_id)}`);
        return { data: null, error: null };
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
    db.fail = false;
    db.answerError = { message: 'TypeError: Network request failed' };
    await expect(getTourState()).resolves.toEqual(NOTHING_SEEN);
  });
});

// The tour's OFFER (mobile-tour.tsx; walk N, step 6: offline, a tour already
// finished was offered again at every cold start).
describe('readTourStateForOffer: a failed read is "could not read", never "nothing seen"', () => {
  it('a read that answers: the row', async () => {
    db.row = { completed_tours: { 'mobile-home': { v: 1 } }, dismissed_tours: {} };
    const { readTourStateForOffer } = await import('./onboarding');
    await expect(readTourStateForOffer()).resolves.toEqual({
      completed: { 'mobile-home': { v: 1 } },
      dismissed: {},
    });
  });

  it('no row yet (a member who never saw a tour): nothing seen', async () => {
    const { readTourStateForOffer } = await import('./onboarding');
    await expect(readTourStateForOffer()).resolves.toEqual(NOTHING_SEEN);
  });

  it('an answer with an error (offline) or a throw: null', async () => {
    const { readTourStateForOffer } = await import('./onboarding');
    db.answerError = { message: 'TypeError: Network request failed' };
    await expect(readTourStateForOffer()).resolves.toBeNull();
    db.answerError = null;
    db.fail = true;
    await expect(readTourStateForOffer()).resolves.toBeNull();
  });

  // N69: "nothing seen" for an account not known yet offered a tour already
  // waved off, once the app opened (the offer was set while the code was
  // still owed or before the account was read, and never read again).
  it('nobody signed in, the code owed, or held: null (offer nothing) without a request', async () => {
    const { readTourStateForOffer } = await import('./onboarding');
    scope.live = { orgId: null, userId: null, stepUpOwed: false };
    await expect(readTourStateForOffer()).resolves.toBeNull();
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: true };
    await expect(readTourStateForOffer()).resolves.toBeNull();
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: false };
    hold.value = 'owed';
    await expect(readTourStateForOffer()).resolves.toBeNull();
    expect(supabaseMock.from).not.toHaveBeenCalled();
  });
});

describe('the tour offer, as the component runs it', () => {
  type Phase = 'idle' | 'offer' | 'running';

  /**
   * The component's offer logic, step by step, in its order: read when due,
   * a failed read leaves it unread, a read that answers offers an unseen
   * tour, and an offer is held off the screen while offline.
   */
  async function screen(seenBefore: boolean) {
    const { readTourStateForOffer, tourOfferHeld, tourSeen, tourStateReadDue } =
      await import('./onboarding');
    db.row = seenBefore
      ? { completed_tours: { 'mobile-home': { v: 1 } }, dismissed_tours: {} }
      : null;
    let phase: Phase = 'idle';
    let stateRead = false;
    let offline = false;
    const reads = () => db.calls.filter((c) => c === 'from:user_onboarding').length;
    return {
      reads,
      /** expo-network's answer; `readFails`: the read fails though the phone looks online. */
      async network(isOffline: boolean, opts: { readFails?: boolean } = {}) {
        offline = isOffline;
        db.answerError =
          isOffline || opts.readFails ? { message: 'TypeError: Network request failed' } : null;
        if (!tourStateReadDue(stateRead, offline)) return;
        const state = await readTourStateForOffer();
        if (state === null) return;
        stateRead = true;
        if (!tourSeen(state, 'mobile-home', 1) && phase === 'idle') phase = 'offer';
      },
      tap() {
        phase = 'running';
      },
      shown: () => phase !== 'idle' && !tourOfferHeld(phase, offline),
      phase: () => phase,
    };
  }

  it('a cold start offline: nothing read, nothing offered; the connection back offers an unseen tour', async () => {
    const s = await screen(false);
    await s.network(true);
    expect(s.reads()).toBe(0);
    expect(s.shown()).toBe(false);
    await s.network(false);
    expect(s.reads()).toBe(1);
    expect(s.phase()).toBe('offer');
    expect(s.shown()).toBe(true);
  });

  it('a tour already finished is never offered, offline or not (the walk saw it offered offline)', async () => {
    const s = await screen(true);
    await s.network(true);
    await s.network(false);
    expect(s.phase()).toBe('idle');
    expect(s.shown()).toBe(false);
  });

  it('a read that fails while thought online offers nothing, and the next connection reads again', async () => {
    const s = await screen(false);
    // expo-network said nothing yet (unknown reads as online); the read failed.
    await s.network(false, { readFails: true });
    expect(s.reads()).toBe(1);
    expect(s.phase()).toBe('idle');
    await s.network(true);
    await s.network(false);
    expect(s.reads()).toBe(2);
    expect(s.phase()).toBe('offer');
  });

  it('read once: later connections read nothing more', async () => {
    const s = await screen(false);
    await s.network(false);
    await s.network(true);
    await s.network(false);
    expect(s.reads()).toBe(1);
  });

  it('an offer made, then the connection lost: held off the screen, and back with the connection', async () => {
    const s = await screen(false);
    await s.network(false);
    expect(s.shown()).toBe(true);
    await s.network(true);
    expect(s.phase()).toBe('offer');
    expect(s.shown()).toBe(false);
    await s.network(false);
    expect(s.shown()).toBe(true);
  });

  it('the Tour button runs the tour offline, as before', async () => {
    const s = await screen(true);
    await s.network(true);
    s.tap();
    expect(s.shown()).toBe(true);
  });

  it('tourSeen: finished or waved off at this version or later', async () => {
    const { tourSeen } = await import('./onboarding');
    expect(tourSeen({ completed: { t: { v: 2 } }, dismissed: {} }, 't', 2)).toBe(true);
    expect(tourSeen({ completed: {}, dismissed: { t: { v: 3 } } }, 't', 2)).toBe(true);
    expect(tourSeen({ completed: { t: { v: 1 } }, dismissed: {} }, 't', 2)).toBe(false);
    expect(tourSeen({ completed: { t: {} }, dismissed: {} }, 't', 1)).toBe(false);
    expect(tourSeen({ completed: {}, dismissed: {} }, 't', 1)).toBe(false);
  });
});

// The component (it imports native modules; vitest cannot render it) runs the
// functions above, in that order.
describe('mobile-tour.tsx runs the offer through them', () => {
  const MOBILE_ROOT = path.resolve(__dirname, '../..');
  const tour = readFileSync(
    path.join(MOBILE_ROOT, 'src/components/onboarding/mobile-tour.tsx'),
    'utf8',
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

  // Mutation caught: the fail-open read back in the offer, or a read offline.
  it('reads with readTourStateForOffer only when due, and a null read offers nothing', () => {
    expect(tour).not.toContain('getTourState');
    expect(tour).toContain('const offline = isOfflineState(useNetworkState());');
    expect(tour).toContain(
      "if (!tourStateReadDue(stateRead, offline)) return; let cancelled = false; void readTourStateForOffer().then((state) => { if (cancelled || state === null) return; setStateRead(true); if (!tourSeen(state, tour.id, tour.version)) setPhase((p) => (p === 'idle' ? 'offer' : p)); });",
    );
    expect(tour).toContain('}, [tour.id, tour.version, stateRead, offline, gateKey]);');
  });

  // Mutation caught: an offer drawn offline, or holding the What's New slot.
  it("an offer held offline is neither drawn nor holds the What's New slot", () => {
    expect(tour).toContain('const offerHeld = tourOfferHeld(phase, offline);');
    expect(tour).toContain("const tourOnScreen = isFocused && phase !== 'idle' && !offerHeld;");
    expect(tour).toContain('useBroadcastTourVisible(tour.id, tourOnScreen);');
    expect(tour).toContain('visible={tourOnScreen && !whatsNewOpen && !updatePromptOpen && !biometricOfferOpen}');
  });
});

// Saving the tour's outcome (mobile-tour.tsx finish): it reads the row before
// it writes it, so it asks the same questions as the reads above. The Stack
// can be on screen while a relaunch still owes the code (RootGate draws the
// navigator while `loading`), and an offer answered then must send nothing.
describe('recordTourOutcome: read and saved only for the account the app is open for', () => {
  it('an account that has entered its code and is not held: its own row, read then saved', async () => {
    const { recordTourOutcome } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    expect(db.calls).toEqual([
      'from:user_onboarding',
      'select:completed_tours, dismissed_tours',
      'eq:user_id=user-1',
      'from:user_onboarding',
      'upsert:user_id=user-1',
    ]);
    expect(setUpHoldIn).toHaveBeenCalledWith('user-1');
    // No user read of its own: the account is the stored session's.
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('a session that still owes its authenticator code: nothing is read or saved', async () => {
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: true };
    const { recordTourOutcome } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    await recordTourOutcome('mobile-home', 1, 'completed');
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('the authenticator set-up hold is up: nothing is read or saved', async () => {
    const { recordTourOutcome } = await import('./onboarding');
    for (const held of ['owed', 'unknown'] as const) {
      hold.value = held;
      await recordTourOutcome('mobile-home', 1, 'completed');
    }
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });

  it('nobody signed in: nothing is read or saved', async () => {
    scope.live = { orgId: null, userId: null, stepUpOwed: false };
    const { recordTourOutcome } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    expect(supabaseMock.from).not.toHaveBeenCalled();
    expect(supabaseMock.auth.getUser).not.toHaveBeenCalled();
  });
});

// N69 (simulator walk C, 2026-12-09): a tour waved off came back after a
// restart. The answer is kept on this phone for the account too, so the offer
// never depends on the server write alone.
describe('the answer is kept on this phone for the account that gave it (N69)', () => {
  it('a waved-off tour is not offered again when the saved row does not have it', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    db.row = null; // the server row was not written (or not yet read back)
    const state = await readTourStateForOffer();
    expect(state).not.toBeNull();
    expect(tourSeen(state!, 'mobile-home', 1)).toBe(true);
  });

  it('a finished tour too, and the saved row still counts', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    await recordTourOutcome('mobile-inventory', 2, 'completed');
    db.row = { completed_tours: {}, dismissed_tours: { 'mobile-orders': { v: 1 } } };
    const state = (await readTourStateForOffer())!;
    expect(tourSeen(state, 'mobile-inventory', 2)).toBe(true);
    expect(tourSeen(state, 'mobile-orders', 1)).toBe(true);
    expect(tourSeen(state, 'mobile-home', 1)).toBe(false);
  });

  it('a newer version of the tour is offered again', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    const state = (await readTourStateForOffer())!;
    expect(tourSeen(state, 'mobile-home', 2)).toBe(false);
  });

  // Review of #1029: the server's older entry hid a newer answer kept here.
  it('the higher version wins per tour, whichever side holds it', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    db.row = {
      completed_tours: { 'mobile-orders': { v: 1 } },
      dismissed_tours: { 'mobile-home': { v: 1 } },
    };
    db.fail = true; // the server write of version 2 fails
    await recordTourOutcome('mobile-home', 2, 'dismissed');
    await recordTourOutcome('mobile-orders', 2, 'completed');
    db.fail = false;
    const state = (await readTourStateForOffer())!;
    expect(tourSeen(state, 'mobile-home', 2)).toBe(true);
    expect(tourSeen(state, 'mobile-orders', 2)).toBe(true);
    expect(state.dismissed['mobile-home']).toEqual({ v: 2 });
    // A newer server entry still wins over an older one kept here.
    db.row = { completed_tours: {}, dismissed_tours: { 'mobile-home': { v: 3, at: 'x' } } };
    const later = (await readTourStateForOffer())!;
    expect(later.dismissed['mobile-home']).toEqual({ v: 3, at: 'x' });
  });

  it('it is kept per account: another account on the phone is still offered the tour', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    scope.live = { orgId: 'org-1', userId: 'user-2', stepUpOwed: false };
    const state = (await readTourStateForOffer())!;
    expect(tourSeen(state, 'mobile-home', 1)).toBe(false);
  });

  it('kept on the phone before the server is asked, and a server failure does not lose it', async () => {
    const { recordTourOutcome, readTourStateForOffer, tourSeen } = await import('./onboarding');
    db.fail = true;
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    db.fail = false;
    const state = (await readTourStateForOffer())!;
    expect(tourSeen(state, 'mobile-home', 1)).toBe(true);
  });

  it('a phone record that cannot be read or written changes nothing else', async () => {
    const { recordTourOutcome, readTourStateForOffer } = await import('./onboarding');
    store.failWrite = true;
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    expect(db.calls).toContain('upsert:user_id=user-1');
    store.items.set('stockpilot.tour-seen.user-1.v1', 'not json');
    await expect(readTourStateForOffer()).resolves.toEqual(NOTHING_SEEN);
  });

  it('nothing is kept while the code is owed, while held, or with nobody signed in', async () => {
    const { recordTourOutcome } = await import('./onboarding');
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: true };
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    scope.live = { orgId: null, userId: null, stepUpOwed: false };
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    scope.live = { orgId: 'org-1', userId: 'user-1', stepUpOwed: false };
    hold.value = 'owed';
    await recordTourOutcome('mobile-home', 1, 'dismissed');
    expect(store.items.size).toBe(0);
  });
});

describe('mobile-tour.tsx reads again when the account or its gate changes (N69)', () => {
  const MOBILE_ROOT = path.resolve(__dirname, '../..');
  const tour = readFileSync(
    path.join(MOBILE_ROOT, 'src/components/onboarding/mobile-tour.tsx'),
    'utf8',
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');
  it('an unread state is read again once the account is known, the code entered and the lock lifted', () => {
    expect(tour).toContain('const { user: authUser, mfaRequired, locked } = useAuth();');
    expect(tour).toContain("const gateKey = `${authUser?.id ?? ''}|${mfaRequired}|${locked}`;");
    expect(tour).toContain('}, [tour.id, tour.version, stateRead, offline, gateKey]);');
  });
});
