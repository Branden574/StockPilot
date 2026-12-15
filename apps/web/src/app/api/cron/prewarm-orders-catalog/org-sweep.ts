/**
 * Org-sweep planning for the prewarm cron (route.ts next door).
 *
 * Pure module on purpose: route files may only export HTTP fields, so
 * the enumeration/ordering/capping logic lives here where vitest can
 * reach it without spinning up the route.
 */

import { sweepOrder } from '@/server/services/lib/cron-sweep';

/** The cron's cadence: the slot of the fallback order (rotateByClock). */
export const ORG_SWEEP_SLOT_MS = 30 * 60_000;

/**
 * Orgs that are ALWAYS warmed first, ahead of the
 * oldest-warmed-first sweep — the sweep's deadline can truncate the tail, never these.
 * They also keep their EXTRA warm surfaces (orders-new catalog per
 * warehouse + per-warehouse Items/Books variants) that the broad sweep
 * deliberately skips — see route.ts.
 */
export const KNOWN_HOT_ORG_IDS = [
  // ACE North Region (owner's production org)
  '63c13e64-92a6-4ea4-9936-6a2c26a85b4a',
  // StockPilot Demo Co (demo workspace, App Store screenshots/testing)
  '71b27a4a-7948-4638-bc3f-535974713bd2',
] as const;

/**
 * No count cap. How many organizations one run warms is decided by the
 * route's time budget alone (route.ts: it stops STARTING organizations at a
 * ~50 s soft deadline, maxDuration 60, and an organization already started
 * always finishes). A warm costs ~150-400 ms when the shared Data Cache is
 * still warm and ~1-3 s fully cold, so a run takes as many as the time
 * allows instead of a fixed 48. The ones it does not reach keep their old
 * attempt time (cron_sweep_attempts, job 'prewarm', 0469) and go first next
 * run, so every active organization is reached within a bounded number of
 * runs, and the response says how many were left.
 */

/** Organizations warmed at once in the broad sweep. One, on purpose: the
 *  database API has 15 connections that a visitor waiting on a page shares
 *  (route.ts), so the budget, not parallelism, is what is widened. */
export const ORG_SWEEP_CONCURRENCY = 1;

/** An organization counts as recently active when a member had StockPilot
 *  open in it within this long (member_activity.last_seen_at). */
export const RECENT_ACTIVITY_MS = 14 * 24 * 60 * 60_000;

/** Most member_activity rows one run reads (ids only). */
export const ACTIVITY_READ_CAP = 20_000;

/** Of every IDLE_EVERY slots in the sweep order, one goes to an organization
 *  with no recent activity, so a large active fleet can slow the idle ones
 *  down but never starve them. */
export const IDLE_EVERY = 4;

export interface OrgSweepPlan {
  /** Known-hot orgs first, then every other active org in sweep order. */
  orgIds: string[];
  /** The orgs after the known-hot ones (the orgs whose attempt the route records). */
  restOrgIds: string[];
  /** Active orgs other than the known-hot ones. */
  rotating: number;
  /** Of those, how many were recently active; null when that was not read. */
  recent: number | null;
}

/**
 * Plans one run's order of organizations (all of them: the route's time
 * budget decides how far it gets). Known-hot ids are seeded FIRST so they can
 * never fall behind the deadline. `activeOrgIds` is the route's enumeration
 * (every organization with at least one ACCEPTED member, in id order).
 *
 * The rest are split into recently active (`recentOrgIds`) and idle, each
 * group least recently warmed first (`lastWarmed`: epoch ms of the cron's last
 * attempt, per org; an org with none goes first, in id order), then merged
 * with one idle organization after every (IDLE_EVERY - 1) active ones; when
 * one group is used up the other continues. With `recentOrgIds` null (the
 * activity could not be read) everyone counts as recent, which is the plain
 * least-recently-warmed order. When the attempt records could not be read
 * (`lastWarmed` null) each group goes in rotateByClock order (`now`, a
 * 30-minute slot), so the order still moves from run to run.
 */
export function planOrgSweep(opts: {
  knownHotOrgIds: readonly string[];
  activeOrgIds: readonly string[];
  recentOrgIds: ReadonlySet<string> | null;
  lastWarmed: ReadonlyMap<string, number> | null;
  now: number;
}): OrgSweepPlan {
  const hot: string[] = [];
  const seen = new Set<string>();
  for (const id of opts.knownHotOrgIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    hot.push(id);
  }
  const recent: string[] = [];
  const idle: string[] = [];
  for (const id of opts.activeOrgIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (opts.recentOrgIds === null || opts.recentOrgIds.has(id)) recent.push(id);
    else idle.push(id);
  }
  const order = (ids: string[]): string[] =>
    sweepOrder(ids, opts.lastWarmed, { now: opts.now, slotMs: ORG_SWEEP_SLOT_MS });
  const recentOrder = order(recent);
  const idleOrder = order(idle);
  const rest: string[] = [];
  let r = 0;
  let i = 0;
  while (r < recentOrder.length || i < idleOrder.length) {
    const idleTurn = (rest.length + 1) % IDLE_EVERY === 0;
    if ((idleTurn && i < idleOrder.length) || r >= recentOrder.length) {
      rest.push(idleOrder[i] as string);
      i += 1;
    } else {
      rest.push(recentOrder[r] as string);
      r += 1;
    }
  }
  return {
    orgIds: [...hot, ...rest],
    restOrgIds: rest,
    rotating: rest.length,
    recent: opts.recentOrgIds === null ? null : recent.length,
  };
}
