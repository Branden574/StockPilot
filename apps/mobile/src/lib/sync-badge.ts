/**
 * What the header sync badge says (components/SyncStatusBadge.tsx), decided
 * here so vitest can execute it: the component imports react-native.
 *
 *   syncing                          spinner + "Syncing…"             (primary)
 *   offline                          "Offline · N queued" / "Offline" (muted)
 *   failing                          "Sync issue · retrying"          (destructive)
 *   idle, nothing queued, rejected:
 *     never sent only                "N not sent"                     (destructive)
 *     not confirmed only             "N not confirmed"                (warning)
 *     both                           "N need checking"                (destructive)
 *   idle, nothing queued             "All synced"                     (success)
 *   idle, pendingCount > 0           "N pending"                      (warning)
 *
 * A terminal REJECTION leaves `pendingCount` at zero (no drain reads the row
 * again), so the badge must say so rather than "All synced" over work that
 * never landed; Settings > Unsent work lists what it was.
 *
 * NOT CONFIRMED is a different fact: a stock adjustment sent from the outbox
 * whose answer never came back (adjust-outbox.ts). It left the phone and MAY
 * have been applied. Calling it "not sent" tells the operator to enter it
 * again, which double counts it if the first one committed. So it is counted
 * apart (`unconfirmedCount`, part of `rejectedCount`) and worded as
 * Settings > Unsent work words it (rejected-work.ts unsentWorkDetail).
 */

export type SyncBadgeTone = 'primary' | 'muted' | 'destructive' | 'success' | 'warning';

/**
 * WHEN THE COUNTS ARE READ AGAIN. The badge's counts are the cycle-count
 * engine's (cycle-count-sync.ts), read from the outbox both drains work
 * through, for the account signed in at the moment they are read. The engine
 * read them only on its own turns (start, foreground, the connection coming
 * back, its 60 s timer, a tap on the badge, a screen that queued a change),
 * so between those turns the badge showed the last account's counts, or the
 * counts from before the other drain (sync.ts) changed the outbox: "All
 * synced" right after a sign-in with changes still queued for the account.
 *
 * sync.ts asks for a new count through this at the start of every sync (the
 * one useSync runs when an account signs in, comes back to the foreground or
 * queues a change) and again when that sync ends (rows sent, kept for another
 * try or parked); a call that joins a sync already running asks for nothing.
 * The engine answers while it runs (start registers it, stop removes it), one
 * count at a time with at most one more after it, and clears its counts the
 * moment the signed-in account changes. A seam with no imports, so neither
 * drain imports the other.
 */
let recountForBadge: (() => void) | null = null;

/** cycle-count-sync.ts: who counts again when asked (null: nobody). */
export function setSyncBadgeRecount(fn: (() => void) | null): void {
  recountForBadge = fn;
}

/** Ask for the badge's counts to be read again now. Never throws: the badge is display only. */
export function requestSyncBadgeRecount(): void {
  try {
    recountForBadge?.();
  } catch {
    // The count is display only; the next turn reads it again.
  }
}

export interface SyncBadgeInput {
  status: 'idle' | 'syncing' | 'offline' | 'failing';
  pendingCount: number;
  /** Every rejected row of the live account, unconfirmed adjustments included. */
  rejectedCount: number;
  /** Of `rejectedCount`: stock adjustments that may have been applied. */
  unconfirmedCount: number;
}

export interface SyncBadgeState {
  label: string;
  tone: SyncBadgeTone;
  spinner: boolean;
}

export function syncBadgeState(s: SyncBadgeInput): SyncBadgeState {
  if (s.status === 'syncing') return { label: 'Syncing…', tone: 'primary', spinner: true };
  if (s.status === 'offline') {
    return {
      label: s.pendingCount > 0 ? `Offline · ${s.pendingCount} queued` : 'Offline',
      tone: 'muted',
      spinner: false,
    };
  }
  if (s.status === 'failing') {
    return { label: 'Sync issue · retrying', tone: 'destructive', spinner: false };
  }
  if (s.pendingCount === 0 && s.rejectedCount > 0) {
    // Counts read a moment apart can disagree; clamp, never negative.
    const unconfirmed = Math.min(Math.max(s.unconfirmedCount, 0), s.rejectedCount);
    const neverSent = s.rejectedCount - unconfirmed;
    if (unconfirmed === 0) {
      return { label: `${neverSent} not sent`, tone: 'destructive', spinner: false };
    }
    if (neverSent === 0) {
      return { label: `${unconfirmed} not confirmed`, tone: 'warning', spinner: false };
    }
    return { label: `${s.rejectedCount} need checking`, tone: 'destructive', spinner: false };
  }
  if (s.pendingCount === 0) return { label: 'All synced', tone: 'success', spinner: false };
  return { label: `${s.pendingCount} pending`, tone: 'warning', spinner: false };
}
