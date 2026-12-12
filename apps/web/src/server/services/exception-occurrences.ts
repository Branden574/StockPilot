import 'server-only';

import {
  blockingOpenCount,
  can,
  countConfirmGate,
  countConfirmState,
  countVarianceNumbers,
  EXCEPTION_ACT_REFUSED_COPY,
  EXCEPTION_RESOLVED_WINDOW_DAYS,
  EXCEPTION_RULE_IDS,
  formatCycleCountNumber,
  formatMaintenanceRequestNumber,
  formatOccurrenceNumber,
  isCountConfirmedAs,
  isExceptionRule,
  isManagerOrAbove,
  isOccurrenceEventKind,
  isOccurrenceResolvedReason,
  isRecountableRule,
  occurrenceState,
  presentWhenTrackingBegan,
  recountOutcome,
  resolveOrgTimezone,
  varianceDestination,
  varianceReviewLine,
  type CountConfirmBlock,
  type CountConfirmedAs,
  type CountConfirmOpenLine,
  type EscalateUnavailableReason,
  type ExceptionCheckNotScheduledReason,
  type ExceptionRule,
  type ItemVerificationSummary,
  type MaintenanceStatus,
  type OccurrenceConfirmation,
  type OccurrenceEventKind,
  type OccurrenceRecountRef,
  type OccurrenceResolvedReason,
  type RecountOutcome,
  type RecountUnavailableReason,
  type VarianceDestination,
} from '@stockpilot/core';

import { mayReadCount } from '@/lib/auth/count-read-scope';
import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { assertWarehouseAccess, ForbiddenError, getWarehouseAccess } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapWithConcurrency } from '@/lib/supabase/in-filter';

import { audit } from './audit';
import { assertPermission, ServiceError, withContext, type ServiceContext } from './context';
import { escalateBlock } from './exception-escalation';
import { ExceptionsService } from './exceptions';
import { readCountScope } from './lib/count-read-scope';
import { countStartBlock } from './lib/count-start-preflight';
import { fetchAllRowsByIds, rawErrorText, reportDegradedRead } from './lib/fetch-by-ids';
import { scheduleExceptionSync, type ExceptionSyncReason } from './lib/exception-sync-schedule';
import { fetchAllRows } from './lib/paginate';
import { personFor, type OccurrencePerson, type ProfileEmbed } from './lib/occurrence-person';
import { postgrestErrorText } from './lib/postgrest-error';
import {
  buildEvidenceBlock,
  readEvidenceEventInfo,
  readLiveEvidenceRows,
  type EvidenceEventInfo,
  type EvidenceRow,
  type ExceptionEvidenceBlock,
} from './lib/exception-evidence-read';
import { buildSystemContext } from './lib/system-context';
import { nameCountPeople, VerificationService } from './verification';

/**
 * STORED EXCEPTION OCCURRENCES (F1-1, migration 0370).
 *
 * Conditions are derived by ExceptionsService.evaluateForSync; this service
 * owns what is STORED about them:
 *
 *   - list / get / listForCount: what a person reads, ALWAYS through their
 *     own client, so exception_occurrences RLS (_exc_occurrence_visible: item
 *     and holding visibility) decides what they see. No service-role read
 *     here. Each row carries its recount (F1-2) and what that count came to
 *     for its item (core recountOutcome), and whether Recount is offered.
 *   - act: acknowledge or add a note, through exception_occurrence_act (the
 *     RPC re-checks everything below). Acknowledging never resolves a row.
 *   - confirmCount: the counter, or a manager, confirms the counted number of
 *     an open count_variance row, through exception_confirm_count (0386),
 *     which resolves it as `confirmed` without a second count. Only the
 *     system check (syncOrg) and a count confirmation resolve a row.
 *   - syncOrg: the SYSTEM applying one org-wide evaluation through
 *     exceptions_sync. Service role, never on a person's request path: it runs
 *     from the cron, or after the response once a count is posted or
 *     cancelled, or after "Check now" returned.
 *
 * ═══ FRESHNESS WITHOUT SLOWING ANYTHING DOWN (owner decision, F1 Q9) ═══
 *
 * No read here syncs, and nothing waits for a sync. Pages and the phone render
 * the stored state with "Checked at <last_synced_at>"; before an org's first
 * sync they say the first check runs within 15 minutes, never an empty
 * "all clear".
 */

/** An unforced sync within this long of the last one does nothing. */
export const EXCEPTION_SYNC_THROTTLE_MS = 60_000;

/**
 * D6: the server switch for "Confirm this count" (owner decision 2026-09-29;
 * migration 0386). On: an open count_variance detail carries a countConfirm
 * block, and confirmCount calls exception_confirm_count. Off: no block is sent
 * (the web page and every phone then show the recount-only words and no
 * Confirm: the phone parses a missing block as "feature off"), and
 * confirmCount refuses with `unavailable` before the RPC. Turning Confirm off
 * after an incident is a forward commit setting this to false (the revert kit,
 * stockpilot-work/exceptions-confirm/revert/), never a rollback of the web
 * past the release that taught every client the confirmed words.
 */
export const EXCEPTION_COUNT_CONFIRM_ENABLED: boolean = true;

/** "Check now" starts at most one check per org in this window, whoever asks
 *  and through whichever surface (the web action and the phone's route). */
export const EXCEPTION_CHECK_NOW_WINDOW_MS = 60_000;

/** Ceilings on the list reads, disclosed through `truncated`. Open rows are
 *  tens to hundreds in practice. */
const OPEN_LIST_CAP = 5_000;
const RESOLVED_LIST_CAP = 1_000;
/** The Resolved tab shows the last 30 days (core, so the copy agrees). */
const RESOLVED_WINDOW_DAYS = EXCEPTION_RESOLVED_WINDOW_DAYS;
/** Earlier occurrences of the same identity shown on the detail. */
const HISTORY_LIMIT = 50;
/** Timeline events read for one occurrence (a backstop far above real use). */
const TIMELINE_CAP = 2_000;
/** recount_linked events read for one count (a backstop far above real use:
 *  a recount holds at most 200 items). */
const COUNT_LINKS_CAP = 5_000;
/** Counts whose outcome one read works out at once. */
const OUTCOME_CONCURRENCY = 4;
/** exception_recount_facts (0513) answers at most this many ids a call. */
const RECOUNT_FACTS_BATCH = 500;
const RECOUNT_FACTS_FN = 'exception_recount_facts';
/** Lines of in-progress counts read for one item (countConfirm): one per
 *  open count that holds the item, so a backstop far above real use. */
const OPEN_COUNT_LINES_CAP = 1_000;

// Every embed names its foreign key: exception_occurrence_events links
// exception_occurrences to user_profiles and cycle_counts as well, the table
// itself has three foreign keys to user_profiles and two to cycle_counts
// (0386 added confirmed_by and confirmed_cycle_count_id), and PostgREST
// refuses an embed that more than one relationship could satisfy.
// confirmed_on_record is never read: it is stored for the record only.
// Single string literals, so supabase-js can type the rows.
const OCCURRENCE_SELECT =
  'id, occurrence_number, rule, item_id, location_id, warehouse_id, facts, condition_since, first_seen_at, last_seen_at, acknowledged_at, acknowledged_by, recount_cycle_count_id, resolved_at, resolved_reason, previous_occurrence_id, recurrence_index, maintenance_request_id, escalation_number, escalation_request_created_at, escalated_at, escalated_by, escalation_request_cancelled, confirmed_at, confirmed_by, confirmed_cycle_count_id, confirmed_quantity, confirmed_as, item:inventory_items!exception_occurrences_item_id_fkey(name, sku, warehouse_id), location:locations!exception_occurrences_location_id_fkey(name, kind, deleted_at), recount:cycle_counts!exception_occurrences_recount_cycle_count_id_fkey(id, count_number, status, completed_at), acknowledger:user_profiles!exception_occurrences_acknowledged_by_fkey(full_name, email), escalator:user_profiles!exception_occurrences_escalated_by_fkey(full_name, email), confirmer:user_profiles!exception_occurrences_confirmed_by_fkey(full_name, email), confirmed_count:cycle_counts!exception_occurrences_confirmed_cycle_count_id_fkey(count_number)';

/** The linked maintenance requests a detail read looks up, under the
 *  reader's own RLS (requester, read_all or manage see a request). */
const ESCALATION_REQUEST_SELECT = 'id, request_number, created_at, status, cancelled_at, outlook_draft_opened_at';

const EVENT_SELECT =
  'id, kind, actor_user_id, cycle_count_id, evidence_id, maintenance_request_id, note, created_at, actor:user_profiles!exception_occurrence_events_actor_user_id_fkey(full_name, email), cycle_count:cycle_counts!exception_occurrence_events_cycle_count_id_fkey(count_number)';

const SYNC_STATE_SELECT =
  'tracking_started_at, last_evaluated_at, last_synced_at, complete_rules, failed_rules, truncated_rules';

// ── Public shapes (the API returns these as JSON) ──────────────────────────

/** Re-exported: the occurrence API's person shape (lib/occurrence-person). */
export { personFor, type OccurrencePerson };

export interface ExceptionOccurrence {
  id: string;
  /** occurrence_number; `reference` is its display form ("EX-000042"). */
  number: number;
  reference: string | null;
  rule: ExceptionRule;
  itemId: string;
  /** The item as it reads NOW (live, under the reader's RLS); null if unreadable. */
  item: { name: string; sku: string | null } | null;
  locationId: string | null;
  location: { name: string; kind: string | null; archived: boolean } | null;
  warehouseId: string | null;
  /** Rendered by core describeOccurrence(rule, facts, …). */
  facts: Record<string, unknown>;
  conditionSince: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** First seen by the org's very first sync: "Already present when tracking
   *  began". */
  presentWhenTrackingBegan: boolean;
  acknowledgedAt: string | null;
  acknowledgedBy: OccurrencePerson | null;
  /** The ACTIVE recount (F1-2); feeds core occurrenceState. `outcome` is
   *  core recountOutcome for this item in that count (in progress n of m, or
   *  what the posted count found); worded by recountOutcomeCopy. */
  recount: ExceptionOccurrenceRecount | null;
  resolvedAt: string | null;
  /** Null when not resolved, or for a reason this build cannot word (a
   *  newer build's): surfaces then say only "Resolved", never "Cleared". */
  resolvedReason: OccurrenceResolvedReason | null;
  /** How a count confirmation resolved this row (who, when, which count,
   *  the number, counter or manager); null otherwise. The stock on record at
   *  the confirm is never sent (confirmed_on_record). */
  confirmation: OccurrenceConfirmation | null;
  previousOccurrenceId: string | null;
  recurrenceIndex: number;
  /** Whether this reader may acknowledge / add a note, mirroring the RPC's
   *  gate (stock:adjust and write access to the warehouse, or a manager when
   *  it has none). A hint for the UI; the RPC decides. */
  canAct: boolean;
  /** Whether Recount is offered for this row (F1-2): open, a recountable
   *  rule (count_variance, over_reserved), and a reader who may start counts
   *  (the cycle_counts module, cycle_counts:assign, stock:adjust and the
   *  manager role; the same preflight the recount runs). A hint for the UI;
   *  the service and start_targeted_recount decide. */
  canRecount: boolean;
  /** Why Recount is withheld from this reader on this open, recountable row
   *  (the Cycle Counts module is off, or not a manager with both
   *  permissions); null when it is offered or the row is not one a recount
   *  could settle. Worded by core recountUnavailableCopy. */
  recountUnavailableReason: RecountUnavailableReason | null;
  /** The maintenance request this occurrence was escalated to (F1-5), or null.
   *  Every reader of the occurrence sees the handle ("Escalated: MR-..."). */
  escalation: OccurrenceEscalation | null;
  /** Whether "Escalate to maintenance" is offered to this reader on this row:
   *  open, the maintenance_requests module on, maintenance_requests:submit,
   *  and no linked request that is not cancelled. A hint for the UI; the
   *  service and the database decide. */
  canEscalate: boolean;
  /** Why not, when not (worded by core escalateDisabledReason); null when it
   *  is offered. `module_disabled` usually means hide the button. */
  escalateUnavailableReason: EscalateUnavailableReason | null;
}

