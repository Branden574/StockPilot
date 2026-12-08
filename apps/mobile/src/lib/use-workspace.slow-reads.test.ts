import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  leaveRemovedWorkspace,
  retryWorkspace,
  setActiveOrg,
  setActiveWarehouse,
  useWorkspace,
} from './use-workspace';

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
  multiRemove: vi.fn(async (keys: readonly string[]) => {
    for (const k of keys) store.delete(k);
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
    store.set(
      'workspace.activeWarehouseLabel.org-b',
      JSON.stringify({ id: 'wh-2', name: 'Annex', ownerId: 'u1' }),
    );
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
      ownerId: 'u1',
    });
    await setActiveWarehouse(null);
    expect(store.has('workspace.activeWarehouseLabel.org-b')).toBe(false);
  });
});

const ID_KEY = 'workspace.activeWarehouseId.org-b';
const LABEL_KEY = 'workspace.activeWarehouseLabel.org-b';
const label = (id: string, name: string, ownerId: string) => JSON.stringify({ id, name, ownerId });

/** A screen mounts: the hook's effects run at once (React is replaced above). */
const mount: () => unknown = useWorkspace;

/** A first load for `id`: the account before it leaves, nothing is on screen,
 *  and storage holds only what `seed` puts there (the saved workspace is
 *  org-b, saved by `id`). Storage is NOT cleared by the account change, as on
 *  the exits that keep the `workspace.` keys (workspace-keys.ts). */
const firstLoadAs = async (id: string, seed: Record<string, string>) => {
  emitAuth(null);
  store.clear();
  store.set('workspace.savedOrg', JSON.stringify({ orgId: 'org-b', ownerId: id }));
  for (const [k, v] of Object.entries(seed)) store.set(k, v);
  auth.user = { id };
  emitAuth(id);
  mount();
  await settled();
};

// The saved name carries the account that saved it, like the saved workspace
// beside it (workspace-keys.ts). Mutation caught: savedWarehouse keeping a
// name whose ownerId is not the account loading.
describe('the saved warehouse name belongs to the account that saved it', () => {
  afterEach(() => {
    auth.user = { id: 'u1' };
  });

  it('a name saved by another account is not shown: all warehouses, list unread', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u2', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-b',
      warehouses: [],
      warehousesUnread: true,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
  });

  it('a name saved with no account is not shown either', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u2', {
      [ID_KEY]: 'wh-2',
      [LABEL_KEY]: JSON.stringify({ id: 'wh-2', name: 'Annex' }),
    });
    expect(published.at(-1)).toMatchObject({
      warehouses: [],
      warehousesUnread: true,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
  });

  it('the account that saved it is still shown it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-b',
      warehouses: [{ id: 'wh-2', name: 'Annex' }],
      warehousesUnread: true,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
  });

  it('a read that answers saves the name for the account that read it', async () => {
    await firstLoadAs('u2', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    expect(published.at(-1)).toMatchObject({ warehousesUnread: false, activeWarehouseId: 'wh-2' });
    expect(JSON.parse(store.get(LABEL_KEY) ?? 'null')).toEqual({
      id: 'wh-2',
      name: 'Annex',
      ownerId: 'u2',
    });
  });

  it('a workspace switch whose warehouse read fails shows only a name this account saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const idA = 'workspace.activeWarehouseId.org-a';
    const labelA = 'workspace.activeWarehouseLabel.org-a';
    await firstLoadAs('u1', { [idA]: 'wh-1', [labelA]: label('wh-1', 'Main', 'u2') });
    gate.failWarehouses = true;
    await setActiveOrg('org-a');
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-a',
      warehouses: [],
      warehousesUnread: true,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
    // Back to org-b, whose name this account saved: the switch keeps it.
    store.set(ID_KEY, 'wh-2');
    store.set(LABEL_KEY, label('wh-2', 'Annex', 'u1'));
    await setActiveOrg('org-b');
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-b',
      warehouses: [{ id: 'wh-2', name: 'Annex' }],
      warehousesUnread: true,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
  });
});

