import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { endAccountEpoch } from './account-epoch';
import { setMonotonicClockForTests } from './monotonic-clock';
import {
  forgetSetUpInputs,
  REMOVAL_CONFIRM_AFTER_MS,
  workspaceAccessIn,
  workspaceRemovalConfirmed,
} from './set-up-inputs';
import { createSharedReads } from './shared-read';
import * as workspace from './use-workspace';
import { loadOrgs, useWorkspace, workspaceLoadingNow } from './use-workspace';

/**
 * ONE WORKSPACE READ OF EACH KIND AT A TIME (simulator walk N, 2026-12-03).
 * Every screen that uses the workspace runs a load as it mounts, and a start
 * mounted about ten of them at once: ten membership reads, nine
 * default-workspace reads and up to nine warehouse reads, all identical, in
 * the same few milliseconds. The loads now share the read that is out.
 *
 * React is replaced so calling useWorkspace() runs its effects at once (a
 * mount); the real hydrate runs under node against a faked supabase that
 * counts the reads and can hold each kind open.
 */

type Published = { activeOrgId: string | null; loading: boolean };
const published = vi.hoisted(() => [] as Published[]);
vi.mock('react', () => ({
  useState: (v: unknown) => [v, (next: Published) => published.push(next)],
  useEffect: (fn: () => unknown) => {
    fn();
  },
}));

const auth = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      // Each workspace load reads this key once, and nothing else reads it:
      // the loads run (workspace-keys.ts readCacheRepairOwed).
      if (k === 'sp_cache_repair_owed') lab.loadsRun += 1;
      return store.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: async (k: string) => {
      store.delete(k);
    },
  },
}));
vi.mock('./db', () => ({ deleteOrgData: vi.fn(async () => {}) }));
vi.mock('./enabled-modules', () => ({ refreshEnabledModules: vi.fn() }));
vi.mock('./use-effective-permissions', () => ({ refreshEffectivePermissions: async () => {} }));
vi.mock('./warehouse-scope', () => ({ refreshWarehouseScope: async () => {} }));
vi.mock('./sync', () => ({
  syncNow: vi.fn(async () => {}),
  syncAfterRunning: vi.fn(async () => {}),
}));
vi.mock('./cycle-count-sync', () => ({ cycleCountSync: { forceSync: vi.fn(async () => {}) } }));

type Kind = 'organization_members' | 'user_profiles' | 'warehouses';
const lab = vi.hoisted(() => ({
  /** Reads sent, by table. */
  sent: { organization_members: 0, user_profiles: 0, warehouses: 0 } as Record<string, number>,
  /** A held read of each kind waits for this. */
  hold: {} as Record<string, Promise<void> | undefined>,
  /** The membership read answers as a dropped connection does (status 0). */
  failMemberships: false,
  /** The membership read throws (the load's read rejects). */
  throwMemberships: false,
  /** The account each membership read was sent for. */
  membershipUsers: [] as string[],
  /** Workspace loads run (each reads the cache-repair record once). */
  loadsRun: 0,
  /** The workspaces the next membership read lists, as each read is sent. */
  listed: ['org-a'] as string[],
}));

vi.mock('./supabase', () => {
  const answer = async (kind: string, value: unknown) => {
    lab.sent[kind] += 1;
    await lab.hold[kind];
    return value;
  };
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: (column: string, value: string) => {
      if (column === 'user_id') lab.membershipUsers.push(value);
      return members;
    },
    not: async () => {
      if (lab.throwMemberships) {
        lab.sent.organization_members += 1;
        throw new Error('TypeError: Network request failed');
      }
      return answer(
        'organization_members',
        lab.failMemberships
          ? { data: null, error: { message: 'TypeError: Network request failed' }, status: 0 }
          : {
              data: lab.listed.map((id) => ({
                role: 'staff',
                organization_id: id,
                organizations: { name: id.toUpperCase(), mfa_policy: 'optional' },
              })),
              error: null,
              status: 200,
            },
      );
    },
  };
  const profiles = {
    select: () => profiles,
    eq: () => profiles,
    maybeSingle: () =>
      answer('user_profiles', { data: { default_organization_id: 'org-a' }, error: null }),
  };
  const warehouses = {
    select: () => warehouses,
    eq: () => warehouses,
    order: () => answer('warehouses', { data: [{ id: 'wh-1', name: 'Main' }], error: null }),
  };
  return {
    supabase: {
      from: (t: string) =>
        t === 'organization_members' ? members : t === 'user_profiles' ? profiles : warehouses,
      auth: {
        getSession: async () => ({
          data: {
            session: auth.user
              ? { access_token: 'token', expires_at: 4_102_444_800, user: auth.user }
              : null,
          },
          error: null,
        }),
        onAuthStateChange: (cb: typeof auth.listener) => {
          auth.listener = cb;
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    },
    readDeviceAuthSession: async () => ({ present: !!auth.user, userId: auth.user?.id ?? null }),
  };
});

/** Hold every read of `kinds` until the returned function is called. */
function holdReads(...kinds: Kind[]): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const k of kinds) lab.hold[k] = gate;
  return () => {
    for (const k of kinds) lab.hold[k] = undefined;
    release();
  };
}