/**
 * An occurrence's escalation (F1-5). `requestId`, `requestNumber` and
 * `reference` are copies on the occurrence itself, so every reader of the
 * occurrence has them. What the request itself says is only for a reader
 * who can open it, and only on the detail read.
 */
export interface OccurrenceEscalation {
  /** The linked request; null only if it was deleted. */
  requestId: string | null;
  requestNumber: number;
  /** "MR-2026-000014" (the year comes from the request's created_at). */
  reference: string | null;
  escalatedAt: string;
  escalatedBy: OccurrencePerson | null;
  /** Whether the linked request was cancelled, for EVERY reader of the
   *  occurrence (the escalation_request_cancelled computed field, 0376):
   *  true frees the occurrence for a new escalation, and the badge says so;
   *  null when not known (an older database, or no link). */
  requestCancelled: boolean | null;
  /** Whether THIS reader can open the request (its requester, or a holder of
   *  maintenance_requests:read_all or :manage). null when not checked (list
   *  reads) or when the check failed. */
  visibleToReader: boolean | null;
  /** What the request records, for a reader who can open it (core
   *  escalationRequestStateCopy words it); null otherwise. Never "sent":
   *  draftOpened means a draft opened, nothing more. */
  request: { status: MaintenanceStatus; draftOpened: boolean; cancelled: boolean } | null;
}

/** The recount an occurrence points at, with what came of it for its item. */
export type ExceptionOccurrenceRecount = OccurrenceRecountRef & { outcome: RecountOutcome };

/** exception_sync_state, or null before the org's first sync. */
export interface ExceptionSyncState {
  trackingStartedAt: string;
  lastEvaluatedAt: string;
  /** "Checked at". */
  lastSyncedAt: string;
  completeRules: ExceptionRule[];
  failedRules: ExceptionRule[];
  truncatedRules: ExceptionRule[];
  /** Failed or truncated rule names this build does not know (a newer
   *  build's rule). Unknown means not clean: no all-clear while above 0. */
  unrecognizedUncheckedRules: number;
}

export type OccurrenceListStatus = 'open' | 'resolved';

export interface OccurrenceListResult {
  status: OccurrenceListStatus;
  occurrences: ExceptionOccurrence[];
  /** True when the read stopped at its ceiling: the list is not complete. */
  truncated: boolean;
  syncState: ExceptionSyncState | null;
  /** Managers may ask for a check now. */
  canCheckNow: boolean;
  /** This reader may start recounts ("Recount selected", F1-2). Each row's
   *  own `canRecount` says whether that row can be picked. */
  canRecount: boolean;
  /** Why this reader may not (null when they may). */
  recountUnavailableReason: RecountUnavailableReason | null;
  /** Rows of a rule this build cannot word (a newer build's rule), left out
   *  of `occurrences`. They are open all the same: a surface never shows the
   *  all-clear state while this is above 0 (core exceptionUnrecognizedCopy). */
  unrecognized: number;
  /** The org's time zone, so every surface prints the same clock time. */
  timeZone: string;
}

/** The event kinds, from core (describeOccurrenceEvent words each one). */
export type { OccurrenceEventKind };

export interface OccurrenceEvent {
  id: string;
  kind: OccurrenceEventKind;
  at: string;
  /** null = the system (raised, recount_closed, resolved). */
  actor: OccurrencePerson | null;
  note: string | null;
  /** The count the event names. On a recount_closed event, `outcome` is what
   *  that count came to for this item (recountOutcome): "Matched the stock on
   *  record", "Stock on record corrected from 10 to 11 (+1)", "Cancelled before
   *  it was posted". */
  cycleCount: { id: string; countNumber: number | null; outcome?: RecountOutcome } | null;
  maintenanceRequestId: string | null;
  /** For an escalated event: the request's handle when this reader knows it
   *  (they can open the request, or it is the occurrence's current link,
   *  whose number the occurrence carries); null otherwise. */
  maintenanceRequestReference: string | null;
  evidenceId: string | null;
  /** For an evidence event: the photo's two times (the device's capture time
   *  and the server's upload time) and whether it has since been removed,
   *  worded by core describeEvidenceEvent. Null for other kinds, and when the
   *  photos could not be read (the headline still stands). */
  evidence: EvidenceEventInfo | null;
}

export interface OccurrenceHistoryEntry {
  id: string;
  number: number;
  reference: string | null;
  firstSeenAt: string;
  resolvedAt: string | null;
  resolvedReason: OccurrenceResolvedReason | null;
  /** For a row resolved by a count confirmation: the counter or a manager
   *  (null otherwise). */
  confirmedAs: CountConfirmedAs | null;
  recurrenceIndex: number;
  isCurrent: boolean;
}

export interface OccurrenceDetail {
  occurrence: ExceptionOccurrence;
  /** Oldest first. */
  timeline: OccurrenceEvent[];
  /** Every occurrence of the same identity, newest first, this one included. */
  history: OccurrenceHistoryEntry[];
  historyTruncated: boolean;
  syncState: ExceptionSyncState | null;
  /** The org's time zone, so every surface prints the same clock time. */
  timeZone: string;
  /** Photo evidence (F1-4): the live photos with 1-hour signed links, or
   *  `unavailable` when they could not be read; never an empty list for an
   *  error. */
  evidence: ExceptionEvidenceBlock;
  /** Confirm this count (core CountConfirmBlock), for an OPEN count_variance
   *  row while the server offers confirming (EXCEPTION_COUNT_CONFIRM_ENABLED);
   *  null otherwise, and then every surface shows the recount-only words and
   *  no Confirm. A read it needs that failed gives state `unavailable` (never
   *  a failed page). */
  countConfirm?: CountConfirmBlock | null;
}

/** The occurrence a write is about to act on (acknowledge, note, add or
 *  remove a photo), after the act gate passed. */
export interface ActableOccurrence {
  id: string;
  itemId: string;
  warehouseId: string | null;
  resolvedAt: string | null;
}

/** One exception linked to a count as its recount (F1-2), with the item's
 *  line in that count. */
export interface CountLinkedException {
  occurrence: ExceptionOccurrence;
  /** True while this count is the occurrence's active recount; false for a
   *  link that has since closed (the history still names the count). */
  active: boolean;
  /** The item's line in this count; null when it could not be found. */
  line: {
    id: string;
    countedQuantity: number | null;
    /** The book when the line was counted (its expected quantity). */
    expectedQuantity: number | null;
    /** cycle_count_lines.counted_location_id: lets the phone tell whether the
     *  destination below still describes the line it holds. */
    countedLocationId: string | null;
    /** The shelf location the count was attributed to (read for linked
     *  lines only), or null: not recorded. */
    countedLocation: { name: string; kind: string | null; archived: boolean } | null;
  } | null;
  /** What this count came to for the item (recountOutcome). */
  outcome: RecountOutcome;
  /** Where the line's difference lands when the count is posted (core
   *  varianceDestination, mirroring post_cycle_count); null when uncounted,
   *  when the count is closed, or when the line cannot re-check the item. */
  destination: VarianceDestination | null;
  /** "Counted 11, on record 10 (+1): adds to Rack 12-A" (core varianceReviewLine),
   *  or that the line was counted before a later count of the item; null
   *  when uncounted or when the count is closed (read `outcome` then). */
  reviewLine: string | null;
}

export interface CountLinkedExceptions {
  cycleCountId: string;
  countNumber: number | null;
  reference: string | null;
  status: string;
  exceptions: CountLinkedException[];
  /** Linked rows of a rule this build cannot word, left out but counted. */
  unrecognized: number;
  syncState: ExceptionSyncState | null;
  timeZone: string;
}

export type OccurrenceAction = 'acknowledge' | 'note';

/** Confirm this count: the count and the counted number the person was
 *  shown (the countConfirm block), and an optional note. */
export interface ConfirmCountInput {
  cycleCountId: string;
  countedQuantity: number;
  note?: string | null;
}

export interface ConfirmCountResult {
  occurrence: ExceptionOccurrence;
  /** True when this confirm had already been recorded (the same person,
   *  count, number and note: a resend after a lost answer). */
  replay: boolean;
}

export interface OccurrenceActInput {
  action: OccurrenceAction;
  note?: string | null;
  /** Idempotency key from the client (the phone's retry): a replay adds
   *  nothing and returns the row. */
  clientEventId?: string | null;
}

export interface ExceptionCheckRequest {
  /** False when the last sync is under a minute old, or a check was already
   *  started for this org under a minute ago. */
  scheduled: boolean;
  /** Why not, when not scheduled (core exceptionCheckNowCopy words it). */
  reason: ExceptionCheckNotScheduledReason | null;
  lastSyncedAt: string | null;
  /** Seconds until a check can be scheduled again (0 when scheduled). */
  retryAfterSeconds: number;
}

export type ExceptionSyncOutcome =
  | {
      status: 'applied';
      raised: number;
      seen: number;
      resolved: number;
      recountsClosed: number;
      dropped: number;
      /** Rows applied with empty facts because theirs were too large. */
      factsOmitted: number;
      /** count_variance entries held because their count line was
       *  confirmed (exceptions_sync step 2b, 0386). */
      settled: number;
    }
  /** A newer evaluation was already applied. */
  | { status: 'stale' }
  /** Unforced, and the last sync is under a minute old. */
  | { status: 'throttled'; lastSyncedAt: string }
  /** The org has no accepted owner/admin to act as the system for. */
  | { status: 'no_system_actor' }
  /** Another sync held the org's lock past lock_timeout (5 s); the next run
   *  applies. */
  | { status: 'busy' }
  /** Reported as exceptions.sync_failed. */
  | { status: 'failed' };

// ── Row mapping ────────────────────────────────────────────────────────────

type OccurrenceRow = {
  id: string;
  occurrence_number: number | string;
  rule: string;
  item_id: string;
  location_id: string | null;
  warehouse_id: string | null;
  facts: unknown;
  condition_since: string | null;
  first_seen_at: string;
  last_seen_at: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  recount_cycle_count_id: string | null;
  resolved_at: string | null;
  /** As stored: a newer build's reason is possible (mapped through
   *  resolvedReasonOf). */
  resolved_reason: string | null;
  previous_occurrence_id: string | null;
  recurrence_index: number;
  maintenance_request_id?: string | null;
  escalation_number?: number | string | null;
  escalation_request_created_at?: string | null;
  escalated_at?: string | null;
  escalated_by?: string | null;
  /** The escalation_request_cancelled computed field (0376). */
  escalation_request_cancelled?: boolean | null;
  /** The count confirmation (0386); null on every other row. */
  confirmed_at?: string | null;
  confirmed_by?: string | null;
  confirmed_cycle_count_id?: string | null;
  confirmed_quantity?: number | string | null;
  confirmed_as?: string | null;
  confirmer?: ProfileEmbed;
  confirmed_count?: { count_number: number | string | null } | null;
  /** The item's LIVE warehouse is the act gate's for a confirm (the row's
   *  warehouse_id is a stamp the sync refreshes up to 15 minutes late). */
  item?: { name: string; sku: string | null; warehouse_id?: string | null } | null;
  location?: { name: string; kind: string | null; deleted_at: string | null } | null;
  recount?: {
    id: string;
    count_number: number | string | null;
    status: string;
    completed_at: string | null;
  } | null;
  acknowledger?: ProfileEmbed;
  escalator?: ProfileEmbed;
};

type EventRow = {
  id: string;
  /** As stored: a newer build's kind is possible, and is left out of the
   *  timeline (isOccurrenceEventKind). */
  kind: string;
  actor_user_id: string | null;
  cycle_count_id: string | null;
  evidence_id: string | null;
  maintenance_request_id: string | null;
  note: string | null;
  created_at: string;
  actor?: ProfileEmbed;
  cycle_count?: { count_number: number | string | null } | null;
};

type SyncStateRow = {
  tracking_started_at: string;
  last_evaluated_at: string;
  last_synced_at: string;
  complete_rules: string[] | null;
  failed_rules: string[] | null;
  truncated_rules: string[] | null;
};

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** A stored reason this build can word, else null: a newer build's reason
 *  reads "Resolved", never a reason it is not (core resolvedReasonCopy). */
function resolvedReasonOf(value: unknown): OccurrenceResolvedReason | null {
  return isOccurrenceResolvedReason(value) ? value : null;
}

