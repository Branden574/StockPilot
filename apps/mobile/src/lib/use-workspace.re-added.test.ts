import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * REMOVED FROM ONE WORKSPACE, THEN ADDED BACK (simulator walk N3, 2026-12-03),
 * executed through the real workspace load and the real answers store
 * (set-up-inputs.ts). A member of A and B was removed from A (shown): the app
 * left A for B, and the switcher listed B only. Added back to A, every return
 * to the foreground sent a membership read (the set-up check's, through
 * loadOrgs) that listed A again, yet A came back to the switcher only after
 * a cold start: the list was replaced only by a workspace load.
 */

type Ws = typeof import('./use-workspace');
const mod = vi.hoisted(() => ({ ws: null as Ws | null }));
const ws = (): Ws => mod.ws!;

type Told = { activeOrgId: string | null; loading: boolean; orgs: { id: string }[] };
const told = vi.hoisted(() => [] as Told[]);
vi.mock('react', () => ({
  useState: (v: unknown) => [v, (next: Told) => told.push(next)],
  useEffect: (fn: () => unknown) => {
    fn();
  },
  useSyncExternalStore: (_subscribe: unknown, get: () => number) => get(),
}));

/** A made-up access token whose session id is `sid` (membership-read-session.ts reads it). */
const tokenFor = (sid: string) => `x.${btoa(JSON.stringify({ session_id: sid }))}.y`;

const auth = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  token: '',
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => [...store.keys()],
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: async (k: string) => {
      store.delete(k);
    },
    multiRemove: async (keys: readonly string[]) => {
      for (const k of keys) store.delete(k);
    },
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

/** The workspaces u1's membership reads list (made-up), and reads held open. */
const server = vi.hoisted(() => ({
  orgs: ['org-a', 'org-b'] as string[],
  /** When set, the next reads wait here instead of answering at once. */
  hold: null as null | ((orgs: string[]) => void)[],
}));
vi.mock('./supabase', () => {
  const answer = (orgs: string[]) => ({
    data: orgs.map((id) => ({
      role: 'staff',
      organization_id: id,
      organizations: { name: id.toUpperCase(), mfa_policy: 'optional' },
    })),
    error: null,
    status: 200,
  });
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: () => members,
    not: () => {
      if (server.hold) {
        const held = server.hold;
        return new Promise((resolve) => held.push((orgs) => resolve(answer(orgs))));
      }
      return Promise.resolve(answer(server.orgs));
    },
  };
  const profiles = {
    select: () => profiles,
    setHeader: () => profiles,
    eq: () => profiles,
    maybeSingle: async () => ({ data: { default_organization_id: 'org-a' }, error: null }),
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
            session: auth.user
              ? { access_token: auth.token, expires_at: 4_102_444_800, user: auth.user }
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
  };
});

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

const ids = (orgs: readonly { id: string }[] | null | undefined) => orgs?.map((o) => o.id) ?? null;
const last = () => told.at(-1)!;

/** u1 was shown A, then removed from it: the app left A for B, and lists B only. */
async function removedFromA(): Promise<void> {
  ws().useWorkspace();
  await vi.waitFor(() => expect(last()).toMatchObject({ activeOrgId: 'org-a', loading: false }));
  await settle();
  server.orgs = ['org-b'];
  expect(ids(await ws().loadOrgs('u1'))).toEqual(['org-b']); // a foreground's read
  await vi.waitFor(() => expect(last()).toMatchObject({ activeOrgId: 'org-b', loading: false }));
  await settle();
  expect(ids(last().orgs)).toEqual(['org-b']);
}

/** A row queued in A by u1, as the drains judge it with B shown. */
async function rowInA() {
  const { outboxSendDecision } = await import('./outbox-scope');
  return outboxSendDecision(
    { organizationId: 'org-a', userId: 'u1' },
    { orgId: 'org-b', userId: 'u1', stepUpOwed: false },
  );
}

beforeEach(async () => {
  vi.resetModules();
  store.clear();
  told.length = 0;
  server.orgs = ['org-a', 'org-b'];
  server.hold = null;
  auth.user = { id: 'u1' };
  auth.token = tokenFor('sign-in-1');
  mod.ws = await import('./use-workspace');
  auth.listener?.('SIGNED_IN', { user: { id: 'u1' } });
});

describe('a workspace the member is added back to returns to the switcher', () => {
  it('the next answer that lists it (a foreground read) puts it back, and B stays shown', async () => {
    await removedFromA();
    const switches = ws().workspaceSwitchCount();
    server.orgs = ['org-a', 'org-b']; // added back to A
    await ws().loadOrgs('u1'); // the next return to the foreground
    await settle();
    expect(ids(last().orgs)).toEqual(['org-a', 'org-b']);
    expect(last().activeOrgId).toBe('org-b');
    expect(ws().workspaceSwitchCount()).toBe(switches);
  });

  it('a held change queued in A is sent again once an answer lists A (within the 10 minutes)', async () => {
    await removedFromA();
    expect(await rowInA()).toMatchObject({ send: false, reason: 'workspace-removed', park: false });
    server.orgs = ['org-a', 'org-b'];
    await ws().loadOrgs('u1');
    expect(await rowInA()).toMatchObject({ send: true, orgId: 'org-a', userId: 'u1' });
  });

  it('an older read that lands late listing A adds nothing', async () => {
    await removedFromA();
    const held: ((orgs: string[]) => void)[] = [];
    server.hold = held;
    const older = ws().loadOrgs('u1');
    await settle();
    const newer = ws().loadOrgs('u1');
    await settle();
    server.hold = null;
    held[1]!(['org-b']); // the newer read: still without A
    await newer;
    held[0]!(['org-a', 'org-b']); // the older one lands last, listing A
    expect(ids(await older)).toEqual(['org-b']); // handed the newer answer
    await settle();
    expect(ids(last().orgs)).toEqual(['org-b']);
    expect(await rowInA()).toMatchObject({ send: false, reason: 'workspace-removed' });
  });

  it('a read sent under another sign-in adds nothing', async () => {
    await removedFromA();
    const held: ((orgs: string[]) => void)[] = [];
    server.hold = held;
    const read = ws().loadOrgs('u1');
    await settle();
    server.hold = null;
    auth.token = tokenFor('sign-in-2'); // signed in again while it was out
    held[0]!(['org-a', 'org-b']);
    expect(await read).toBeNull();
    await settle();
    expect(ids(last().orgs)).toEqual(['org-b']);
    expect(await rowInA()).toMatchObject({ send: false, reason: 'workspace-removed' });
  });
});
