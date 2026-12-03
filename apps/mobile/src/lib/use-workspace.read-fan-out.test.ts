import { beforeEach, describe, expect, it, vi } from 'vitest';

import { endAccountEpoch } from './account-epoch';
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
    getItem: async (k: string) => store.get(k) ?? null,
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
    eq: () => members,
    not: () =>
      answer(
        'organization_members',
        lab.failMemberships
          ? { data: null, error: { message: 'TypeError: Network request failed' }, status: 0 }
          : {
              data: [
                {
                  role: 'staff',
                  organization_id: 'org-a',
                  organizations: { name: 'A', mfa_policy: 'optional' },
                },
              ],
              error: null,
              status: 200,
            },
      ),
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
  published.length = 0;
});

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
    const shared = createSharedReads();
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
    const shared = createSharedReads();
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
    const shared = createSharedReads();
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
});