function rulesOf(values: string[] | null): ExceptionRule[] {
  const set = new Set(values ?? []);
  return EXCEPTION_RULE_IDS.filter((r) => set.has(r));
}

/** Distinct failed or truncated rule names this build does not know. */
function unrecognizedRuleCount(...lists: Array<string[] | null>): number {
  const names = new Set<string>();
  for (const list of lists) for (const r of list ?? []) if (!isExceptionRule(r)) names.add(r);
  return names.size;
}

function mapSyncState(row: SyncStateRow | null): ExceptionSyncState | null {
  if (!row) return null;
  return {
    trackingStartedAt: row.tracking_started_at,
    lastEvaluatedAt: row.last_evaluated_at,
    lastSyncedAt: row.last_synced_at,
    completeRules: rulesOf(row.complete_rules),
    failedRules: rulesOf(row.failed_rules),
    truncatedRules: rulesOf(row.truncated_rules),
    unrecognizedUncheckedRules: unrecognizedRuleCount(row.failed_rules, row.truncated_rules),
  };
}

type ActGate = (row: OccurrenceRow) => boolean;

/** A line of an in-progress count holding the item (countConfirm). */
type OpenCountLineRow = {
  id: string;
  cycle_count_id: string;
  counted_quantity: number | string | null;
  expected_quantity: number | string | null;
  rechecks: boolean | null;
  count: { count_number: number | string | null; status: string; organization_id: string } | null;
};

/** What countConfirm reads besides the row (readCountConfirmInputs). */
type CountConfirmReads = {
  /** The item's summary with its people named; null when unread. */
  summary: ItemVerificationSummary | null;
  /** Lines of in-progress counts holding the item; null when unread. */
  lines: OpenCountLineRow[] | null;
  /** The act gate against the item's live warehouse. */
  canAct: boolean;
};

/** The outcome a recount's status alone implies, before its line is read:
 *  in progress (progress unknown), cancelled, or unavailable until enriched. */
function outcomeFromStatus(status: string): RecountOutcome {
  return recountOutcome({ status }, null);
}

/**
 * One row of exception_recount_facts (0513): one count an exception names
 * (its open recount, a count its timeline names, the count that confirmed
 * it), with the line of the exception's own item for its open and closed
 * recounts, and the progress of an open one.
 */
type RecountFactRow = {
  exception_id: string;
  cycle_count_id: string;
  is_active_recount: boolean;
  is_closed_recount: boolean;
  count_number: number | string | null;
  status: string;
  completed_at: string | null;
  line_total: number | string | null;
  line_counted: number | string | null;
  /** Null when the count is not one of its recounts (no line is given). */
  line_found: boolean | null;
  counted_quantity: number | string | null;
  expected_quantity: number | string | null;
  rechecks: boolean | null;
};

/** The recount facts of some exceptions: exception id, then count id. */
type RecountFacts = Map<string, Map<string, RecountFactRow>>;

/** Whether the database does not have exception_recount_facts yet (the web
 *  deploys before the migration is pushed): PostgREST's schema cache answers
 *  PGRST202, Postgres 42883, each naming the function. Any other error,
 *  including a 42883 about another function, is a failed read. */
function recountFactsMissing(error: { code?: unknown; message?: unknown } | null | undefined): boolean {
  const code = typeof error?.code === 'string' ? error.code : '';
  const message = typeof error?.message === 'string' ? error.message : '';
  return (code === 'PGRST202' || code === '42883') && message.includes(RECOUNT_FACTS_FN);
}

/** What a recount came to for its exception's item, from its facts: the same
 *  inputs recountOutcomes reads directly (core recountOutcome). */
function outcomeFromFact(f: RecountFactRow): RecountOutcome {
  if (f.status === 'completed' || f.status === 'in_progress') {
    return recountOutcome(
      {
        status: f.status,
        countedLines: f.status === 'in_progress' ? toNumber(f.line_counted) : null,
        totalLines: f.status === 'in_progress' ? toNumber(f.line_total) : null,
      },
      f.line_found
        ? {
            countedQuantity: f.counted_quantity,
            expectedQuantity: f.expected_quantity,
            rechecks: typeof f.rechecks === 'boolean' ? f.rechecks : null,
          }
        : null,
    );
  }
  return recountOutcome({ status: f.status }, null);
}

/** The rows that name a count on the row itself (an open recount or the
 *  count that confirmed them): the list's only use for recount facts. */
function namingCounts(rows: readonly OccurrenceRow[]): string[] {
  return rows.filter((r) => r.recount_cycle_count_id || r.confirmed_cycle_count_id).map((r) => r.id);
}

/** The row's open recount and confirming count as its facts name them. A
 *  count the facts do not name keeps the row's own embed. */
function withFactEmbeds(row: OccurrenceRow, facts: RecountFacts | null): OccurrenceRow {
  const mine = facts?.get(row.id);
  if (!mine) return row;
  const active = row.recount_cycle_count_id ? mine.get(row.recount_cycle_count_id) : undefined;
  const confirmed = row.confirmed_cycle_count_id ? mine.get(row.confirmed_cycle_count_id) : undefined;
  return {
    ...row,
    ...(active
      ? {
          recount: {
            id: active.cycle_count_id,
            count_number: active.count_number,
            status: active.status,
            completed_at: active.completed_at,
          },
        }
      : {}),
    ...(confirmed ? { confirmed_count: { count_number: confirmed.count_number } } : {}),
  };
}

/** The count confirmation as the occurrence carries it (0386), or null. */
function mapConfirmation(row: OccurrenceRow): OccurrenceConfirmation | null {
  if (!row.confirmed_at) return null;
  return {
    at: row.confirmed_at,
    by: row.confirmed_by ? personFor(row.confirmed_by, row.confirmer) : { id: null, label: 'Former member' },
    cycleCountId: row.confirmed_cycle_count_id ?? null,
    countNumber: toNumber(row.confirmed_count?.count_number ?? null),
    quantity: toQuantity(row.confirmed_quantity ?? null),
    as: isCountConfirmedAs(row.confirmed_as) ? row.confirmed_as : null,
  };
}

/** The escalation columns as the occurrence carries them, or null when it was
 *  never escalated. */
function mapEscalation(row: OccurrenceRow): OccurrenceEscalation | null {
  const requestNumber = toNumber(row.escalation_number ?? null);
  if (requestNumber === null || !row.escalated_at) return null;
  return {
    requestId: row.maintenance_request_id ?? null,
    requestNumber,
    reference: formatMaintenanceRequestNumber(requestNumber, row.escalation_request_created_at ?? null),
    escalatedAt: row.escalated_at,
    escalatedBy: personFor(row.escalated_by ?? null, row.escalator),
    requestCancelled:
      typeof row.escalation_request_cancelled === 'boolean' ? row.escalation_request_cancelled : null,
    visibleToReader: null,
    request: null,
  };
}

/**
 * Why Escalate is not offered on this row, or null. `escBlock` is the
 * reader's floors (escalateBlock). A linked request blocks unless it is
 * known to be cancelled (the claim frees a cancelled one): the computed
 * field tells every reader, and a reader who can open the request also
 * sees it on the request. Not known (null) blocks: a second request is
 * never offered on a guess.
 */
function escalateReason(
  o: Pick<ExceptionOccurrence, 'resolvedAt' | 'escalation'>,
  escBlock: EscalateUnavailableReason | null,
): EscalateUnavailableReason | null {
  if (escBlock !== null) return escBlock;
  if (o.resolvedAt !== null) return 'resolved';
  const e = o.escalation;
  if (e && e.requestId !== null && !(e.requestCancelled === true || e.request?.cancelled === true)) {
    return 'already_escalated';
  }
  return null;
}

function mapOccurrence(
  row: OccurrenceRow,
  syncState: ExceptionSyncState | null,
  canActOn: ActGate,
  recountBlock: RecountUnavailableReason | null,
  escBlock: EscalateUnavailableReason | null,
): ExceptionOccurrence | null {
  // A rule a newer build stored is not one this build can describe; the
  // caller reports it instead of rendering a broken row.
  if (!isExceptionRule(row.rule)) return null;
  const number = toNumber(row.occurrence_number) ?? 0;
  const rc = row.recount ?? null;
  return {
    id: row.id,
    number,
    reference: formatOccurrenceNumber(number),
    rule: row.rule,
    itemId: row.item_id,
    item: row.item ? { name: row.item.name, sku: row.item.sku ?? null } : null,
    locationId: row.location_id,
    location: row.location
      ? { name: row.location.name, kind: row.location.kind ?? null, archived: row.location.deleted_at !== null }
      : null,
    warehouseId: row.warehouse_id,
    facts:
      row.facts !== null && typeof row.facts === 'object' && !Array.isArray(row.facts)
        ? (row.facts as Record<string, unknown>)
        : {},
    conditionSince: row.condition_since,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    presentWhenTrackingBegan: presentWhenTrackingBegan(
      row.first_seen_at,
      syncState?.trackingStartedAt ?? null,
    ),
    acknowledgedAt: row.acknowledged_at,
    acknowledgedBy:
      row.acknowledged_at === null ? null : personFor(row.acknowledged_by, row.acknowledger),
    recount:
      row.recount_cycle_count_id && rc
        ? {
            cycleCountId: rc.id,
            countNumber: toNumber(rc.count_number),
            status: rc.status,
            completedAt: rc.completed_at,
            outcome: outcomeFromStatus(rc.status),
          }
        : null,
    resolvedAt: row.resolved_at,
    resolvedReason: resolvedReasonOf(row.resolved_reason),
    confirmation: mapConfirmation(row),
    previousOccurrenceId: row.previous_occurrence_id,
    recurrenceIndex: row.recurrence_index ?? 0,
    canAct: row.resolved_at === null && canActOn(row),
    canRecount: recountBlock === null && row.resolved_at === null && isRecountableRule(row.rule),
    recountUnavailableReason:
      recountBlock !== null && row.resolved_at === null && isRecountableRule(row.rule) ? recountBlock : null,
    ...escalationFields(row.resolved_at, mapEscalation(row), escBlock),
  };
}

