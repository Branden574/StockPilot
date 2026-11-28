import 'server-only';

import {
  isAdminRole,
  isPolicyAckMethod,
  isPolicyChange,
  isPolicyKind,
  isPolicyStatus,
  policyCannotShowEveryCharacter,
  POLICY_ADMIN_COPY,
  POLICY_PAGE_COPY,
  POLICY_TEXT_HASH_RE,
  policyCorrectionNotice,
  policyNotice,
  policyRefusalWords,
  policyTextProblemWords,
  preparePolicyBody,
  preparePolicyTitle,
  type PolicyAckMethod,
  type PolicyChange,
  type PolicyKind,
  type PolicyStatus,
} from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { POLICY_NOTICE_TYPES, policyMemberPath } from '@/lib/policies/policy-links';

import { audit } from './audit';
import { mfaGateError, ServiceError, withContext, type ServiceContext } from './context';
import { defer } from './lib/defer';
import { createNotification } from './notifications';

/**
 * POLICY SIGN-OFF (part 8 of the security tools): the website's half of
 * migration 0482. Owners and admins publish a policy; members acknowledge it
 * ("I have read and agree"); owners and admins see who has and has not, remind
 * them, and download the record. The words are core's
 * (packages/core/src/policies), the rules are the database's
 * (CONTRACT.md in the part-8-db notes).
 *
 * EVERY CALL IS THE SIGNED-IN PERSON'S OWN CLIENT (ctx.supabase), never the
 * service client: the four tables have no grant to any API role, and every
 * function decides from auth.uid(). The reminder job alone uses the service
 * client (app/api/cron/policy-reminders).
 *
 * THE GATES, in the sign-in alerts service's order (assertMaySeeSignInAlerts):
 *   - ADMIN functions (the list, the draft, the status, the record, save,
 *     discard, publish, retire, Remind now): the authenticator step first
 *     (mfaGateError), then the role (owners and admins, core isAdminRole), then
 *     for the five writes the support seat (seat(): a support act-as session
 *     reads and never writes; a membership that could not be read refuses too,
 *     nothing is sent). Only then the database's function, which checks the
 *     role, the authenticator rule (0472's security_events_reader_check) and
 *     the seat again: its refusals come back as the same answers (aal2_required
 *     and mfa_required are the step-up prompt's reasons).
 *   - A MEMBER's own reads: no gate here beyond the context (any role reads the
 *     policies of the organization it is in; the database says which).
 *   - The ACKNOWLEDGEMENT: the policy test written out (the app's rule for a
 *     change, which is never looser than the database's: an account with a
 *     verified authenticator needs the second step), then the seat (a support
 *     session never acknowledges), then the read of the policy in the active
 *     organization (get), then the function.
 * There is no module: policy sign-off is for every organization (0482 Q4).
 *
 * THE ACTIVE ORGANIZATION (S39). Every function that takes a policy id acts on
 * the policy's own organization. A page left open on another organization's
 * policy would send that id with this context, and the audit row and the
 * notices would land in this one. So every write by policy id reads the policy
 * first (get, by the function that answers its organization) and refuses with
 * "not found" when it is not this context's organization, and so does every
 * read by id. A new draft names this context's organization itself.
 *
 * POSTED TEXT. A title and a body go to core's preparePolicyTitle and
 * preparePolicyBody before anything else touches them (no trim, no normalise,
 * no length check of our own first): they refuse a raw text over 480 / 100,000
 * UTF-16 code units and a run of more than 30 combining marks WITHOUT
 * normalising it (normalising such a run is quadratic: review round 2, M2),
 * then make the normal form the database stores and hold it to the real limits
 * (a text pasted decomposed is normalised first: review round 3, S1). A refusal is core's plain words for the
 * field (policyTextProblemWords).
 *
 * COULD NOT CHECK IS NEVER NOTHING. Migration 0482 may not be live where this
 * code runs: a function that is missing (PGRST202, 42883), or a read that fails
 * for any reason that is not a refusal, answers `could_not_check` (a read) or
 * "nothing was saved" (a write). It is never read as "no policies" or "nobody
 * has acknowledged".
 *
 * NOTICES. A new version's notice goes to the members the publish answers
 * (asked_user_ids); Remind now's to its recipients (the database stamped them
 * first, so a failed send is lost, never repeated); createNotification writes
 * nothing for anyone who is not a current member. The automatic reminders and
 * the one notice per correction are the daily job's.
 *
 * THE ORDER OF A PUBLISH AND OF REMIND NOW (review 8-web S2): the database
 * write, then the audit row (awaited: its first try is written before any
 * notice), then the notices in batches of NOTICE_CONCURRENCY with their own
 * time (POLICY_NOTICE_BUDGET_MS). What that time leaves goes on after the
 * answer (defer), with a time of its own (POLICY_NOTICE_AFTER_BUDGET_MS);
 * what is left after that is reported, never retried. The answer says how
 * many were sent, how many wrote nothing and how many are still going, so the
 * admin is never told less or more than happened. A member a cut-off send
 * missed still owes the policy: the daily reminder (0482
 * org_policy_reminders_claim) asks every current member with no
 * acknowledgement in the round, from day 3, whether or not the first notice
 * reached them.
 *
 * THE AUDIT LOG gets publish (first version), a new version, a correction,
 * retire and Remind now: ids, numbers, the title and counts, never the body
 * and never a person (no name, email or user id, no list of who was asked or
 * who has acknowledged). The acknowledgement is its own evidence
 * (org_policy_acknowledgements) and is not copied into the audit log.
 */

/* ─────────────────────────────── shapes ─────────────────────────────── */

/** A read's answer: the value, or that it could not be checked (never "nothing"). */
export type PolicyRead<T> = { state: 'ok'; value: T } | { state: 'could_not_check' };

/** The caller's seat in this organization: a member, a support act-as seat, or not read. */
export type PolicySeat = 'member' | 'support' | 'unknown';

export interface PolicyAcknowledgementEntry {
  versionNumber: number;
  acknowledgedAt: string;
  method: PolicyAckMethod;
}

/** One row of the member's list (org_policies_for_member). */
export interface MemberPolicyRow {
  policyId: string;
  kind: PolicyKind;
  status: PolicyStatus;
  title: string;
  versionId: string;
  versionNumber: number;
  needsAcknowledgement: boolean;
  publishedAt: string | null;
  roundPublishedAt: string | null;
  textHash: string;
  /** An acknowledgement in the current round (a correction keeps it; a new version clears it). */
  acknowledged: boolean;
  /** Published, the caller is a current member, nothing in the current round. */
  owed: boolean;
  acknowledgedAt: string | null;
  acknowledgedVersionNumber: number | null;
  acknowledgedMethod: PolicyAckMethod | null;
  correctedSinceAcknowledged: boolean;
  lastCorrectedAt: string | null;
  myAcknowledgements: PolicyAcknowledgementEntry[];
}

