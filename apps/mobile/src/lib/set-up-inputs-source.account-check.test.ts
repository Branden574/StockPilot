import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { setAccountGateState } from './account-disabled-state';
import {
  __resetSessionEndedForTests,
  AUTH_SIGN_IN_ROUTE,
  AUTH_WELCOME_ROUTE,
  signedOutRoute,
} from './account-eviction';
import { setMonotonicClockForTests } from './monotonic-clock';
import {
  ACCOUNT_CHECK_MIN_INTERVAL_MS,
  accountLiveSinceAnswer,
  beginSetUpRead,
  recordMembershipInputs,
  requestAccountCheck,
} from './set-up-inputs';
import { classifyOwnProfileRead, connectSetUpInputs } from './set-up-inputs-source';
import { clearSignInNotice } from './sign-in-notice';

/**
 * THE ACCOUNT CHECK (set-up-inputs-source.ts checkAccountNow), after the
 * second review of docket #598 A25: ONE read of the account's own profile row
 * with its own access token, never a session refresh. 'live' (disabled_at
 * null) lets an answer with no workspace stand; 'disabled' (disabled_at set)
 * signs the phone out at once through the involuntary path, to sign-in;
 * anything else (an error, a 5xx, no answer, no row, the session changed
 * meanwhile) decides nothing. At most one per ACCOUNT_CHECK_MIN_INTERVAL_MS.
 */

type ProfileAnswer = { data: unknown; error: unknown } | null;

const device = vi.hoisted(() => ({
  /** What the profile read answers; a function so a test can hold it open. */
  answer: (() => Promise.resolve(null)) as () => Promise<unknown>,
  reads: [] as { table: string; select: string; auth: string | null; id: string | null }[],
  refreshes: 0,
  /** The session stored on the device (null: none). */
  storedUser: 'u1' as string | null,
  /** What readSessionForMembership hands back (null: no session to send under). */
  sendUnder: { accessToken: 'tok-u1', sessionId: 's1' } as {
    accessToken: string;
    sessionId: string | null;
  } | null,
  /** The session id signed in after the read (undefined: nobody). */
  afterRead: 's1' as string | null | undefined,
  signOuts: [] as string[],
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => [],
    getItem: async () => null,
    setItem: async () => {},
  },
}));
vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => {
      const read = { table, select: '', auth: null as string | null, id: null as string | null };
      const builder = {
        select(cols: string) {
          read.select = cols;
          return builder;
        },
        setHeader(name: string, value: string) {
          if (name === 'Authorization') read.auth = value;
          return builder;
        },
        eq(col: string, value: string) {
          if (col === 'id') read.id = value;
          return builder;
        },
        maybeSingle() {
          device.reads.push(read);
          return device.answer();
        },
      };
      return builder;
    },
    auth: {
      refreshSession: () => {
        device.refreshes += 1;
        return Promise.resolve(null);
      },
      getUser: async () => ({ data: { user: null }, error: null }),
      signOut: async (opts: { scope?: string }) => {
        device.signOuts.push(opts.scope ?? 'global');
        device.storedUser = null;
      },
    },
  },
  readDeviceAuthSession: async () => ({
    present: device.storedUser !== null,
    userId: device.storedUser,
    stepUpOwed: false,
  }),
}));
vi.mock('./membership-read-session', () => ({
  readSessionForMembership: async (userId: string) =>
    device.storedUser === userId ? device.sendUnder : null,
  signedInSessionId: async (userId: string) =>
    device.storedUser === userId ? device.afterRead : undefined,
}));
vi.mock('./use-workspace', () => ({ loadOrgs: async () => null }));
vi.mock('./mfa-reconcile', () => ({ handOverLiveUser: (answer: unknown) => answer }));
vi.mock('./set-up-hold', () => ({ noteSavedHoldWorkspace: () => {} }));
vi.mock('./workspace-keys', () => ({
  readSavedWorkspace: async () => ({ orgId: null, ownerId: null }),
}));

