import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { endAccountEpoch } from './account-epoch';
import * as profileHook from './use-profile';
import { invalidateProfile, type Profile } from './use-profile';

/**
 * ONE PROFILE READ AT A TIME PER ACCOUNT (simulator walk N2, 2026-12-03).
 * Home's chip, the drawer, Settings and the avatar mount together at sign-in
 * with nothing cached, and each sent the same `user_profiles` read. React is
 * replaced so calling useProfile() runs its effect at once (a mount).
 */

const shown = vi.hoisted(() => [] as Profile[]);
vi.mock('react', () => ({
  useState: (init: unknown) => [
    typeof init === 'function' ? (init as () => unknown)() : init,
    (next: Profile) => shown.push(next),
  ],
  useEffect: (fn: () => unknown) => {
    fn();
  },
}));

type TestUser = { id: string; email: string; user_metadata: Record<string, unknown> };
const auth = vi.hoisted(() => ({ user: null as TestUser | null }));
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const lab = vi.hoisted(() => ({
  sent: 0,
  hold: undefined as Promise<void> | undefined,
  name: 'Pat Example',
}));
vi.mock('./supabase', () => {
  const profiles = {
    select: () => profiles,
    eq: () => profiles,
    maybeSingle: async () => {
      lab.sent += 1;
      const name = lab.name;
      await lab.hold;
      return {
        data: { full_name: name, avatar_url: null, email: 'pat@example.test' },
        error: null,
      };
    },
  };
  return { supabase: { from: () => profiles } };
});

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

let n = 0;
beforeEach(() => {
  n += 1;
  // A new account each test: nothing cached for it yet.
  auth.user = { id: `user-${n}`, email: 'pat@example.test', user_metadata: {} };
  lab.sent = 0;
  lab.hold = undefined;
  lab.name = 'Pat Example';
  shown.length = 0;
});

describe('useProfile', () => {
  it('four screens mounting at once send one read, and each shows its answer', async () => {
    const held = gate();
    lab.hold = held.wait;
    for (let i = 0; i < 4; i += 1) profileHook.useProfile();
    await flush();
    expect(lab.sent).toBe(1);
    held.open();
    await flush();
    expect(shown.map((p) => p.fullName)).toEqual(Array(4).fill('Pat Example'));
  });

  it('a screen that mounts after the answer is served from the cache, with no read', async () => {
    profileHook.useProfile();
    await flush();
    profileHook.useProfile();
    await flush();
    expect(lab.sent).toBe(1);
  });

  it('a screen that mounts after invalidateProfile never joins a read sent before it', async () => {
    const held = gate();
    lab.hold = held.wait;
    profileHook.useProfile(); // reads the old name
    await flush();
    invalidateProfile(auth.user as never); // the name was just changed
    lab.name = 'Pat Changed';
    lab.hold = undefined;
    profileHook.useProfile(); // a read of its own, answered at once
    await flush();
    expect(lab.sent).toBe(2);
    held.open(); // the read from before the change lands last
    await flush();
    // It is not cached over the new answer: the next mount shows the new name.
    shown.length = 0;
    profileHook.useProfile();
    await flush();
    expect(shown.at(-1)?.fullName).toBe('Pat Changed');
  });
});

describe('the profile read is bounded, and an answer after a sign-out is not kept', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a read that hangs at sign-in is let go at 15 s: the next screen sends a new read and shows the profile', async () => {
    lab.hold = new Promise<void>(() => {}); // never answers
    profileHook.useProfile();
    await flush();
    profileHook.useProfile(); // joins it while it is within its bound
    await flush();
    expect(lab.sent).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    lab.hold = undefined;
    profileHook.useProfile();
    await flush();
    expect(lab.sent).toBe(2);
    expect(shown.at(-1)?.fullName).toBe('Pat Example');
  });

  it('a read that never answers is marked as answered at 15 s, keeping what is shown, so Home stops waiting for a name', async () => {
    lab.hold = new Promise<void>(() => {}); // never answers
    const first = profileHook.useProfile();
    expect(first.loaded).toBe(false);
    await flush();
    expect(shown).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    // The hook asks for an update of what is shown, not a replacement.
    const update = shown.at(-1) as unknown as (shownNow: Profile) => Profile;
    expect(typeof update).toBe('function');
    expect(update(first)).toEqual({ ...first, loaded: true });
  });

  it('an answer that lands after a sign-out is not cached: the next sign-in reads again', async () => {
    const held = gate();
    lab.hold = held.wait;
    profileHook.useProfile();
    await flush();
    endAccountEpoch(); // signed out while the read was out
    held.open();
    await flush();
    lab.hold = undefined;
    profileHook.useProfile(); // the same account signs in again
    await flush();
    expect(lab.sent).toBe(2);
  });
});