/** One published version's words and the caller's state (org_policy_text). */
export interface PolicyTextView {
  policyId: string;
  organizationId: string;
  kind: PolicyKind;
  status: PolicyStatus;
  currentVersionNumber: number;
  versionId: string;
  versionNumber: number;
  isCurrent: boolean;
  needsAcknowledgement: boolean;
  acknowledgementRound: number;
  /** Exactly as the database served it: shown through core's parser only, hashed as it is. */
  title: string;
  body: string;
  textHash: string;
  publishedAt: string | null;
  myAcknowledgement: { acknowledgedAt: string; method: PolicyAckMethod } | null;
  acknowledgedInCurrentRound: boolean;
  acknowledgedVersionNumber: number | null;
  correctedSinceAcknowledged: boolean;
  lastCorrectedAt: string | null;
  owed: boolean;
}

/** One row of the admin's list (org_policies_for_admin). */
export interface AdminPolicyRow {
  policyId: string;
  kind: PolicyKind;
  status: PolicyStatus;
  title: string;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  currentNeedsAcknowledgement: boolean | null;
  currentPublishedAt: string | null;
  currentPublishedByName: string | null;
  roundVersionNumber: number | null;
  roundPublishedAt: string | null;
  firstPublishedAt: string | null;
  retiredAt: string | null;
  hasDraft: boolean;
  draftTitle: string | null;
  draftUpdatedAt: string | null;
  lastRemindNowAt: string | null;
  /** Null: Remind now is allowed now. */
  nextRemindNowAt: string | null;
  members: number;
  acknowledged: number;
  acknowledgedBeforeCorrection: number;
  notAcknowledged: number;
}

export interface PolicyVersionView {
  versionId: string;
  versionNumber: number;
  kind: PolicyKind;
  title: string;
  textHash: string;
  needsAcknowledgement: boolean;
  acknowledgementRound: number;
  publishedAt: string | null;
  publishedByName: string | null;
  /** The publisher's account was deleted (0482 empties published_by and keeps the name). */
  publishedByDeleted: boolean;
}

export interface PolicyDraftView {
  policyId: string;
  organizationId: string;
  kind: PolicyKind;
  status: PolicyStatus;
  title: string;
  draft: {
    versionId: string;
    kind: PolicyKind;
    title: string;
    body: string;
    textHash: string;
    updatedAt: string | null;
  } | null;
  current: PolicyVersionView | null;
  versions: PolicyVersionView[];
}

export interface PolicyStatusAcknowledged {
  userId: string;
  name: string | null;
  email: string | null;
  role: string | null;
  versionNumber: number;
  correctedSince: boolean;
  method: PolicyAckMethod | null;
  acknowledgedAt: string | null;
}

export interface PolicyStatusNotAcknowledged {
  userId: string;
  name: string | null;
  email: string | null;
  role: string | null;
  memberSince: string | null;
  owedSince: string | null;
  remindersSent: number;
  remindNowCount: number;
  lastRemindedAt: string | null;
}

export interface PolicyStatusInvited {
  email: string;
  role: string | null;
  invitedAt: string | null;
  expiresAt: string | null;
}

export interface PolicyStatusView {
  currentVersionNumber: number | null;
  nextRemindNowAt: string | null;
  lastRemindNowAt: string | null;
  counts: { members: number; acknowledged: number; notAcknowledged: number; invited: number };
  acknowledged: PolicyStatusAcknowledged[];
  notAcknowledged: PolicyStatusNotAcknowledged[];
  invited: PolicyStatusInvited[];
}

export type PolicySinceAcknowledged = 'unchanged' | 'corrected' | 'new_version';

/** One acknowledgement of the record (org_policy_acknowledgement_record). */
export interface PolicyRecordRow {
  acknowledgementId: string;
  versionId: string;
  versionNumber: number;
  acknowledgementRound: number;
  versionTitle: string;
  textHash: string;
  userId: string | null;
  /** Kept at the time; never an email. */
  name: string | null;
  accountDeleted: boolean;
  currentMember: boolean;
  /** Only for a current member. */
  email: string | null;
  memberSince: string | null;
  method: PolicyAckMethod | null;
  acknowledgedAt: string;
  currentVersionNumber: number | null;
  sinceAcknowledged: PolicySinceAcknowledged;
}

export interface PolicyAdminDetail {
  draft: PolicyDraftView;
  status: PolicyRead<PolicyStatusView>;
  record: PolicyRead<PolicyRecordRow[]>;
}

export interface PolicyAcknowledgeResult {
  acknowledgementId: string;
  policyId: string;
  versionId: string;
  versionNumber: number;
  acknowledgedAt: string;
  method: PolicyAckMethod;
  /** A repeat (double tap, retry): the first acknowledgement, nothing written. */
  already: boolean;
}

export interface PolicySaveResult {
  policyId: string;
  draftVersionId: string;
  textHash: string;
  updatedAt: string | null;
  created: boolean;
}

export interface PolicyPublishResult {
  policyId: string;
  versionNumber: number;
  change: PolicyChange;
  asked: number;
  /** Notices written before the answer. */
  noticesSent: number;
  /** Notices that wrote nothing (a failed send, or someone no longer a member). */
  noticesFailed: number;
  /** Notices still going out after the answer (the publish's time for sending ran out). */
  noticesPending: number;
}

export type PolicyRemindResult =
  | {
      reminded: true;
      recipients: number;
      sent: number;
      failed: number;
      pending: number;
      nextAllowedAt: string | null;
    }
  | { reminded: false; reason: 'too_soon'; nextAllowedAt: string | null }
  | { reminded: false; reason: 'nobody_owed' };

/* ─────────────────────────────── the gates ─────────────────────────────── */

/** The authenticator step first, then the role: owners and admins only. */
export function assertMayManagePolicies(ctx: ServiceContext): void {
  if (ctx.mfaRequired && !ctx.mfaSatisfied) {
    throw mfaGateError(ctx);
  }
  if (!isAdminRole(ctx.role)) {
    throw new ServiceError('forbidden', POLICY_ADMIN_COPY.notAllowed, { reason: 'policy_admins_only' });
  }
}

/* ─────────────────────────── the database's answers ─────────────────────────── */

type RpcError = { code?: string | null; hint?: string | null; details?: string | null; message?: string | null };
type RpcAnswer = { data: unknown; error: RpcError | null };

/** A function that is not there (0482 not applied): could not check, never nothing. */
const MISSING_FUNCTION_CODES = new Set(['PGRST202', '42883']);

/** 22023: a bad argument (CONTRACT.md, Errors). */
const ARGUMENT_HINTS = new Set([
  'policy_kind_invalid',
  'policy_title_invalid',
  'policy_body_invalid',
  'policy_change_invalid',
  'policy_hash_invalid',
  'policy_method_invalid',
]);

/** P0001: the state does not allow it (CONTRACT.md, Errors). */
const STATE_HINTS = new Set([
  'policy_no_draft',
  'policy_draft_changed',
  'policy_draft_unchanged',
  'policy_correction_needs_a_version',
  'policy_correction_changes_title',
  'policy_correction_changes_kind',
  'policy_retired',
  'policy_not_published',
  'policy_version_not_found',
  'policy_version_not_current',
  'policy_text_changed',
]);

