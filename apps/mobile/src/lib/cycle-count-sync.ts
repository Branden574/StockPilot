import * as Network from 'expo-network';
import * as React from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { getAccountDisabled } from './account-disabled-state';
import { accountEpoch, onAccountEpochEnd } from './account-epoch';
import { api } from './api';
import {
  outboxAck,
  outboxBumpFailure,
  outboxMarkSending,
  outboxQueued,
  outboxReject,
  totalPendingCount,
} from './cycle-count-cache';
import { clearCountPath, isClearCountPayload } from './cycle-count-clear';
import { recordCountBody } from './cycle-count-record-body';
import { latestRowsPerLine } from './outbox-order';
import { answeredWithRefusal, classifyDrainFailure, keptForSetUpCheck } from './drain-failure';
import {
  canSettleOutbox,
  heldForSetUp,
  isOwnedBy,
  OutboxSessionChangedError,
  outboxSendDecision,
  REPLACED_BY_LATER_COUNT,
} from './outbox-scope';
import { countRejected, countUnconfirmedAdjust, markHeld } from './queue';
import { removedWorkspaceParkedMessage } from './removed-workspace-parking';
import { liveOutboxScope } from './session-scope';
import {
  forgetRowRefusal,
  noteKeptRefusal,
  removalRecheckDue,
  requestSetUpInputsRead,
  setUpAnswerAfterRefusal,
} from './set-up-inputs';
import { setSyncBadgeRecount } from './sync-badge';

/**
 * Cycle-count sync engine.
 *
 * State machine:
 *   idle      → nothing pending, last drain succeeded
 *   syncing   → drainOutbox() in flight
 *   offline   → expo-network reports no connection
 *   failing   → last drain attempt errored on at least one row
 *
 * Triggers:
 *   - app foreground (AppState 'active')
 *   - network state change → 'connected'
 *   - explicit forceSync() (pull-to-refresh, badge tap)
 *   - 60s heartbeat while foregrounded
 *
 * Drain strategy: sequential loop (NOT parallel). Each row gets its
 * own AbortController and its own server roundtrip; failures bump
 * `attempts` so the exponential backoff (`due` in `outboxQueued()`)
 * holds them off. A row that takes 5 attempts to fail won't retry
 * for ~32s; capped at 5 minutes. This keeps a flapping endpoint from
 * piling up identical retries on every trigger.
 */

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'failing';

export interface SyncSnapshot {
  status: SyncStatus;
  pendingCount: number;
  /**
   * Terminally REJECTED rows still on the device — work that was queued, will
   * never be sent, and has to stop being invisible. The badge said "All synced"
   * over the top of it, because `pendingCount` (correctly) excludes a row no
   * drain will ever read again. Counted separately so the badge can tell the
   * truth without the drains ever seeing these rows.
   */
  rejectedCount: number;
  /**
   * Of `rejectedCount`: stock adjustments sent from the outbox whose answer
   * never came back (adjust-outbox.ts). They MAY have been applied, so the
   * badge calls them "not confirmed", never "not sent" (sync-badge.ts).
   */
  unconfirmedCount: number;
  lastError: string | null;
  lastSyncAt: number | null;
}

type Listener = (snap: SyncSnapshot) => void;

class CycleCountSyncEngine {
  private status: SyncStatus = 'idle';
  private pendingCount = 0;
  private rejectedCount = 0;
  private unconfirmedCount = 0;
  private lastError: string | null = null;
  private lastSyncAt: number | null = null;
  private listeners = new Set<Listener>();
  private inFlight = false;
  /** The drain running now, so forceSync can wait for it instead of skipping. */
  private drainRun: Promise<void> | null = null;
  private mounted = false;
  /** Restart now is waiting (pauseForRestart): no drain starts, no row is sent. */
  private restartPaused = false;
  /**
   * The counts were cleared when the signed-in account changed and this
   * account's own have not been read yet (onAccountChanged): the label says
   * "Syncing…" meanwhile, never a count of the previous account's.
   */
  private countsCleared = false;
  /** The recount running now (recountForBadge), and whether another was asked for meanwhile. */
  private recountRun: Promise<void> | null = null;
  private recountAgain = false;
  private accountEpochSub: (() => void) | null = null;