const settled = async () => {
  await vi.waitFor(() => expect(published.at(-1)?.loading).toBe(false));
  await new Promise((resolve) => setTimeout(resolve, 10));
};

/** Ten screens mounting at once, as a start does (each a mount of its own). */
const mountTen = () => {
  for (let i = 0; i < 10; i += 1) workspace.useWorkspace();
};

auth.listener?.('SIGNED_IN', { user: { id: 'u1' } });

beforeEach(async () => {
  // Let anything a previous test left out finish before counting.
  await new Promise((resolve) => setTimeout(resolve, 20));
  lab.sent = { organization_members: 0, user_profiles: 0, warehouses: 0 };
  lab.hold = {};
  lab.failMemberships = false;
  lab.throwMemberships = false;
  lab.membershipUsers = [];
  lab.loadsRun = 0;
  lab.listed = ['org-a'];
  auth.user = { id: 'u1' };
  published.length = 0;
});

/** A sign-out and a sign-in of u1: no workspace shown, a new account epoch. */
const freshSignIn = () => {
  auth.listener?.('SIGNED_OUT', null);
  auth.listener?.('SIGNED_IN', { user: { id: 'u1' } });
};

/** Run the promise callbacks queued now (fake timers stay where they are). */
const flush = async () => {
  for (let i = 0; i < 100; i += 1) await Promise.resolve();
};

