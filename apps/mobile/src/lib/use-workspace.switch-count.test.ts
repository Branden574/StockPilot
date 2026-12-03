import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * docket B127: the count the side menu's navigator is keyed by
 * (app/(drawer)/_layout.tsx), EXECUTED through the real workspace load and
 * switch. It goes up when the workspace shown is replaced (a switch, a load
 * that chose another, a workspace the account is no longer in), and before
 * any screen hears of the new workspace; never for the first workspace at
 * launch or sign-in, a load that shows the same one again, or a sign-out.
 * React is replaced so a screen mounting runs its effects at once; each state
 * a screen is told is recorded with the count at that moment.
 */

type Ws = typeof import('./use-workspace');
const mod = vi.hoisted(() => ({ ws: null as Ws | null }));
const ws = (): Ws => mod.ws!;

/** Each state a screen was told, with the count when it was told. */
const told = vi.hoisted(
  () => [] as { activeOrgId: string | null; loading: boolean; switches: number }[],
);
/** What useWorkspaceSwitchCount subscribed with. */
const hookSubscriptions = vi.hoisted(() => [] as ((cb: () => void) => () => void)[]);
vi.mock('react', () => ({
  useState: (v: unknown) => [
    v,
    (next: { activeOrgId: string | null; loading: boolean }) =>
      told.push({
        activeOrgId: next.activeOrgId,
        loading: next.loading,
        switches: mod.ws!.workspaceSwitchCount(),
      }),
  ],
  useEffect: (fn: () => unknown) => {
    fn();
  },
  useSyncExternalStore: (subscribe: (cb: () => void) => () => void, get: () => number) => {
    hookSubscriptions.push(subscribe);
    return get();
  },
}));

const auth = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
const emitAuth = (id: string | null) =>
  auth.listener?.(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const store = vi.hoisted(() => new Map<string, string>());
const storage = vi.hoisted(() => ({
  getAllKeys: vi.fn(async () => [...store.keys()]),
  getItem: vi.fn(async (k: string) => store.get(k) ?? null),
  setItem: vi.fn(async (k: string, v: string) => {
    store.set(k, v);
  }),
  removeItem: vi.fn(async (k: string) => {
    store.delete(k);
  }),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }));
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

/** Each account's memberships (made-up workspaces), and its default. */
const accounts = vi.hoisted(() => ({
  orgs: { u1: ['org-a', 'org-b'], u2: ['org-c'] } as Record<string, string[]>,
  defaults: { u1: 'org-a', u2: 'org-c' } as Record<string, string>,
}));
vi.mock('./supabase', () => {
  let memberOf = '';
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: (_col: string, id: string) => {
      memberOf = id;
      return members;
    },
    not: async () => ({
      data: (accounts.orgs[memberOf] ?? []).map((id) => ({
        role: 'staff',
        organization_id: id,
        // 'optional' asks nothing of staff: no load here is held for set-up.
        organizations: { name: id.toUpperCase(), mfa_policy: 'optional' },
      })),
      error: null,
      status: 200,
    }),
  };
  let profileOf = '';
  const profiles = {
    select: () => profiles,
    eq: (_col: string, id: string) => {
      profileOf = id;
      return profiles;
    },
    maybeSingle: async () => ({
      data: { default_organization_id: accounts.defaults[profileOf] ?? null },
      error: null,
    }),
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
        // The membership read goes out under the signed-in user's own token
        // (membership-read-session.ts).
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
  };
});

/** A screen mounting (its effects run at once here): the workspace load. */
async function mountShows(orgId: string | null): Promise<void> {
  ws().useWorkspace();
  await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ activeOrgId: orgId, loading: false }));
  await new Promise((resolve) => setTimeout(resolve, 10));
}

beforeEach(async () => {
  vi.resetModules(); // a fresh workspace module, count and account per test
  store.clear();
  told.length = 0;
  hookSubscriptions.length = 0;
  accounts.orgs = { u1: ['org-a', 'org-b'], u2: ['org-c'] };
  auth.user = { id: 'u1' };
  mod.ws = await import('./use-workspace');
  emitAuth('u1'); // the launch's first auth event: u1 is signed in
});