/** The member's two reload cases share one sentence (CONTRACT.md). */
const RELOAD_HINTS = new Set(['policy_version_not_current', 'policy_text_changed']);

/**
 * A refusal from one of 0482's functions, as the error the page reads; null
 * when the error is not one of them. The word is read from the hint (every
 * refusal sets it) and, for a title or body, the problem from `details`; the
 * error's own text is never read into an answer.
 */
export function policyRefusalOf(error: RpcError): ServiceError | null {
  const code = error.code ?? '';
  const hint = (error.hint ?? '').trim();
  if (code === '42501') {
    if (hint === 'mfa_required' || hint === 'aal2_required') {
      return new ServiceError('forbidden', policyRefusalWords(hint), { reason: hint });
    }
    if (hint === 'policy_act_as_read_only' || hint === 'policy_admins_only') {
      return new ServiceError('forbidden', policyRefusalWords(hint), { reason: hint });
    }
    if (hint === 'policy_not_allowed') {
      return new ServiceError('not_found', policyRefusalWords(hint), { reason: hint });
    }
    // No hint: "permission denied for function", a deployment fault, not a refusal.
    return null;
  }
  if (code === '22023' && ARGUMENT_HINTS.has(hint)) {
    if (hint === 'policy_title_invalid' || hint === 'policy_body_invalid') {
      const field = hint === 'policy_title_invalid' ? 'title' : 'body';
      const problem = typeof error.details === 'string' ? error.details.trim() : null;
      return new ServiceError('validation_error', policyTextProblemWords(problem, field), {
        refusal: hint,
        field,
        ...(problem ? { problem } : {}),
      });
    }
    return new ServiceError('validation_error', policyRefusalWords(hint), { refusal: hint });
  }
  if (code === 'P0001' && STATE_HINTS.has(hint)) {
    return new ServiceError('conflict', policyRefusalWords(hint), {
      refusal: hint,
      ...(RELOAD_HINTS.has(hint) ? { reload: true } : {}),
    });
  }
  if (code === '55P03') {
    return new ServiceError('conflict', POLICY_PAGE_COPY.busy, { reason: 'busy', retryable: true });
  }
  return null;
}

/** A missing function is reported again at most this often (per function and error code). */
export const POLICY_MISSING_REPORT_EVERY_MS = 15 * 60_000;

/**
 * When each missing function was last reported by this server instance, by
 * `<function>:<error code>`. Until 0482 is live every page load's banner read
 * finds its function missing: the first time is reported, then at most once
 * every 15 minutes per key, so a condition that lasts is still seen without
 * one report per page load. Every other failure is reported every time.
 */
const missingReportedAt = new Map<string, number>();

function report(fn: string, code: string | null, organizationId: string, level: 'error' | 'warning'): void {
  if (MISSING_FUNCTION_CODES.has(code ?? '')) {
    const key = `${fn}:${code}`;
    const now = Date.now();
    const last = missingReportedAt.get(key);
    if (last !== undefined && now - last < POLICY_MISSING_REPORT_EVERY_MS) return;
    missingReportedAt.set(key, now);
  }
  void reportError(new Error(`${fn} failed (${code || 'no code'})`), {
    tag: 'policies',
    organizationId,
    level,
    extra: { fn, code: code || null },
  });
}

/** A text the page refuses with core's words for the field, before the database is asked. */
function textRefused(field: 'title' | 'body', problem: string): ServiceError {
  return new ServiceError('validation_error', policyTextProblemWords(problem, field), {
    refusal: field === 'title' ? 'policy_title_invalid' : 'policy_body_invalid',
    field,
    problem,
  });
}

function argumentRefused(hint: string): ServiceError {
  return new ServiceError('validation_error', policyRefusalWords(hint), { refusal: hint });
}

const nothingSaved = () =>
  new ServiceError('conflict', POLICY_PAGE_COPY.nothingSaved, { reason: 'could_not_check', retryable: true });

const notFound = () =>
  new ServiceError('not_found', policyRefusalWords('policy_not_allowed'), { reason: 'policy_not_allowed' });

/* ─────────────────────────────── parsing ─────────────────────────────── */

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const bool = (v: unknown): boolean => v === true;