/** A gate a read can be held on, opened by calling it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe('the workspace loads share one read of each kind', () => {
  it('ten screens mounting at once send one membership, one default-workspace and one warehouse read', async () => {
    const release = holdReads('organization_members', 'user_profiles');
    mountTen();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    expect(lab.sent.user_profiles).toBe(1);
    release();
    await settled();
    expect(lab.sent).toEqual({ organization_members: 1, user_profiles: 1, warehouses: 1 });
    // Every load ended on the same workspace.
    expect(published.at(-1)?.activeOrgId).toBe('org-a');
    expect(published.filter((p) => p.activeOrgId && p.activeOrgId !== 'org-a')).toEqual([]);
  });

  it('nothing is kept: a screen that mounts after the reads answered reads again', async () => {
    mountTen();
    await settled();
    const first = { ...lab.sent };
    useWorkspace();
    await settled();
    expect(lab.sent.organization_members).toBe(first.organization_members + 1);
    expect(lab.sent.user_profiles).toBe(first.user_profiles + 1);
  });

  it('a failed read fails every load that shared it, and the next load reads again', async () => {
    lab.failMemberships = true;
    const release = holdReads('organization_members');
    mountTen();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    release();
    await settled();
    expect(lab.sent.organization_members).toBe(1);
    lab.failMemberships = false;
    useWorkspace();
    await settled();
    expect(lab.sent.organization_members).toBe(2);
  });

  it('a read sent before the account changed is never shared with the next account', async () => {
    const release = holdReads('organization_members', 'user_profiles');
    useWorkspace();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    endAccountEpoch(); // a sign-out and a sign-in while the read is out
    useWorkspace();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(2));
    expect(lab.sent.user_profiles).toBe(2);
    release();
    await settled();
  });

  it('the holding screen and the order storefront still send a membership read of their own', async () => {
    const release = holdReads('organization_members');
    useWorkspace();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    const own = loadOrgs('u1');
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(2));
    release();
    await own;
    await settled();
  });
});

// Re-walk N2 of df60598ed: at an account's first sign-in Home stayed on "Your
// workspace" for about 60 s. The loads' one shared membership read is
// numbered as the screens mount; the set-up check's own read is numbered
// after its user read, goes out in the same millisecond, and answered first.
// The shared read then came back "could not check" (set-up-inputs.ts keeps
// the later answer), every load chose no workspace and read no warehouses,
// and only the 60 s retry loaded it. Before the reads were shared, one of
// about ten reads always landed first.
describe('at sign-in, the set-up check read answering before the loads shared read', () => {
  /** The set-up check's read (set-up-inputs-source.ts readSetUpInputsNow), held on `wait`. */
  const setUpCheckRead = async (wait: Promise<void>) => {
    lab.hold.organization_members = wait;
    const read = loadOrgs('u1');
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(2));
    return read;
  };

  it('the loads still choose the workspace and read its warehouses, with no third read', async () => {
    freshSignIn();
    const shared = gate();
    lab.hold.organization_members = shared.wait;
    mountTen(); // the screens mounting at sign-in: one read, numbered now
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    const own = gate();
    const setUpCheck = setUpCheckRead(own.wait);
    own.open(); // numbered later, answers first, and is kept
    expect((await setUpCheck)?.map((o) => o.id)).toEqual(['org-a']);
    shared.open(); // the loads' read lands after it
    await settled();
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: 'org-a' });
    expect(lab.sent.warehouses).toBe(1);
    expect(lab.sent.organization_members).toBe(2);
  });

  it('the loads take the later answer, never the older list their own read brought', async () => {
    freshSignIn();
    const shared = gate();
    lab.hold.organization_members = shared.wait;
    mountTen(); // this read lists A
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    lab.listed = ['org-b']; // taken out of A and added to B since
    const own = gate();
    const setUpCheck = setUpCheckRead(own.wait);
    own.open();
    await setUpCheck;
    shared.open();
    await settled();
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: 'org-b' });
    expect(published.some((p) => p.activeOrgId === 'org-a')).toBe(false);
  });

  it('a later answer that lists no workspace, before the account check, chooses nothing for them either', async () => {
    freshSignIn();
    const shared = gate();
    lab.hold.organization_members = shared.wait;
    mountTen(); // this read lists A
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    lab.listed = []; // what a disabled account reads too: could not check
    const own = gate();
    const setUpCheck = setUpCheckRead(own.wait);
    own.open();
    expect(await setUpCheck).toBeNull();
    shared.open();
    await settled();
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: null });
    expect(lab.sent.warehouses).toBe(0);
  });

  it('a read started before a sign-out is never handed an answer from after it', async () => {
    const before = gate();
    lab.hold.organization_members = before.wait;
    const read = loadOrgs('u1');
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    await forgetSetUpInputs(); // the sign-out
    freshSignIn(); // and the same account signs in again
    lab.hold.organization_members = undefined;
    expect((await loadOrgs('u1'))?.map((o) => o.id)).toEqual(['org-a']); // kept and handed back
    before.open();
    expect(await read).toBeNull();
  });
});

// The two-read removal rule (set-up-inputs.ts workspaceRemovalConfirmed):
// only a second RECORDED answer, read at least 10 minutes after the first
// answer without the workspace, confirms it. An answer handed over to a read
// the recorder ignored is the first answer again, recorded once.
describe('the handed-over answer is not a second answer for the removal rule', () => {
  let clock = 0;
  const ids = (orgs: { id: string }[] | null) => orgs?.map((o) => o.id) ?? null;

  /** An older read (listing A and B) sent, then a later one answering without A. */
  async function olderReadThenRemoval(): Promise<{
    open: () => void;
    read: ReturnType<typeof loadOrgs>;
  }> {
    await forgetSetUpInputs();
    freshSignIn();
    const older = gate();
    lab.hold.organization_members = older.wait;
    lab.listed = ['org-a', 'org-b'];
    const read = loadOrgs('u1');
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    lab.hold.organization_members = undefined;
    lab.listed = ['org-b'];
    expect(ids(await loadOrgs('u1'))).toEqual(['org-b']); // the first answer without A
    expect(workspaceAccessIn('u1', 'org-a')).toBe('removed');
    return { open: older.open, read };
  }

  beforeEach(() => {
    clock = 50_000_000;
    setMonotonicClockForTests(() => clock);
  });
  afterEach(() => {
    setMonotonicClockForTests(null);
  });

  it('handed over 11 minutes on, it confirms nothing; a read of its own then does', async () => {
    const older = await olderReadThenRemoval();
    clock += REMOVAL_CONFIRM_AFTER_MS + 60_000;
    older.open();
    expect(ids(await older.read)).toEqual(['org-b']);
    expect(workspaceRemovalConfirmed('u1', 'org-a')).toBe(false);
    expect(ids(await loadOrgs('u1'))).toEqual(['org-b']);
    expect(workspaceRemovalConfirmed('u1', 'org-a')).toBe(true);
  });

  it('handed over a minute on, it does not shorten the 10 minutes', async () => {
    const older = await olderReadThenRemoval();
    clock += 60_000;
    older.open();
    await older.read;
    clock += 4 * 60_000;
    await loadOrgs('u1'); // a second read of its own, 5 minutes on
    expect(workspaceRemovalConfirmed('u1', 'org-a')).toBe(false);
    clock += REMOVAL_CONFIRM_AFTER_MS - 5 * 60_000;
    await loadOrgs('u1'); // 10 minutes on
    expect(workspaceRemovalConfirmed('u1', 'org-a')).toBe(true);
  });
});

