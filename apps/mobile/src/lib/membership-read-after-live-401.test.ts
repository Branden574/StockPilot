import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Live from './membership-read-after-live-401';
import type * as Eviction from './account-eviction';
import type * as Hold from './set-up-hold';
import type * as Inputs from './set-up-inputs';
import type * as Workspace from './use-workspace';

// Fresh modules for every test: the workspace store keeps what it loaded.
let live: typeof Live;
let eviction: typeof Eviction;
let hold: typeof Hold;
let inputs: typeof Inputs;
let workspace: typeof Workspace;
let connectSetUpInputs: () => void;
let setMonotonicClockForTests: (c: (() => number) | null) => void;

/**
 * A phone whose member was removed from the workspace it shows leaves it by
 * itself: when the account probe that follows a plain 401 answers that the
 * account is live, the membership is read once, through the read the app already uses (loadOrgs, which decides
 * whether to leave). EXECUTED through the app's own reader and workspace
 * load, the way set-up-hold.removed.test.ts does.
 */

const published = vi.hoisted(
  () => [] as { activeOrgId: string | null; activeOrgName: string | null; loading: boolean }[],
);
vi.mock('react', () => ({
  useState: (v: unknown) => [
    v,
    (next: (typeof published)[number]) => {
      published.push(next);
    },
  ],
  useEffect: (fn: () => unknown) => {
    fn();
  },
}));
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: vi.fn(async () => [...store.keys()]),
    getItem: vi.fn(async (k: string) => store.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    removeItem: vi.fn(async (k: string) => {
      store.delete(k);
    }),
  },
}));
vi.mock('./db', () => ({ deleteOrgData: vi.fn(async () => {}) }));
vi.mock('./enabled-modules', () => ({ refreshEnabledModules: vi.fn() }));
vi.mock('./use-effective-permissions', () => ({ refreshEffectivePermissions: async () => {} }));
vi.mock('./warehouse-scope', () => ({ refreshWarehouseScope: async () => {} }));
vi.mock('./use-cache-owner', () => ({ refreshCacheOwner: async () => {} }));
vi.mock('./sync', () => ({
  syncNow: vi.fn(async () => {}),
  syncAfterRunning: vi.fn(async () => {}),
}));
vi.mock('./cycle-count-sync', () => ({ cycleCountSync: { forceSync: vi.fn(async () => {}) } }));