/** escalation, canEscalate and escalateUnavailableReason, consistently. */
function escalationFields(
  resolvedAt: string | null,
  escalation: OccurrenceEscalation | null,
  escBlock: EscalateUnavailableReason | null,
): Pick<ExceptionOccurrence, 'escalation' | 'canEscalate' | 'escalateUnavailableReason'> {
  const reason = escalateReason({ resolvedAt, escalation }, escBlock);
  return { escalation, canEscalate: reason === null, escalateUnavailableReason: reason };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The key recountOutcomes answers under. */
function pairKey(cycleCountId: string, itemId: string): string {
  return `${cycleCountId}:${itemId}`;
}

/** A numeric(14,4) quantity from PostgREST (a number, or a string for very
 *  large values), or null. */
function toQuantity(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// ── Service ────────────────────────────────────────────────────────────────

export class ExceptionOccurrencesService {
  /** D6, per instance: EXCEPTION_COUNT_CONFIRM_ENABLED unless a test says
   *  otherwise (every route and action constructs with the default). */
  private readonly countConfirmEnabled: boolean;

  constructor(
    private readonly ctx: ServiceContext,
    opts: { countConfirmEnabled?: boolean } = {},
  ) {
    this.countConfirmEnabled = opts.countConfirmEnabled ?? EXCEPTION_COUNT_CONFIRM_ENABLED;
  }

  static async forCurrentUser(): Promise<ExceptionOccurrencesService> {
    return new ExceptionOccurrencesService(await withContext());
  }

  /**
   * The Open list (every open occurrence) or the Resolved list (the last 30
   * days), with the org's sync state. Never syncs. A failed read THROWS: the
   * caller renders "unavailable", never an empty list (pattern #1: an empty
   * list here would read as "nothing wrong").
   */
  async list(
    opts: {
      status?: OccurrenceListStatus;
      /** Only this item's occurrences (the item page's open issues, and the
       *  exceptions "Count this item" links to its recount). */
      itemId?: string | null;
      /** Resolved list only: just the rows a count confirmation closed
       *  (the Resolved tab's "Closed without a second count"). */
      confirmedOnly?: boolean;
    } = {},
  ): Promise<OccurrenceListResult> {
    assertPermission(this.ctx, 'items:read');
    const status: OccurrenceListStatus = opts.status === 'resolved' ? 'resolved' : 'open';
    const orgId = this.ctx.organizationId;
    const itemId = opts.itemId ?? null;
    if (itemId !== null && !UUID.test(itemId)) {
      throw new ServiceError('validation_error', 'That item id is not valid.', { reason: 'invalid_item_id' });
    }
    const confirmedOnly = status === 'resolved' && opts.confirmedOnly === true;
    const cap = status === 'open' ? OPEN_LIST_CAP : RESOLVED_LIST_CAP;
    const since = new Date(Date.now() - RESOLVED_WINDOW_DAYS * 86_400_000).toISOString();

    const [rows, syncState, gate, timeZone] = await Promise.all([
      fetchAllRows<Record<string, unknown>>(
        (from, to) => {
          const base = this.ctx.supabase
            .from('exception_occurrences')
            .select(OCCURRENCE_SELECT)
            .eq('organization_id', orgId);
          const byItem = itemId === null ? base : base.eq('item_id', itemId);
          const q = confirmedOnly ? byItem.not('confirmed_at', 'is', null) : byItem;
          return status === 'open'
            ? q.is('resolved_at', null).order('occurrence_number', { ascending: true }).range(from, to)
            : q
                .gte('resolved_at', since)
                .order('resolved_at', { ascending: false })
                .order('occurrence_number', { ascending: false })
                .range(from, to);
        },
        { cap },
      ) as Promise<unknown> as Promise<OccurrenceRow[]>,
      this.readSyncState(),
      this.actGate(),
      this.readOrgTimeZone(),
    ]);

    const facts = await this.readRecountFacts(namingCounts(rows));
    const recountBlock = countStartBlock(this.ctx);
    const escBlock = escalateBlock(this.ctx);
    const occurrences: ExceptionOccurrence[] = [];
    let unknown = 0;
    for (const row of rows) {
      const mapped = mapOccurrence(withFactEmbeds(row, facts), syncState, gate, recountBlock, escBlock);
      if (mapped) occurrences.push(mapped);
      else unknown += 1;
    }
    if (unknown > 0) this.reportUnknownRules(unknown);
    await this.withRecountOutcomes(occurrences, facts);

    return {
      status,
      occurrences,
      truncated: rows.length >= cap,
      syncState,
      canCheckNow: isManagerOrAbove(this.ctx.role),
      canRecount: recountBlock === null,
      recountUnavailableReason: recountBlock,
      unrecognized: unknown,
      timeZone,
    };
  }

  /**
   * One occurrence with its timeline and every occurrence of the same
   * identity (the recurrence chain). Not visible, or not found: not_found,
   * the same answer either way, so existence is not leaked.
   */
  async get(id: string): Promise<OccurrenceDetail> {
    assertPermission(this.ctx, 'items:read');
    if (!UUID.test(id)) throw new ServiceError('not_found', 'Exception not found.');
    const orgId = this.ctx.organizationId;

    const [rawRow, storedEvents, syncState, gate, timeZone, liveEvidence, facts] = await Promise.all([
      this.readOccurrenceRow(id),
      fetchAllRows<Record<string, unknown>>(
        (from, to) =>
          this.ctx.supabase
            .from('exception_occurrence_events')
            .select(EVENT_SELECT)
            .eq('organization_id', orgId)
            .eq('occurrence_id', id)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { cap: TIMELINE_CAP },
      ) as Promise<unknown> as Promise<EventRow[]>,
      this.readSyncState(),
      this.actGate(),
      this.readOrgTimeZone(),
      // The live photos are read alongside, and a failed read is contained:
      // the detail still renders, with photos "unavailable" (never "none").
      readLiveEvidenceRows(this.ctx, id).then(
        (rows): EvidenceRow[] | null => rows,
        (err: unknown): null => {
          reportDegradedRead('exceptions.evidence_read', err, {});
          return null;
        },
      ),
      // Its recounts as the Exception Center shows them (0513), read beside
      // the row; a failed read fails the detail, never "no recount".
      this.readRecountFacts([id]),
    ]);
    if (!rawRow) throw new ServiceError('not_found', 'Exception not found.');
    const row = withFactEmbeds(rawRow, facts);
    const countFacts = facts?.get(id) ?? null;
    // A kind a newer build stored has no words here: it is left out, as the
    // phone does, rather than passed on for a surface to render as nothing.
    const events = storedEvents.filter(
      (e): e is EventRow & { kind: OccurrenceEventKind } => isOccurrenceEventKind(e.kind),
    );
    const escBlock = escalateBlock(this.ctx);
    const occurrence = mapOccurrence(row, syncState, gate, countStartBlock(this.ctx), escBlock);
    if (!occurrence) {
      this.reportUnknownRules(1);
      throw new ServiceError('not_found', 'Exception not found.');
    }
    // Confirm this count (D6 on, an open count_variance row): its reads start
    // now and run beside everything below, so the page waits for no extra
    // round trip. They never throw (a failed read is state `unavailable`).
    const confirmReads = this.offersCountConfirm(occurrence) ? this.readCountConfirmInputs(row, gate) : null;
    const activeFact =
      facts === null ? undefined : occurrence.recount ? (countFacts?.get(occurrence.recount.cycleCountId) ?? null) : null;
    // What each recount came to for this item: the active one, and every
    // closed one the timeline names ("Recount CC-000031 closed: Matched the
    // stock on record"). One set of reads for both.
    const closedCounts = events
      .filter((e) => e.kind === 'recount_closed' && e.cycle_count_id !== null)
      .map((e) => e.cycle_count_id as string);
    const outcomes =
      facts === null
        ? await this.recountOutcomes(
            [
              ...(occurrence.recount ? [occurrence.recount.cycleCountId] : []),
              ...closedCounts,
            ].map((cycleCountId) => ({ cycleCountId, itemId: occurrence.itemId })),
          )
        : new Map(
            [...(countFacts?.values() ?? [])]
              .filter((f) => f.is_active_recount || f.is_closed_recount)
              .map((f) => [pairKey(f.cycle_count_id, occurrence.itemId), outcomeFromFact(f)] as const),
          );
    if (occurrence.recount) {
      occurrence.recount.outcome =
        outcomes.get(pairKey(occurrence.recount.cycleCountId, occurrence.itemId)) ?? occurrence.recount.outcome;
    }

    // The chain is every occurrence of the same identity: at most one is
    // open, and each later one links to the latest earlier one, so reading by
    // identity returns the whole chain in one query.
    let hq = this.ctx.supabase
      .from('exception_occurrences')
      .select('id, occurrence_number, first_seen_at, resolved_at, resolved_reason, recurrence_index, confirmed_as, confirmed_cycle_count_id')
      .eq('organization_id', orgId)
      .eq('rule', row.rule)
      .eq('item_id', row.item_id);
    hq = row.location_id === null ? hq.is('location_id', null) : hq.eq('location_id', row.location_id);
    const { data: historyRows, error: historyError } = await hq
      .order('occurrence_number', { ascending: false })
      .limit(HISTORY_LIMIT + 1);
    if (historyError) {
      throw new ServiceError('internal_error', postgrestErrorText(historyError));
    }
    const chain = (historyRows ?? []) as Array<{
      id: string;
      occurrence_number: number | string;
      first_seen_at: string;
      resolved_at: string | null;
      resolved_reason: string | null;
      recurrence_index: number;
      confirmed_as?: string | null;
      confirmed_cycle_count_id?: string | null;
    }>;

    // The photo links are signed while the timeline's photo times are read:
    // exactly the photos its events name, removed ones included. A failed
    // times read leaves each event's times out (never a guessed time).
    const namedEvidence = events.flatMap((e) => (e.evidence_id ? [e.evidence_id] : []));
    // The maintenance requests the escalation and the escalated events name,
    // as far as this reader can open them (F1-5).
    const namedRequests = [
      ...new Set([
        ...(occurrence.escalation?.requestId ? [occurrence.escalation.requestId] : []),
        ...events.flatMap((e) => (e.kind === 'escalated' && e.maintenance_request_id ? [e.maintenance_request_id] : [])),
      ]),
    ];
    const [evidence, evidenceInfo, requests, countConfirm] = await Promise.all([
      this.evidenceBlock(occurrence, liveEvidence),
      readEvidenceEventInfo(this.ctx, id, namedEvidence).then(
        (info): Map<string, EvidenceEventInfo> | null => info,
        (err: unknown): null => {
          reportDegradedRead('exceptions.evidence_info_read', err, {
            photos: namedEvidence.length,
          });
          return null;
        },
      ),
      this.readVisibleRequests(namedRequests),
      confirmReads
        ? this.countConfirmBlock(
            occurrence,
            syncState,
            confirmReads,
            {
              rows: chain,
              truncated: chain.length > HISTORY_LIMIT,
            },
            activeFact,
          )
        : Promise.resolve(null),
    ]);
    if (occurrence.escalation) {
      const escalation = withRequestView(occurrence.escalation, requests);
      Object.assign(occurrence, escalationFields(occurrence.resolvedAt, escalation, escBlock));
    }

    return {
      occurrence,
      timeline: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        at: e.created_at,
        actor: e.actor_user_id === null ? systemOrFormer(e) : personFor(e.actor_user_id, e.actor),
        note: e.note,
        cycleCount: e.cycle_count_id
          ? {
              id: e.cycle_count_id,
              countNumber: toNumber(
                e.cycle_count?.count_number ?? countFacts?.get(e.cycle_count_id)?.count_number,
              ),
              ...(e.kind === 'recount_closed'
                ? {
                    outcome: outcomes.get(pairKey(e.cycle_count_id, occurrence.itemId)) ?? {
                      kind: 'unavailable' as const,
                    },
                  }
                : {}),
            }
          : null,
        maintenanceRequestId: e.maintenance_request_id,
        maintenanceRequestReference:
          e.kind === 'escalated' ? requestReferenceFor(e.maintenance_request_id, occurrence.escalation, requests) : null,
        evidenceId: e.evidence_id,
        evidence: e.evidence_id && evidenceInfo ? (evidenceInfo.get(e.evidence_id) ?? null) : null,
      })),
      history: chain.slice(0, HISTORY_LIMIT).map((h) => {
        const number = toNumber(h.occurrence_number) ?? 0;
        return {
          id: h.id,
          number,
          reference: formatOccurrenceNumber(number),
          firstSeenAt: h.first_seen_at,
          resolvedAt: h.resolved_at,
          resolvedReason: resolvedReasonOf(h.resolved_reason),
          confirmedAs: isCountConfirmedAs(h.confirmed_as) ? h.confirmed_as : null,
          recurrenceIndex: h.recurrence_index ?? 0,
          isCurrent: h.id === id,
        };
      }),
      historyTruncated: chain.length > HISTORY_LIMIT,
      syncState,
      timeZone,
      evidence,
      countConfirm,
    };
  }

  /**
   * The photo block for a detail read. Rows that failed to read, or photos
   * that failed to sign, are reported and answered `unavailable`: a surface
   * says photos could not be loaded, never that there are none.
   */
  private async evidenceBlock(
    occurrence: ExceptionOccurrence,
    rows: EvidenceRow[] | null,
  ): Promise<ExceptionEvidenceBlock> {
    if (rows === null) return { status: 'unavailable' };
    try {
      return await buildEvidenceBlock(this.ctx, occurrence, rows);
    } catch (err) {
      reportDegradedRead('exceptions.evidence_sign', err, { photos: rows.length });
      return { status: 'unavailable' };
    }
  }

  /**
   * THE app-side act gate, for every write on an occurrence: acknowledge, add
   * a note, add or remove a photo (pattern #4: it mirrors the database's one
   * gate, _exc_occurrence_can_act, which every one of those RPCs re-checks).
   * items:read and stock:adjust; the row visible to the caller (not_found
   * otherwise, so existence is not leaked); write access to its warehouse,
   * or the manager role when it has none. Returns the row; resolved rows are
   * returned too, and each write decides what a resolved row means for it.
   */
  async requireActable(id: string, opts: { liveWarehouse?: boolean } = {}): Promise<ActableOccurrence> {
    assertPermission(this.ctx, 'items:read');
    assertPermission(this.ctx, 'stock:adjust');
    if (!UUID.test(id)) throw new ServiceError('not_found', 'Exception not found.');
    const row = await this.readOccurrenceRow(id);
    if (!row) throw new ServiceError('not_found', 'Exception not found.');
    // A confirm is judged against the item's LIVE warehouse, as
    // exception_confirm_count and the countConfirm block judge it: the row's
    // stamp can lag an item move by up to 15 minutes, and a page must never
    // offer a Confirm this gate then refuses (pattern #26). The item is
    // readable whenever the row is (the visibility rule includes it).
    await this.assertCanAct(
      opts.liveWarehouse ? { ...row, warehouse_id: row.item ? (row.item.warehouse_id ?? null) : row.warehouse_id } : row,
    );
    return { id: row.id, itemId: row.item_id, warehouseId: row.warehouse_id, resolvedAt: row.resolved_at };
  }

  /**
   * Acknowledge an occurrence or add a note. The app gate mirrors the RPC's
   * (pattern #4): stock:adjust, and write access to the occurrence's
   * warehouse, or the manager role when it has none. The RPC re-checks all of
   * it (and the item's charter), refuses a resolved row, and never resolves.
   */
  async act(id: string, input: OccurrenceActInput): Promise<ExceptionOccurrence> {
    assertPermission(this.ctx, 'items:read');
    assertPermission(this.ctx, 'stock:adjust');
    if (!UUID.test(id)) throw new ServiceError('not_found', 'Exception not found.');
    if (input.action !== 'acknowledge' && input.action !== 'note') {
      throw new ServiceError('validation_error', 'Choose acknowledge or note.', { reason: 'invalid_action' });
    }
    const note = (input.note ?? '').trim() || null;
    if (input.action === 'note' && note === null) {
      throw new ServiceError('validation_error', 'Add a note.', { reason: 'note_required' });
    }
    if (note !== null && Array.from(note).length > 1000) {
      throw new ServiceError('validation_error', 'Notes can be at most 1,000 characters.', {
        reason: 'note_too_long',
      });
    }
    const clientEventId = (input.clientEventId ?? '').trim() || null;
    if (clientEventId !== null && Array.from(clientEventId).length > 200) {
      throw new ServiceError('validation_error', 'The request id is too long.', {
        reason: 'client_event_id_too_long',
      });
    }

    await this.requireActable(id);

    const { error } = await this.ctx.supabase.rpc('exception_occurrence_act', {
      p_id: id,
      p_action: input.action,
      p_note: note,
      p_client_event_id: clientEventId,
    });
    if (error) throw mapActError(error);

    // Re-read with the embeds so the caller gets the same shape the list and
    // detail return (the RPC returns the bare row).
    const [fresh, syncState, gate, facts] = await Promise.all([
      this.readOccurrenceRow(id),
      this.readSyncState(),
      this.actGate(),
      this.readRecountFacts([id]),
    ]);
    const mapped = fresh
      ? mapOccurrence(withFactEmbeds(fresh, facts), syncState, gate, countStartBlock(this.ctx), escalateBlock(this.ctx))
      : null;
    if (!mapped) throw new ServiceError('not_found', 'Exception not found.');
    await this.withRecountOutcomes([mapped], facts);
    return mapped;
  }

  /**
   * Confirm this count (0386): the counter, or a manager, confirms the counted
   * number of an open count_variance row, and it resolves at once as
   * `confirmed`, without a second count. The owner accepted that a mistyped
   * count can then close; Confirm is offered only while the stock on record
   * still equals the counted number, nothing else is about to settle the row,
   * and the count shown is still the item's latest (exception_confirm_count
   * re-checks all of it, under the org's sync lock, and writes no stock).
   *
   * The app gate mirrors the database's (pattern #4): items:read and
   * stock:adjust, then the act gate against the item's live warehouse
   * (requireActable). The RPC decides everything else and answers by SQLSTATE
   * and hint (mapConfirmError). One audit row per confirm that is not a
   * replay; the record itself is the row's confirmed_* columns and its
   * count_confirmed event, both written inside the RPC.
   */
  async confirmCount(id: string, input: ConfirmCountInput): Promise<ConfirmCountResult> {
    assertPermission(this.ctx, 'items:read');
    assertPermission(this.ctx, 'stock:adjust');
    if (!this.countConfirmEnabled) {
      throw new ServiceError('conflict', CONFIRM_ERROR_MESSAGES.unavailable, { reason: 'unavailable' });
    }
    if (!UUID.test(id)) throw new ServiceError('not_found', 'Exception not found.');
    const cycleCountId = typeof input.cycleCountId === 'string' ? input.cycleCountId : '';
    if (!UUID.test(cycleCountId)) {
      throw new ServiceError('validation_error', 'That count id is not valid.', { reason: 'invalid_argument' });
    }
    const countedQuantity = input.countedQuantity;
    if (typeof countedQuantity !== 'number' || !Number.isFinite(countedQuantity)) {
      throw new ServiceError('validation_error', 'The counted number is not valid.', { reason: 'invalid_argument' });
    }
    const note = (input.note ?? '').trim() || null;
    if (note !== null && Array.from(note).length > 1000) {
      throw new ServiceError('validation_error', 'Notes can be at most 1,000 characters.', {
        reason: 'note_too_long',
      });
    }

    await this.requireActable(id, { liveWarehouse: true });

    const { data, error } = await this.ctx.supabase.rpc('exception_confirm_count', {
      p_id: id,
      p_cycle_count_id: cycleCountId,
      p_counted_quantity: countedQuantity,
      p_note: note,
    });
    if (error) throw mapConfirmError(error);
    const answer = (data ?? {}) as { occurrenceId?: unknown; replay?: unknown; confirmedAs?: unknown };
    const replay = answer.replay === true;
    if (!replay) {
      await audit(
        {
          event: 'exception.count_confirmed',
          entityType: 'exception_occurrence',
          entityId: id,
          after: {
            cycleCountId,
            countedQuantity,
            confirmedAs: isCountConfirmedAs(answer.confirmedAs) ? answer.confirmedAs : null,
            note,
          },
        },
        this.ctx,
      );
    }

    // Re-read with the embeds so the caller gets the same shape the list and
    // detail return (the RPC answers ids only).
    const [fresh, syncState, gate, facts] = await Promise.all([
      this.readOccurrenceRow(id),
      this.readSyncState(),
      this.actGate(),
      this.readRecountFacts([id]),
    ]);
    const mapped = fresh
      ? mapOccurrence(withFactEmbeds(fresh, facts), syncState, gate, countStartBlock(this.ctx), escalateBlock(this.ctx))
      : null;
    if (!mapped) throw new ServiceError('not_found', 'Exception not found.');
    await this.withRecountOutcomes([mapped], facts);
    return { occurrence: mapped, replay };
  }

  /**
   * The exceptions linked to one count as its recount (F1-2), for the count's
   * detail on the web and the phone: every occurrence a recount_linked event
   * names for this count (the pointer is cleared once the count closes, the
   * events stay), each with its item's line in the count, what the count came
   * to for it, and where the line's difference lands when posted.
   *
   * Everything is read through the caller's own client, so occurrence RLS
   * decides which links they see. The counted location is read for these
   * lines only (the count's line page is unchanged). A failed read THROWS:
   * the caller shows "unavailable", never "no linked exceptions".
   *
   * THE COUNT ITSELF is read by the one count read rule
   * (lib/auth/count-read-scope.ts), as the count list, the count page and the
   * phone's sync read it: a count the caller does not read answers "Cycle
   * count not found.", the words of a count that does not exist, before any
   * linked exception or line of it is read.
   */
  async listForCount(cycleCountId: string): Promise<CountLinkedExceptions> {
    assertPermission(this.ctx, 'items:read');
    if (!UUID.test(cycleCountId)) throw new ServiceError('not_found', 'Cycle count not found.');
    const orgId = this.ctx.organizationId;

    const [header, scope, links, syncState, gate, timeZone] = await Promise.all([
      this.ctx.supabase
        .from('cycle_counts')
        .select('id, count_number, status, warehouse_id, assigned_to')
        .eq('organization_id', orgId)
        .eq('id', cycleCountId)
        .maybeSingle(),
      readCountScope(this.ctx),
      fetchAllRows<{ occurrence_id: string }>(
        (from, to) =>
          this.ctx.supabase
            .from('exception_occurrence_events')
            .select('id, occurrence_id')
            .eq('organization_id', orgId)
            .eq('cycle_count_id', cycleCountId)
            .eq('kind', 'recount_linked')
            .order('id', { ascending: true })
            .range(from, to),
        { cap: COUNT_LINKS_CAP },
      ),
      this.readSyncState(),
      this.actGate(),
      this.readOrgTimeZone(),
    ]);
    if (header.error) throw new ServiceError('internal_error', postgrestErrorText(header.error));
    const count = header.data as {
      id: string;
      count_number: number | string | null;
      status: string;
      warehouse_id: string | null;
      assigned_to: string | null;
    } | null;
    if (!count || !mayReadCount(scope, count)) {
      throw new ServiceError('not_found', 'Cycle count not found.');
    }

    const occurrenceIds = [...new Set(links.map((l) => l.occurrence_id))];
    const ctx = this.ctx;
    const rows = (await fetchAllRowsByIds<Record<string, unknown>>(
      occurrenceIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('exception_occurrences')
          .select(OCCURRENCE_SELECT)
          .eq('organization_id', orgId)
          .in('id', batch)
          .order('id', { ascending: true })
          .range(from, to),
    )) as unknown as OccurrenceRow[];

    const facts = await this.readRecountFacts(namingCounts(rows));
    const recountBlock = countStartBlock(this.ctx);
    const escBlock = escalateBlock(this.ctx);
    const occurrences: ExceptionOccurrence[] = [];
    let unknown = 0;
    for (const row of rows) {
      const mapped = mapOccurrence(withFactEmbeds(row, facts), syncState, gate, recountBlock, escBlock);
      if (mapped) occurrences.push(mapped);
      else unknown += 1;
    }
    if (unknown > 0) this.reportUnknownRules(unknown);
    occurrences.sort((a, b) => a.number - b.number);

    type LineRow = {
      id: string;
      item_id: string;
      counted_quantity: number | string | null;
      expected_quantity: number | string | null;
      counted_location_id: string | null;
      counted_location: { name: string; kind: string | null; deleted_at: string | null } | null;
      /** cycle_count_line_rechecks (0372), a computed field: false when the
       *  line was counted before a later count of the item was posted. */
      rechecks: boolean | null;
    };
    const itemIds = [...new Set(occurrences.map((o) => o.itemId))];
    const [lineRows, progress] = await Promise.all([
      fetchAllRowsByIds<Record<string, unknown>>(
        itemIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('cycle_count_lines')
            .select(
              'id, item_id, counted_quantity, expected_quantity, counted_location_id, counted_location:locations!cycle_count_lines_counted_location_id_fkey(name, kind, deleted_at), rechecks:cycle_count_line_rechecks',
            )
            .eq('cycle_count_id', cycleCountId)
            .in('item_id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      ) as unknown as Promise<LineRow[]>,
      count.status === 'in_progress' ? this.readProgressSoft(cycleCountId) : Promise.resolve(null),
    ]);
    const lineByItem = new Map(lineRows.map((l) => [l.item_id, l]));
    // The other occurrences' active recounts (a link that has since moved on
    // to another count), worked out like the list does.
    await this.withRecountOutcomes(
      occurrences.filter((o) => o.recount?.cycleCountId !== cycleCountId),
      facts,
    );

    const exceptions: CountLinkedException[] = occurrences.map((o) => {
      const l = lineByItem.get(o.itemId) ?? null;
      const countedLocation = l?.counted_location
        ? {
            name: l.counted_location.name,
            kind: l.counted_location.kind ?? null,
            archived: l.counted_location.deleted_at !== null,
          }
        : null;
      const line = l
        ? {
            id: l.id,
            countedQuantity: toQuantity(l.counted_quantity),
            expectedQuantity: toQuantity(l.expected_quantity),
            countedLocationId: l.counted_location_id ?? null,
            countedLocation,
          }
        : null;
      const rechecks = typeof l?.rechecks === 'boolean' ? l.rechecks : null;
      const outcome = recountOutcome(
        { status: count.status, countedLines: progress?.counted ?? null, totalLines: progress?.total ?? null },
        line ? { countedQuantity: line.countedQuantity, expectedQuantity: line.expectedQuantity, rechecks } : null,
      );
      const active = o.recount?.cycleCountId === cycleCountId;
      if (active && o.recount) o.recount.outcome = outcome;
      // Where the difference lands is a statement about posting, so it is made
      // only while the count is open (a closed count reads its outcome). A
      // line that cannot re-check the item has no destination: posting it
      // applies nothing for the exception (or is refused as superseded).
      const destInput =
        line && count.status === 'in_progress'
          ? { countedQuantity: line.countedQuantity, expectedQuantity: line.expectedQuantity, countedLocation, rechecks }
          : null;
      return {
        occurrence: o,
        active,
        line,
        outcome,
        destination: destInput && rechecks !== false ? varianceDestination(destInput) : null,
        reviewLine: destInput ? varianceReviewLine(destInput) : null,
      };
    });

    const countNumber = toNumber(count.count_number);
    return {
      cycleCountId,
      countNumber,
      reference: formatCycleCountNumber(countNumber),
      status: count.status,
      exceptions,
      unrecognized: unknown,
      syncState,
      timeZone,
    };
  }

  /**
   * "Check now" (managers): schedule a sync to run AFTER the response and
   * return at once. At most one per org per minute, by two checks:
   *
   *   1. the stored "Checked at" (read through the caller's own client;
   *      members can read their org's sync state): under a minute old, no;
   *   2. a per-org CLAIM, taken before scheduling. "Checked at" moves only
   *      when a sync COMMITS, so on its own it let every click made while the
   *      first check was still running schedule another full org-wide
   *      evaluation (a double-click, a second manager, or the action called
   *      in a loop). The claim is shared by the web action and the phone's
   *      route, because both come through here. It fails CLOSED: if the
   *      limiter cannot answer, no check is started (the cron still runs).
   *
   * The scheduled sync runs UNFORCED, so if another sync landed in between
   * (the cron, a posted count), it does nothing.
   */
  async requestCheck(): Promise<ExceptionCheckRequest> {
    assertPermission(this.ctx, 'items:read');
    if (!isManagerOrAbove(this.ctx.role)) {
      throw new ServiceError('forbidden', 'Only a manager can run a check now.');
    }
    const state = await this.readSyncState();
    const last = state?.lastSyncedAt ?? null;
    const elapsed = last ? Date.now() - Date.parse(last) : Number.POSITIVE_INFINITY;
    if (elapsed < EXCEPTION_SYNC_THROTTLE_MS) {
      return {
        scheduled: false,
        reason: 'recently_checked',
        lastSyncedAt: last,
        retryAfterSeconds: Math.max(1, Math.ceil((EXCEPTION_SYNC_THROTTLE_MS - elapsed) / 1000)),
      };
    }
    const claim = await checkRateLimit(
      `exceptions-check-now:org:${this.ctx.organizationId}`,
      1,
      EXCEPTION_CHECK_NOW_WINDOW_MS,
      'closed',
    );
    if (!claim.allowed) {
      return {
        scheduled: false,
        reason: 'already_requested',
        lastSyncedAt: last,
        retryAfterSeconds: Math.max(1, Math.ceil((claim.resetAt - Date.now()) / 1000)),
      };
    }
    scheduleExceptionSync(this.ctx.organizationId, 'check_now', { force: false });
    return { scheduled: true, reason: null, lastSyncedAt: last, retryAfterSeconds: 0 };
  }

  /**
   * Apply one org-wide evaluation, as the system. NEVER THROWS: every failure
   * is reported as `exceptions.sync_failed` and returned as `failed`, because
   * every caller is a cron loop or after-response tail work that must not be
   * broken by it.
   *
   * Unforced, it does nothing when the org synced under a minute ago.
   */
  static async syncOrg(
    orgId: string,
    opts: { force?: boolean; reason: ExceptionSyncReason },
  ): Promise<ExceptionSyncOutcome> {
    try {
      const admin = createAdminClient();
      if (!opts.force) {
        const { data, error } = await admin
          .from('exception_sync_state')
          .select('last_synced_at')
          .eq('organization_id', orgId)
          .maybeSingle();
        if (error) throw new ServiceError('internal_error', postgrestErrorText(error));
        const last = (data as { last_synced_at: string } | null)?.last_synced_at ?? null;
        if (last && Date.now() - Date.parse(last) < EXCEPTION_SYNC_THROTTLE_MS) {
          return { status: 'throttled', lastSyncedAt: last };
        }
      }

      const sysCtx = await buildSystemContext(admin, orgId);
      if (!sysCtx) return await ExceptionOccurrencesService.noSystemActor(admin, orgId, opts);

      const ev = await ExceptionsService.evaluateForSync(sysCtx);
      const { data, error } = await admin.rpc('exceptions_sync', {
        p_org: orgId,
        p_evaluated_at: ev.evaluatedAt,
        p_complete_rules: ev.completeRules,
        p_failed_rules: ev.failedRules,
        p_truncated_rules: ev.truncatedRules,
        p_present: ev.present,
        p_hold: ev.hold,
      });
      if (error) {
        // lock_timeout: another sync of this org held the lock past 5 s. It
        // is applying an evaluation of its own; the next run catches up. (The
        // 5 s is below the API statement timeout of 8 s on purpose, so this
        // answer arrives before a 57014, which stays a reported failure.)
        if (error.code === '55P03') return { status: 'busy' };
        throw new ServiceError('internal_error', postgrestErrorText(error), {
          code: error.code ?? null,
          hint: error.hint ?? null,
        });
      }
      const res = (data ?? {}) as {
        skipped?: boolean;
        raised?: number;
        seen?: number;
        resolved?: number;
        recountsClosed?: number;
        dropped?: number;
        factsOmitted?: number;
        settled?: number;
      };
      if (res.skipped) return { status: 'stale' };
      const factsOmitted = res.factsOmitted ?? 0;
      if (factsOmitted > 0) {
        // The rows applied; only their stored words were dropped. The
        // evaluator clips every name, so this means a facts shape grew.
        void reportError(new Error('Exception facts too large to store'), {
          tag: 'exceptions.facts_omitted',
          level: 'warning',
          organizationId: orgId,
          extra: { count: factsOmitted, reason: opts.reason },
        });
      }
      return {
        status: 'applied',
        raised: res.raised ?? 0,
        seen: res.seen ?? 0,
        resolved: res.resolved ?? 0,
        recountsClosed: res.recountsClosed ?? 0,
        dropped: res.dropped ?? 0,
        factsOmitted,
        settled: res.settled ?? 0,
      };
    } catch (err) {
      void reportError(err, {
        tag: 'exceptions.sync_failed',
        organizationId: orgId,
        extra: { reason: opts.reason, force: opts.force === true, detail: rawErrorText(err) },
      });
      return { status: 'failed' };
    }
  }

  /**
   * buildSystemContext came back empty: its reads answered with no owner or
   * admin (a failed read now throws there, and syncOrg reports it as
   * exceptions.sync_failed). The helper used to ignore its read errors, which
   * made a FAILED members read look exactly like an org with no owner or
   * admin: the sync was dropped with no report, and a posted count's re-check
   * silently waited for the cron. The members read is still repeated with its
   * error bound, so a "nobody" is confirmed before it is reported:
   *   - it fails: thrown, and reported by syncOrg as exceptions.sync_failed;
   *   - it finds an actor after all (the first read failed transiently):
   *     thrown the same way;
   *   - there really is none: reported as a warning
   *     (exceptions.sync_no_actor) and returned as no_system_actor.
   */
  private static async noSystemActor(
    admin: ReturnType<typeof createAdminClient>,
    orgId: string,
    opts: { force?: boolean; reason: ExceptionSyncReason },
  ): Promise<ExceptionSyncOutcome> {
    const { data, error } = await admin
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', orgId)
      .in('role', ['owner', 'admin'])
      .not('accepted_at', 'is', null)
      .is('impersonation_expires_at', null)
      .limit(1);
    if (error) {
      throw new ServiceError('internal_error', postgrestErrorText(error), { step: 'system_actor' });
    }
    if ((data ?? []).length > 0) {
      throw new ServiceError('internal_error', 'The system context could not be built.', {
        step: 'system_context',
      });
    }
    void reportError(new Error('Exception sync skipped: the org has no accepted owner or admin'), {
      tag: 'exceptions.sync_no_actor',
      level: 'warning',
      organizationId: orgId,
      extra: { reason: opts.reason },
    });
    return { status: 'no_system_actor' };
  }

  // ── internals ────────────────────────────────────────────────────────────

  /** Whether a detail carries a countConfirm block: the switch is on and
   *  the row is an open count difference. */
  private offersCountConfirm(o: ExceptionOccurrence): boolean {
    return this.countConfirmEnabled && o.rule === 'count_variance' && o.resolvedAt === null;
  }

  /**
   * What countConfirm needs besides the row, all read through the reader's
   * own client: the item's summary (item_verification_summaries, the read
   * the Physical count card makes: the latest count as of now, its counter
   * and poster, whether the item can be counted, the stock on record now),
   * with the two people named; and the item's lines in counts that are in
   * progress, as far as the reader may read them (cycle_count_lines_select:
   * the lines of the reader's warehouses, every line for a manager). The
   * summary's count facts follow the same line rule. The act gate is judged
   * against the item's live warehouse. NEVER THROWS: a failed read is
   * reported and answers null, which the state reads as `unavailable`.
   */
  private async readCountConfirmInputs(row: OccurrenceRow, gate: ActGate): Promise<CountConfirmReads> {
    const itemId = row.item_id;
    const [summary, lines] = await Promise.all([
      (async (): Promise<ItemVerificationSummary | null> => {
        try {
          const found = (await new VerificationService(this.ctx).summaries([itemId])).get(itemId) ?? null;
          return found ? await nameCountPeople(this.ctx, found) : null;
        } catch (err) {
          reportDegradedRead('exceptions.count_confirm_summary', err, {});
          return null;
        }
      })(),
      this.readOpenCountLines(itemId).catch((err: unknown): null => {
        reportDegradedRead('exceptions.count_confirm_open_lines', err, {});
        return null;
      }),
    ]);
    const liveWarehouse = row.item ? (row.item.warehouse_id ?? null) : undefined;
    const canAct = liveWarehouse !== undefined && gate({ ...row, warehouse_id: liveWarehouse });
    return { summary, lines, canAct };
  }

  /** The item's lines in counts that are in progress (counted or not), with
   *  whether each can re-check it (0372's computed field). Throws on a
   *  failed read. */
  private async readOpenCountLines(itemId: string): Promise<OpenCountLineRow[]> {
    const orgId = this.ctx.organizationId;
    return (await fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        this.ctx.supabase
          .from('cycle_count_lines')
          .select(
            'id, cycle_count_id, counted_quantity, expected_quantity, rechecks:cycle_count_line_rechecks, count:cycle_counts!inner(count_number, status, organization_id)',
          )
          .eq('item_id', itemId)
          .eq('count.status', 'in_progress')
          .eq('count.organization_id', orgId)
          .order('id', { ascending: true })
          .range(from, to),
      { cap: OPEN_COUNT_LINES_CAP },
    )) as unknown as OpenCountLineRow[];
  }

  /**
   * The countConfirm block for an open count_variance row (core
   * countConfirmState, then countConfirmGate: the one predicate the web page,
   * the phone and exception_confirm_count share; pattern #26). Null when the
   * row's facts do not name a count and a counted number: nothing could be
   * sent back to confirm, so the surfaces keep the recount-only words.
   */
  private async countConfirmBlock(
    o: ExceptionOccurrence,
    syncState: ExceptionSyncState | null,
    readsPromise: Promise<CountConfirmReads>,
    history: {
      rows: ReadonlyArray<{ id: string; confirmed_cycle_count_id?: string | null }>;
      truncated: boolean;
    },
    /** The open recount's facts (0513): undefined when the database has no
     *  exception_recount_facts yet, null when they name none. */
    activeFact?: RecountFactRow | null,
  ): Promise<CountConfirmBlock | null> {
    const n = countVarianceNumbers(o.facts);
    if (n.cycleCountId === null || n.counted === null) return null;
    const reads = await readsPromise;

    // Another occurrence of the item already confirms this count. The
    // identity chain holds every such row (a confirmation is always
    // count_variance, on the same item); past its read limit, ask directly.
    let alreadyConfirmed: boolean | null = history.rows.some(
      (h) => h.id !== o.id && h.confirmed_cycle_count_id === n.cycleCountId,
    );
    if (!alreadyConfirmed && history.truncated) {
      alreadyConfirmed = await this.readAlreadyConfirmed(o.itemId, n.cycleCountId);
    }

    const displayed = occurrenceState(
      {
        resolvedAt: o.resolvedAt,
        resolvedReason: o.resolvedReason,
        confirmedAs: o.confirmation?.as ?? null,
        acknowledgedAt: o.acknowledgedAt,
        acknowledgedBy: o.acknowledgedBy?.id ?? null,
        recount: o.recount,
      },
      syncState?.lastEvaluatedAt ?? null,
    );
    const lines = reads.lines;
    const recountLine =
      o.recount && lines ? (lines.find((l) => l.cycle_count_id === o.recount!.cycleCountId) ?? null) : null;
    const linkedRecount = o.recount
      ? {
          cycleCountId: o.recount.cycleCountId,
          status: o.recount.status,
          // A recount in progress that no longer holds the item cannot settle
          // it (exception_confirm_count agrees); unknown when unread. Its own
          // facts answer when the database has them (0513).
          lineRechecks: activeFact
            ? activeFact.line_found
              ? typeof activeFact.rechecks === 'boolean'
                ? activeFact.rechecks
                : null
              : o.recount.status === 'in_progress'
                ? false
                : null
            : lines === null
              ? null
              : recountLine
                ? typeof recountLine.rechecks === 'boolean'
                  ? recountLine.rechecks
                  : null
                : o.recount.status === 'in_progress'
                  ? false
                  : null,
        }
      : null;
    const openLines: CountConfirmOpenLine[] | null =
      lines === null
        ? null
        : lines
            .filter((l) => toQuantity(l.counted_quantity) !== null)
            .map((l) => ({
              cycleCountId: l.cycle_count_id,
              countNumber: toNumber(l.count?.count_number ?? null),
              counted: toQuantity(l.counted_quantity),
              expected: toQuantity(l.expected_quantity),
              rechecks: typeof l.rechecks === 'boolean' ? l.rechecks : null,
            }));
    const summary = reads.summary;
    const last = summary?.lastCount ?? null;
    const state = countConfirmState({
      facts: o.facts,
      displayed,
      linkedRecount,
      openLines,
      latest:
        summary && last
          ? { cycleCountId: last.cycleCountId, counted: last.countedQuantity, countable: summary.item.countable }
          : null,
      onRecordNow: summary?.item.quantityOnHand ?? null,
      alreadyConfirmed,
    });
    // The people of the count being confirmed (not of a newer one).
    const sameCount = last !== null && last.cycleCountId === n.cycleCountId;
    const countedBy = sameCount ? (last.countedBy ?? null) : null;
    const postedBy = sameCount ? (last.postedBy ?? null) : null;
    const gate = countConfirmGate({
      state,
      canAct: reads.canAct,
      isManager: isManagerOrAbove(this.ctx.role),
      readerId: this.ctx.userId,
      countedBy: countedBy?.id ?? null,
    });
    const other = state === 'count_in_progress' ? blockingOpenCount({ openLines, linkedRecount }) : null;
    return {
      state: gate.state,
      canConfirm: gate.canConfirm,
      unavailableReason: gate.reason,
      cycleCountId: n.cycleCountId,
      countNumber: n.countNumber,
      counted: n.counted,
      onRecordBefore: n.expected,
      onRecordNow: summary?.item.quantityOnHand ?? null,
      countedBy,
      postedBy,
      readerIsCounter: countedBy?.id != null && countedBy.id === this.ctx.userId,
      otherCount: other && other.counted !== null ? { countNumber: other.countNumber, counted: other.counted } : null,
    };
  }

  /** Whether any occurrence of the item confirms this count; null when the
   *  read failed (reported). */
  private async readAlreadyConfirmed(itemId: string, cycleCountId: string): Promise<boolean | null> {
    try {
      const { data, error } = await this.ctx.supabase
        .from('exception_occurrences')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('item_id', itemId)
        .eq('confirmed_cycle_count_id', cycleCountId)
        .limit(1);
      if (error) throw new Error(postgrestErrorText(error));
      return (data ?? []).length > 0;
    } catch (err) {
      reportDegradedRead('exceptions.count_confirm_already_confirmed', err, {});
      return null;
    }
  }

  /**
   * The maintenance requests `ids` names that THIS reader can open, read
   * through their own client (maintenance_requests_select: the requester, or
   * read_all / manage). A request missing from the answer is one they cannot
   * open. The read feeds what the page claims about a request (a draft
   * opened, or not yet; cancelled), so its error is bound: a failed read is
   * reported and answers null, and nothing is claimed.
   */
  private async readVisibleRequests(ids: readonly string[]): Promise<Map<string, VisibleRequestRow> | null> {
    if (ids.length === 0) return new Map();
    const ctx = this.ctx;
    try {
      const rows = (await fetchAllRowsByIds<Record<string, unknown>>(
        ids,
        (batch) => (from, to) =>
          ctx.supabase
            .from('maintenance_requests')
            .select(ESCALATION_REQUEST_SELECT)
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      )) as unknown as VisibleRequestRow[];
      return new Map(rows.map((r) => [r.id, r]));
    } catch (err) {
      reportDegradedRead('exceptions.escalation_request_read', err, { requests: ids.length });
      return null;
    }
  }

  /**
   * The org's time zone, read through the caller's own client (members read
   * their org's row). Formatting only, so a failed read falls back to the
   * shared default (core resolveOrgTimezone, the same fallback the web page
   * uses) instead of failing the list.
   */
  private async readOrgTimeZone(): Promise<string> {
    try {
      const { data, error } = await this.ctx.supabase
        .from('organizations')
        .select('timezone')
        .eq('id', this.ctx.organizationId)
        .maybeSingle();
      if (error) return resolveOrgTimezone(null);
      return resolveOrgTimezone((data as { timezone?: string | null } | null)?.timezone ?? null);
    } catch {
      return resolveOrgTimezone(null);
    }
  }

  private async readOccurrenceRow(id: string): Promise<OccurrenceRow | null> {
    const { data, error } = await this.ctx.supabase
      .from('exception_occurrences')
      .select(OCCURRENCE_SELECT)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', postgrestErrorText(error));
    return (data as OccurrenceRow | null) ?? null;
  }

  private async readSyncState(): Promise<ExceptionSyncState | null> {
    const { data, error } = await this.ctx.supabase
      .from('exception_sync_state')
      .select(SYNC_STATE_SELECT)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', postgrestErrorText(error));
    return mapSyncState((data as SyncStateRow | null) ?? null);
  }

  /**
   * The per-row "can act" hint, mirroring exception_occurrence_act. Reads the
   * caller's warehouse access once. A failed access read answers "no" for
   * every row (fail closed) rather than failing the page: the RPC is the
   * authority either way.
   */
  private async actGate(): Promise<ActGate> {
    if (!can(this.ctx, 'stock:adjust')) return () => false;
    const manager = isManagerOrAbove(this.ctx.role);
    let access: { hasAllAccess: boolean; writableIds: string[] } | null = null;
    try {
      access = await getWarehouseAccess(this.ctx);
    } catch (err) {
      void reportError(err, {
        tag: 'exceptions.act_gate_unavailable',
        level: 'warning',
        organizationId: this.ctx.organizationId,
      });
      return () => false;
    }
    const viewer = this.ctx.role === 'viewer';
    return (row) => {
      if (row.warehouse_id === null) return manager;
      if (viewer) return false;
      return access!.hasAllAccess || access!.writableIds.includes(row.warehouse_id);
    };
  }

  private async assertCanAct(row: OccurrenceRow): Promise<void> {
    if (row.warehouse_id === null) {
      if (!isManagerOrAbove(this.ctx.role)) {
        throw new ServiceError('forbidden', 'Only a manager can act on an exception with no warehouse.');
      }
      return;
    }
    try {
      await assertWarehouseAccess(row.warehouse_id, 'write', this.ctx);
    } catch (e) {
      if (e instanceof ForbiddenError) {
        // A failed read of the caller's own access is not a scope: it claims
        // none and asks for another try. Still refused, nothing is written.
        if (e.accessUnreadable) {
          throw new ServiceError('conflict', WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE, {
            reason: 'failed',
            retryable: true,
          });
        }
        throw new ServiceError('forbidden', 'You do not have write access to this warehouse.');
      }
      throw e;
    }
  }

  /**
   * The recount facts of these exceptions (exception_recount_facts, 0513),
   * read through the caller's own client in batches of 500: per exception the
   * counts it names, with its item's line in its open and closed recounts and
   * an open recount's progress, for the exceptions the caller may see. One
   * read for everything the Exception Center shows about a recount.
   *
   * Null when the database does not have the function yet (the web can be
   * live before the migration): the caller then reads the counts directly,
   * as before. Any other failure THROWS: an unread answer is never shown as
   * "no recount".
   */
  private async readRecountFacts(ids: readonly string[]): Promise<RecountFacts | null> {
    const out: RecountFacts = new Map();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += RECOUNT_FACTS_BATCH) {
      const res = await this.ctx.supabase.rpc('exception_recount_facts', {
        p_org: this.ctx.organizationId,
        p_exception_ids: unique.slice(i, i + RECOUNT_FACTS_BATCH),
      });
      if (res.error) {
        if (recountFactsMissing(res.error)) return null;
        throw new ServiceError('internal_error', postgrestErrorText(res.error));
      }
      if (!Array.isArray(res.data)) {
        throw new ServiceError('internal_error', `${RECOUNT_FACTS_FN} returned no rows array`);
      }
      for (const f of res.data as RecountFactRow[]) {
        const counts = out.get(f.exception_id) ?? new Map<string, RecountFactRow>();
        counts.set(f.cycle_count_id, f);
        out.set(f.exception_id, counts);
      }
    }
    return out;
  }

  /**
   * Replace each occurrence's recount outcome (from its status alone) with
   * what the count came to for its item. Cosmetic: see recountOutcomes.
   */
  private async withRecountOutcomes(
    occurrences: ExceptionOccurrence[],
    facts: RecountFacts | null = null,
  ): Promise<void> {
    const withRecount = occurrences.filter((o) => o.recount !== null);
    if (withRecount.length === 0) return;
    if (facts !== null) {
      // exception_recount_facts (0513) answered: no direct read of counts.
      for (const o of withRecount) {
        const f = facts.get(o.id)?.get(o.recount!.cycleCountId);
        if (f) o.recount!.outcome = outcomeFromFact(f);
      }
      return;
    }
    const outcomes = await this.recountOutcomes(
      withRecount.map((o) => ({ cycleCountId: o.recount!.cycleCountId, itemId: o.itemId })),
    );
    for (const o of withRecount) {
      const found = outcomes.get(pairKey(o.recount!.cycleCountId, o.itemId));
      if (found) o.recount!.outcome = found;
    }
  }

  /**
   * What each (count, item) pair came to (core recountOutcome): the count's
   * status, its progress while in progress (lines counted of lines), and the
   * item's line (with whether it re-checks the item, 0372) while in progress
   * and once posted. All read through the caller's client (count headers and
   * lines are readable by every member).
   *
   * COSMETIC, and never a wrong answer: a failed read is reported and every
   * pair reads "Result not available" (unavailable), never "matched" and
   * never a failed list. Bounded: one header read, then per count at most
   * OUTCOME_CONCURRENCY at once, each batched by item.
   */
  private async recountOutcomes(
    pairs: ReadonlyArray<{ cycleCountId: string; itemId: string }>,
  ): Promise<Map<string, RecountOutcome>> {
    const out = new Map<string, RecountOutcome>();
    const byCount = new Map<string, Set<string>>();
    for (const p of pairs) {
      const items = byCount.get(p.cycleCountId) ?? new Set<string>();
      items.add(p.itemId);
      byCount.set(p.cycleCountId, items);
    }
    if (byCount.size === 0) return out;
    const ctx = this.ctx;
    try {
      const counts = await fetchAllRowsByIds<{ id: string; status: string }>(
        [...byCount.keys()],
        (batch) => (from, to) =>
          ctx.supabase
            .from('cycle_counts')
            .select('id, status')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      );
      const statusOf = new Map(counts.map((c) => [c.id, c.status]));
      type OutcomeLine = {
        item_id: string;
        counted_quantity: number | string | null;
        expected_quantity: number | string | null;
        rechecks: boolean | null;
      };
      // The item's line, with whether it re-checks the item (0372's computed
      // field): a line counted before a later count of the item was posted
      // is "counted before a later count", never "matched the stock on record".
      const readLines = (ccId: string, items: ReadonlySet<string>) =>
        fetchAllRowsByIds<OutcomeLine>(
          [...items],
          (batch) => (from, to) =>
            ctx.supabase
              .from('cycle_count_lines')
              .select('item_id, counted_quantity, expected_quantity, rechecks:cycle_count_line_rechecks')
              .eq('cycle_count_id', ccId)
              .in('item_id', batch)
              .order('id', { ascending: true })
              .range(from, to),
        );
      const lineInput = (l: OutcomeLine | undefined) =>
        l
          ? {
              countedQuantity: l.counted_quantity,
              expectedQuantity: l.expected_quantity,
              rechecks: typeof l.rechecks === 'boolean' ? l.rechecks : null,
            }
          : null;
      await mapWithConcurrency([...byCount.entries()], OUTCOME_CONCURRENCY, async ([ccId, items]) => {
        const status = statusOf.get(ccId);
        if (status === 'completed' || status === 'in_progress') {
          const [lines, progress] = await Promise.all([
            readLines(ccId, items),
            status === 'in_progress' ? this.readProgress(ccId) : Promise.resolve(null),
          ]);
          const byItem = new Map(lines.map((l) => [l.item_id, l]));
          for (const itemId of items) {
            out.set(
              pairKey(ccId, itemId),
              recountOutcome(
                { status, countedLines: progress?.counted ?? null, totalLines: progress?.total ?? null },
                lineInput(byItem.get(itemId)),
              ),
            );
          }
          return;
        }
        for (const itemId of items) {
          out.set(pairKey(ccId, itemId), recountOutcome(status === undefined ? null : { status }, null));
        }
      });
      return out;
    } catch (err) {
      reportDegradedRead('exceptions.recount_outcome', err, { counts: byCount.size });
      const unavailable = new Map<string, RecountOutcome>();
      for (const p of pairs) unavailable.set(pairKey(p.cycleCountId, p.itemId), { kind: 'unavailable' });
      return unavailable;
    }
  }

  /** Lines in a count, and lines counted so far. Throws on a failed read. */
  private async readProgress(cycleCountId: string): Promise<{ total: number; counted: number }> {
    const [total, counted] = await Promise.all([
      this.ctx.supabase
        .from('cycle_count_lines')
        .select('id', { count: 'exact', head: true })
        .eq('cycle_count_id', cycleCountId),
      this.ctx.supabase
        .from('cycle_count_lines')
        .select('id', { count: 'exact', head: true })
        .eq('cycle_count_id', cycleCountId)
        .not('counted_quantity', 'is', null),
    ]);
    if (total.error) throw new ServiceError('internal_error', postgrestErrorText(total.error));
    if (counted.error) throw new ServiceError('internal_error', postgrestErrorText(counted.error));
    if (typeof total.count !== 'number' || typeof counted.count !== 'number') {
      throw new ServiceError('internal_error', 'cycle_count_lines count missing');
    }
    return { total: total.count, counted: counted.count };
  }

  /** readProgress for a display line: a failed read is reported and gives
   *  null (the outcome then reads "In progress" with no numbers). */
  private async readProgressSoft(cycleCountId: string): Promise<{ total: number; counted: number } | null> {
    try {
      return await this.readProgress(cycleCountId);
    } catch (err) {
      reportDegradedRead('exceptions.recount_progress', err, {});
      return null;
    }
  }

  private reportUnknownRules(count: number): void {
    void reportError(new Error('Exception occurrence with a rule this build does not know'), {
      tag: 'exceptions.unknown_rule',
      level: 'warning',
      organizationId: this.ctx.organizationId,
      extra: { count },
    });
  }
}

