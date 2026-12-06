import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Review of docket B170, EXECUTED through the real workspace load and the
 * real answers store (set-up-inputs.ts), with a storage that keeps what it is
 * given:
 *   - leaving a workspace the account was removed from also forgets its SAVED
 *     record, so later requests stop naming it (api.ts orgHeader), after
 *     recording the cache repair owed (the record was its signal);
 *   - a membership read that started first and landed last is ignored by the
 *     recorder, and goes on to do nothing else: it never leaves the
 *     workspace shown on its older list.
 */

type Ws = typeof import('./use-workspace');
const mod = vi.hoisted(() => ({ ws: null as Ws | null }));
const ws = (): Ws => mod.ws!;

/** Each state a screen was told. */
const told = vi.hoisted(() => [] as { activeOrgId: string | null; loading: boolean }[]);
vi.mock('react', () => ({
  useState: (v: unknown) => [
    v,
    (next: { activeOrgId: string | null; loading: boolean }) =>
      told.push({ activeOrgId: next.activeOrgId, loading: next.loading }),
  ],
  useEffect: (fn: () => unknown) => {
    fn();
  },
  useSyncExternalStore: (_subscribe: unknown, get: () => number) => get(),
}));

const auth = vi.hoisted(() => ({
  user: { id: 'u1' } as { id: string } | null,
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
const emitAuth = (id: string | null) =>
  auth.listener?.(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const store = vi.hoisted(() => new Map<string, string>());
const storeFaults = vi.hoisted(() => ({ setItem: null as null | ((key: string) => boolean) }));
const storage = vi.hoisted(() => ({
  getAllKeys: vi.fn(async () => [...store.keys()]),
  getItem: vi.fn(async (k: string) => store.get(k) ?? null),
  setItem: vi.fn(async (k: string, v: string) => {
    if (storeFaults.setItem?.(k)) throw new Error('storage full');
    store.set(k, v);
  }),
  removeItem: vi.fn(async (k: string) => {
    store.delete(k);
  }),
  multiRemove: vi.fn(async (keys: readonly string[]) => {
    for (const k of keys) store.delete(k);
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
    maybeSingle: async () => ({
      data: { id: 'u1', default_organization_id: 'org-a', disabled_at: null },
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

const SAVED = 'workspace.savedOrg';
const LEGACY = 'workspace.activeOrgId';
const REPAIR = 'sp_cache_repair_owed';

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

/** A screen mounting (its effects run at once here): the workspace load. */
async function mountShows(orgId: string | null): Promise<void> {
  ws().useWorkspace();
  await vi.waitFor(() => expect(told.at(-1)).toMatchObject({ activeOrgId: orgId, loading: false }));
  await settle();
}

/** What u1's requests name now (api.ts orgHeader reads exactly this). */
async function requestsName(): Promise<string | null> {
  const keys = await import('./workspace-keys');
  return keys.savedWorkspaceFor(await keys.readSavedWorkspace(storage), 'u1');
}

/** u1 shown A, A saved as u1's (the first load), the cache repair done. */
async function shownA(): Promise<void> {
  await mountShows('org-a');
  expect(JSON.parse(store.get(SAVED) ?? 'null')).toEqual({ orgId: 'org-a', ownerId: 'u1' });
  store.delete(REPAIR);
}

/** u1 removed from every workspace, the account check finding it live: A is left. */
async function removedFromEverything(): Promise<void> {
  server.orgs = [];
  await mountShows('org-a');
  const inputs = await import('./set-up-inputs');
  inputs.noteAccountLive('u1', inputs.beginSetUpRead());
  await mountShows(null);
  await settle();
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  store.clear();
  storeFaults.setItem = null;
  told.length = 0;
  server.orgs = ['org-a', 'org-b'];
  server.hold = null;
  auth.user = { id: 'u1' };
  mod.ws = await import('./use-workspace');
  emitAuth('u1');
});

describe('leaving a removed workspace forgets its saved record (B170 review, point 4)', () => {
  it('removed from every workspace: the record goes, requests name none, the repair is owed', async () => {
    await shownA();
    expect(await requestsName()).toBe('org-a');
    await removedFromEverything();
    expect(store.has(SAVED)).toBe(false);
    expect(store.has(LEGACY)).toBe(false);
    expect(await requestsName()).toBeNull();
    // The record was the cache's signal: the repair is owed before it went.
    expect(store.has(REPAIR)).toBe(true);
    const order = storage.setItem.mock.invocationCallOrder.at(-1)!;
    expect(storage.setItem.mock.calls.at(-1)?.[0]).toBe(REPAIR);
    expect(storage.multiRemove.mock.invocationCallOrder.at(-1)).toBeGreaterThan(order);
  });

  it('removed from the shown one only: the workspace chosen next is the one saved and named', async () => {
    await shownA();
    server.orgs = ['org-b'];
    await mountShows('org-b');
    await settle();
    expect(JSON.parse(store.get(SAVED) ?? 'null')).toEqual({ orgId: 'org-b', ownerId: 'u1' });
    expect(await requestsName()).toBe('org-b');
  });

  it('an older build record with no owner naming it goes too', async () => {
    await shownA();
    store.delete(SAVED);
    store.set(LEGACY, 'org-a');
    expect(await requestsName()).toBe('org-a');
    await removedFromEverything();
    expect(store.has(LEGACY)).toBe(false);
    expect(await requestsName()).toBeNull();
  });

  it('another account record is left as it is', async () => {
    await shownA();
    store.set(SAVED, JSON.stringify({ orgId: 'org-a', ownerId: 'u2' }));
    await removedFromEverything();
    expect(JSON.parse(store.get(SAVED) ?? 'null')).toEqual({ orgId: 'org-a', ownerId: 'u2' });
  });

  it('the repair cannot be recorded: the record stays, so the next load still clears the cache', async () => {
    await shownA();
    storeFaults.setItem = (key) => key === REPAIR;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await removedFromEverything();
    expect(JSON.parse(store.get(SAVED) ?? 'null')).toEqual({ orgId: 'org-a', ownerId: 'u1' });
    expect(storage.multiRemove).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('an older membership read that lands late is ignored, and does nothing (B170 review, point 5)', () => {
  it('two overlapping reads: the older one lands last listing less, and A stays shown', async () => {
    await shownA();
    const switchesBefore = ws().workspaceSwitchCount();
    const from = told.length;
    const held: ((orgs: string[]) => void)[] = [];
    server.hold = held;
    // The older read starts first, then the newer one.
    const older = ws().loadOrgs('u1');
    await settle();
    const newer = ws().loadOrgs('u1');
    await settle();
    expect(held).toHaveLength(2);
    server.hold = null;
    // The newer one lands first and lists A (the member was added back to A
    // between the two reads); the older one lands last, without A.
    held[1]!(['org-a', 'org-b']);
    expect((await newer)?.map((o) => o.id)).toEqual(['org-a', 'org-b']);
    held[0]!(['org-b']);
    // Its own older list is never handed on: its caller is handed the later
    // answer, as a workspace load that shared it needs (simulator walk N2).
    expect((await older)?.map((o) => o.id)).toEqual(['org-a', 'org-b']);
    await settle();
    expect(told.at(-1)).toMatchObject({ activeOrgId: 'org-a' });
    expect(told.slice(from).some((t) => t.activeOrgId === null)).toBe(false);
    expect(ws().workspaceSwitchCount()).toBe(switchesBefore);
    expect(JSON.parse(store.get(SAVED) ?? 'null')).toEqual({ orgId: 'org-a', ownerId: 'u1' });
    const inputs = await import('./set-up-inputs');
    expect(inputs.workspaceAccessIn('u1', 'org-a')).toBe('member');
  });

  it('the same two reads landing in order: the newer answer is the one acted on', async () => {
    await shownA();
    const from = told.length;
    const held: ((orgs: string[]) => void)[] = [];
    server.hold = held;
    const older = ws().loadOrgs('u1');
    await settle();
    const newer = ws().loadOrgs('u1');
    await settle();
    server.hold = null;
    held[0]!(['org-a', 'org-b']);
    expect((await older)?.map((o) => o.id)).toEqual(['org-a', 'org-b']);
    held[1]!(['org-b']);
    expect((await newer)?.map((o) => o.id)).toEqual(['org-b']);
    await settle();
    // Recorded and acted on: A is left.
    expect(told.slice(from).some((t) => t.activeOrgId === null)).toBe(true);
  });
});