/** What the next membership read answers, and how many were sent. */
const server = vi.hoisted(() => ({
  orgs: ['org-a', 'org-b'] as string[],
  reads: 0,
  /** 'answer' | 'error' | 'slow' */
  mode: 'answer' as string,
  release: null as null | (() => void),
  profileLive: true,
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
const ORGS: Record<string, { name: string; mfa_policy: string }> = {
  'org-a': { name: 'North Depot', mfa_policy: 'optional' },
  'org-b': { name: 'South Yard', mfa_policy: 'optional' },
};
vi.mock('./supabase', () => {
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: () => members,
    not: async () => {
      server.reads += 1;
      if (server.mode === 'slow') {
        await new Promise<void>((resolve) => {
          server.release = resolve;
        });
      }
      if (server.mode === 'error') {
        return { data: null, error: { message: 'network down' }, status: 0 };
      }
      return {
        data: server.orgs.map((id) => ({
          role: 'staff',
          organization_id: id,
          organizations: ORGS[id],
        })),
        error: null,
        status: 200,
      };
    },
  };
  const profiles = {
    select: () => profiles,
    setHeader: () => profiles,
    eq: () => profiles,
    maybeSingle: async () =>
      server.profileLive
        ? {
            data: { id: 'u1', default_organization_id: 'org-a', disabled_at: null },
            error: null,
          }
        : { data: null, error: { message: 'no answer' }, status: 0 },
  };
  const warehouses = {
    select: () => warehouses,
    eq: () => warehouses,
    order: async () => ({ data: [], error: null }),
  };
  return {
    supabase: {
      from: (t: string) =>
        t === 'organization_members' ? members : t === 'user_profiles' ? profiles : warehouses,
      auth: {
        getSession: async () => ({
          data: {
            session: { access_token: 'token', expires_at: 4_102_444_800, user: { id: 'u1' } },
          },
          error: null,
        }),
        getUser: async () => ({ data: { user: { id: 'u1', factors: [] } }, error: null }),
        onAuthStateChange: (cb: typeof server.listener) => {
          server.listener = cb;
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    },
    readDeviceAuthSession: async () => ({ present: true, userId: 'u1', stepUpOwed: false }),
  };
});

let clock = 1_000_000;
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

/** The plain 401 as the phone's handler sees it, with an account probe that answers `probe`. */
async function plain401(probe: string, signal = { accountDisabled: false, userId: 'u1' as string | null }) {
  const signOut = vi.fn(async () => {});
  await live.afterUnauthorized(signal, {
    signOutDisabledAccount: signOut,
    probe: async () => probe as never,
    askForMembershipRead: live.askForMembershipReadAfterLive401,
  });
  await settle();
  return signOut;
}

async function shownInA(): Promise<void> {
  server.orgs = ['org-a', 'org-b'];
  store.set('workspace.savedOrg', JSON.stringify({ orgId: 'org-a', ownerId: 'u1' }));
  await inputs.readSetUpInputsForHold('u1');
  workspace.useWorkspace();
  await vi.waitFor(() => expect(published.at(-1)?.activeOrgName).toBe('North Depot'));
  await vi.waitFor(() => expect(published.at(-1)?.loading).toBe(false));
  await settle();
}

beforeEach(async () => {
  published.length = 0;
  store.clear();
  server.mode = 'answer';
  server.release = null;
  server.profileLive = true;
  server.reads = 0;
  clock += 60 * 60_000;
  vi.resetModules();
  live = await import('./membership-read-after-live-401');
  eviction = await import('./account-eviction');
  hold = await import('./set-up-hold');
  inputs = await import('./set-up-inputs');
  workspace = await import('./use-workspace');
  server.listener?.('SIGNED_IN', { user: { id: 'u1' } });
  ({ connectSetUpInputs } = await import('./set-up-inputs-source'));
  ({ setMonotonicClockForTests } = await import('./monotonic-clock'));
  setMonotonicClockForTests(() => clock);
  connectSetUpInputs();
  await shownInA();
  // The workspace load published A before the hold was reset above.
  hold.noteHoldWorkspace('u1', 'org-a');
  server.reads = 0;
});

describe('a plain 401 whose account probe says the account is live', () => {
  it('(a) sends exactly one membership read', async () => {
    await plain401('active');
    expect(server.reads).toBe(1);
  });

  it('(b) a second plain 401 inside five minutes sends none, and one after them does', async () => {
    await plain401('active');
    clock += live.MEMBERSHIP_READ_AFTER_401_MIN_INTERVAL_MS - 1_000;
    await plain401('active');
    expect(server.reads).toBe(1);
    clock += 2_000;
    await plain401('active');
    expect(server.reads).toBe(2);
  });

  it('(c) the read answers that the member is no longer in the workspace: the existing path leaves it', async () => {
    server.orgs = ['org-b'];
    await plain401('active');
    await vi.waitFor(() => expect(published.at(-1)?.activeOrgId).toBe('org-b'));
  });

  it('(d) a read that cannot answer changes nothing: the workspace stays shown', async () => {
    server.mode = 'error';
    server.orgs = ['org-b'];
    const before = published.length;
    await plain401('active');
    expect(server.reads).toBe(1);
    expect(published.slice(before).some((s) => s.activeOrgId !== 'org-a' && !s.loading)).toBe(false);
    expect(published.at(-1)?.activeOrgId).toBe('org-a');
  });

  it('does nothing while a membership read is already running', async () => {
    server.mode = 'slow';
    const running = inputs.readSetUpInputsForHold('u1');
    await settle();
    expect(server.reads).toBe(1);
    await plain401('active');
    expect(server.reads).toBe(1);
    server.release?.();
    await running;
  });

  it('does nothing while the could-not-check hold is up', async () => {
    // An answer with no workspace at all, before the account check could say live.
    server.orgs = [];
    server.profileLive = false;
    await inputs.readSetUpInputsForHold('u1');
    await settle();
    expect(hold.setUpHoldIn('u1', 'org-a')).toBe('unknown');
    server.reads = 0;
    await plain401('active');
    expect(server.reads).toBe(0);
  });

  it('does nothing for a request that carried no account', async () => {
    await plain401('active', { accountDisabled: false, userId: null });
    expect(server.reads).toBe(0);
  });
});

describe('(e) nothing else starts a membership read', () => {
  it.each(['disabled', 'signed-out', 'unavailable', 'unknown'])(
    'a probe that answers %s sends none',
    async (answer) => {
      await plain401(answer);
      expect(server.reads).toBe(0);
    },
  );

  it('an account_disabled 401 signs the phone out and sends no read', async () => {
    const signOut = await plain401('active', { accountDisabled: true, userId: 'u1' });
    expect(signOut).toHaveBeenCalledWith('u1');
    expect(server.reads).toBe(0);
  });

  it('a 503 or a network error never reaches the handler', () => {
    const handler = vi.fn();
    eviction.__resetUnauthorizedBusForTests();
    eviction.setUnauthorizedHandler(handler);
    eviction.notifyUnauthorized({ status: 503, reason: undefined, userId: 'u1' });
    eviction.notifyUnauthorized({ status: 0, reason: undefined, userId: 'u1' }, 10_000_000);
    expect(handler).not.toHaveBeenCalled();
    eviction.__resetUnauthorizedBusForTests();
  });
});