// Review of 28bba891f: React Native's fetch has no timeout, so a read on a
// stalled link may never answer. The loads stop waiting after 15 seconds;
// the read they shared must be let go then, or every retry (reconnect,
// foreground, the 60 s tick, a pull) joins it and waits for nothing.
describe('a read that never answers is let go at the bound', () => {
  const BOUND_MS = 15_000;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a read stuck past the bound: the next load sends a new read, which answers and loads the workspace', async () => {
    freshSignIn();
    lab.hold.organization_members = new Promise<void>(() => {}); // never answers
    useWorkspace();
    await flush();
    expect(lab.sent.organization_members).toBe(1);
    await vi.advanceTimersByTimeAsync(BOUND_MS);
    await flush();
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: null });

    lab.hold.organization_members = undefined;
    workspace.retryWorkspace(); // the reconnect, foreground or 60 s retry
    await flush();
    expect(lab.sent.organization_members).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: 'org-a' });
  });

  it('a warehouse read stuck past its bound is let go too: the next load sends a new one', async () => {
    freshSignIn();
    lab.hold.warehouses = new Promise<void>(() => {}); // never answers
    useWorkspace();
    await flush();
    expect(lab.sent.warehouses).toBe(1);
    await vi.advanceTimersByTimeAsync(BOUND_MS);
    await flush();
    lab.hold.warehouses = undefined;
    useWorkspace();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(lab.sent.warehouses).toBe(2);
  });

  it('the abandoned read answering late never frees or replaces the newer read', async () => {
    freshSignIn();
    const first = gate();
    lab.hold.organization_members = first.wait;
    useWorkspace();
    await flush();
    await vi.advanceTimersByTimeAsync(BOUND_MS);
    await flush();

    const second = gate();
    lab.hold.organization_members = second.wait;
    useWorkspace();
    await flush();
    expect(lab.sent.organization_members).toBe(2);

    first.open(); // the abandoned read answers now
    await flush();
    useWorkspace(); // joins the second read, still out
    await flush();
    expect(lab.sent.organization_members).toBe(2);

    second.open();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(lab.sent.organization_members).toBe(2);
  });

  it('ten loads that shared a read answering after the bound: one load runs with the late answer, not ten', async () => {
    freshSignIn();
    const late = gate();
    lab.hold.organization_members = late.wait;
    mountTen();
    await flush();
    expect(lab.sent.organization_members).toBe(1);
    await vi.advanceTimersByTimeAsync(BOUND_MS);
    await flush();
    const loadsBefore = lab.loadsRun;
    late.open();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(lab.loadsRun - loadsBefore).toBe(1);
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: 'org-a' });
  });
});

describe('reads that outlived their bound and were handed the same later answer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('start one load between them, not one each', async () => {
    freshSignIn();
    const first = gate();
    lab.hold.organization_members = first.wait;
    useWorkspace();
    await flush();
    await vi.advanceTimersByTimeAsync(15_000); // let go; the load ends with none
    await flush();
    const second = gate();
    lab.hold.organization_members = second.wait;
    useWorkspace(); // a read of its own, numbered after the first
    await flush();
    expect(lab.sent.organization_members).toBe(2);
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    // A later read (the set-up check's) answers and is kept.
    lab.hold.organization_members = undefined;
    expect((await loadOrgs('u1'))?.map((o) => o.id)).toEqual(['org-a']);
    const loadsBefore = lab.loadsRun;
    first.open(); // both land late, in the same tick, each handed that answer
    second.open();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(lab.loadsRun - loadsBefore).toBe(1);
    expect(published.at(-1)).toMatchObject({ loading: false, activeOrgId: 'org-a' });
  });
});