describe('a first load whose warehouse read fails: the other paths', () => {
  afterEach(() => {
    auth.user = { id: 'u1' };
  });

  it('the saved warehouse is no longer in the list once it is read: all warehouses, name removed, id kept', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-9', [LABEL_KEY]: label('wh-9', 'Closed', 'u1') });
    expect(published.at(-1)).toMatchObject({
      warehousesUnread: true,
      activeWarehouseId: 'wh-9',
      activeWarehouseName: 'Closed',
    });
    gate.failWarehouses = false;
    await retryWorkspace();
    await settled();
    expect(published.at(-1)).toMatchObject({
      warehousesUnread: false,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
    expect(published.at(-1)?.warehouses.map((w) => w.id)).toEqual(['wh-1', 'wh-2']);
    expect(store.has(LABEL_KEY)).toBe(false);
    expect(store.get(ID_KEY)).toBe('wh-9');
  });

  it('no name saved: all warehouses and unread, then the retry reads the list and saves the name', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2' });
    expect(published.at(-1)).toMatchObject({
      warehouses: [],
      warehousesUnread: true,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
    gate.failWarehouses = false;
    await retryWorkspace();
    await settled();
    expect(published.at(-1)).toMatchObject({
      warehousesUnread: false,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
    expect(JSON.parse(store.get(LABEL_KEY) ?? 'null')).toEqual({
      id: 'wh-2',
      name: 'Annex',
      ownerId: 'u1',
    });
  });

  it('a retry whose read fails again keeps what is shown, with no spinner, still unread', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    const before = published.length;
    await retryWorkspace();
    await settled();
    expect(published.slice(before).some((s) => s.loading)).toBe(false);
    expect(published.at(-1)).toMatchObject({
      activeOrgId: 'org-b',
      warehouses: [{ id: 'wh-2', name: 'Annex' }],
      warehousesUnread: true,
      activeWarehouseId: 'wh-2',
      activeWarehouseName: 'Annex',
    });
    expect(store.get(LABEL_KEY)).toBe(label('wh-2', 'Annex', 'u1'));
  });

  it.each([
    ['saved for another warehouse', label('wh-1', 'Main', 'u1')],
    ['not JSON', 'Annex'],
    ['with no name', JSON.stringify({ id: 'wh-2', ownerId: 'u1' })],
  ])('a saved name that is %s is no name', async (_what, stored) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: stored });
    expect(published.at(-1)).toMatchObject({
      warehouses: [],
      warehousesUnread: true,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
  });

  it('signing out while the list is unread: the next account does not start unread', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    gate.failWarehouses = true;
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    expect(published.at(-1)?.warehousesUnread).toBe(true);
    emitAuth(null);
    expect(published.at(-1)).toMatchObject({
      activeOrgId: null,
      warehouses: [],
      warehousesUnread: false,
      activeWarehouseId: null,
      activeWarehouseName: null,
    });
    emitAuth('u2');
    expect(published.at(-1)).toMatchObject({ warehousesUnread: false, activeWarehouseId: null });
  });
});

// The name is written only once the load (or the switch) knows the account is
// still the one it started for. It used to be written inside the warehouse
// resolution, before that check, so a write could land after the sign-out
// that had just removed the key. Mutation caught: saveWarehouseLabel called
// from resolveWarehouses again.
describe('the saved name is not written for an account that left during the read', () => {
  afterEach(() => {
    auth.user = { id: 'u1' };
    gate.nextWarehouses = null;
  });

  it('a load: the account signs out while the warehouse read is out', async () => {
    let release = () => {};
    await firstLoadAs('u1', {});
    emitAuth(null);
    store.clear();
    store.set('workspace.savedOrg', JSON.stringify({ orgId: 'org-b', ownerId: 'u1' }));
    store.set(ID_KEY, 'wh-2');
    gate.nextWarehouses = new Promise<void>((resolve) => {
      release = resolve;
    });
    emitAuth('u1');
    useWorkspace();
    await vi.waitFor(() => expect(gate.nextWarehouses).toBeNull());
    emitAuth(null); // the account leaves; the read answers after it
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.has(LABEL_KEY)).toBe(false);
  });

  it('a switch: the account signs out while the warehouse read is out', async () => {
    let release = () => {};
    await firstLoadAs('u1', { 'workspace.activeWarehouseId.org-a': 'wh-1' });
    gate.nextWarehouses = new Promise<void>((resolve) => {
      release = resolve;
    });
    const switching = setActiveOrg('org-a');
    await vi.waitFor(() => expect(gate.nextWarehouses).toBeNull());
    emitAuth(null);
    release();
    await switching;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.has('workspace.activeWarehouseLabel.org-a')).toBe(false);
  });
});

// A workspace the account was removed from keeps no warehouse choice on the
// phone: added back later, with other warehouses, a slow first read would
// have shown the old one by name. Mutation caught: forgetLeftWorkspace
// leaving the two warehouse keys.
describe('leaving a workspace the account was removed from', () => {
  it('forgets the warehouse saved for it, and its name', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    store.set('workspace.activeWarehouseId.org-a', 'wh-1');
    expect(published.at(-1)).toMatchObject({ activeOrgId: 'org-b', activeWarehouseId: 'wh-2' });
    const orgs = published.at(-1)?.orgs as { id: string }[];
    leaveRemovedWorkspace(
      'u1',
      orgs.filter((o) => o.id !== 'org-b') as Parameters<typeof leaveRemovedWorkspace>[1],
    );
    await settled();
    expect(published.at(-1)).toMatchObject({ activeOrgId: 'org-a' });
    expect(store.has(ID_KEY)).toBe(false);
    expect(store.has(LABEL_KEY)).toBe(false);
    // Another workspace's choice is not touched.
    expect(store.get('workspace.activeWarehouseId.org-a')).toBe('wh-1');
  });

  // Mutation caught: the bare removal inside the one try, where a storage
  // fault on the warehouse key skipped everything after it.
  it('a failed removal of the warehouse key does not stop the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await firstLoadAs('u1', { [ID_KEY]: 'wh-2', [LABEL_KEY]: label('wh-2', 'Annex', 'u1') });
    const orgs = published.at(-1)?.orgs as { id: string }[];
    const removeItem = storage.removeItem.getMockImplementation();
    storage.removeItem.mockImplementation(async (k: string) => {
      if (k === ID_KEY) throw new Error('storage fault');
      await removeItem?.(k);
    });
    try {
      leaveRemovedWorkspace(
        'u1',
        orgs.filter((o) => o.id !== 'org-b') as Parameters<typeof leaveRemovedWorkspace>[1],
      );
      await settled();
    } finally {
      if (removeItem) storage.removeItem.mockImplementation(removeItem);
    }
    expect(store.has(LABEL_KEY)).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      '[workspace] removing the left workspace warehouse failed',
      expect.any(Error),
    );
    // The fault stayed with that one key: the rest of the forgetting ran.
    expect(warn).not.toHaveBeenCalledWith(
      '[workspace] forgetting the saved workspace that was left failed',
      expect.anything(),
    );
  });
});