/** The event kinds only the system writes (exceptions_sync). */
const SYSTEM_EVENT_KINDS: ReadonlySet<OccurrenceEventKind> = new Set([
  'raised',
  'recount_closed',
  'resolved',
]);

/** An event with no actor id: the system's own for a system kind; for a kind
 *  a person writes, the account was deleted (actor_user_id is ON DELETE SET
 *  NULL), which reads as a former member, never as "the system". */
function systemOrFormer(e: EventRow & { kind: OccurrenceEventKind }): OccurrencePerson | null {
  return SYSTEM_EVENT_KINDS.has(e.kind) ? null : { id: null, label: 'Former member' };
}

/** The 22023 hints exception_occurrence_act sets, with their sentences. A test
 *  reads the latest definition and requires these keys to match it. */
export const ACT_VALIDATION_COPY = {
  invalid_action: 'Choose acknowledge or note.',
  note_required: 'Add a note.',
  note_too_long: 'Notes can be at most 1,000 characters.',
  client_event_id_too_long: 'The request id is too long.',
} as const;

/** exception_occurrence_act's refusals, by SQLSTATE and hint (never by
 *  message text alone; pattern #28). */
function mapActError(error: { code?: string; message: string; hint?: string | null }): ServiceError {
  switch (error.code) {
    case '42501':
      return new ServiceError('forbidden', 'You do not have permission to act on this exception.');
    case 'P0002':
      return new ServiceError('not_found', 'Exception not found.');
    case 'P0001':
      if (error.hint === 'occurrence_resolved') {
        return new ServiceError('conflict', 'This exception has already been resolved.', {
          reason: 'occurrence_resolved',
        });
      }
      if (error.hint === 'client_event_id_conflict') {
        // The id was already used for a different request (another exception,
        // a different note or action). The client mints a new id and sends
        // again; nothing was saved by this call.
        return new ServiceError('conflict', 'This could not be saved as sent. Please try again.', {
          reason: 'client_event_id_conflict',
        });
      }
      break;
    case '22023': {
      const copy = ACT_VALIDATION_COPY as Record<string, string>;
      // Only the words the function sets (the keys of `copy`) are forwarded.
      const reason = error.hint && Object.hasOwn(copy, error.hint) ? error.hint : 'invalid_argument';
      return new ServiceError('validation_error', copy[reason] ?? 'Invalid request.', { reason });
    }
  }
  return new ServiceError('internal_error', postgrestErrorText(error));
}