describe('the shared read is always freed, and only ever shared by the same account', () => {
  it('a read that rejects inside the workspace load frees the key: the next load reads again', async () => {
    lab.throwMemberships = true;
    useWorkspace();
    await settled();
    expect(lab.sent.organization_members).toBe(1);
    lab.throwMemberships = false;
    useWorkspace();
    await settled();
    expect(lab.sent.organization_members).toBe(2);
  });

  it("another account never joins this account's read", async () => {
    const held = holdReads('organization_members', 'user_profiles');
    useWorkspace();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(1));
    auth.user = { id: 'u2' }; // the same account epoch, another account's load
    useWorkspace();
    await vi.waitFor(() => expect(lab.sent.organization_members).toBe(2));
    expect(lab.sent.user_profiles).toBe(2);
    expect(lab.membershipUsers).toEqual(['u1', 'u2']);
    auth.user = { id: 'u1' };
    held();
    await settled();
  });
});

describe('workspaceLoadingNow', () => {
  it('counts a load as soon as a mount has started it, before any render shows it, and not once it ended', async () => {
    const release = holdReads('organization_members');
    useWorkspace();
    expect(workspaceLoadingNow()).toBe(true);
    release();
    await settled();
    expect(workspaceLoadingNow()).toBe(false);
  });
});

describe('createSharedReads', () => {
  it('shares the read out under a key, the same answer to every caller', async () => {
    const shared = createSharedReads().read;
    let reads = 0;
    let finish!: (v: string) => void;
    const read = () => {
      reads += 1;
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    };
    const a = shared('k', read);
    const b = shared('k', read);
    expect(reads).toBe(1);
    finish('answer');
    expect(await a).toBe('answer');
    expect(await b).toBe('answer');
  });

  it('keys apart read apart, and a settled key reads again', async () => {
    const shared = createSharedReads().read;
    let reads = 0;
    const read = async () => {
      reads += 1;
      return reads;
    };
    await Promise.all([shared('a', read), shared('b', read)]);
    expect(reads).toBe(2);
    expect(await shared('a', read)).toBe(3);
  });

  it('a failure reaches every caller that shared it, and frees the key', async () => {
    const shared = createSharedReads().read;
    let reads = 0;
    const failing = async () => {
      reads += 1;
      throw new Error('offline');
    };
    const results = await Promise.allSettled([shared('k', failing), shared('k', failing)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(reads).toBe(1);
    await expect(shared('k', async () => 'back')).resolves.toBe('back');
  });

  it('a start that throws before it returns a promise fails its callers and frees the key', async () => {
    const shared = createSharedReads().read;
    await expect(
      shared('k', () => {
        throw new Error('no session');
      }),
    ).rejects.toThrow('no session');
    await expect(shared('k', async () => 'back')).resolves.toBe('back');
  });

  it('abandon frees the key: the next ask sends a new read', async () => {
    const reads = createSharedReads();
    let started = 0;
    const never = () => {
      started += 1;
      return new Promise<string>(() => {});
    };
    const stuck = reads.read('k', never);
    reads.abandon('k', stuck);
    void reads.read('k', never);
    expect(started).toBe(2);
  });

  it('an abandoned read that settles late, or is abandoned again, leaves the newer read in place', async () => {
    const reads = createSharedReads();
    let finishOld!: (v: string) => void;
    const old = reads.read(
      'k',
      () =>
        new Promise<string>((resolve) => {
          finishOld = resolve;
        }),
    );
    reads.abandon('k', old);
    let started = 0;
    const newer = reads.read('k', () => {
      started += 1;
      return new Promise<string>(() => {});
    });
    finishOld('late');
    expect(await old).toBe('late');
    reads.abandon('k', old);
    const joined = reads.read('k', async () => 'should not run');
    expect(joined).toBe(newer);
    expect(started).toBe(1);
  });
});