const LIVE_ROW: ProfileAnswer = { data: { id: 'u1', disabled_at: null }, error: null };
const DISABLED_ROW: ProfileAnswer = {
  data: { id: 'u1', disabled_at: '2026-12-03T10:00:00+00:00' },
  error: null,
};

let clock = 0;
/** The time handed to requestAccountCheck: always past its own interval. */
let wall = 0;
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}
async function askForCheck(at: number = (wall += ACCOUNT_CHECK_MIN_INTERVAL_MS)): Promise<void> {
  requestAccountCheck(at);
  // The check runs in the background: let it end.
  await settle();
}

/**
 * u1's membership answer listed no workspace at all, after one that listed
 * org-a: the first of a new run of empty answers.
 */
function emptyAnswer(): void {
  recordMembershipInputs(
    'u1',
    [
      {
        organizationId: 'org-a',
        role: 'staff',
        organization: { name: 'A', mfa_policy: 'optional' },
      },
    ],
    beginSetUpRead(),
  );
  recordMembershipInputs('u1', [], beginSetUpRead());
}

connectSetUpInputs();

describe('the account check reads the account own profile row, once, with its own token', () => {
  beforeEach(() => {
    __resetSessionEndedForTests();
    // The sentence an earlier test's disabled sign-out kept: a signed-in
    // member has had a SIGNED_IN since, which ends it (auth-context.tsx).
    clearSignInNotice();
    setAccountGateState('ok');
    clock += 24 * 60 * 60_000;
    setMonotonicClockForTests(() => clock);
    device.answer = () => Promise.resolve(null);
    device.reads = [];
    device.refreshes = 0;
    device.storedUser = 'u1';
    device.sendUnder = { accessToken: 'tok-u1', sessionId: 's1' };
    device.afterRead = 's1';
    device.signOuts = [];
  });
  afterAll(() => setMonotonicClockForTests(null));

  it('live: one read of id and disabled_at, under the member own token; the answer stands', async () => {
    emptyAnswer();
    expect(accountLiveSinceAnswer('u1')).toBe(false);
    device.answer = async () => LIVE_ROW;
    await askForCheck();
    expect(device.reads).toEqual([
      { table: 'user_profiles', select: 'id, disabled_at', auth: 'Bearer tok-u1', id: 'u1' },
    ]);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
    expect(device.signOuts).toEqual([]);
    expect(device.refreshes).toBe(0);
  });

  it('disabled: signed out at once, locally, onto sign-in; never counted live', async () => {
    emptyAnswer();
    device.answer = async () => DISABLED_ROW;
    await askForCheck();
    expect(device.reads).toHaveLength(1);
    expect(device.signOuts).toEqual(['local']);
    expect(signedOutRoute()).toBe(AUTH_SIGN_IN_ROUTE);
    expect(accountLiveSinceAnswer('u1')).toBe(false);
    expect(device.refreshes).toBe(0);
  });

  it.each([
    ['a refused or expired token (PostgREST 401)', { data: null, error: { code: 'PGRST301' } }],
    ['a server failure', { data: null, error: { code: '503', message: 'unavailable' } }],
    ['no row (a read that did not go out as this account)', { data: null, error: null }],
    ['another account row', { data: { id: 'u2', disabled_at: null }, error: null }],
    ['a disabled_at of another type', { data: { id: 'u1', disabled_at: 5 }, error: null }],
    ['no answer at all', null],
  ] as [string, ProfileAnswer][])(
    '%s: could not check, nothing decided, nobody signed out',
    async (_label, answer) => {
      emptyAnswer();
      device.answer = async () => answer;
      await askForCheck();
      expect(device.reads).toHaveLength(1);
      expect(accountLiveSinceAnswer('u1')).toBe(false);
      expect(device.signOuts).toEqual([]);
      expect(signedOutRoute()).toBe(AUTH_WELCOME_ROUTE);
      expect(device.refreshes).toBe(0);
    },
  );

  it('a read that rejects (no connection) decides nothing', async () => {
    emptyAnswer();
    device.answer = () => Promise.reject(new Error('Network request failed'));
    await askForCheck();
    expect(device.reads).toHaveLength(1);
    expect(accountLiveSinceAnswer('u1')).toBe(false);
    expect(device.signOuts).toEqual([]);
  });

  it('the session changed while the read was out: a live or a disabled row decides nothing', async () => {
    for (const row of [LIVE_ROW, DISABLED_ROW]) {
      emptyAnswer();
      device.answer = async () => row;
      device.afterRead = 's2';
      await askForCheck();
      expect(accountLiveSinceAnswer('u1')).toBe(false);
      expect(device.signOuts).toEqual([]);
    }
  });

  it('no session of the member own to send it under: no read at all', async () => {
    emptyAnswer();
    device.sendUnder = null;
    device.answer = async () => LIVE_ROW;
    await askForCheck();
    expect(device.reads).toEqual([]);
    expect(accountLiveSinceAnswer('u1')).toBe(false);
  });

  it('another account signed in by the time it signs out: nobody is signed out', async () => {
    emptyAnswer();
    device.answer = async () => {
      // u1's read is out; u2 signs in on this phone meanwhile.
      device.storedUser = 'u2';
      return DISABLED_ROW;
    };
    await askForCheck();
    expect(device.signOuts).toEqual([]);
  });

  it('at most one per 30 s, and one at a time', async () => {
    emptyAnswer();
    let open: (value: unknown) => void = () => {};
    device.answer = () => new Promise((resolve) => (open = resolve));
    const at = (wall += ACCOUNT_CHECK_MIN_INTERVAL_MS);
    requestAccountCheck(at);
    await settle();
    // Still out: a second ask, even past the interval, starts nothing.
    requestAccountCheck(at + ACCOUNT_CHECK_MIN_INTERVAL_MS);
    await settle();
    expect(device.reads).toHaveLength(1);
    open({ data: null, error: { code: '503' } });
    await settle();
    // Within 30 s of the one that ran: nothing.
    expect(ACCOUNT_CHECK_MIN_INTERVAL_MS).toBe(30_000);
    await askForCheck(at + 29_999);
    expect(device.reads).toHaveLength(1);
    device.answer = async () => LIVE_ROW;
    wall = at + ACCOUNT_CHECK_MIN_INTERVAL_MS;
    await askForCheck(wall);
    expect(device.reads).toHaveLength(2);
    expect(accountLiveSinceAnswer('u1')).toBe(true);
  });
});