  private appStateSub: { remove(): void } | null = null;
  private networkSub: { remove(): void } | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  /** Wire up triggers. Idempotent — calling twice is a no-op. */
  start() {
    if (this.mounted) return;
    this.mounted = true;

    this.appStateSub = AppState.addEventListener('change', this.onAppState);
    // expo-network 7's listener: subscribe to network state changes.
    try {
      const sub = Network.addNetworkStateListener?.(this.onNetwork);
      if (sub && typeof (sub as { remove?: () => void }).remove === 'function') {
        this.networkSub = sub as { remove(): void };
      }
    } catch {
      // older expo-network versions don't expose a listener; we still
      // sync on app foreground + heartbeat, so this is graceful.
    }
    this.heartbeat = setInterval(() => {
      void this.refreshNetworkAndDrain();
    }, 60_000);
    // The other drain (sync.ts) asks for a new count when a sync starts and
    // ends (sync-badge.ts), so the badge follows a sign-in and that drain.
    setSyncBadgeRecount(() => {
      void this.recountForBadge();
    });
    this.accountEpochSub = onAccountEpochEnd(this.onAccountChanged);

    // Kick off an initial drain once mounted.
    void this.refreshNetworkAndDrain();
  }

  stop() {
    if (!this.mounted) return;
    this.mounted = false;
    this.appStateSub?.remove();
    this.networkSub?.remove();
    if (this.heartbeat) clearInterval(this.heartbeat);
    setSyncBadgeRecount(null);
    this.accountEpochSub?.();
    this.accountEpochSub = null;
    this.appStateSub = null;
    this.networkSub = null;
    this.heartbeat = null;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => {
      this.listeners.delete(fn);
    };
  }

  snapshot(): SyncSnapshot {
    return {
      // Cleared counts claim nothing: "Syncing…" until this account's are read
      // (offline still says Offline, which claims nothing either).
      status: this.countsCleared && this.status !== 'offline' ? 'syncing' : this.status,
      pendingCount: this.pendingCount,
      rejectedCount: this.rejectedCount,
      unconfirmedCount: this.unconfirmedCount,
      lastError: this.lastError,
      lastSyncAt: this.lastSyncAt,
    };
  }

  /**
   * Refresh `pendingCount` (e.g. after a UI-side updateLocalLine) so
   * the badge updates immediately instead of waiting for the next
   * drain. Cheap enough — single COUNT(*) query.
   */
  async refreshPendingCount(): Promise<void> {
    await this.readCounts();
    this.emit();
  }

  /**
   * Read the three counts for the account signed in now. They are kept for
   * the label only when that account is still the one signed in once the
   * reads end (account-epoch.ts): counts read across an account change are
   * the previous account's. Returns the pending count read either way, for
   * the drain decision, which reads rows per account itself. Throws as
   * totalPendingCount does.
   */
  private async readCounts(): Promise<{ pending: number }> {
    const epoch = accountEpoch();
    const pending = await totalPendingCount();
    const rejected = await this.safeRejectedCount();
    const unconfirmed = await this.safeUnconfirmedCount();
    if (epoch === accountEpoch()) {
      this.pendingCount = pending;
      this.rejectedCount = rejected;
      this.unconfirmedCount = unconfirmed;
      this.countsCleared = false;
    }
    return { pending };
  }

  /**
   * refreshPendingCount for a request from the other drain (sync-badge.ts) or
   * an account change: display only, so a count that cannot be read keeps the
   * last one and is never thrown out of that drain's sync.
   *
   * One at a time: requests made while one runs are answered by ONE more
   * count after it, which starts after the last of them, so the last request
   * always gets a count read after it was made. A burst (every caller of
   * syncNow at a sign-in) costs at most two counts.
   */
  private recountForBadge(): Promise<void> {
    if (this.recountRun) {
      this.recountAgain = true;
      return this.recountRun;
    }
    const run = (async () => {
      try {
        do {
          this.recountAgain = false;
          try {
            await this.refreshPendingCount();
          } catch (e) {
            console.warn('[cycle-count-sync] pending count failed', e);
          }
        } while (this.recountAgain);
      } finally {
        this.recountRun = null;
      }
    })();
    this.recountRun = run;
    return run;
  }