function intOf(v: unknown): number | null {
  const n = typeof v === 'string' && /^[0-9]{1,9}$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

const methodOf = (v: unknown): PolicyAckMethod | null => (isPolicyAckMethod(v) ? v : null);

function record(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function rows(v: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(record).filter((r): r is Record<string, unknown> => r !== null);
}

function ackEntryOf(raw: unknown): PolicyAcknowledgementEntry | null {
  const r = record(raw);
  if (!r) return null;
  const versionNumber = intOf(r.version_number);
  const acknowledgedAt = text(r.acknowledged_at);
  const method = methodOf(r.method);
  if (versionNumber === null || !acknowledgedAt || !method) return null;
  return { versionNumber, acknowledgedAt, method };
}

function memberRowOf(r: Record<string, unknown>): MemberPolicyRow | null {
  const policyId = text(r.policy_id);
  const versionId = text(r.version_id);
  const versionNumber = intOf(r.version_number);
  const title = str(r.title);
  const textHash = text(r.text_hash);
  if (!policyId || !versionId || versionNumber === null || title === null || !textHash) return null;
  if (!isPolicyKind(r.kind) || !isPolicyStatus(r.status)) return null;
  return {
    policyId,
    kind: r.kind,
    status: r.status,
    title,
    versionId,
    versionNumber,
    needsAcknowledgement: r.needs_acknowledgement !== false,
    publishedAt: text(r.published_at),
    roundPublishedAt: text(r.round_published_at),
    textHash,
    acknowledged: bool(r.acknowledged),
    owed: bool(r.owed),
    acknowledgedAt: text(r.acknowledged_at),
    acknowledgedVersionNumber: intOf(r.acknowledged_version_number),
    acknowledgedMethod: methodOf(r.acknowledged_method),
    correctedSinceAcknowledged: bool(r.corrected_since_acknowledged),
    lastCorrectedAt: text(r.last_corrected_at),
    myAcknowledgements: Array.isArray(r.my_acknowledgements)
      ? r.my_acknowledgements.map(ackEntryOf).filter((e): e is PolicyAcknowledgementEntry => e !== null)
      : [],
  };
}

function textViewOf(raw: unknown): PolicyTextView | null {
  const r = record(raw);
  if (!r) return null;
  const policyId = text(r.policy_id);
  const organizationId = text(r.organization_id);
  const versionId = text(r.version_id);
  const versionNumber = intOf(r.version_number);
  const currentVersionNumber = intOf(r.current_version_number);
  const title = str(r.title);
  const body = str(r.body);
  const textHash = text(r.text_hash);
  if (!policyId || !organizationId || !versionId || versionNumber === null || currentVersionNumber === null)
    return null;
  if (title === null || body === null || !textHash || !isPolicyKind(r.kind) || !isPolicyStatus(r.status))
    return null;
  const mine = record(r.my_acknowledgement);
  const mineAt = mine ? text(mine.acknowledged_at) : null;
  const mineMethod = mine ? methodOf(mine.method) : null;
  return {
    policyId,
    organizationId,
    kind: r.kind,
    status: r.status,
    currentVersionNumber,
    versionId,
    versionNumber,
    isCurrent: bool(r.is_current),
    needsAcknowledgement: r.needs_acknowledgement !== false,
    acknowledgementRound: intOf(r.acknowledgement_round) ?? versionNumber,
    title,
    body,
    textHash,
    publishedAt: text(r.published_at),
    myAcknowledgement: mineAt && mineMethod ? { acknowledgedAt: mineAt, method: mineMethod } : null,
    acknowledgedInCurrentRound: bool(r.acknowledged_in_current_round),
    acknowledgedVersionNumber: intOf(r.acknowledged_version_number),
    correctedSinceAcknowledged: bool(r.corrected_since_acknowledged),
    lastCorrectedAt: text(r.last_corrected_at),
    owed: bool(r.owed),
  };
}

function adminRowOf(r: Record<string, unknown>): AdminPolicyRow | null {
  const policyId = text(r.policy_id);
  const title = str(r.title);
  if (!policyId || title === null || !isPolicyKind(r.kind) || !isPolicyStatus(r.status)) return null;
  return {
    policyId,
    kind: r.kind,
    status: r.status,
    title,
    currentVersionId: text(r.current_version_id),
    currentVersionNumber: intOf(r.current_version_number),
    currentNeedsAcknowledgement:
      typeof r.current_needs_acknowledgement === 'boolean' ? r.current_needs_acknowledgement : null,
    currentPublishedAt: text(r.current_published_at),
    currentPublishedByName: text(r.current_published_by_name),
    roundVersionNumber: intOf(r.round_version_number),
    roundPublishedAt: text(r.round_published_at),
    firstPublishedAt: text(r.first_published_at),
    retiredAt: text(r.retired_at),
    hasDraft: bool(r.has_draft),
    draftTitle: str(r.draft_title),
    draftUpdatedAt: text(r.draft_updated_at),
    lastRemindNowAt: text(r.last_remind_now_at),
    nextRemindNowAt: text(r.next_remind_now_at),
    members: intOf(r.members) ?? 0,
    acknowledged: intOf(r.acknowledged) ?? 0,
    acknowledgedBeforeCorrection: intOf(r.acknowledged_before_correction) ?? 0,
    notAcknowledged: intOf(r.not_acknowledged) ?? 0,
  };
}

function versionOf(raw: unknown): PolicyVersionView | null {
  const r = record(raw);
  if (!r) return null;
  const versionId = text(r.version_id);
  const versionNumber = intOf(r.version_number);
  const title = str(r.title);
  const textHash = text(r.text_hash);
  if (!versionId || versionNumber === null || title === null || !textHash || !isPolicyKind(r.kind)) return null;
  return {
    versionId,
    versionNumber,
    kind: r.kind,
    title,
    textHash,
    needsAcknowledgement: r.needs_acknowledgement !== false,
    acknowledgementRound: intOf(r.acknowledgement_round) ?? versionNumber,
    publishedAt: text(r.published_at),
    publishedByName: text(r.published_by_name),
    publishedByDeleted: text(r.published_at) !== null && text(r.published_by) === null,
  };
}

function draftViewOf(raw: unknown): PolicyDraftView | null {
  const r = record(raw);
  if (!r) return null;
  const policyId = text(r.policy_id);
  const organizationId = text(r.organization_id);
  const title = str(r.title);
  if (!policyId || !organizationId || title === null || !isPolicyKind(r.kind) || !isPolicyStatus(r.status))
    return null;
  const d = record(r.draft);
  let draft: PolicyDraftView['draft'] = null;
  if (d) {
    const versionId = text(d.version_id);
    const dTitle = str(d.title);
    const body = str(d.body);
    const textHash = text(d.text_hash);
    if (!versionId || dTitle === null || body === null || !textHash || !isPolicyKind(d.kind)) return null;
    draft = { versionId, kind: d.kind, title: dTitle, body, textHash, updatedAt: text(d.updated_at) };
  }
  return {
    policyId,
    organizationId,
    kind: r.kind,
    status: r.status,
    title,
    draft,
    current: r.current == null ? null : versionOf(r.current),
    versions: Array.isArray(r.versions)
      ? r.versions.map(versionOf).filter((v): v is PolicyVersionView => v !== null)
      : [],
  };
}

function statusViewOf(raw: unknown, organizationId: string): PolicyStatusView | null {
  const r = record(raw);
  const p = r ? record(r.policy) : null;
  const c = r ? record(r.counts) : null;
  if (!r || !p || !c || text(p.organization_id) !== organizationId) return null;
  const list = (v: unknown) => rows(v) ?? [];
  return {
    currentVersionNumber: intOf(p.current_version_number),
    nextRemindNowAt: text(p.next_remind_now_at),
    lastRemindNowAt: text(p.last_remind_now_at),
    counts: {
      members: intOf(c.members) ?? 0,
      acknowledged: intOf(c.acknowledged) ?? 0,
      notAcknowledged: intOf(c.not_acknowledged) ?? 0,
      invited: intOf(c.invited) ?? 0,
    },
    acknowledged: list(r.acknowledged)
      .map((a): PolicyStatusAcknowledged | null => {
        const userId = text(a.user_id);
        const versionNumber = intOf(a.version_number);
        if (!userId || versionNumber === null) return null;
        return {
          userId,
          name: text(a.name),
          email: text(a.email),
          role: text(a.role),
          versionNumber,
          correctedSince: bool(a.corrected_since),
          method: methodOf(a.method),
          acknowledgedAt: text(a.acknowledged_at),
        };
      })
      .filter((a): a is PolicyStatusAcknowledged => a !== null),
    notAcknowledged: list(r.not_acknowledged)
      .map((n): PolicyStatusNotAcknowledged | null => {
        const userId = text(n.user_id);
        if (!userId) return null;
        return {
          userId,
          name: text(n.name),
          email: text(n.email),
          role: text(n.role),
          memberSince: text(n.member_since),
          owedSince: text(n.owed_since),
          remindersSent: intOf(n.reminders_sent) ?? 0,
          remindNowCount: intOf(n.remind_now_count) ?? 0,
          lastRemindedAt: text(n.last_reminded_at),
        };
      })
      .filter((n): n is PolicyStatusNotAcknowledged => n !== null),
    invited: list(r.invited)
      .map((i): PolicyStatusInvited | null => {
        const email = text(i.email);
        if (!email) return null;
        return { email, role: text(i.role), invitedAt: text(i.invited_at), expiresAt: text(i.expires_at) };
      })
      .filter((i): i is PolicyStatusInvited => i !== null),
  };
}

const SINCE = ['unchanged', 'corrected', 'new_version'] as const;

function recordRowOf(r: Record<string, unknown>): PolicyRecordRow | null {
  const acknowledgementId = text(r.acknowledgement_id);
  const versionId = text(r.version_id);
  const versionNumber = intOf(r.version_number);
  const acknowledgedAt = text(r.acknowledged_at);
  const textHash = text(r.text_hash);
  if (!acknowledgementId || !versionId || versionNumber === null || !acknowledgedAt || !textHash) return null;
  const since = SINCE.find((s) => s === r.since_acknowledged);
  return {
    acknowledgementId,
    versionId,
    versionNumber,
    acknowledgementRound: intOf(r.acknowledgement_round) ?? versionNumber,
    versionTitle: str(r.version_title) ?? '',
    textHash,
    userId: text(r.user_id),
    name: text(r.name),
    accountDeleted: bool(r.account_deleted),
    currentMember: bool(r.current_member),
    email: text(r.email),
    memberSince: text(r.member_since),
    method: methodOf(r.method),
    acknowledgedAt,
    currentVersionNumber: intOf(r.current_version_number),
    // A value the contract does not name is said as the strongest change, never as "unchanged".
    sinceAcknowledged: since ?? 'new_version',
  };
}

/* ─────────────────────────────── shared calls ─────────────────────────────── */

/** Notices written at once (one batch). */
const NOTICE_CONCURRENCY = 8;
/** How long a publish or Remind now sends notices before it answers. */
export const POLICY_NOTICE_BUDGET_MS = 8_000;
/** How long the sends that time left may go on after the answer. */
export const POLICY_NOTICE_AFTER_BUDGET_MS = 45_000;

interface PolicyNotice {
  organizationId: string;
  type: string;
  title: string;
  body: string;
  link: string;
  metadata: Record<string, unknown>;
}

interface NoticeRun {
  sent: number;
  failed: number;
  /** Not tried: the time ran out first. */
  rest: string[];
}

/**
 * One notice to each person, in batches of NOTICE_CONCURRENCY, while the time
 * lasts: the clock is read before each batch, and a batch that started is
 * sent in full. createNotification answers null, and writes nothing, for
 * anyone who is not a current member or when its write failed; a throw counts
 * the same (it never throws by contract).
 */
async function sendPolicyNoticesWithin(
  notice: PolicyNotice,
  userIds: readonly string[],
  budgetMs: number,
): Promise<NoticeRun> {
  const deadline = Date.now() + budgetMs;
  const run: NoticeRun = { sent: 0, failed: 0, rest: [] };
  for (let i = 0; i < userIds.length; i += NOTICE_CONCURRENCY) {
    if (Date.now() >= deadline) {
      run.rest = userIds.slice(i);
      break;
    }
    const written = await Promise.all(
      userIds.slice(i, i + NOTICE_CONCURRENCY).map((userId) =>
        createNotification({ ...notice, userId }).catch(() => null),
      ),
    );
    for (const id of written) {
      if (typeof id === 'string') run.sent += 1;
      else run.failed += 1;
    }
  }
  return run;
}

/**
 * The notices of a publish or of Remind now: within POLICY_NOTICE_BUDGET_MS
 * before the answer, the rest after it (defer, within
 * POLICY_NOTICE_AFTER_BUDGET_MS). What is still left then is reported (counts
 * only), never retried: the daily reminder asks whoever still owes the policy.
 */
async function sendPolicyNotices(
  notice: PolicyNotice,
  userIds: readonly string[],
  what: 'publish' | 'remind_now',
): Promise<{ sent: number; failed: number; pending: number }> {
  const ids = [...new Set(userIds.filter((u) => typeof u === 'string' && u.length > 0))];
  const now = await sendPolicyNoticesWithin(notice, ids, POLICY_NOTICE_BUDGET_MS);
  if (now.rest.length > 0) {
    const rest = now.rest;
    defer(async () => {
      const later = await sendPolicyNoticesWithin(notice, rest, POLICY_NOTICE_AFTER_BUDGET_MS);
      if (later.failed > 0 || later.rest.length > 0) {
        void reportError(new Error(`Policy notices not all sent (${what})`), {
          tag: 'policies',
          organizationId: notice.organizationId,
          level: 'warning',
          extra: { what, afterAnswer: rest.length, sent: later.sent, failed: later.failed, notSent: later.rest.length },
        });
      }
    });
  }
  return { sent: now.sent, failed: now.failed, pending: now.rest.length };
}

/** The answer of a call: refusals thrown, everything else the caller's to settle. */
async function call(fn: string, run: () => PromiseLike<RpcAnswer>, organizationId: string): Promise<RpcAnswer> {
  try {
    return await run();
  } catch {
    report(fn, 'threw', organizationId, 'error');
    return { data: null, error: { code: 'threw' } };
  }
}

/** A read's answer: refusals thrown, any other failure could_not_check (reported). */
async function settleRead(fn: string, run: () => PromiseLike<RpcAnswer>, organizationId: string) {
  const answer = await call(fn, run, organizationId);
  if (answer.error) {
    const refusal = policyRefusalOf(answer.error);
    if (refusal) throw refusal;
    const code = answer.error.code ?? null;
    if (code !== 'threw') {
      report(fn, code, organizationId, MISSING_FUNCTION_CODES.has(code ?? '') ? 'warning' : 'error');
    }
    return { state: 'could_not_check' as const };
  }
  return { state: 'ok' as const, value: answer.data };
}

/**
 * A write's answer: the data, or the error the action answers. A lock the
 * function waited 2 s for (55P03: a publish and an acknowledgement at the same
 * moment) is tried once more, as the contract says; nothing was written the
 * first time. Any other answer is never retried.
 */
async function settleWrite(fn: string, run: () => PromiseLike<RpcAnswer>, organizationId: string) {
  let answer = await call(fn, run, organizationId);
  if (answer.error?.code === '55P03') answer = await call(fn, run, organizationId);
  if (answer.error) {
    const refusal = policyRefusalOf(answer.error);
    if (refusal) throw refusal;
    const code = answer.error.code ?? null;
    if (MISSING_FUNCTION_CODES.has(code ?? '')) {
      report(fn, code, organizationId, 'warning');
      throw nothingSaved();
    }
    if (code !== 'threw') report(fn, code, organizationId, 'error');
    throw new ServiceError('internal_error', `${fn} failed (${code || 'no code'})`);
  }
  return answer.data;
}

/**
 * Is the caller on a support (act-as) seat in this organization? Their own
 * membership row, read with their own client. 'unknown' when it could not be
 * read: the pages then show no write control, and the writes refuse.
 */
async function seatOf(ctx: ServiceContext): Promise<PolicySeat> {
  try {
    const { data, error } = await ctx.supabase
      .from('organization_members')
      .select('impersonation_expires_at')
      .eq('organization_id', ctx.organizationId)
      .eq('user_id', ctx.userId)
      .not('accepted_at', 'is', null)
      .limit(2);
    if (error || !Array.isArray(data) || data.length !== 1) return 'unknown';
    const expires = (data[0] as { impersonation_expires_at?: unknown }).impersonation_expires_at;
    return expires == null ? 'member' : 'support';
  } catch {
    return 'unknown';
  }
}

/** A write refuses a support seat, and a seat that could not be read, before anything is sent. */
async function assertMayWrite(ctx: ServiceContext, words: string): Promise<void> {
  const seat = await seatOf(ctx);
  if (seat === 'support') {
    throw new ServiceError('forbidden', words, { reason: 'policy_act_as_read_only' });
  }
  if (seat === 'unknown') {
    throw new ServiceError('conflict', POLICY_PAGE_COPY.seatUnknown, { reason: 'could_not_check', retryable: true });
  }
}

/* ─────────────────────────────── the member ─────────────────────────────── */

export class PolicyMemberService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new PolicyMemberService(await withContext());
  }

  /** The caller's seat (the pages hide "I have read and agree" from a support session). */
  seat(): Promise<PolicySeat> {
    return seatOf(this.ctx);
  }

  /** The published policies that apply to me, owed first, with my state. */
  async list(): Promise<PolicyRead<MemberPolicyRow[]>> {
    const org = this.ctx.organizationId;
    const read = await settleRead(
      'org_policies_for_member',
      () => this.ctx.supabase.rpc('org_policies_for_member', { p_organization_id: org }),
      org,
    );
    if (read.state !== 'ok') return read;
    const list = rows(read.value);
    if (!list) {
      report('org_policies_for_member', 'not_a_list', org, 'error');
      return { state: 'could_not_check' };
    }
    return { state: 'ok', value: list.map(memberRowOf).filter((r): r is MemberPolicyRow => r !== null) };
  }

  /**
   * One version's words (null: the current one; for a retired policy, the
   * version I agreed to), only for a policy of this organization: another
   * organization's id, a draft and anything I may not read are "not found".
   */
  async text(policyId: string, versionNumber: number | null = null): Promise<PolicyRead<PolicyTextView>> {
    const org = this.ctx.organizationId;
    const read = await settleRead(
      'org_policy_text',
      () =>
        this.ctx.supabase.rpc('org_policy_text', {
          p_policy_id: policyId,
          p_version_number: versionNumber,
        }),
      org,
    );
    if (read.state !== 'ok') return read;
    const view = textViewOf(read.value);
    if (!view) {
      report('org_policy_text', 'not_a_policy', org, 'error');
      return { state: 'could_not_check' };
    }
    if (view.organizationId !== org || view.policyId !== policyId) throw notFound();
    return { state: 'ok', value: view };
  }

  /** The policy's current words, read in this organization: the gate before an acknowledgement. */
  private async get(policyId: string): Promise<PolicyTextView> {
    const read = await this.text(policyId, null);
    if (read.state !== 'ok') throw nothingSaved();
    return read.value;
  }

  /**
   * "I have read and agree", for the version whose words were shown and the
   * hash that came with them. A repeat answers the first acknowledgement.
   *
   * `method` is the kind of session the server saw, never a value the client
   * sent (review 8-web S1): 'web' for the website's server action and for a
   * browser's cookie session on the API route, 'phone' for the route's Bearer
   * session. The device that draws the words decides whether it drew every
   * character (review round 3, S2): on the website that is this server, which
   * checks the words itself below; on the phone it is the phone, which sends
   * its own result of core's policyCannotShowEveryCharacter as
   * `deviceCannotShowEveryCharacter`. A phone must send it, and it must be
   * false: missing or true records nothing. True from any caller records
   * nothing. It is the app's word, not an attested device: a member can only
   * ever record their own acknowledgement.
   */
  async acknowledge(input: {
    policyId: string;
    versionId: string;
    textHash: string;
    method: PolicyAckMethod;
    deviceCannotShowEveryCharacter?: boolean;
  }): Promise<PolicyAcknowledgeResult> {
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) {
      throw mfaGateError(this.ctx);
    }
    if (!isPolicyAckMethod(input.method)) throw argumentRefused('policy_method_invalid');
    if (typeof input.textHash !== 'string' || !POLICY_TEXT_HASH_RE.test(input.textHash)) {
      throw argumentRefused('policy_hash_invalid');
    }
    if (
      input.deviceCannotShowEveryCharacter === true ||
      (input.method === 'phone' && input.deviceCannotShowEveryCharacter !== false)
    ) {
      throw new ServiceError(
        'conflict',
        input.method === 'phone' ? POLICY_PAGE_COPY.cannotShowAllPhone : POLICY_PAGE_COPY.cannotShowAllWeb,
        { reason: 'cannot_show_all' },
      );
    }
    await assertMayWrite(this.ctx, POLICY_PAGE_COPY.supportCannotAcknowledge);
    const current = await this.get(input.policyId);
    // The words shown were of another version than the current one: a newer
    // version (or a correction) came meanwhile. The database would say the
    // same; nothing is sent.
    if (current.versionId !== input.versionId) {
      throw new ServiceError('conflict', policyRefusalWords('policy_version_not_current'), {
        refusal: 'policy_version_not_current',
        reload: true,
      });
    }
    // Review round 3, S2: the website draws the words on this server
    // (parsePolicyText in the page). When this engine's reader would show part
    // of them as one U+FFFD, the page offers no button, and nothing is recorded
    // from the website: the words shown would not be the words hashed. The
    // phone checks on the phone, which renders them, and sent its answer
    // (checked above; PHONE-BRIEF.md).
    if (input.method === 'web' && policyCannotShowEveryCharacter(current.title, current.body)) {
      throw new ServiceError('conflict', POLICY_PAGE_COPY.cannotShowAllWeb, { reason: 'cannot_show_all' });
    }
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_acknowledge',
        () =>
          this.ctx.supabase.rpc('org_policy_acknowledge', {
            p_version_id: input.versionId,
            p_text_hash: input.textHash,
            p_method: input.method,
          }),
        org,
      ),
    );
    const acknowledgementId = data ? text(data.acknowledgement_id) : null;
    const acknowledgedAt = data ? text(data.acknowledged_at) : null;
    const versionNumber = data ? intOf(data.version_number) : null;
    const method = data ? methodOf(data.method) : null;
    if (!data || !acknowledgementId || !acknowledgedAt || versionNumber === null || !method) {
      report('org_policy_acknowledge', 'bad_answer', org, 'error');
      throw new ServiceError('internal_error', 'org_policy_acknowledge answered without a row');
    }
    return {
      acknowledgementId,
      policyId: text(data.policy_id) ?? input.policyId,
      versionId: text(data.version_id) ?? input.versionId,
      versionNumber,
      acknowledgedAt,
      method,
      already: bool(data.already),
    };
  }
}