describe('the workspace switch count (B127)', () => {
  it('the first workspace at launch or sign-in does not count, nor a load that shows it again', async () => {
    await mountShows('org-a');
    expect(ws().workspaceSwitchCount()).toBe(0);
    // Another screen mounting: the same workspace, loaded again.
    await mountShows('org-a');
    expect(ws().workspaceSwitchCount()).toBe(0);
    expect(told.every((t) => t.switches === 0)).toBe(true);
  });

  it('a switch counts once, before any screen is told of the new workspace', async () => {
    await mountShows('org-a');
    await ws().setActiveOrg('org-b');
    expect(ws().workspaceSwitchCount()).toBe(1);
    const firstToldB = told.find((t) => t.activeOrgId === 'org-b');
    expect(firstToldB?.switches).toBe(1);
    // Its warehouses, published after, are the same workspace: no second count.
    expect(told.filter((t) => t.activeOrgId === 'org-b').every((t) => t.switches === 1)).toBe(true);
    // Choosing the workspace shown again changes nothing; back to A counts again.
    await ws().setActiveOrg('org-b');
    expect(ws().workspaceSwitchCount()).toBe(1);
    await ws().setActiveOrg('org-a');
    expect(ws().workspaceSwitchCount()).toBe(2);
  });

  it('a load that chooses another workspace than the one shown counts once', async () => {
    await mountShows('org-a');
    // B is saved as u1's choice (as the holding screen's switch saves it), then a screen mounts.
    const { saveWorkspace } = await import('./workspace-keys');
    await saveWorkspace(storage, 'org-b', 'u1');
    await mountShows('org-b');
    expect(ws().workspaceSwitchCount()).toBe(1);
    expect(told.find((t) => t.activeOrgId === 'org-b')?.switches).toBe(1);
  });

  it('a workspace the account is no longer in counts once as it is left, and the one chosen next does not count again', async () => {
    await mountShows('org-a');
    const from = told.length;
    accounts.orgs.u1 = ['org-b'];
    await mountShows('org-b');
    expect(ws().workspaceSwitchCount()).toBe(1);
    // The screens were told "no workspace" already counted, then B with no further count.
    const after = told.slice(from);
    const left = after.findIndex((t) => t.activeOrgId === null);
    expect(left).toBeGreaterThan(-1);
    expect(after.slice(0, left).every((t) => t.activeOrgId === 'org-a')).toBe(true);
    expect(after.slice(left).every((t) => t.switches === 1)).toBe(true);
    expect(after.at(-1)?.activeOrgId).toBe('org-b');
  });

  it('removed from every workspace: counted once as it is left, nothing more', async () => {
    await mountShows('org-a');
    accounts.orgs.u1 = [];
    // An answer listing no workspace is "could not check" until the account
    // check finds the account live after it: A stays, nothing counted.
    await mountShows('org-a');
    expect(ws().workspaceSwitchCount()).toBe(0);
    const inputs = await import('./set-up-inputs');
    inputs.noteAccountLive('u1', inputs.beginSetUpRead());
    await mountShows(null);
    expect(ws().workspaceSwitchCount()).toBe(1);
  });

  it('a sign-out, then another account signing in: neither counts', async () => {
    await mountShows('org-a');
    emitAuth(null);
    expect(told.at(-1)?.activeOrgId).toBeNull();
    expect(ws().workspaceSwitchCount()).toBe(0);
    auth.user = { id: 'u2' };
    emitAuth('u2');
    await mountShows('org-c');
    expect(ws().workspaceSwitchCount()).toBe(0);
    // u1 back on this phone later, with A saved by u1: still a first workspace.
    emitAuth(null);
    auth.user = { id: 'u1' };
    emitAuth('u1');
    await mountShows('org-a');
    expect(ws().workspaceSwitchCount()).toBe(0);
  });

  it('useWorkspaceSwitchCount reads the count and is told each time it goes up', async () => {
    await mountShows('org-a');
    expect(ws().useWorkspaceSwitchCount()).toBe(0);
    expect(hookSubscriptions).toHaveLength(1);
    const seen: number[] = [];
    const unsubscribe = hookSubscriptions[0]!(() => seen.push(ws().workspaceSwitchCount()));
    await ws().setActiveOrg('org-b');
    expect(seen[0]).toBe(1);
    unsubscribe();
    const before = seen.length;
    await ws().setActiveOrg('org-a');
    expect(seen).toHaveLength(before);
    expect(ws().useWorkspaceSwitchCount()).toBe(2);
  });
});