  /**
   * The signed-in account changed: a sign-out, another account signing in,
   * or an eviction (account-epoch.ts). The counts, the last error and the
   * last sync time were the previous account's, so they are cleared at once,
   * and this account's counts are asked for at the same moment. Until they
   * are read the label says "Syncing…": a cleared count of nothing would
   * say "All synced" over this account's queue. A "Sync issue" was the
   * previous account's drain's; a drain still running says so at its end.
   */
  private onAccountChanged = () => {
    this.pendingCount = 0;
    this.rejectedCount = 0;
    this.unconfirmedCount = 0;
    this.lastError = null;
    this.lastSyncAt = null;
    if (this.status === 'failing') this.status = 'idle';
    this.countsCleared = true;
    this.emit();
    void this.recountForBadge();
  };

  /**
   * The rejected tally must never be able to break a drain: it is display-only,
   * and a failed count is answered with the last known value rather than an
   * exception thrown out of the sync lifecycle.
   */
  private async safeRejectedCount(): Promise<number> {
    try {
      return await countRejected();
    } catch (e) {
      console.warn('[cycle-count-sync] rejected count failed', e);
      return this.rejectedCount;
    }
  }

  /** Same rule as safeRejectedCount: display-only, never breaks a drain. */
  private async safeUnconfirmedCount(): Promise<number> {
    try {
      return await countUnconfirmedAdjust();
    } catch (e) {
      console.warn('[cycle-count-sync] unconfirmed count failed', e);
      return this.unconfirmedCount;
    }
  }

  /**
   * Restart now (the phone update pop-up, B44) is about to restart the app: a
   * restart cancels a send in flight, so no drain starts and a running one
   * stops before its next row. Returns the resume, for a restart that did not
   * happen.
   */
  pauseForRestart(): () => void {
    this.restartPaused = true;
    return () => {
      this.restartPaused = false;
    };
  }

  /** Resolves once no drain is running. */
  async whenIdle(): Promise<void> {
    while (this.drainRun) await this.drainRun.catch(() => undefined);
  }

  /**
   * Force a drain attempt now (badge tap, pull-to-refresh, sign-out). A drain
   * already running is waited for first, then another pass runs: a caller that
   * recounts afterwards (the sign-out prompt) must see what that drain did,
   * not a snapshot taken while it was mid-way.
   */
  async forceSync(): Promise<void> {
    if (this.drainRun) await this.drainRun.catch(() => undefined);
    await this.refreshNetworkAndDrain();
  }

  private onAppState = (state: AppStateStatus) => {
    if (state === 'active') {
      void this.refreshNetworkAndDrain();
    }
  };

  private onNetwork = (state: Network.NetworkStateEvent) => {
    const online = Boolean(state.isConnected && state.isInternetReachable !== false);
    if (online && this.status === 'offline') {
      void this.refreshNetworkAndDrain();
    } else if (!online) {
      this.status = 'offline';
      this.emit();
    }
  };

  private async refreshNetworkAndDrain(): Promise<void> {
    if (this.inFlight || this.restartPaused) return;
    const online = await this.isOnline();
    const { pending } = await this.readCounts();
    if (!online) {
      this.status = 'offline';
      this.emit();
      return;
    }
    if (pending === 0) {
      this.status = 'idle';
      this.lastError = null;
      this.emit();
      return;
    }
    await this.drainOutbox();
  }

  private async isOnline(): Promise<boolean> {
    try {
      const state = await Network.getNetworkStateAsync();
      return Boolean(state.isConnected && state.isInternetReachable !== false);
    } catch {
      return true;
    }
  }

  private drainOutbox(): Promise<void> {
    if (this.inFlight) return this.drainRun ?? Promise.resolve();
    const run = this.drainOutboxOnce();
    this.drainRun = run;
    return run.finally(() => {
      if (this.drainRun === run) this.drainRun = null;
    });
  }

