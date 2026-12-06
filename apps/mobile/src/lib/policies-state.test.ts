import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listEntry, ORG, POL2, USER } from './__fixtures__/policy-fixtures';
import { accountScopedStorageKeys } from './account-eviction';
import { parsePolicyList } from './policies-api';
import {
  forgetPoliciesState,
  hidePolicyPrompt,
  lastListFor,
  loadPoliciesMenu,
  noteDrawerOpen,
  noteListRead,
  notePoliciesChanged,
  policiesInMenu,
  policiesReadGuard,
  POLICIES_MENU_STORAGE_KEY,
  policiesSnapshot,
  promptHidden,
  resetPoliciesStateForTests,
  subscribePolicies,
  type PoliciesStorage,
} from './policies-state';

vi.mock('./api', () => ({ api: vi.fn(), ApiError: class extends Error {} }));
vi.mock('./outbox-scope', () => ({ OutboxSessionChangedError: class extends Error {} }));

const OTHER_USER = '77777777-7777-4777-8777-777777777777';

function memoryStorage(initial: Record<string, string> = {}): PoliciesStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: async (k) => data[k] ?? null,
    setItem: async (k, v) => {
      data[k] = v;
    },
  };
}

const list = (n: number, org = ORG) =>
  parsePolicyList({ organizationId: org, owedCount: n, policies: n > 0 ? [listEntry()] : [] })!;

beforeEach(() => resetPoliciesStateForTests());

describe('the side menu row', () => {
  it('appears for this account and workspace once a list read held a policy, and is saved', async () => {
    const storage = memoryStorage();
    await loadPoliciesMenu(storage);
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(false);
    noteListRead(USER, ORG, list(0));
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(false);
    noteListRead(USER, ORG, list(1));
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(true);
    expect(JSON.parse(storage.data[POLICIES_MENU_STORAGE_KEY]!)).toEqual([`${USER}|${ORG}`]);
    // Never for another account or another workspace.
    expect(policiesInMenu(policiesSnapshot(), OTHER_USER, ORG)).toBe(false);
    expect(policiesInMenu(policiesSnapshot(), USER, POL2)).toBe(false);
    // An empty list later keeps it: the member has had a policy here.
    noteListRead(USER, ORG, list(0));
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(true);
  });

  it('comes back from the saved keys on the next run; an unreadable save is no keys', async () => {
    await loadPoliciesMenu(memoryStorage({ [POLICIES_MENU_STORAGE_KEY]: JSON.stringify([`${USER}|${ORG}`]) }));
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(true);
    resetPoliciesStateForTests();
    await loadPoliciesMenu(memoryStorage({ [POLICIES_MENU_STORAGE_KEY]: '{not json' }));
    expect(policiesSnapshot().menu).toEqual([]);
    expect(policiesSnapshot().menuLoaded).toBe(true);
  });

  it('the saved key is wiped with the account (the eviction\'s workspace. prefix)', () => {
    expect(accountScopedStorageKeys([POLICIES_MENU_STORAGE_KEY, 'whatsnew.seen'])).toEqual([POLICIES_MENU_STORAGE_KEY]);
  });

  it('an answer for another workspace is not kept', () => {
    noteListRead(USER, ORG, list(1, POL2));
    expect(lastListFor(policiesSnapshot(), USER, ORG)).toBeNull();
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(false);
  });
});