/* ─────────────────────────────── owners and admins ─────────────────────────────── */

export class PolicyAdminService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new PolicyAdminService(await withContext());
  }

  /** The caller's seat (the pages show no write control to a support session). */
  seat(): Promise<PolicySeat> {
    assertMayManagePolicies(this.ctx);
    return seatOf(this.ctx);
  }

  /** Every policy of this organization, drafts included, with the counts of the current round. */
  async list(): Promise<PolicyRead<AdminPolicyRow[]>> {
    assertMayManagePolicies(this.ctx);
    const org = this.ctx.organizationId;
    const read = await settleRead(
      'org_policies_for_admin',
      () => this.ctx.supabase.rpc('org_policies_for_admin', { p_organization_id: org }),
      org,
    );
    if (read.state !== 'ok') return read;
    const list = rows(read.value);
    if (!list) {
      report('org_policies_for_admin', 'not_a_list', org, 'error');
      return { state: 'could_not_check' };
    }
    return { state: 'ok', value: list.map(adminRowOf).filter((r): r is AdminPolicyRow => r !== null) };
  }

  /**
   * How many current members a publish of a new version would ask, for the
   * confirm step of a policy never published (review 8-web M2): the admin
   * list's `members`, the count of current members by
   * _notify_is_current_member, the very rule org_policy_publish asks by
   * (0482). The status of a policy never published answers 0 instead (its
   * lists are built once a version exists), which must never reach the
   * confirm step. 'unknown' when the list could not be read, the row is not
   * there, or it says 0 (the owner or admin publishing is a current member,
   * so 0 is never the answer). A count read now: someone who joins or leaves
   * before the publish changes it by one.
   */
  async membersAskedByPublish(policyId: string): Promise<number | 'unknown'> {
    try {
      const list = await this.list();
      if (list.state !== 'ok') return 'unknown';
      const row = list.value.find((r) => r.policyId === policyId);
      return row && row.members > 0 ? row.members : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** The draft, the current version and the history; "not found" for another organization's policy. */
  async draft(policyId: string): Promise<PolicyRead<PolicyDraftView>> {
    assertMayManagePolicies(this.ctx);
    const org = this.ctx.organizationId;
    const read = await settleRead(
      'org_policy_draft',
      () => this.ctx.supabase.rpc('org_policy_draft', { p_policy_id: policyId }),
      org,
    );
    if (read.state !== 'ok') return read;
    const view = draftViewOf(read.value);
    if (!view) {
      report('org_policy_draft', 'not_a_policy', org, 'error');
      return { state: 'could_not_check' };
    }
    if (view.organizationId !== org || view.policyId !== policyId) {
      throw new ServiceError('not_found', POLICY_ADMIN_COPY.notAllowed, { reason: 'policy_admins_only' });
    }
    return { state: 'ok', value: view };
  }

  /** The policy read in this organization: the gate before every write by id. */
  private async get(policyId: string): Promise<PolicyDraftView> {
    const read = await this.draft(policyId);
    if (read.state !== 'ok') throw nothingSaved();
    return read.value;
  }

  /** The admin page: the draft and history, who has and has not acknowledged, and the record. */
  async detail(policyId: string): Promise<PolicyRead<PolicyAdminDetail>> {
    // The policy read in this organization first (this.get): another
    // organization's id is "not found" before the two reads by id below.
    let draft: PolicyDraftView;
    try {
      draft = await this.get(policyId);
    } catch (e) {
      if (e instanceof ServiceError && e.details?.reason === 'could_not_check') return { state: 'could_not_check' };
      throw e;
    }
    const org = this.ctx.organizationId;
    const [statusRead, recordRead] = await Promise.all([
      settleRead('org_policy_status', () => this.ctx.supabase.rpc('org_policy_status', { p_policy_id: policyId }), org),
      settleRead(
        'org_policy_acknowledgement_record',
        () => this.ctx.supabase.rpc('org_policy_acknowledgement_record', { p_policy_id: policyId }),
        org,
      ),
    ]);
    let status: PolicyRead<PolicyStatusView> = { state: 'could_not_check' };
    if (statusRead.state === 'ok') {
      const view = statusViewOf(statusRead.value, org);
      if (view) status = { state: 'ok', value: view };
      else report('org_policy_status', 'not_a_status', org, 'error');
    }
    let recordRows: PolicyRead<PolicyRecordRow[]> = { state: 'could_not_check' };
    if (recordRead.state === 'ok') {
      const list = rows(recordRead.value);
      if (list) {
        recordRows = { state: 'ok', value: list.map(recordRowOf).filter((r): r is PolicyRecordRow => r !== null) };
      } else report('org_policy_acknowledgement_record', 'not_a_list', org, 'error');
    }
    return { state: 'ok', value: { draft, status, record: recordRows } };
  }

  /** Any published version's words (an admin reads every one); "not found" for another organization's. */
  async versionText(policyId: string, versionNumber: number): Promise<PolicyRead<PolicyTextView>> {
    assertMayManagePolicies(this.ctx);
    return new PolicyMemberService(this.ctx).text(policyId, versionNumber);
  }

  /** The record of every acknowledgement, for the CSV: the policy read in this organization first. */
  async record(policyId: string): Promise<{ draft: PolicyDraftView; rows: PolicyRecordRow[] }> {
    assertMayManagePolicies(this.ctx);
    const draft = await this.get(policyId);
    const org = this.ctx.organizationId;
    const read = await settleRead(
      'org_policy_acknowledgement_record',
      () => this.ctx.supabase.rpc('org_policy_acknowledgement_record', { p_policy_id: policyId }),
      org,
    );
    const list = read.state === 'ok' ? rows(read.value) : null;
    if (!list) {
      throw new ServiceError('conflict', POLICY_PAGE_COPY.couldNotCheck, { reason: 'could_not_check', retryable: true });
    }
    return { draft, rows: list.map(recordRowOf).filter((r): r is PolicyRecordRow => r !== null) };
  }

  /**
   * Saves a draft (a new policy when policyId is null). The posted title and
   * body go to core's prepare functions before anything else touches them.
   */
  async saveDraft(input: {
    policyId: string | null;
    kind: string;
    title: string;
    body: string;
  }): Promise<PolicySaveResult> {
    assertMayManagePolicies(this.ctx);
    // Raw size and runs of marks first, without normalising; then the normal form.
    const title = preparePolicyTitle(input.title);
    if (title.problem) throw textRefused('title', title.problem);
    const body = preparePolicyBody(input.body);
    if (body.problem) throw textRefused('body', body.problem);
    if (!isPolicyKind(input.kind)) throw argumentRefused('policy_kind_invalid');
    await assertMayWrite(this.ctx, POLICY_ADMIN_COPY.actAsReadOnly);
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_save_draft',
        () =>
          this.ctx.supabase.rpc('org_policy_save_draft', {
            p_organization_id: org,
            p_policy_id: input.policyId,
            p_kind: input.kind,
            p_title: title.title,
            p_body: body.body,
          }),
        org,
      ),
    );
    const policyId = data ? text(data.policy_id) : null;
    const draftVersionId = data ? text(data.draft_version_id) : null;
    const textHash = data ? text(data.text_hash) : null;
    if (!data || !policyId || !draftVersionId || !textHash) {
      report('org_policy_save_draft', 'bad_answer', org, 'error');
      throw new ServiceError('internal_error', 'org_policy_save_draft answered without a draft');
    }
    return { policyId, draftVersionId, textHash, updatedAt: text(data.updated_at), created: bool(data.created) };
  }

  /** Discards the draft; a policy never published goes with it. */
  async discardDraft(policyId: string): Promise<'policy' | 'draft' | 'nothing'> {
    assertMayManagePolicies(this.ctx);
    await assertMayWrite(this.ctx, POLICY_ADMIN_COPY.actAsReadOnly);
    await this.get(policyId);
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_discard_draft',
        () => this.ctx.supabase.rpc('org_policy_discard_draft', { p_policy_id: policyId }),
        org,
      ),
    );
    const discarded = data?.discarded;
    return discarded === 'policy' || discarded === 'draft' ? discarded : 'nothing';
  }

  /**
   * Publishes the reviewed draft (its hash) as a new version or a correction,
   * then writes the audit row, then sends the publish notice to the members
   * the database answers (a new version only), within its time; the rest go
   * on after the answer (review 8-web S2).
   */
  async publish(input: { policyId: string; change: string; textHash: string }): Promise<PolicyPublishResult> {
    assertMayManagePolicies(this.ctx);
    if (!isPolicyChange(input.change)) throw argumentRefused('policy_change_invalid');
    if (typeof input.textHash !== 'string' || !POLICY_TEXT_HASH_RE.test(input.textHash)) {
      throw argumentRefused('policy_hash_invalid');
    }
    await assertMayWrite(this.ctx, POLICY_ADMIN_COPY.actAsReadOnly);
    const before = await this.get(input.policyId);
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_publish',
        () =>
          this.ctx.supabase.rpc('org_policy_publish', {
            p_policy_id: input.policyId,
            p_change: input.change,
            p_text_hash: input.textHash,
          }),
        org,
      ),
    );
    const versionNumber = data ? intOf(data.version_number) : null;
    if (!data || versionNumber === null) {
      report('org_policy_publish', 'bad_answer', org, 'error');
      throw new ServiceError('internal_error', 'org_policy_publish answered without a version');
    }
    const change: PolicyChange = input.change;
    const title = str(data.title) ?? before.title;
    // Each person once: the count the page shows is the people asked.
    const asked = Array.isArray(data.asked_user_ids)
      ? [...new Set(data.asked_user_ids.filter((u): u is string => typeof u === 'string' && u.length > 0))]
      : [];
    // The audit row before any notice: a send cut off later never leaves the
    // publish without its row. Counts only, never a person.
    await audit(
      {
        event:
          change === 'correction'
            ? 'policy.corrected'
            : versionNumber === 1
              ? 'policy.published'
              : 'policy.new_version',
        entityType: 'policy',
        entityId: input.policyId,
        extra: {
          version_number: versionNumber,
          change,
          kind: str(data.kind),
          title,
          asked: asked.length,
        },
      },
      this.ctx,
    );
    let notices = { sent: 0, failed: 0, pending: 0 };
    if (change === 'new_version' && asked.length > 0) {
      const words = policyNotice(title, 'published');
      notices = await sendPolicyNotices(
        {
          organizationId: org,
          type: POLICY_NOTICE_TYPES.published,
          title: words.title,
          body: words.body,
          link: policyMemberPath(input.policyId),
          metadata: { policy_id: input.policyId, version_id: text(data.version_id), version_number: versionNumber },
        },
        asked,
        'publish',
      );
    }
    return {
      policyId: input.policyId,
      versionNumber,
      change,
      asked: asked.length,
      noticesSent: notices.sent,
      noticesFailed: notices.failed,
      noticesPending: notices.pending,
    };
  }

  /** Retires a published policy for good; a second retire answers the first. */
  async retire(policyId: string): Promise<{ retiredAt: string | null; already: boolean }> {
    assertMayManagePolicies(this.ctx);
    await assertMayWrite(this.ctx, POLICY_ADMIN_COPY.actAsReadOnly);
    const before = await this.get(policyId);
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_retire',
        () => this.ctx.supabase.rpc('org_policy_retire', { p_policy_id: policyId }),
        org,
      ),
    );
    const already = bool(data?.already);
    if (!already) {
      void audit(
        {
          event: 'policy.retired',
          entityType: 'policy',
          entityId: policyId,
          extra: { title: before.title, version_number: before.current?.versionNumber ?? null },
        },
        this.ctx,
      );
    }
    return { retiredAt: data ? text(data.retired_at) : null, already };
  }

  /**
   * Remind now: the database stamps first and answers who; then the audit
   * row; then one notice each, within its time, the rest after the answer
   * (review 8-web S2). A failed send is lost, never repeated.
   */
  async remindNow(policyId: string): Promise<PolicyRemindResult> {
    assertMayManagePolicies(this.ctx);
    await assertMayWrite(this.ctx, POLICY_ADMIN_COPY.actAsReadOnly);
    const before = await this.get(policyId);
    const org = this.ctx.organizationId;
    const data = record(
      await settleWrite(
        'org_policy_remind_now',
        () => this.ctx.supabase.rpc('org_policy_remind_now', { p_policy_id: policyId }),
        org,
      ),
    );
    if (!data) {
      report('org_policy_remind_now', 'bad_answer', org, 'error');
      throw new ServiceError('internal_error', 'org_policy_remind_now answered nothing');
    }
    if (data.reminded !== true) {
      if (data.reason === 'nobody_owed') return { reminded: false, reason: 'nobody_owed' };
      return { reminded: false, reason: 'too_soon', nextAllowedAt: text(data.next_allowed_at) };
    }
    // Each person once: the count the page shows is the people reminded.
    const recipients = Array.isArray(data.recipients)
      ? [...new Set(data.recipients.filter((u): u is string => typeof u === 'string' && u.length > 0))]
      : [];
    const title = str(data.title) ?? before.title;
    // The audit row before any reminder. Counts only, never a person.
    await audit(
      {
        event: 'policy.reminded',
        entityType: 'policy',
        entityId: policyId,
        extra: { title, version_number: intOf(data.version_number), recipients: recipients.length },
      },
      this.ctx,
    );
    const words = policyNotice(title, 'reminder');
    const notices = await sendPolicyNotices(
      {
        organizationId: org,
        type: POLICY_NOTICE_TYPES.reminder,
        title: words.title,
        body: words.body,
        link: policyMemberPath(policyId),
        metadata: { policy_id: policyId, version_id: text(data.version_id), remind_now: true },
      },
      recipients,
      'remind_now',
    );
    return {
      reminded: true,
      recipients: recipients.length,
      sent: notices.sent,
      failed: notices.failed,
      pending: notices.pending,
      nextAllowedAt: text(data.next_allowed_at),
    };
  }
}

/** The correction notice's words and link, for the daily job (one place). */
export function policyCorrectionNoticeFor(policyId: string, title: string) {
  return { ...policyCorrectionNotice(title), link: policyMemberPath(policyId), type: POLICY_NOTICE_TYPES.corrected };
}