  private async drainOutboxOnce(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    this.status = 'syncing';
    this.lastError = null;
    this.emit();

    let anyFailed = false;
    let anyRejected = false;
    try {
      // EVERY queued row, in backoff or not (outboxQueued): the newest-wins
      // check below must see all of a line's rows. Filter to record_count
      // rows only — this engine owns the cycle-count flow. Other kinds
      // (receive_po_line, etc.) are drained by the legacy `sync.ts` worker.
      const queued = await outboxQueued();
      const cycleRows = queued.filter((r) => r.kind === 'record_count');

      // Newest-wins per line: an older edit that a newer one has replaced
      // is acked WITHOUT being sent, so a retry can never land it after the
      // correction. That holds for an older row still in backoff too: seen
      // only once due, it used to be sent AFTER the correction had been
      // acked, and the server kept the old count. outboxAck keeps the line
      // dirty while the newer row is still live, so nothing shows as synced
      // prematurely.
      const { send, superseded } = latestRowsPerLine(cycleRows);
      // A superseded row is never sent. The live account's own (or a legacy
      // one) is acked; another account's is held work that must not be
      // deleted automatically, so it is parked as a record for its owner.
      // Signed out, nothing is settled at all: whose rows these are cannot be
      // told apart from "somebody else's". Nor while the session still owes
      // its authenticator code (docket S43b): the outbox is left exactly as
      // it is until the code is entered.
      const staleScope = await liveOutboxScope();
      for (const stale of canSettleOutbox(staleScope) ? superseded : []) {
        // Nor a row held while its workspace owes authenticator set-up.
        if (heldForSetUp(stale, staleScope)) continue;
        if (isOwnedBy(stale, staleScope.userId)) await outboxAck(stale.id);
        else await outboxReject(stale.id, REPLACED_BY_LATER_COUNT);
        // Out of the queue: its kept-refusal mark goes with it.
        forgetRowRefusal(stale.idempotencyKey);
      }

      for (const row of send) {
        // The newest row for its line, but its backoff has not elapsed yet.
        if (!row.due) continue;
        const cancelled = !(await this.isOnline());
        if (cancelled) {
          this.status = 'offline';
          this.emit();
          break;
        }
        // WHOSE row, decided now, for THIS row (outbox-scope.ts, the same
        // predicate engine 1 uses). Another account's queued count, any row
        // with nobody signed in, any row while the session still owes its
        // authenticator code, and a row with no workspace of its own while
        // this account's is not saved yet, is HELD: skipped, neither failed
        // nor rejected.
        const decision = outboxSendDecision(row, await liveOutboxScope());
        if (!decision.send) {
          // Held while its workspace owes authenticator set-up: the inputs
          // are read again from time to time, which is what lets it go.
          if (decision.reason === 'set-up-owed') requestSetUpInputsRead();
          // Its workspace no longer lists this account (docket B170 N7):
          // never sent. Held, the row and its line's unsaved mark left as
          // they are, until a second answer ten minutes on confirms the
          // removal (a read is asked for once it is due); then parked with
          // the sentence that is true for it (the line's dirty flag cleared
          // with it), or left as it is until that can be told
          // (removed-workspace-parking.ts).
          if (decision.reason === 'workspace-removed') {
            if (!decision.park) {
              if (removalRecheckDue(decision.userId, decision.orgId)) requestSetUpInputsRead();
              continue;
            }
            const parked = removedWorkspaceParkedMessage(row, decision.userId);
            if (parked !== null) {
              anyRejected = true;
              await outboxReject(row.id, parked);
              forgetRowRefusal(row.idempotencyKey);
            }
          }
          continue;
        }
        // A restart into an update is waiting (pauseForRestart): this row and
        // the rest stay queued, untouched, for the next drain.
        if (this.restartPaused) break;
        try {
          // Stamps a legacy row with this account, so it is never sent as another.
          await outboxMarkSending(row.id, { orgId: decision.orgId, userId: decision.userId });
          const controller = new AbortController();
          await this.sendRecordCount(row.payload, controller.signal, {
            orgId: decision.orgId,
            asUserId: decision.userId,
            createdAt: row.createdAt ?? null,
          });
          await outboxAck(row.id);
          forgetRowRefusal(row.idempotencyKey);
        } catch (e) {
          // The account changed between the decision and the moment api()
          // read the bearer: nothing was sent. Back in the queue, untouched.
          if (e instanceof OutboxSessionChangedError) {
            await markHeld(row.id);
            continue;
          }
          const msg = e instanceof Error ? e.message : String(e);
          this.lastError = msg;
          // A 401 on a known-disabled account is TERMINAL. Bumping the failure
          // counter here would keep the row in the backoff rotation forever and
          // — the real damage — replay the count edit the instant the account
          // is re-enabled. outboxReject parks it and clears the line's dirty
          // flag in one transaction so the screen does not strand a line as
          // permanently unsynced with no row left to sync it.
          // A 403 is terminal only on evidence that it is not about the
          // authenticator (drain-failure.ts).
          const outcome = classifyDrainFailure(e, {
            accountDisabled: getAccountDisabled(),
            setUp: setUpAnswerAfterRefusal(decision.userId, decision.orgId, row.idempotencyKey),
          });
          if (outcome === 'rejected') {
            anyRejected = true;
            await outboxReject(row.id, msg);
            forgetRowRefusal(row.idempotencyKey);
          } else {
            // A 403 kept for that check: noted, and the inputs read again.
            if (keptForSetUpCheck(e)) {
              noteKeptRefusal(decision.userId, decision.orgId, row.idempotencyKey);
            }
            anyFailed = true;
            await outboxBumpFailure(row.id, msg, answeredWithRefusal(e));
          }
        }
      }

      await this.readCounts();
      if (this.status !== 'offline') {
        // 'failing' means "still retrying". A rejected row will never be
        // retried, so the engine is genuinely idle afterwards.
        this.status = anyFailed ? 'failing' : 'idle';
      }
      if (!anyFailed && !anyRejected) {
        // Only a clean pass may clear the error and stamp a success — a drain
        // that rejected everything synced nothing.
        this.lastError = null;
        this.lastSyncAt = Date.now();
      }
      this.emit();
    } finally {
      this.inFlight = false;
    }
  }