/** The service's sentence per confirm refusal (the web dialog and the phone
 *  word them from core describeConfirmError by details.reason). */
const CONFIRM_ERROR_MESSAGES = {
  occurrence_resolved: 'This exception has already been resolved.',
  count_changed: 'A newer count of this item was posted.',
  recount_in_progress: 'A recount linked to this exception is in progress.',
  count_in_progress: 'Another count in progress has recorded a different number for this item.',
  not_countable: 'This item can no longer be counted.',
  stock_moved: 'The stock on record changed after this count, so it can no longer be confirmed.',
  already_confirmed: 'This count was already confirmed on an earlier exception.',
  not_confirmable: 'Only a count difference can be confirmed.',
  busy: 'A check is running. Try again in a moment.',
  unavailable: 'Confirming is unavailable right now.',
  unknown: 'This count could not be confirmed.',
} as const satisfies Record<string, string>;

function confirmErrorMessage(reason: string): string {
  return (CONFIRM_ERROR_MESSAGES as Record<string, string | undefined>)[reason] ?? CONFIRM_ERROR_MESSAGES.unknown;
}

/** The P0001 hints exception_confirm_count raises, each answered as a 409
 *  with that reason. Any other P0001 is `unknown` (a 409, never a 500). */
const CONFIRM_CONFLICT_HINTS: ReadonlySet<string> = new Set([
  'occurrence_resolved',
  'count_changed',
  'recount_in_progress',
  'count_in_progress',
  'not_countable',
  'stock_moved',
  'already_confirmed',
  'not_confirmable',
]);

