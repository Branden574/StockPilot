import AsyncStorage from '@react-native-async-storage/async-storage';
import * as React from 'react';

import { accountEpoch, endAccountEpoch } from './account-epoch';
import { useAuth } from './auth-context';
import { cycleCountSync } from './cycle-count-sync';
import { deleteOrgData } from './db';
import { clearSessionFiles } from './session-files-wipe';
import { refreshEnabledModules } from './enabled-modules';
import { noteHoldWorkspace, setUpHoldIn } from './set-up-hold';
import { readSessionForMembership, signedInSessionId } from './membership-read-session';
import { monotonicNow } from './monotonic-clock';
import {
  beginSetUpRead,
  laterMembershipAnswerKept,
  membershipAnswerStands,
  noteMembershipReadFailed,
  recordMembershipInputs,
  requestAccountCheck,
} from './set-up-inputs';
import { createSharedReads } from './shared-read';
import { refreshCacheOwner } from './use-cache-owner';
import { syncAfterRunning, syncNow } from './sync';
import { supabase } from './supabase';
import { countSelection } from './use-count-selection';
import { refreshEffectivePermissions } from './use-effective-permissions';
import { refreshWarehouseScope } from './warehouse-scope';
import { chooseActiveOrg } from './workspace-choice';
import {
  forgetSavedWorkspace,
  readCacheRepairOwed,
  readOlderBuildWorkspaceSince,
  readSavedWorkspace,
  recordCacheRepairDone,
  recordCacheRepairOwed,
  saveWorkspace,
  savedWorkspaceFor,
} from './workspace-keys';

/**
 * Multi-org / multi-warehouse workspace state. Replaces the older
 * single-org assumption baked into `use-org.ts` by adding:
 *
 *   • full list of the user's accepted memberships (one per org),
 *   • the active org id, saved with the account that chose it as one value
 *     (workspace-keys.ts saveWorkspace),
 *   • full list of warehouses the user can read in the active org,
 *   • the active warehouse id (or `null` for "all warehouses"),
 *     persisted under `workspace.activeWarehouseId.<orgId>`.
 *
 * Mirrors the web app's `/dashboard` top-bar warehouse dropdown +
 * org-context plumbing — pick once on the drawer header, every list
 * screen narrows to that warehouse until you switch again.
 *
 * Subscribers can call `setActiveOrg` / `setActiveWarehouse` from the
 * switcher sheet; this hook re-renders every consumer through the
 * shared module state below.
 */

export interface OrgOption {
  id: string;
  name: string;
  role: string;
}

export interface WarehouseOption {
  id: string;
  name: string;
}

interface WorkspaceState {
  loading: boolean;
  orgs: OrgOption[];
  activeOrgId: string | null;
  activeOrgName: string | null;
  activeRole: string | null;
  warehouses: WarehouseOption[];
  /** The warehouse list is not one a read answered (a read that failed or was
   *  slow): the saved warehouse is shown by the name saved with it, and
   *  retryWorkspace reads the list again. */
  warehousesUnread: boolean;
  activeWarehouseId: string | null;
  activeWarehouseName: string | null;
}

const WAREHOUSE_STORAGE_KEY = (orgId: string) => `workspace.activeWarehouseId.${orgId}`;

/**
 * The saved warehouse's name, saved with its id and the account that saved it
 * as JSON `{ id, name, ownerId }`: a load whose warehouse read fails or is
 * slow shows the saved warehouse by this name (resolveWarehouses) instead of
 * widening every list to all warehouses.
 *
 * WHOSE NAME IS THIS? A `workspace.` key, so a sign-out and an eviction remove
 * it (account-eviction.ts), but three exits keep those keys on purpose for the
 * person coming back (workspace-keys.ts). So the name carries its owner, like
 * the saved workspace beside it, and a name saved by another account (or by
 * none) is no name: that account's own read decides.
 */
const WAREHOUSE_LABEL_STORAGE_KEY = (orgId: string) => `workspace.activeWarehouseLabel.${orgId}`;

const listeners = new Set<(state: WorkspaceState) => void>();
let cached: WorkspaceState = {
  loading: true,
  orgs: [],
  activeOrgId: null,
  activeOrgName: null,
  activeRole: null,
  warehouses: [],
  warehousesUnread: false,
  activeWarehouseId: null,
  activeWarehouseName: null,
};

/** No workspace: with nobody signed in (not loading), or for an account just
 *  signed in whose own load is still to run (loading). */
function noWorkspace(loading: boolean): WorkspaceState {
  return {
    loading,
    orgs: [],
    activeOrgId: null,
    activeOrgName: null,
    activeRole: null,
    warehouses: [],
    warehousesUnread: false,
    activeWarehouseId: null,
    activeWarehouseName: null,
  };
}

/** See useWorkspaceSwitchCount. */
let workspaceSwitches = 0;

/**
 * HOW MANY TIMES THE WORKSPACE SHOWN WAS REPLACED in this app run (docket
 * B127): a switch, a load that chose another workspace than the one shown,
 * and a workspace left because the account is no longer in it
 * (leaveRemovedWorkspace). The side menu's navigator is keyed by it
 * (app/(drawer)/_layout.tsx), so every screen under it starts again with the
 * new workspace: before, a screen kept the previous workspace's rows in its
 * own state (the Scan tab its scanned item, and Report a problem then opened
 * for that item; Integrations the previous connection when its first read
 * failed), and a write from there went to the new workspace.
 *
 * Not for the first workspace shown at launch or at sign-in (nothing was
 * shown before it, so nothing is replaced and no screen mounts twice), a load
 * that shows the same workspace again, or a sign-out (the side menu leaves
 * the screen for the sign-in screens, and the next account's first workspace
 * is a first one). The rows queued offline, the senders mounted at the root
 * and the detail screens over the side menu are not under it.
 */
export function workspaceSwitchCount(): number {
  return workspaceSwitches;
}

