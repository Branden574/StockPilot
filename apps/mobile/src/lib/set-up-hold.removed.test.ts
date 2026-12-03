import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUpHoldFor, subscribeSetUpHold } from './set-up-hold';
import { readSetUpInputsForHold } from './set-up-inputs';
import { connectSetUpInputs } from './set-up-inputs-source';
import * as workspace from './use-workspace';

/**
 * docket B170 R11, EXECUTED through the app's own reader
 * (set-up-inputs-source.ts) and workspace load (use-workspace.ts): a member
 * held in workspace A, which a workspace load had shown, is removed from A and
 * taps Check again. Before, the hold let go at the answer while the workspace
 * in memory was still A, so the app drew A's name (about 0.5 s on the
 * simulator) until a load chose another. Every moment the app could draw is
 * recorded here: the hold's answer and the workspace published, at each
 * change of either. A's name is never one of them; the app opens in B, or with
 * no workspace when none is left.
 */

/** Each state the workspace published to a screen. */
const published = vi.hoisted(
  () => [] as { activeOrgId: string | null; activeOrgName: string | null; loading: boolean }[],
);
/** What the app could draw at each change: the hold, or the app over the workspace published. */
const frames = vi.hoisted(() => [] as string[]);

vi.mock('react', () => ({
  useState: (v: unknown) => [
    v,
    (next: (typeof published)[number]) => {
      published.push(next);
      frames.push(frameNow());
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

/** The memberships the next read answers (made-up workspaces). */
const answers = vi.hoisted(() => ({ orgs: ['org-a', 'org-b'] as string[] }));
const ORGS: Record<string, { name: string; mfa_policy: string }> = {
  'org-a': { name: 'North Depot', mfa_policy: 'all_required' },
  'org-b': { name: 'South Yard', mfa_policy: 'optional' },
};
const auth = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: { user: { id: string } } | null) => void),
}));
vi.mock('./supabase', () => {
  const members = {
    select: () => members,
    setHeader: () => members,
    eq: () => members,
    not: async () => ({
      data: answers.orgs.map((id) => ({
        role: 'staff',
        organization_id: id,
        organizations: ORGS[id],
      })),
      error: null,
      status: 200,
    }),
  };
  const profiles = {
    select: () => profiles,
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
        // The membership read goes out under the signed-in user's own token
        // (membership-read-session.ts).
        getSession: async () => ({
          data: {
            session: { access_token: 'token', expires_at: 4_102_444_800, user: { id: 'u1' } },
          },
          error: null,
        }),
        getUser: async () => ({ data: { user: { id: 'u1', factors: [] } }, error: null }),
        // The account check (set-up-inputs-source.ts): the server renews the
        // session, so the account is live.
        refreshSession: async () => ({
          data: { session: { user: { id: 'u1' } }, user: { id: 'u1' } },
          error: null,
        }),
        onAuthStateChange: (cb: typeof auth.listener) => {
          auth.listener = cb;
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    },
    readDeviceAuthSession: async () => ({ present: true, userId: 'u1', stepUpOwed: false }),
  };
});

const session = { id: 'u1', factors: [] as { status: string }[] };

function frameNow(): string {
  const hold = setUpHoldFor(session);
  if (hold) return `hold:${hold}`;
  const shown = published.at(-1);
  return `app:${shown?.loading ? 'loading' : (shown?.activeOrgName ?? 'no workspace')}`;
}

/** Held in A, which a workspace load has shown (its name is in memory). */
async function heldInShownA(): Promise<void> {
  answers.orgs = ['org-a', 'org-b'];
  store.set('workspace.savedOrg', JSON.stringify({ orgId: 'org-a', ownerId: 'u1' }));
  await readSetUpInputsForHold('u1');
  // A screen mounting (the hook runs its effects at once here): the workspace load.
  workspace.useWorkspace();
  await vi.waitFor(() => expect(published.at(-1)?.activeOrgName).toBe('North Depot'));
  await vi.waitFor(() => expect(published.at(-1)?.loading).toBe(false));
  expect(setUpHoldFor(session)).toBe('owed');
}

let unsubscribe: (() => void) | null = null;
beforeEach(() => {
  unsubscribe?.();
  auth.listener?.('SIGNED_IN', { user: { id: 'u1' } });
  connectSetUpInputs();
  unsubscribe = subscribeSetUpHold(() => frames.push(frameNow()));
});

describe('removed from the workspace shown while held (B170 R11)', () => {
  it("Check again: A's name is never drawn, and the app opens in B", async () => {
    await heldInShownA();
    frames.length = 0;
    answers.orgs = ['org-b'];
    await readSetUpInputsForHold('u1');
    await vi.waitFor(() => expect(published.at(-1)?.activeOrgId).toBe('org-b'));
    await vi.waitFor(() => expect(published.at(-1)?.loading).toBe(false));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames).not.toContain('app:North Depot');
    expect(frameNow()).toBe('app:South Yard');
  });

  it("removed from every workspace: A's name is never drawn, and the app opens with no workspace", async () => {
    await heldInShownA();
    frames.length = 0;
    answers.orgs = [];
    await readSetUpInputsForHold('u1');
    await vi.waitFor(() => expect(frameNow()).toBe('app:no workspace'));
    expect(frames).not.toContain('app:North Depot');
    expect(published.at(-1)?.activeOrgId).toBeNull();
  });
});