/**
 * exception_confirm_count's refusals, by SQLSTATE and hint, never by message
 * text (pattern #28).
 *   42501 not_counter / not_permitted: forbidden with that reason;
 *         not_authenticated: unauthenticated; any other 42501 (no hint: only
 *         PostgREST answers that way, once EXECUTE was revoked by the revert
 *         kit): conflict `unavailable`.
 *   P0002: not_found.  P0001: conflict with the hint as the reason, or
 *   `unknown`.  22023: validation_error.  23505 (the RPC maps its own; this is
 *   the backstop): conflict `already_confirmed`.  55P03 (the org's lock held
 *   past 5 s): conflict `busy`, retryable.  Anything else: internal_error.
 *
 * 57014 (statement_timeout, 8 s for authenticated) stays internal_error, a
 * reported failure, on purpose, as for the sync. lock_timeout (5 s) applies to
 * each wait, so only two long waits in a row (the org's sync lock, then the
 * row) could add up to it, and the transactions that hold those locks (a
 * sync, an act, evidence, an escalation step) last milliseconds. If one ever
 * does, it is a slow database worth a report, not a busy check to retry.
 */
export function mapConfirmError(error: { code?: string; message: string; hint?: string | null }): ServiceError {
  const hint = error.hint ?? null;
  switch (error.code) {
    case '42501':
      if (hint === 'not_counter') {
        return new ServiceError('forbidden', 'Only the person who counted it, or a manager, can confirm this count.', {
          reason: 'not_counter',
        });
      }
      if (hint === 'not_permitted') {
        return new ServiceError('forbidden', EXCEPTION_ACT_REFUSED_COPY, { reason: 'not_permitted' });
      }
      if (hint === 'not_authenticated') {
        return new ServiceError('unauthenticated', 'Sign in to confirm this count.');
      }
      return new ServiceError('conflict', CONFIRM_ERROR_MESSAGES.unavailable, { reason: 'unavailable' });
    case 'P0002':
      return new ServiceError('not_found', 'Exception not found.');
    case 'P0001': {
      const reason = hint !== null && CONFIRM_CONFLICT_HINTS.has(hint) ? hint : 'unknown';
      return new ServiceError('conflict', confirmErrorMessage(reason), { reason });
    }
    case '22023': {
      const reason = hint === 'note_too_long' ? 'note_too_long' : 'invalid_argument';
      return new ServiceError(
        'validation_error',
        reason === 'note_too_long' ? 'Notes can be at most 1,000 characters.' : 'Invalid request.',
        { reason },
      );
    }
    case '23505':
      return new ServiceError('conflict', CONFIRM_ERROR_MESSAGES.already_confirmed, { reason: 'already_confirmed' });
    case '55P03':
      return new ServiceError('conflict', CONFIRM_ERROR_MESSAGES.busy, { reason: 'busy', retryable: true });
  }
  return new ServiceError('internal_error', postgrestErrorText(error));
}