  private async sendRecordCount(
    payload: Record<string, unknown>,
    signal: AbortSignal,
    // orgId is never empty (outboxSendDecision): a count always names its workspace.
    scope: { orgId: string; asUserId: string; createdAt: number | null },
  ): Promise<void> {
    const lineId = typeof payload.lineId === 'string' ? payload.lineId : '';
    const cycleCountId =
      typeof payload.cycleCountId === 'string' ? payload.cycleCountId : '';
    if (!lineId || !cycleCountId) {
      throw new Error('record_count: missing ids');
    }
    // A clear of the line's saved count (B4a, cycle-count-clear.ts): the line
    // is uncounted again on the server, through the service the web count
    // screen's emptied box uses, with the same gates as a count. No body.
    // It names no countedQuantity, so it never reaches the count path below.
    if (isClearCountPayload(payload)) {
      await api(clearCountPath(cycleCountId, lineId), {
        method: 'POST',
        signal,
        orgId: scope.orgId,
        asUserId: scope.asUserId,
      });
      return;
    }
    const counted =
      typeof payload.countedQuantity === 'number'
        ? payload.countedQuantity
        : Number(payload.countedQuantity);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new Error('record_count: invalid counted quantity');
    }

    // Route through the gated API endpoint instead of a raw
    // cycle_count_lines update. The server then enforces stock:adjust
    // permission, the per-warehouse write gate (assertSessionAccess), the
    // in-progress + counted_by RLS, and the 1e9 quantity cap — none of
    // which a direct PostgREST write honors. It also surfaces real
    // rejections: the old raw update had no .select(), so an RLS-blocked
    // write returned 0 rows silently and the row was ACKed as if it
    // succeeded. The endpoint uses .select().maybeSingle(), so a blocked
    // or no-longer-editable line now throws and the outbox retries.
    // (Mirrors the legacy sync.ts record_count drain.)
    //
    // The body carries WHEN the count was taken (capturedAt, falling back to
    // the row's enqueue time for a row queued before the field existed) and
    // when this send left the phone (clientSentAt): server 0369 measures the
    // count against the book at the capture moment, correcting the device
    // clock's skew from the gap between the two.
    await api(`/api/v1/cycle-counts/${cycleCountId}/lines/${lineId}/record`, {
      method: 'POST',
      // A factory, so clientSentAt is stamped after the bearer is resolved
      // (a token refresh is a network round trip): a late stamp is a late
      // capture on the server, where a pick in between reads as before it.
      body: () => recordCountBody(payload, counted, scope.createdAt),
      signal,
      // Under the organization the count was queued in, and only as the
      // account that counted it (counted_by is the sender).
      orgId: scope.orgId,
      asUserId: scope.asUserId,
    });
  }

  private emit() {
    const snap = this.snapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch (e) {
        console.warn('[cycle-count-sync] listener error', e);
      }
    }
  }
}

export const cycleCountSync = new CycleCountSyncEngine();

/** Hook: subscribes the calling component to sync-engine events. */
export function useSyncStatus(): SyncSnapshot {
  const [snap, setSnap] = React.useState<SyncSnapshot>(() => cycleCountSync.snapshot());
  React.useEffect(() => {
    const off = cycleCountSync.subscribe(setSnap);
    return off;
  }, []);
  return snap;
}