describe('the prompt\'s state', () => {
  it('Hide for now hides it for this account and workspace only, in this run', () => {
    hidePolicyPrompt(USER, ORG);
    expect(promptHidden(policiesSnapshot(), USER, ORG)).toBe(true);
    expect(promptHidden(policiesSnapshot(), USER, POL2)).toBe(false);
    resetPoliciesStateForTests();
    expect(promptHidden(policiesSnapshot(), USER, ORG)).toBe(false);
  });

  it('an acknowledgement bumps the change count (the prompt reads again)', () => {
    const before = policiesSnapshot().changes;
    notePoliciesChanged();
    expect(policiesSnapshot().changes).toBe(before + 1);
  });
  // Found on the simulator walk (iPad): the prompt, drawn over the whole app,
  // sat over the open side menu and its Sign out. Mutation caught: a menu
  // state that never reaches the store, or one that stays open after the
  // menu goes away.
  it('knows when the side menu is open, and only tells its listeners on a change', () => {
    const heard = vi.fn();
    subscribePolicies(heard);
    expect(policiesSnapshot().drawerOpen).toBe(false);
    noteDrawerOpen(true);
    expect(policiesSnapshot().drawerOpen).toBe(true);
    noteDrawerOpen(true);
    expect(heard).toHaveBeenCalledTimes(1);
    noteDrawerOpen(false);
    expect(policiesSnapshot().drawerOpen).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });
});

// S3 of the review: a sign-out's wipe must not be undone by the module's own memory.
describe('signing out forgets the account', () => {
  const USER_B = '88888888-8888-4888-8888-888888888888';
  const ORG_B = '99999999-9999-4999-8999-999999999999';

  it('the saved pairs of the signed-out account are not written back by the next read', async () => {
    const storage = memoryStorage();
    await loadPoliciesMenu(storage);
    noteListRead(USER, ORG, list(1));
    expect(JSON.parse(storage.data[POLICIES_MENU_STORAGE_KEY]!)).toEqual([`${USER}|${ORG}`]);
    // The sign-out: memory first, then the wipe of the saved keys.
    forgetPoliciesState();
    delete storage.data[POLICIES_MENU_STORAGE_KEY];
    noteListRead(USER_B, ORG_B, list(1, ORG_B));
    expect(JSON.parse(storage.data[POLICIES_MENU_STORAGE_KEY]!)).toEqual([`${USER_B}|${ORG_B}`]);
    expect(policiesInMenu(policiesSnapshot(), USER, ORG)).toBe(false);
  });

  it('the old account\'s lists, hidden flags and change count go too', () => {
    noteListRead(USER, ORG, list(1));
    hidePolicyPrompt(USER, ORG);
    notePoliciesChanged();
    forgetPoliciesState();
    expect(lastListFor(policiesSnapshot(), USER, ORG)).toBeNull();
    expect(promptHidden(policiesSnapshot(), USER, ORG)).toBe(false);
    expect(policiesSnapshot().changes).toBe(0);
  });

  it('a menu read that was still out at the sign-out brings nothing back', async () => {
    let release!: (v: string | null) => void;
    const slow: PoliciesStorage = {
      getItem: () => new Promise((r) => (release = r)),
      setItem: async () => undefined,
    };
    const loading = loadPoliciesMenu(slow);
    forgetPoliciesState();
    release(JSON.stringify([`${USER}|${ORG}`]));
    await loading;
    expect(policiesSnapshot().menu).toEqual([]);
  });

  it('a late list answer for the previous account or workspace writes nothing', () => {
    let current = `${USER}|${ORG}`;
    const guard = policiesReadGuard(() => current === `${USER}|${ORG}`);
    current = `${USER_B}|${ORG_B}`;
    noteListRead(USER, ORG, list(1), guard);
    expect(lastListFor(policiesSnapshot(), USER, ORG)).toBeNull();
    // and one that started before a sign-out
    current = `${USER}|${ORG}`;
    const early = policiesReadGuard(() => current === `${USER}|${ORG}`);
    forgetPoliciesState();
    noteListRead(USER, ORG, list(1), early);
    expect(lastListFor(policiesSnapshot(), USER, ORG)).toBeNull();
    // a read that is still current writes
    const now = policiesReadGuard(() => true);
    noteListRead(USER, ORG, list(1), now);
    expect(lastListFor(policiesSnapshot(), USER, ORG)).not.toBeNull();
  });
});