/** A linked request as the reader can see it (ESCALATION_REQUEST_SELECT). */
type VisibleRequestRow = {
  id: string;
  request_number: number | string;
  created_at: string;
  status: MaintenanceStatus;
  cancelled_at: string | null;
  outlook_draft_opened_at: string | null;
};

/** The escalation with what this reader can see of its request. `requests`
 *  null (the read failed): nothing is known, so nothing is claimed. */
function withRequestView(
  escalation: OccurrenceEscalation,
  requests: Map<string, VisibleRequestRow> | null,
): OccurrenceEscalation {
  if (requests === null || escalation.requestId === null) return escalation;
  const r = requests.get(escalation.requestId) ?? null;
  return {
    ...escalation,
    visibleToReader: r !== null,
    request: r
      ? { status: r.status, draftOpened: r.outlook_draft_opened_at !== null, cancelled: r.cancelled_at !== null }
      : null,
  };
}

/** An escalated event's request handle: from the request itself when the
 *  reader can open it, else from the occurrence's copy when it is the
 *  current link; null otherwise (an earlier request the reader cannot open). */
function requestReferenceFor(
  requestId: string | null,
  escalation: OccurrenceEscalation | null,
  requests: Map<string, VisibleRequestRow> | null,
): string | null {
  if (!requestId) return null;
  const r = requests?.get(requestId);
  if (r) return formatMaintenanceRequestNumber(toNumber(r.request_number), r.created_at);
  return escalation?.requestId === requestId ? escalation.reference : null;
}