function subscribeWorkspace(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** workspaceSwitchCount, as a hook: renders again each time it goes up. */
export function useWorkspaceSwitchCount(): number {
  return React.useSyncExternalStore(subscribeWorkspace, workspaceSwitchCount);
}

function publish(next: Partial<WorkspaceState>) {
  const shownBefore = cached.activeOrgId;
  cached = { ...cached, ...next };
  // One workspace replaced by another (a switch, or a load that chose
  // another): counted before any screen hears of it (workspaceSwitchCount).
  if (shownBefore !== null && cached.activeOrgId !== null && cached.activeOrgId !== shownBefore) {
    workspaceSwitches += 1;
  }
  // The workspace the holding screen checks (set-up-hold.ts): the one shown.
  noteHoldWorkspace(epochUserId ?? null, cached.activeOrgId);
  for (const fn of listeners) fn(cached);
}

/** The last answer loadOrgs handed back, with its read's number (see there). */
let lastAnswerHanded: { userId: string; readSeq: number; orgs: OrgOption[] } | null = null;

/**
 * The user's accepted memberships, or null when the read FAILED (offline, a
 * dropped connection, a 5xx) or COULD NOT CHECK. A failed read is not "a
 * member of nothing": hydrate() keeps the workspace already on screen instead
 * (see there).
 *
 * The same read carries each workspace's authenticator policy, handed to
 * set-up-inputs.ts with the role (the queued-work hold); a failed read hands
 * over nothing.
 *
 * ONLY UNDER THE USER'S OWN TOKEN (review of docket B170). Every caller (the
 * workspace load at a screen's mount and its retries, the 60 s foreground
 * retry, the holding screen's reads and Check again, the order storefront's
 * held-order check) reads through here, and an answer is recorded only when
 * the read was sent with the signed-in user's own unexpired access token and
 * the same user is still signed in, in the same session, after it
 * (membership-read-session.ts). Otherwise it is "could not check": nothing
 * is recorded as an answer, and null is returned. So is an answer the
 * recorder ignores (set-up-inputs.ts recordMembershipInputs answers false):
 * a read that started before the answer already kept and landed after it
 * never leaves the workspace shown, nor hands its older list to a load. Its
 * caller gets the later answer instead when this function handed that one
 * back (lastAnswerHanded).
 *
 * An answer that lists NO workspace at all removes nothing by itself: it is
 * what a disabled account reads too. It is recorded, the account check is
 * asked for (set-up-inputs.ts requestAccountCheck), and null is returned
 * ("could not check") until that check has found the account live after the
 * first such answer (membershipAnswerStands); from then on such an answer is
 * returned as it is.
 */
export async function loadOrgs(userId: string): Promise<OrgOption[] | null> {
  const readSeq = beginSetUpRead();
  const startedAt = monotonicNow();
  const sent = await readSessionForMembership(userId);
  if (!sent) {
    // No session of this user's own to send it under: could not check.
    noteMembershipReadFailed(userId, readSeq, false);
    return null;
  }
  const { data, error, status } = await supabase
    .from('organization_members')
    .select('role, organization_id, organizations:organization_id (name, mfa_policy)')
    // This token and no other: never the public key in its place.
    .setHeader('Authorization', `Bearer ${sent.accessToken}`)
    .eq('user_id', userId)
    .not('accepted_at', 'is', null);
  if (error) {
    console.warn('[workspace] loadOrgs failed:', error.message);
    // Answered with an error, or no answer at all (supabase-js status 0).
    noteMembershipReadFailed(userId, readSeq, (status ?? 0) > 0);
    return null;
  }
  // Signed out, or into another session, while the read was out: could not check.
  if ((await signedInSessionId(userId)) !== sent.sessionId) {
    noteMembershipReadFailed(userId, readSeq, false);
    return null;
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const recorded = recordMembershipInputs(
    userId,
    rows.map((r) => ({
      organizationId: r.organization_id as string,
      role: r.role as string,
      organization: r.organizations,
    })),
    readSeq,
    { signInId: sent.sessionId, startedAt },
  );
  // Ignored by the recorder (it started before the answer already kept, or
  // before a sign-out): an older answer that landed late says less, so it
  // leaves nothing and chooses nothing.
  if (!recorded) {
    // A LATER READ ANSWERED FIRST (simulator walk N2, 2026-12-03). The
    // workspace loads share one read, numbered as the first screen mounts;
    // at sign-in the set-up check's own read is numbered after its user
    // read, goes out in the same millisecond, and can answer first. That
    // answer, once handed back here, is the caller's answer too: before, the
    // shared read came back "could not check", every load that shared it
    // chose no workspace, and nothing loaded until the 60 s retry. Not when
    // the later answer was not handed back (an empty list before the account
    // check): could not check, as for that read itself. The same object to
    // every read handed it: a load's late-answer guard (lateAnswersTaken in
    // loadWorkspace) then starts one load for it however many reads bring it.
    // Nothing of it is recorded again: it is not a second answer.
    const later = laterMembershipAnswerKept(userId, readSeq);
    const handed = lastAnswerHanded;
    if (later !== null && handed?.userId === userId && handed.readSeq === later) {
      return handed.orgs;
    }
    return null;
  }
  if (!membershipAnswerStands(userId)) {
    // No workspace at all, and the account not yet known to be live.
    requestAccountCheck();
    return null;
  }
  const orgs = rows
    .map((r) => {
      const orgField = r.organizations as { name?: string } | { name?: string }[] | null;
      const org = Array.isArray(orgField) ? orgField[0] : orgField;
      return {
        id: r.organization_id as string,
        name: (org?.name as string | undefined) ?? 'Workspace',
        role: r.role as string,
      };
    })
    .filter((o) => !!o.id);
  // Kept before anything below can start another read (see !recorded above).
  lastAnswerHanded = { userId, readSeq, orgs };
  // Whoever read it (a workspace load, or the holding screen's Check again):
  // the workspace shown is left at once when this answer no longer lists it.
  leaveRemovedWorkspace(userId, orgs);
  // While it still lists it, the switcher's list follows the answer.
  followListedWorkspaces(userId, orgs);
  return orgs;
}

/**
 * THE SWITCHER'S LIST FOLLOWS EVERY ANSWER (simulator walk N3, 2026-12-03).
 * The list was replaced only by a workspace load (a screen's mount, or a
 * retry with no workspace shown) and by leaveRemovedWorkspace, which only
 * takes the shown one away. A member removed from one workspace and added
 * back to it did not see it in the switcher again until a cold start, though
 * each return to the foreground sent a membership read (the set-up check's,
 * through loadOrgs) that listed it.
 *
 * Now every answer loadOrgs hands back as its own (sent with the user's own
 * unexpired token, the same sign-in after it, recorded as the newest, and
 * standing) replaces the list while the workspace shown is still in it. An
 * answer ignored as older, or not sent with the user's own token in the same
 * sign-in, never reaches here. The workspace shown is never changed here (no
 * switch, no save, no wipe), and the queue's rules for held and parked work
 * follow set-up-inputs.ts, which the recording has already told.
 */
function followListedWorkspaces(userId: string, memberships: OrgOption[]): void {
  const shown = cached.activeOrgId;
  if (epochUserId !== userId || shown === null) return;
  // Not listed: leaveRemovedWorkspace has left it, and a load chooses the next.
  if (!memberships.some((o) => o.id === shown)) return;
  if (sameWorkspaces(cached.orgs, memberships)) return;
  publish({ orgs: memberships });
}

function sameWorkspaces(a: readonly OrgOption[], b: readonly OrgOption[]): boolean {
  return (
    a.length === b.length &&
    a.every((o, i) => o.id === b[i]?.id && o.name === b[i]?.name && o.role === b[i]?.role)
  );
}

/**
 * THE WORKSPACE SHOWN IS NO LONGER THE ACCOUNT'S (docket B170 R11): a
 * membership read answered without it (the member was removed, or the
 * account was disabled and reads none). Its name, organizations and
 * warehouses leave memory at once, and a load with this answer chooses
 * another workspace, or none. Before, the holding screen let go at the
 * answer while the workspace in memory was still the removed one, and the
 * app drew its name (about half a second on the simulator) until a load
 * chose another.
 *
 * The screens are told BEFORE the hold (publish tells the hold first, so a
 * hold that comes up is up before a screen draws the workspace): here the
 * hold comes down, and it must find every screen already off the removed
 * workspace. Nothing for another account, nothing with no workspace shown,
 * and nothing when the answer still lists it. `memberships` is the answer
 * itself (OrgOption form), handed to the load in place of a read of its own;
 * without it (the holding screen, set-up-hold.ts 'removed') the load reads
 * again.
 */
export function leaveRemovedWorkspace(userId: string, memberships?: OrgOption[]): void {
  const shown = cached.activeOrgId;
  if (epochUserId !== userId || shown === null) return;
  if (memberships ? memberships.some((o) => o.id === shown) : setUpHoldIn(userId) !== 'removed') {
    return;
  }
  shownEpoch = null;
  forgetWorkspacePicks();
  cached = { ...noWorkspace(true), orgs: memberships ?? [] };
  // Replaced by none: the screens under the side menu start again with no
  // workspace (workspaceSwitchCount), and the next one chosen is a first one.
  workspaceSwitches += 1;
  for (const fn of listeners) fn(cached);
  noteHoldWorkspace(userId, null);
  // Its saved record goes too, so requests stop naming it (forgetLeftWorkspace).
  void forgetLeftWorkspace(userId, shown);
  void retryWorkspace(memberships);
}

/**
 * Saves of a chosen workspace asked for by this app (the workspace load and
 * the switch), counted just before each is asked for, with no await between:
 * forgetLeftWorkspace removes the saved record only when none was asked for
 * since it started.
 */
let workspaceSaves = 0;

/**
 * THE SAVED RECORD OF A WORKSPACE THE ACCOUNT WAS REMOVED FROM (review of
 * docket B170). leaveRemovedWorkspace takes it off the screen, but its saved
 * record stayed: every request went on naming it (api.ts orgHeader), and
 * queued work with no workspace of its own went on being stamped with it,
 * until a load saved another. With no other workspace to choose, none ever
 * was. Now the record is forgotten (workspace-keys.ts forgetSavedWorkspace)
 * when it still names the workspace left, as this account's or an older
 * build's with no owner. Another account's record names nothing for this
 * one and is left alone.
 *
 * The record is also the signal that the cache holds that workspace's rows
 * (workspace-choice.ts resetCache), so the cache repair is recorded as owed
 * BEFORE it is removed, and nothing is removed when that cannot be recorded:
 * the next load still clears the cache. Not when a workspace was saved since
 * this started (a load or a switch chose one: its save stands), nor when the
 * account changed. The warehouse saved for the workspace that was left, and
 * its name, are removed first. Never throws.
 */
async function forgetLeftWorkspace(userId: string, orgId: string): Promise<void> {
  const epochAtStart = accountEpoch();
  const savesAtStart = workspaceSaves;
  try {
    // The warehouse chosen in it, and its saved name, go whatever is decided
    // about the saved record below: they are this workspace's alone, and an
    // account added back to it starts from all warehouses. Asked for before
    // anything is waited for, so the caller's account check still holds.
    const key = WAREHOUSE_STORAGE_KEY(orgId);
    // A removal that fails is warned about and never stops the saved record
    // below from being forgotten.
    await Promise.all([
      AsyncStorage.removeItem(key).catch((err: unknown) => {
        console.warn('[workspace] removing the left workspace warehouse failed', err);
      }),
      saveWarehouseLabel(orgId, userId, null),
    ]);
    const saved = await readSavedWorkspace(AsyncStorage);
    if (saved.orgId !== orgId || (saved.ownerId !== null && saved.ownerId !== userId)) return;
    if (workspaceSaves !== savesAtStart || accountEpoch() !== epochAtStart) return;
    await recordRepairOwed();
    // Checked and asked for in one step, with no await between: a save asked
    // for after this lands after the removal (AsyncStorage applies them in
    // the order they were asked for).
    if (workspaceSaves !== savesAtStart || accountEpoch() !== epochAtStart) return;
    await forgetSavedWorkspace(AsyncStorage);
  } catch (err) {
    console.warn('[workspace] forgetting the saved workspace that was left failed', err);
  }
}

/**
 * The organization's warehouses, or null when the read FAILED. A failed read
 * is not "no warehouses": hydrate() keeps the ones already on screen (see
 * there), as it keeps the workspace through a failed membership read.
 */
async function loadWarehouses(orgId: string): Promise<WarehouseOption[] | null> {
  const { data, error } = await supabase
    .from('warehouses')
    .select('id, name, status')
    .eq('organization_id', orgId)
    .order('name', { ascending: true });
  if (error) {
    console.warn('[workspace] loadWarehouses failed:', error.message);
    return null;
  }
  return ((data ?? []) as Array<{ id: string; name: string; status?: string | null }>)
    .filter((w) => (w.status ?? 'active') !== 'archived')
    .map((w) => ({ id: w.id, name: w.name }));
}

/** How long a workspace load or a switch waits for the warehouse list. React
 *  Native's fetch has no timeout of its own: a switch waits for this read
 *  inside the switch queue, and a load holds `loading` until it answers, so a
 *  stalled request must not hold every later switch or a spinner. */
const WAREHOUSE_READ_TIMEOUT_MS = 15_000;

/**
 * The workspace reads in flight, one per kind and key (shared-read.ts): the
 * loads that every screen runs as it mounts, and a switch, share one
 * membership read, one default-workspace read and one warehouse read per
 * workspace instead of sending one each. Keyed by the account (or the
 * workspace) and the account epoch. A caller whose bound ends its wait lets
 * the read it joined go (sharedReads.abandon), so the next load sends a new
 * one instead of joining a read that may never answer.
 */
const sharedReads = createSharedReads();

/** loadWarehouses, answered with null (as its error path does) when it fails
 *  or takes longer than WAREHOUSE_READ_TIMEOUT_MS. One read per workspace at
 *  a time (sharedReads), let go when this wait ends unanswered. */
function loadWarehousesBounded(orgId: string): Promise<WarehouseOption[] | null> {
  const key = `warehouses ${orgId} ${accountEpoch()}`;
  return new Promise((resolve) => {
    const sent = sharedReads.read(key, () => loadWarehouses(orgId));
    const timer = setTimeout(() => {
      console.warn('[workspace] loadWarehouses timed out');
      sharedReads.abandon(key, sent);
      resolve(null);
    }, WAREHOUSE_READ_TIMEOUT_MS);
    sent.then(
      (rows) => {
        clearTimeout(timer);
        resolve(rows);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The warehouse saved for an organization, with the name saved with it (null
 *  when none was, or it was saved for another warehouse or by another
 *  account than `userId`). */
async function savedWarehouse(
  orgId: string,
  userId: string,
): Promise<{ id: string; name: string | null } | null> {
  const [id, label] = await Promise.all([
    AsyncStorage.getItem(WAREHOUSE_STORAGE_KEY(orgId)),
    AsyncStorage.getItem(WAREHOUSE_LABEL_STORAGE_KEY(orgId)),
  ]);
  if (!id) return null;
  let name: string | null = null;
  try {
    const parsed = label
      ? (JSON.parse(label) as { id?: unknown; name?: unknown; ownerId?: unknown })
      : null;
    if (
      parsed &&
      parsed.id === id &&
      parsed.ownerId === userId &&
      typeof parsed.name === 'string' &&
      parsed.name
    ) {
      name = parsed.name;
    }
  } catch {
    // An unreadable label is no name: the read decides, as before.
  }
  return { id, name };
}

/** Save (or with null, clear) the name of an organization's saved warehouse,
 *  for the account `userId`. Never fails the caller: a label not saved only
 *  means a slow load cannot name the warehouse and shows all warehouses, as it
 *  did before. The storage call is asked for before this first waits, so a
 *  caller that has just checked the account is still the same has its write
 *  ahead of any removal asked for later. */
async function saveWarehouseLabel(
  orgId: string,
  userId: string,
  warehouse: WarehouseOption | null,
): Promise<void> {
  const labelKey = WAREHOUSE_LABEL_STORAGE_KEY(orgId);
  try {
    if (warehouse) {
      const value = JSON.stringify({ id: warehouse.id, name: warehouse.name, ownerId: userId });
      await AsyncStorage.setItem(labelKey, value);
    } else {
      await AsyncStorage.removeItem(labelKey);
    }
  } catch (err) {
    console.warn('[workspace] saving the warehouse name failed', err);
  }
}

/** What a workspace shows after its warehouse read (see resolveWarehouses). */
interface ResolvedWarehouses {
  warehouses: WarehouseOption[];
  activeWarehouseId: string | null;
  /** The list is not one a read answered: retryWorkspace reads it again. */
  unread: boolean;
  /** The saved name to write: a warehouse to save, null to clear it, absent
   *  to leave it. The CALLER writes it (saveWarehouseLabel), after it has
   *  checked that the account is still the one this was resolved for. */
  label?: WarehouseOption | null;
}

/**
 * The warehouse list and the active warehouse after a warehouse read.
 *
 * A read that answered: its list, and the saved warehouse when it is in it,
 * else all warehouses. The saved name is brought up to date (an app that saved
 * only the id, a renamed warehouse, or a name another account saved). When the
 * saved warehouse is not in it (archived, or no longer readable), its name is
 * cleared and its id kept, so a later slow read shows all warehouses, as this
 * read did. Nothing is written here: the answer says what to save (`label`).
 *
 * A read that failed or was slow (null): the saved warehouse alone, by the
 * name saved with it, and the list marked unread. It used to be an empty list,
 * so the saved warehouse was "not in it" and every list quietly widened to all
 * warehouses on a slow first load. With no name saved for it by this account
 * there is nothing to show it by, and the workspace shows all warehouses, as
 * before, until the retry reads the list.
 */
async function resolveWarehouses(
  orgId: string,
  userId: string,
  read: WarehouseOption[] | null,
): Promise<ResolvedWarehouses> {
  const saved = await savedWarehouse(orgId, userId);
  if (read === null) {
    if (saved?.name) {
      return {
        warehouses: [{ id: saved.id, name: saved.name }],
        activeWarehouseId: saved.id,
        unread: true,
      };
    }
    return { warehouses: [], activeWarehouseId: null, unread: true };
  }
  const active = saved ? (read.find((w) => w.id === saved.id) ?? null) : null;
  const resolved: ResolvedWarehouses = {
    warehouses: read,
    activeWarehouseId: active?.id ?? null,
    unread: false,
  };
  if (active && active.name !== saved?.name) resolved.label = active;
  else if (!active && saved?.name) resolved.label = null;
  return resolved;
}

/** How long a workspace load waits for the membership and profile reads.
 *  React Native's fetch has no timeout of its own, so a request that never
 *  answered held `loading` for good, and every screen that spins while the
 *  workspace loads spun with it. */
const WORKSPACE_READ_TIMEOUT_MS = 15_000;

/** A workspace load's read under `key`, shared with the loads asking at the
 *  same time (sharedReads), answered with null (as a failed read is) when it
 *  rejects or takes longer than WORKSPACE_READ_TIMEOUT_MS; the read is then
 *  let go, so the next load sends a new one. An answer that comes after that
 *  is handed to `late`, when given. */
function boundedWorkspaceRead<T>(
  what: string,
  key: string,
  read: () => Promise<T | null>,
  late?: (value: T | null) => void,
): Promise<T | null> {
  return new Promise((resolve) => {
    let timedOut = false;
    const sent = sharedReads.read(key, read);
    const timer = setTimeout(() => {
      timedOut = true;
      console.warn(`[workspace] ${what} timed out`);
      sharedReads.abandon(key, sent);
      resolve(null);
    }, WORKSPACE_READ_TIMEOUT_MS);
    sent.then(
      (value) => {
        clearTimeout(timer);
        if (timedOut) late?.(value);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The profile's default organization (the server's choice when a request
 *  names none), or null when unset or unreadable. */
async function loadProfileDefaultOrg(userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('user_profiles')
    .select('default_organization_id')
    .eq('id', userId)
    .maybeSingle();
  if (error) {
    console.warn('[workspace] default organization read failed:', error.message);
    return null;
  }
  return ((data as { default_organization_id: string | null } | null)?.default_organization_id ?? null) || null;
}

/** Switches that have started (see hydrate). */
let switchesStarted = 0;

/**
 * The account epoch the workspace on screen was chosen in (by a hydrate or a
 * switch), or null while none is shown. hydrate() keeps that workspace
 * through a failed membership read only when it belongs to the account still
 * signed in.
 */
let shownEpoch: number | null = null;

// A different account (or none) ends the account epoch the moment auth says
// so, before any screen reacts: a workspace load or switch still running for
// the previous account then saves and shows nothing. A token refresh keeps the
// same user id and ends nothing; the first event only records who is signed in.
//
// The previous account's workspace leaves memory at the same moment, whether
// or not a screen is mounted (the set-up holding screen and the sign-in
// screens mount none): its name, organizations and warehouses are replaced
// by no workspace, so the next account's first screen starts from nothing of
// the previous account's. For an account signing in, that state says loading:
// its own load is still to run (each screen that mounts runs one).
let epochUserId: string | null | undefined;
supabase.auth.onAuthStateChange((_event, session) => {
  const id = session?.user?.id ?? null;
  const accountChanged = epochUserId !== undefined && id !== epochUserId;
  if (accountChanged) {
    endAccountEpoch();
    forgetWorkspacePicks();
  }
  epochUserId = id;
  if (accountChanged) {
    shownEpoch = null;
    publish(noWorkspace(id !== null));
  }
});

/**
 * The picks made on this phone for one account in one workspace, held in
 * memory by module-level stores, forgotten when the account changes (a
 * sign-out included) and when another workspace's cache replaces this one's:
 * the items picked for a cycle count (use-count-selection.ts), which Select
 * and the review showed to the next account.
 */
function forgetWorkspacePicks(): void {
  countSelection.clear();
}

/** Workspace loads running now (see retryWorkspace). */
let loadsRunning = 0;

/**
 * Cache repairs recorded as owed by this app since it started, by the
 * workspace load and the switch (workspace-keys.ts recordCacheRepairOwed).
 * The record is one value for the whole device, so a flow records it done
 * only while its own record is still the latest: another made since may stand
 * for a save that came after this flow's wipe was asked for, which that wipe
 * does not cover. That flow's own wipe records it done; if it fails, the next
 * load clears once more.
 */
let repairsRecorded = 0;

/** Record a cache repair as owed; the number of this record (see
 *  repairsRecorded). Counted as the write is asked for, before it lands: a
 *  removal asked for after that must see it, since AsyncStorage applies the
 *  two in the order they were asked for. */
async function recordRepairOwed(): Promise<number> {
  repairsRecorded += 1;
  const record = repairsRecorded;
  await recordCacheRepairOwed(AsyncStorage);
  return record;
}

/** Record the cache repair done, after a wipe that worked, when `record` (this
 *  flow's) is still the latest. A removal that fails leaves one more repair. */
async function recordRepairDone(record: number): Promise<void> {
  // Checked and asked for in one step, with no await between.
  if (record !== repairsRecorded) return;
  try {
    await recordCacheRepairDone(AsyncStorage);
  } catch (err) {
    console.warn(
      '[workspace] recording the cache repair done failed; the next load clears again',
      err,
    );
  }
}

/** Membership answers a workspace load has taken (see loadWorkspace). */
let membershipAnswers = 0;

/** Late membership answers already handed to a load of their own (see
 *  loadWorkspace): the loads that shared one read get the same answer. */
const lateAnswersTaken = new WeakSet<object>();

async function hydrate(userId: string, memberships?: OrgOption[]): Promise<void> {
  loadsRunning += 1;
  try {
    await loadWorkspace(userId, memberships);
  } finally {
    loadsRunning -= 1;
  }
}

/** One workspace load. `given` is a membership answer that came after its own
 *  load had stopped waiting (below): used in place of a new read. */
async function loadWorkspace(userId: string, given?: OrgOption[]) {
  const epochAtStart = accountEpoch();
  const switchesAtStart = switchesStarted;
  const answersAtStart = membershipAnswers;
  const [memberships, saved, profileDefault, repairOwed] = await Promise.all([
    // Bounded: a read that never answers ends like a failed one (null), so the
    // load ends and a screen says there is no workspace, never a spinner for
    // good; the sync loop and Try again ask again (retryWorkspace). On a link
    // where every read takes longer than that, a late answer still loads the
    // workspace: when it is for the account still signed in and no membership
    // answer has landed since, it runs a load of its own with that answer.
    given !== undefined
      ? Promise.resolve(given)
      : boundedWorkspaceRead(
          'membership read',
          // One at a time for the loads of this account (sharedReads). Only
          // these loads share it: the holding screen's reads and the order
          // storefront call loadOrgs for a read of their own.
          `membership ${userId} ${epochAtStart}`,
          () => loadOrgs(userId),
          (late) => {
            if (late === null) return;
            if (accountEpoch() !== epochAtStart || membershipAnswers !== answersAtStart) return;
            // Every load that shared the read is handed the same answer in
            // the same tick: one of them loads with it, not each.
            if (lateAnswersTaken.has(late)) return;
            lateAnswersTaken.add(late);
            void hydrate(userId, late);
          },
        ),
    readSavedWorkspace(AsyncStorage),
    boundedWorkspaceRead(
      'default organization read',
      `default organization ${userId} ${epochAtStart}`,
      () => loadProfileDefaultOrg(userId),
    ),
    // A cache repair an earlier load or switch could not finish (below).
    readCacheRepairOwed(AsyncStorage),
  ]);
  // Only this account's own saved workspace (docket B10): the one the request
  // header names (api.ts orgHeader). Another account's, left by a fallback
  // sign-out or a session the server ended, is not this account's choice even
  // where it is also a member, and choosing it while the first requests went
  // out without it would put the screen and the snapshot pull in two
  // workspaces.
  const persisted = savedWorkspaceFor(saved, userId);
  // A workspace an older app saved since this build last saved its own (a
  // rolled-back phone update, then this build again): read only to tell
  // whether the cache must be cleared (resetCache below). Unreadable counts as
  // none, as before this check.
  const olderBuildSince = await readOlderBuildWorkspaceSince(AsyncStorage).catch(() => null);
  // See workspace-choice.ts: the same order the server uses, and the choice is
  // SAVED, so X-Organization-Id on every /api/v1 call names the workspace this
  // screen shows. Before, a choice made after sign-out lived only in memory and
  // the API answered for the default organization instead.
  // The account changed while these reads were out (sign-out, another user,
  // eviction): this load belongs to an account that is gone.
  if (accountEpoch() !== epochAtStart) return;
  if (memberships !== null) membershipAnswers += 1;
  // THE MEMBERSHIP READ FAILED (offline, a dropped connection). Every screen
  // that mounts runs this load, and a failed read used to count as "a member
  // of nothing": the workspace became null for the WHOLE APP, and every screen
  // reading with it stopped asking. On the phone's rental screens that was a
  // Try again that did nothing, or stayed disabled, after the connection came
  // back, until some other screen mounted online (simulator walk 2026-09-25).
  // So the workspace this account already has on screen stays, with its
  // warehouses: nothing new is chosen, saved or wiped, and every read made
  // with it is still answered by the server under the user's own access. With
  // no workspace yet for this account (a cold start offline), there is
  // nothing to keep and none is shown, as before.
  if (memberships === null && cached.activeOrgId !== null && shownEpoch === epochAtStart) {
    publish({ loading: false });
    return;
  }
  const orgs = memberships ?? [];
  // A switch made while these reads were out has already saved, wiped and
  // published its workspace. Deciding from the value read above would put the
  // screen back on the old workspace while every request and the cache use the
  // new one. The switch's choice stands; this only refreshes the memberships.
  if (switchesStarted !== switchesAtStart) {
    publish({ loading: false, orgs });
    return;
  }
  const choice = chooseActiveOrg({ orgIds: orgs.map((o) => o.id), stored: persisted, profileDefault });
  const activeOrgId = choice.activeOrgId;
  // The set-up hold is told the workspace as soon as it is chosen, before the
  // save and the warehouse read (set-up-hold.ts): a fresh sign-in into a
  // workspace that holds the account is held without waiting for the rest of
  // this load. The publish below tells it again, before the screens.
  noteHoldWorkspace(userId, activeOrgId);
  // WHICH WORKSPACE THE CACHE HOLDS is not the same question as which one this
  // account chooses. Another account's saved workspace (persisted is null for
  // it) is not this account's choice, but the cache was pulled for it: that
  // account's requests named it until this account signed in. The choice,
  // told that nothing was saved, takes the cache to be the workspace the
  // server answers this account for with no header (its default, or its one
  // membership). So when this account chose another workspace, nothing was
  // cleared, and it was shown over the previous account's rows until this
  // account's own pull reset them (cache-owner.ts), a reset that waits for a
  // pull of the previous account's still out and clears the photos before
  // the rows (docket B10 review). Before B10 the saved workspace was the
  // cache's whoever saved it, and this load repaired. The cache is now kept
  // only when the other account's workspace and the one the server answers
  // this account for are both the one chosen.
  //
  // AFTER A ROLLED-BACK PHONE UPDATE the same holds for a workspace the older
  // app saved since this build last saved (workspace-keys.ts
  // readOlderBuildWorkspaceSince): the older app's pulls filled the cache
  // with it, while this build's own value, read first, is still the one from
  // before the rollback. This build then showed its own workspace over that
  // workspace's rows, which its delta pulls, from the older app's cursor,
  // never swept (docket B10 review).
  //
  // AND WHEN A REPAIR IS STILL OWED: one that an earlier load or a switch
  // recorded and whose wipe did not finish (below).
  const othersWorkspace = persisted === null ? saved.orgId : null;
  const resetCache =
    repairOwed ||
    choice.resetCache ||
    (othersWorkspace !== null && othersWorkspace !== activeOrgId) ||
    (olderBuildSince !== null && olderBuildSince !== activeOrgId);
  // THE REPAIR IS RECORDED AS OWED BEFORE ANYTHING ERASES ITS SIGNAL (docket
  // B10, integrator decision cache_clear_order). The save below replaces
  // another account's record and this account's record of a workspace it has
  // left, and removes the older app's key (workspace-keys.ts saveWorkspace),
  // and it runs before the wipe, so that a pull asked for after the wipe names
  // the workspace chosen. When the wipe then failed (it only warned), or the
  // app was closed while it waited its turn in the transaction queue, the
  // next load found no signal and cleared nothing, and the other workspace's
  // rows stayed: its purchase orders for good, since no pull sweeps them, and
  // after an app closed before the wipe its items and kits too, since the
  // pulls that followed were deltas from that workspace's cursor, which never
  // sweep (sync.ts). Now the record outlives the signal, and goes only once a
  // wipe has worked. Not recorded (storage failing), nothing is saved either:
  // the signal itself stays for the next load, as after a failed save.
  let repairRecord: number | null = null;
  if (activeOrgId && resetCache) {
    try {
      repairRecord = await recordRepairOwed();
    } catch (err) {
      console.warn(
        '[workspace] recording the cache repair failed; the saved workspace stays for the next load',
        err,
      );
    }
    // As after the reads above: when the account changed, or a switch
    // started, while the record was written, this load chooses nothing (the
    // switch's choice stands). The record stays, and the next load clears
    // once more.
    if (accountEpoch() !== epochAtStart) return;
    if (switchesStarted !== switchesAtStart) {
      publish({ loading: false, orgs });
      return;
    }
  }
  // EVERY LOAD THAT CHOOSES A WORKSPACE LEAVES IT SAVED AS THIS ACCOUNT'S
  // (integrator decision 3). Either it is saved here, with this account as its
  // owner, in one write (a new choice, a workspace saved by an older build
  // with no owner, or one saved over another account's), or the saved one
  // already is this account's own and is the one chosen (persist is false only
  // when the choice is the stored one, and the stored one is only ever this
  // account's or an older build's: savedWorkspaceFor). The outbox holds a row
  // with no workspace of its own until that is true (outbox-scope.ts
  // 'workspace-loading'). It is saved again when an older app's key sits
  // beside it: the save removes that key (integrator decision 3), so the
  // cache is cleared for it once. Not when the repair this load owes could
  // not be recorded (above): the save would erase its only record.
  let savedNow = false;
  if (
    activeOrgId &&
    (choice.persist || saved.ownerId !== userId || olderBuildSince !== null) &&
    (repairRecord !== null || !resetCache)
  ) {
    try {
      workspaceSaves += 1;
      await saveWorkspace(AsyncStorage, activeOrgId, userId);
      savedNow = true;
    } catch (err) {
      // Still show the workspace (the server answers for the same default
      // when no header is saved); a failed save must not leave loading stuck.
      // The previous record stays whole (one write), and a held row waits for
      // the next load's save (each screen that mounts runs one).
      console.warn('[workspace] saving the chosen workspace failed', err);
    }
  }
  // The repair's wipe keeps the record of whose cache it is (cache-owner.ts):
  // this load can be the NEXT account's sign-in, with the previous account's
  // photos still on the device, and its pull must still find that account
  // recorded to clear them.
  if (activeOrgId && resetCache) {
    // The cache may hold another workspace's rows; clear the org-scoped
    // tables (never the outbox) and pull this workspace in full below.
    let wiped = false;
    try {
      await deleteOrgData();
      wiped = true;
    } catch (err) {
      // Still owed: the record stays, and the next load (any screen that
      // opens, the next launch) clears the cache again. This workspace is
      // still shown, as before: hiding it would leave every screen without
      // one while only the phone's own store is failing.
      console.warn('[workspace] the cache repair failed; it stays owed for the next load', err);
    }
    // The last report export and scan print files go with the repair too
    // (S154); best-effort, and the photos and the record stay as above.
    await clearSessionFiles();
    forgetWorkspacePicks();
    await rereadSavedAccess();
    // Recorded done once this wipe has worked: it was asked for after this
    // load's save, so every pull that writes after it names the workspace
    // chosen (an answer asked for before it is discarded: db.ts
    // cacheGeneration). Only by a load that recorded it itself, while its
    // record is the latest (repairsRecorded) and its account and the switches
    // are still the ones it started with: a load of the next account, or a
    // switch, may have recorded a repair of its own meanwhile, for a save
    // this wipe does not cover. The record then stays, and the next load
    // clears once more.
    if (
      wiped &&
      repairRecord !== null &&
      accountEpoch() === epochAtStart &&
      switchesStarted === switchesAtStart
    ) {
      await recordRepairDone(repairRecord);
    }
  }
  if (savedNow) {
    // Rows held for want of this account's own workspace can go now: a pass
    // of each drain that STARTS after this save (sync.ts syncAfterRunning;
    // forceSync waits for a drain already running). The 60 s ticks and every
    // return to the foreground would send them too, up to a minute later.
    //
    // In a load that clears the cache, engine 1's one pass is the forced
    // full pull asked for below, once the workspace is shown: its drain sends
    // them (syncNow pulls, then drains), and a forced pull starts after any
    // sync running. Asked here too, that pass pulled the whole snapshot a
    // second time behind it (the wipe forgets the delta cursor, and a forced
    // pull never joins a sync running; docket B10 review).
    //
    // Both are asked for only once the repair's wipe above is done (the
    // merge with #380). Asked before it, a pass read whose cache this is and
    // the delta cursor with plain reads, which do not wait in the
    // transaction queue, while the wipe does: its owner check fell before or
    // after the wipe by timing, and the delta it fetched with the old cursor
    // could be discarded (sync.ts pullSnapshot, the cursor check), for one
    // when the wipe waited behind another queued transaction.
    if (!resetCache) void syncAfterRunning();
    void cycleCountSync.forceSync();
  }
  let warehouses: WarehouseOption[] = [];
  let activeWarehouseId: string | null = null;
  let listUnread = false;
  let warehouseLabel: WarehouseOption | null | undefined;
  // No warehouse is read for a workspace the set-up hold holds the account
  // in: the hold shows organizations only. The load that runs once the app
  // is shown again (every screen that mounts runs one) reads them.
  if (activeOrgId && !setUpHoldIn(userId, activeOrgId)) {
    // Bounded like a switch's read: a hung request must not hold `loading`.
    const read = await loadWarehousesBounded(activeOrgId);
    if (read === null && activeOrgId === cached.activeOrgId && shownEpoch === epochAtStart) {
      // THE WAREHOUSE READ FAILED for the workspace already on screen. It
      // used to count as "no warehouses": the saved warehouse was not in the
      // empty list, so the active warehouse became null for the whole app and
      // every list quietly widened to all warehouses. The same rule as a
      // failed membership read above: what this account already shows stays.
      warehouses = cached.warehouses;
      activeWarehouseId = cached.activeWarehouseId;
      listUnread = cached.warehousesUnread;
    } else {
      // A first load (or another workspace) has nothing of its own on screen
      // to keep: the saved warehouse is kept by its saved name instead.
      const resolved = await resolveWarehouses(activeOrgId, userId, read);
      warehouses = resolved.warehouses;
      activeWarehouseId = resolved.activeWarehouseId;
      listUnread = resolved.unread;
      warehouseLabel = resolved.label;
    }
  }
  if (accountEpoch() !== epochAtStart) return;
  // The saved name, only now that the account is known to be the same: asked
  // for in the same step as the check, and not waited for (it never fails).
  if (activeOrgId && warehouseLabel !== undefined) {
    void saveWarehouseLabel(activeOrgId, userId, warehouseLabel);
  }
  if (switchesStarted !== switchesAtStart) {
    // A switch started during the warehouse read: same as above. A cache wipe
    // made here may have discarded the switch's own pull, so ask for another.
    publish({ loading: false, orgs });
    if (activeOrgId && resetCache) void syncNow(true).then(() => refreshEnabledModules());
    return;
  }
  const activeOrg = orgs.find((o) => o.id === activeOrgId) ?? null;
  const activeWarehouse = warehouses.find((w) => w.id === activeWarehouseId) ?? null;
  shownEpoch = activeOrgId ? epochAtStart : null;
  publish({
    loading: false,
    orgs,
    activeOrgId,
    activeOrgName: activeOrg?.name ?? null,
    activeRole: activeOrg?.role ?? null,
    warehouses,
    warehousesUnread: activeOrgId !== null && listUnread,
    activeWarehouseId,
    activeWarehouseName: activeWarehouse?.name ?? null,
  });
  if (activeOrgId && resetCache) {
    void syncNow(true).then(() => refreshEnabledModules());
  }
}

/**
 * Tell every screen to read the saved permissions, modules and warehouse
 * scope again, and wait until they have: the wipe just deleted them with the
 * previous workspace's rows (db.ts deleteOrgData states this duty), and the
 * screens hold the last values read in memory. Called right after the wipe,
 * before the new workspace is shown, so no screen narrows or widens by the
 * previous workspace's permissions, modules or banner while this one's pull
 * is out (or for good offline). The menu keeps the module set it shows until
 * the pull saves the new one (enabled-modules.ts); a screen gated on the
 * saved set sees that none is saved (screen-access.ts). Never throws: each
 * re-read keeps its last value on a failure.
 */
async function rereadSavedAccess(): Promise<void> {
  await Promise.all([
    refreshEffectivePermissions(),
    refreshEnabledModules(),
    refreshWarehouseScope(),
    refreshCacheOwner(),
  ]);
}

/** What a list screen says over its list when no workspace could be loaded (a pull calls retryWorkspace). */
export const NO_WORKSPACE_LINE =
  'Could not load your workspace. Check your connection and pull down to try again.';

/** The retry running now (see retryWorkspace). */
let retrying: Promise<void> | null = null;

/**
 * Whether a workspace load is under way, as last published. Read in an effect,
 * it already counts a load that useWorkspace's own effect started earlier in
 * the same commit (the first render after a sign-in), which that render's
 * value does not: the item screen's wait (item-workspace-wait.ts) reads it so
 * as not to take the render before that load for one that has ended.
 */
export function workspaceLoadingNow(): boolean {
  return cached.loading;
}

/**
 * Load the workspace again when none is shown for the account signed in.
 *
 * A launch offline, or a failed first membership read after signing in,
 * leaves no workspace (hydrate keeps one only when this account already has
 * one on screen), and hydrate otherwise runs only when a screen mounts or the
 * session changes. A rental opened from a notification then spun with
 * nothing to tap after the connection came back (review 2026-09-26). The
 * rental screens' Try again calls this, and useSync calls it when the app
 * returns to the foreground, when the connection comes back and on each sync
 * tick.
 *
 * Nothing happens while a load is already running, with nobody signed in, or
 * while a workspace is shown (a switch or a load chose it), unless that
 * workspace's warehouse list was never read (warehousesUnread). It is an
 * ordinary hydrate, so the account epoch and switch rules above apply to it
 * unchanged. `memberships`, when given, is a membership answer just taken
 * (leaveRemovedWorkspace): the load uses it in place of a read of its own.
 */
export function retryWorkspace(memberships?: OrgOption[]): Promise<void> {
  if (retrying) return retrying;
  const userId = epochUserId;
  // A load already running (a screen that just mounted) answers the same way.
  if (!userId || loadsRunning > 0) return Promise.resolve();
  // A workspace is shown: it is loaded again only when its warehouse list is
  // one no read answered, and then quietly, with no spinner over the screen
  // already showing it.
  const shown = cached.activeOrgId !== null;
  if (shown && !cached.warehousesUnread) return Promise.resolve();
  if (!shown) publish({ loading: true });
  const run = hydrate(userId, memberships)
    .catch((err: unknown) => {
      // A storage read that threw: the screen offers Try again again, never a
      // spinner that waits on a load that has ended.
      console.warn('[workspace] retrying the workspace load failed', err);
      if (cached.activeOrgId === null) publish({ loading: false });
    })
    .finally(() => {
      retrying = null;
    });
  retrying = run;
  return run;
}

/** Workspace switches in the order they were asked for (see setActiveOrg). */
let switchQueue: Promise<void> = Promise.resolve();

/**
 * Switches run one at a time. A switch saves the new workspace, then waits for
 * the cache wipe and the warehouse read before it publishes, so a second tap
 * in that window used to be lost (a re-tap of the still-highlighted workspace
 * returned early) or publish out of order. Now it waits its turn and then
 * applies: the last choice wins and is published last.
 */
export function setActiveOrg(orgId: string): Promise<void> {
  // A switch tapped for one account never runs for the next (see account-epoch).
  const epoch = accountEpoch();
  const run = switchQueue.then(() => (epoch === accountEpoch() ? switchActiveOrg(orgId, epoch) : undefined));
  switchQueue = run.catch(() => undefined);
  return run;
}

async function switchActiveOrg(orgId: string, epoch: number): Promise<void> {
  if (orgId === cached.activeOrgId) return;
  // Whose choice it is: the account signed in now (workspace-keys.ts). With
  // none known, nothing is saved and the switch fails. The first version
  // removed the owner then, which left a record every account's requests and
  // queued work trusted (integrator decision 3).
  const ownerId = epochUserId;
  if (!ownerId) throw new Error('No signed-in account to save the workspace for.');
  // The wipe below is owed from the moment the save replaces the workspace
  // the cache holds, and nothing else would tell the next load that it did
  // not finish (docket B10, as at the workspace load's repair; recurring
  // pattern 26). Recorded first; a record that cannot be written is a failed
  // switch, before anything is saved, wiped or shown. Recorded before the
  // switch is counted, so the count and the save below stay one step.
  const repairRecord = await recordRepairOwed();
  if (epoch !== accountEpoch()) return; // signed out meanwhile: save nothing
  workspaceSaves += 1;
  switchesStarted += 1;
  // ONE write, the workspace with its owner. A failed save is a failed switch:
  // it throws here, before anything is wiped or shown, so the previous
  // workspace stays on screen and in storage. (A load that ran alongside only
  // refreshes the memberships, since switchesStarted moved: it shows nothing
  // new either.) Counted before the write, as before, so a load deciding at
  // the same moment either sees the switch or saves before it.
  await saveWorkspace(AsyncStorage, orgId, ownerId);
  // Multi-org device isolation: wipe the prior org's cached SQLite tables and
  // reset the delta cursor BEFORE the pull below. Without this, the local
  // items/POs/counts/bundles lists would transiently show the previous org's
  // rows, and pullSnapshot's `?since` cursor (from the prior org's timeline)
  // would be wrong. deleteOrgData deliberately preserves pending_actions: each
  // queued row carries its own organization and is sent under it (see
  // outbox-scope.ts), so nothing queued in the old workspace is lost or
  // replayed into the new one. It keeps this account's photos and the record
  // that the cache is this account's (cache-owner.ts): the account is the
  // same, and a pull for another account still finds it recorded.
  let wiped = false;
  try {
    await deleteOrgData();
    wiped = true;
  } catch (err) {
    // Still owed: the next load clears the cache before it shows a workspace.
    console.warn('[workspace] deleteOrgData on org switch failed; the next load clears again', err);
  }
  forgetWorkspacePicks();
  await rereadSavedAccess();
  if (epoch !== accountEpoch()) return; // signed out mid-switch: show nothing
  // Recorded done as at the load, while this switch's record is the latest.
  // Not awaited: nothing may come between the check above and the publish
  // below (its check and its removal are asked for at once, and it reports
  // its own failure).
  if (wiped) void recordRepairDone(repairRecord);
  const orgRow = cached.orgs.find((o) => o.id === orgId) ?? null;
  shownEpoch = epoch;
  publish({
    activeOrgId: orgId,
    activeOrgName: orgRow?.name ?? null,
    activeRole: orgRow?.role ?? null,
    warehouses: [],
    warehousesUnread: false,
    activeWarehouseId: null,
    activeWarehouseName: null,
  });
  // A failed read leaves this new workspace with no warehouse list yet: there
  // is nothing of its own on screen to keep, so the warehouse saved for it is
  // kept by the name saved with it and the list is read again on the next
  // retry (resolveWarehouses). None is read for a workspace the set-up hold
  // holds the account in (told by the publish above).
  const resolved: ResolvedWarehouses = setUpHoldIn(ownerId, orgId)
    ? { warehouses: [], activeWarehouseId: null, unread: false }
    : await resolveWarehouses(orgId, ownerId, await loadWarehousesBounded(orgId));
  const { warehouses, activeWarehouseId } = resolved;
  const activeWarehouse = warehouses.find((w) => w.id === activeWarehouseId) ?? null;
  if (epoch !== accountEpoch()) return;
  // The saved name, after the account check (see loadWorkspace).
  if (resolved.label !== undefined) void saveWarehouseLabel(orgId, ownerId, resolved.label);
  publish({
    warehouses,
    warehousesUnread: resolved.unread,
    activeWarehouseId,
    activeWarehouseName: activeWarehouse?.name ?? null,
  });
  // Pull a FULL snapshot scoped to the new org (api.ts sends
  // X-Organization-Id from the persisted activeOrgId). We pass force=true so
  // the pull ignores the prior org's `last_synced_at` cursor (just cleared by
  // deleteOrgData) and re-scopes every local table to the newly-active org.
  // Then notify useEnabledModules hooks so the drawer + tabs refresh without a
  // remount.
  //
  // Fire-and-forget: syncNow swallows its own errors, so on failure the refresh
  // simply doesn't fire and the (now-empty) cache is repopulated by the next
  // background sync — no unhandled rejection. The local tables were already
  // wiped above, so a failed pull leaves an empty cache for the NEW org rather
  // than stale rows from the PREVIOUS one.
  void syncNow(true).then(() => refreshEnabledModules());
}

export async function setActiveWarehouse(warehouseId: string | null): Promise<void> {
  if (!cached.activeOrgId) return;
  const orgId = cached.activeOrgId;
  // Whose name it is: the account signed in now.
  const userId = epochUserId;
  const key = WAREHOUSE_STORAGE_KEY(cached.activeOrgId);
  if (warehouseId === null) {
    await AsyncStorage.removeItem(key);
  } else {
    await AsyncStorage.setItem(key, warehouseId);
  }
  // Its name with it, so a slow load can still show it (resolveWarehouses).
  // With no account known no name is saved: a slow load shows all warehouses.
  if (userId) {
    await saveWarehouseLabel(
      orgId,
      userId,
      cached.warehouses.find((w) => w.id === warehouseId) ?? null,
    );
  }
  const activeWarehouse = cached.warehouses.find((w) => w.id === warehouseId) ?? null;
  publish({
    activeWarehouseId: warehouseId,
    activeWarehouseName: activeWarehouse?.name ?? null,
  });
}

/**
 * React hook. Returns the live workspace state and triggers a hydrate
 * on first sign-in (or user-id change).
 */
export function useWorkspace(): WorkspaceState {
  const { user } = useAuth();
  const [state, setState] = React.useState<WorkspaceState>(cached);

  React.useEffect(() => {
    const fn = (next: WorkspaceState) => setState(next);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  React.useEffect(() => {
    if (!user) {
      shownEpoch = null;
      publish(noWorkspace(false));
      return;
    }
    publish({ loading: true });
    void hydrate(user.id);
  }, [user]);

  return state;
}
