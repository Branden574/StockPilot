import type { MobilePolicyList } from './policies-api';

/**
 * POLICY SIGN-OFF ON THE PHONE: what the prompt after sign-in and the side
 * menu know between screens, per account AND workspace (a key is
 * `<user id>|<organization id>`, so one account's or one workspace's answer
 * is never shown for another).
 *
 *   - the last list read that ANSWERED (the prompt draws from it; a read that
 *     failed leaves it as it was and draws nothing new);
 *   - whether the member hid the prompt: for this run of the app only, never
 *     saved ("Hide for now");
 *   - whether the side menu lists Policies: from the first list read that
 *     held at least one policy for this account and workspace, for good on
 *     this phone (saved under a `workspace.` key, which the account's
 *     eviction wipes: account-eviction.ts ACCOUNT_SCOPED_STORAGE_PREFIXES).
 *     An empty list later (every policy retired before the member agreed)
 *     keeps the row: the member has had a policy here, and the list then says
 *     "Your organization has not published any policies."
 *   - a change count: an acknowledgement on the policy screen bumps it, and
 *     the prompt reads the list again;
 *   - whether the side menu is open: the prompt is drawn over the whole app,
 *     so it steps aside while the menu is open (the menu's own rows and Sign
 *     out stay in reach). The menu's content reports it (drawer-content.tsx).
 *
 * Nothing here touches queued offline work, the sync or any cache: it holds
 * words for two pieces of chrome. No react-native import (node runs it); the
 * storage is handed in by use-policies.ts.
 */

export interface PoliciesStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** The saved menu keys. The `workspace.` prefix makes the account's eviction wipe them. */
export const POLICIES_MENU_STORAGE_KEY = 'workspace.policiesInMenu';
/** The most account and workspace pairs kept (oldest dropped first). */
export const POLICIES_MENU_MAX = 50;

export const policiesKey = (userId: string, orgId: string): string => `${userId}|${orgId}`;

interface State {
  lists: ReadonlyMap<string, MobilePolicyList>;
  hidden: ReadonlySet<string>;
  menu: readonly string[];
  changes: number;
  menuLoaded: boolean;
  drawerOpen: boolean;
}

let state: State = {
  lists: new Map(),
  hidden: new Set(),
  menu: [],
  changes: 0,
  menuLoaded: false,
  drawerOpen: false,
};
const listeners = new Set<() => void>();
let storage: PoliciesStorage | null = null;
let loading: Promise<void> | null = null;
/** Bumped by forgetPoliciesState: a read or a load that started earlier brings nothing back. */
let epoch = 0;

function publish(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const l of [...listeners]) l();
}

export function subscribePolicies(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For useSyncExternalStore: a new object on every change. */
export function policiesSnapshot(): State {
  return state;
}

/** Reads the saved menu keys once (later calls answer the same promise). Never throws. */
export function loadPoliciesMenu(s: PoliciesStorage): Promise<void> {
  storage = s;
  if (loading) return loading;
  const startedAt = epoch;
  loading = (async () => {
    let saved: string[] = [];
    try {
      const raw = await s.getItem(POLICIES_MENU_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) saved = parsed.filter((k): k is string => typeof k === 'string');
    } catch {
      saved = [];
    }
    // A sign-out wiped the keys while this read was out: nothing comes back.
    if (startedAt !== epoch) return;
    // Keys noted before the read finished stay (a list read can answer first).
    const merged = [...saved.filter((k) => !state.menu.includes(k)), ...state.menu].slice(-POLICIES_MENU_MAX);
    publish({ menu: merged, menuLoaded: true });
  })();
  return loading;
}

function saveMenu(menu: readonly string[]): void {
  const s = storage;
  if (!s) return;
  s.setItem(POLICIES_MENU_STORAGE_KEY, JSON.stringify(menu)).catch(() => undefined);
}

/**
 * A list read that answered, for this account and workspace. It is kept for
 * the prompt, and a list with any policy in it puts Policies in the menu.
 */
export function noteListRead(
  userId: string,
  orgId: string,
  list: MobilePolicyList,
  stillCurrent?: () => boolean,
): void {
  if (list.organizationId !== orgId) return;
  // A late answer for a previous account or workspace writes nothing.
  if (stillCurrent && !stillCurrent()) return;
  const key = policiesKey(userId, orgId);
  const lists = new Map(state.lists);
  lists.set(key, list);
  if (list.policies.length > 0 && !state.menu.includes(key)) {
    const menu = [...state.menu, key].slice(-POLICIES_MENU_MAX);
    publish({ lists, menu });
    saveMenu(menu);
    return;
  }
  publish({ lists });
}

/**
 * Taken when a list read STARTS: later true only while no sign-out or eviction
 * has forgotten the state since AND the account and workspace the read was for
 * (`isPairCurrent`, the screen's or hook's latest pair) are still the current
 * ones. Handed to noteListRead.
 */
export function policiesReadGuard(isPairCurrent: () => boolean): () => boolean {
  const startedAt = epoch;
  return () => startedAt === epoch && isPairCurrent();
}

/**
 * The account is signed out or evicted: everything held for it goes, in
 * memory, BEFORE the saved `workspace.` keys are wiped (auth-context.tsx and
 * use-account-gate.ts, like forgetSetUpInputs), so nothing saves the old
 * account's pairs back. The next account starts with nothing.
 */
export function forgetPoliciesState(): void {
  epoch += 1;
  loading = Promise.resolve();
  publish({
    lists: new Map(),
    hidden: new Set(),
    menu: [],
    changes: 0,
    menuLoaded: true,
    drawerOpen: false,
  });
}

/** The last list read that answered for this account and workspace, or null. */
export function lastListFor(s: State, userId: string | null, orgId: string | null): MobilePolicyList | null {
  if (!userId || !orgId) return null;
  return s.lists.get(policiesKey(userId, orgId)) ?? null;
}

/** "Hide for now": until the app is started again. */
export function hidePolicyPrompt(userId: string, orgId: string): void {
  const hidden = new Set(state.hidden);
  hidden.add(policiesKey(userId, orgId));
  publish({ hidden });
}

export function promptHidden(s: State, userId: string | null, orgId: string | null): boolean {
  return !!userId && !!orgId && s.hidden.has(policiesKey(userId, orgId));
}

/** Whether the side menu lists Policies for this account and workspace. */
export function policiesInMenu(s: State, userId: string | null, orgId: string | null): boolean {
  return !!userId && !!orgId && s.menu.includes(policiesKey(userId, orgId));
}

/** An acknowledgement was saved (or may have been): the prompt reads the list again. */
export function notePoliciesChanged(): void {
  publish({ changes: state.changes + 1 });
}

/** The side menu opened or closed (drawer-content.tsx); closed again when the menu goes away. */
export function noteDrawerOpen(open: boolean): void {
  if (state.drawerOpen === open) return;
  publish({ drawerOpen: open });
}

/** Test seam: back to a fresh run of the app. */
export function resetPoliciesStateForTests(): void {
  state = { lists: new Map(), hidden: new Set(), menu: [], changes: 0, menuLoaded: false, drawerOpen: false };
  storage = null;
  loading = null;
  epoch = 0;
  listeners.clear();
}
