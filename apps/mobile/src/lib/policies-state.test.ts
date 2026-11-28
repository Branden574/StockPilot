import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listEntry, ORG, POL2, USER } from './__fixtures__/policy-fixtures';
import { accountScopedStorageKeys } from './account-eviction';
import { parsePolicyList } from './policies-api';
import {
  hidePolicyPrompt,
  lastListFor,
  loadPoliciesMenu,
  noteDrawerOpen,
  noteListRead,
  notePoliciesChanged,
  policiesInMenu,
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