describe('classifyOwnProfileRead', () => {
  it('live only for the account own row with disabled_at null', () => {
    expect(classifyOwnProfileRead(LIVE_ROW, 'u1')).toBe('live');
    expect(classifyOwnProfileRead(LIVE_ROW, 'u2')).toBe('unknown');
  });

  it('disabled only for the account own row with a time in disabled_at', () => {
    expect(classifyOwnProfileRead(DISABLED_ROW, 'u1')).toBe('disabled');
    expect(classifyOwnProfileRead({ data: { id: 'u1', disabled_at: '' }, error: null }, 'u1')).toBe(
      'unknown',
    );
  });

  it('anything else is unknown', () => {
    expect(classifyOwnProfileRead(null, 'u1')).toBe('unknown');
    expect(classifyOwnProfileRead(undefined, 'u1')).toBe('unknown');
    expect(classifyOwnProfileRead({ data: null, error: null }, 'u1')).toBe('unknown');
    expect(classifyOwnProfileRead({ data: { id: 'u1' }, error: null }, 'u1')).toBe('unknown');
    expect(
      classifyOwnProfileRead({ data: { id: 'u1', disabled_at: null }, error: { code: 'x' } }, 'u1'),
    ).toBe('unknown');
    expect(classifyOwnProfileRead({ data: 'u1', error: null }, 'u1')).toBe('unknown');
  });
});
