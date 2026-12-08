import { afterEach, describe, expect, it, vi } from 'vitest';

import { retryWorkspace, setActiveWarehouse, useWorkspace } from './use-workspace';

// The same harness as use-workspace.recovery.test.ts, in a file of its own: the
// workspace state is module-level, and these tests need a first load of their
// own (a workspace not yet shown).
//
// vi.mock / vi.hoisted are hoisted above these imports by vitest's transform.
// React is replaced so calling useWorkspace() runs its effects at once (a
// mount); everything else use-workspace.ts reaches for is faked, so the real
// hydrate, retryWorkspace and setActiveOrg run under node.

type Published = {
  activeOrgId: string | null;
  loading: boolean;
  orgs: unknown[];
  warehouses: { id: string; name: string }[];
  warehousesUnread: boolean;
  activeWarehouseId: string | null;
  activeWarehouseName: string | null;
};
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
const emitAuth = (id: string | null) =>
  auth.listener?.(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
vi.mock('./auth-context', () => ({ useAuth: () => ({ user: auth.user }) }));

const store = vi.hoisted(() => new Map<string, string>());
const storage = vi.hoisted(() => ({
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
// The saved permissions and warehouse scope a switch tells the screens to
// read again (B124); their own tests are use-workspace.saved-access.test.ts.
vi.mock('./use-effective-permissions', () => ({ refreshEffectivePermissions: async () => {} }));
vi.mock('./warehouse-scope', () => ({ refreshWarehouseScope: async () => {} }));
vi.mock('./sync', () => ({
  syncNow: vi.fn(async () => {}),
  syncAfterRunning: vi.fn(async () => {}),
}));
vi.mock('./cycle-count-sync', () => ({ cycleCountSync: { forceSync: vi.fn(async () => {}) } }));

const gate = vi.hoisted(() => ({
  // The membership read answers with an error (offline: postgrest-js status 0).
  failMemberships: false,
  // The warehouse read answers with an error.
  failWarehouses: false,
  // Holds only the NEXT warehouse read.
  nextWarehouses: null as Promise<void> | null,
  // Holds every membership read, and every profile read, while set.
  holdMemberships: null as Promise<void> | null,
  holdProfile: null as Promise<void> | null,
}));
vi.mock('./supabase', () => {
  const offline = {
    data: null,
    error: { message: 'TypeError: Network request failed' },
    status: 0,
  };
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: () => members,
    not: async () => {
      if (gate.holdMemberships) await gate.holdMemberships;
      // Each organization embedded as the real read selects it (name,
      // mfa_policy). 'optional' asks nothing of staff, so the authenticator
      // set-up hold (set-up-hold.ts) never holds these loads; a row whose
      // policy cannot be read is its could-not-check, which reads no
      // warehouses and pulls nothing.
      return gate.failMemberships
        ? offline
        : {
            data: [
              {
                role: 'staff',
                organization_id: 'org-a',
                organizations: { name: 'A', mfa_policy: 'optional' },
              },
              {
                role: 'staff',
                organization_id: 'org-b',
                organizations: { name: 'B', mfa_policy: 'optional' },
              },
            ],
            error: null,
          };
    },
  };
  const profiles = {
    select: () => profiles,
    eq: () => profiles,
    maybeSingle: async () => {
      if (gate.holdProfile) await gate.holdProfile;
      return { data: { default_organization_id: 'org-a' }, error: null };
    },
  };
  const warehouses = {
    select: () => warehouses,
    eq: () => warehouses,
    order: async () => {
      const held = gate.nextWarehouses;
      gate.nextWarehouses = null;
      if (held) await held;
      if (gate.failWarehouses) return offline;
      return {
        data: [
          { id: 'wh-1', name: 'Main', status: 'active' },
          { id: 'wh-2', name: 'Annex', status: 'active' },
        ],
        error: null,
      };
    },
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

const settled = async () => {
  await vi.waitFor(() => expect(published.at(-1)?.loading).toBe(false));
  await new Promise((resolve) => setTimeout(resolve, 10));
};

emitAuth('u1');

afterEach(() => {
  gate.failWarehouses = false;
  vi.restoreAllMocks();
});

const SAVED = JSON.stringify({ orgId: 'org-b', ownerId: 'u1' });

// A slow or failed warehouse read on a FIRST load (nothing on screen to keep)
// used to leave an empty list, so the saved warehouse was "not in it" and every
// list quietly widened to all warehouses. Mutation caught: `read ?? []` back in
// loadWorkspace / switchActiveOrg.
describe('a first load whose warehouse read fails keeps the saved warehouse by its saved name', () => {
  it('shows the saved warehouse, marks the list unread, and reads the list again on the next retry', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    store.set('workspace.savedOrg', SAVED);
    store.set('workspace.activeWarehouseId.org-b', 'wh-2');
    store.set('workspace.activeWarehouseLabel.org-b', JSON.stringify({ id: 'wh-2', name: 'Annex' }));
    gate.failWarehouses = true;
    useWorkspace();
    await settled();
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-b',
      warehousesUnread: true,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
    expect(published.at(-1)?.warehouses).toEqual([{ id: 'wh-2', name: 'Annex' }]);
    // The saved choice itself is untouched.
    expect(store.get('workspace.activeWarehouseId.org-b')).toBe('wh-2');

    // The connection works again: the retry reads the list, with no spinner
    // published over the workspace already shown.
    gate.failWarehouses = false;
    const before = published.length;
    await retryWorkspace();
    await settled();
    expect(published.slice(before).some((s) => s.loading)).toBe(false);
    expect(published.at(-1)).toMatchObject({
      warehousesUnread: false,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
    expect(published.at(-1)?.warehouses.map((w) => w.id)).toEqual(['wh-1', 'wh-2']);

    // A shown workspace with a read list is left alone.
    const after = published.length;
    await retryWorkspace();
    expect(published.length).toBe(after);
  });
});

describe('the saved warehouse is saved with its name', () => {
  it('choosing a warehouse saves its name, and All warehouses clears it', async () => {
    gate.failWarehouses = false;
    useWorkspace();
    await settled();
    await retryWorkspace();
    await setActiveWarehouse('wh-1');
    expect(JSON.parse(store.get('workspace.activeWarehouseLabel.org-b') ?? 'null')).toEqual({
      id: 'wh-1',
      name: 'Main',
    });
    await setActiveWarehouse(null);
    expect(store.has('workspace.activeWarehouseLabel.org-b')).toBe(false);
  });
});
