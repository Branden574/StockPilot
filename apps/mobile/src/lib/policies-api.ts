import {
  isPolicyAckMethod,
  isPolicyKind,
  isPolicyStatus,
  POLICY_TEXT_HASH_RE,
  type PolicyAckMethod,
  type PolicyKind,
  type PolicyStatus,
} from '@stockpilot/core';

import { api, ApiError } from './api';
import { OutboxSessionChangedError } from './outbox-scope';

/**
 * POLICY SIGN-OFF ON THE PHONE (security tools part 8): thin typed wrappers
 * over the three Bearer routes under /api/v1/policies (the web's
 * app/api/v1/policies, PHONE-BRIEF.md). The shapes mirror the routes' answers
 * (apps/web/src/app/api/v1/policies/http.ts listEntryJson and textJson) field
 * for field, and every answer is checked before a screen sees it: a field of
 * the wrong type makes the whole answer "could not check", never a guess.
 *
 * The screens decide by status and `details.reason` (or `details.refusal`),
 * never by the message words (PHONE-BRIEF.md). A 503 is never "no policies".
 *
 * What a read answers:
 *   ok              the list or the policy
 *   offline         no answer, and the phone says it has no connection
 *   could_not_check no answer (a timeout, a dropped connection), a 5xx, a
 *                   503 check_failed, or an answer that is not the route's
 *   not_found       404 (another workspace, a draft, a version the member
 *                   did not acknowledge: one answer for all) or 400 (an id or
 *                   version that is not valid)
 *   signed_out      401 (signed out, or the session owes its second step)
 *   authenticator   403 mfa_required (the set-up hold covers it)
 *
 * PURE but for api(): no react-native import, so node runs it.
 */

/* ───────────────────────────── shapes ───────────────────────────── */

export interface MobilePolicyListEntry {
  policyId: string;
  kind: PolicyKind;
  status: Extract<PolicyStatus, 'published' | 'retired'>;
  /** RAW, exactly as stored: shown as plain text, never parsed. */
  title: string;
  versionNumber: number;
  needsAcknowledgement: boolean;
  publishedAt: string;
  owed: boolean;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  acknowledgedVersionNumber: number | null;
  acknowledgedMethod: PolicyAckMethod | null;
  correctedSinceAcknowledged: boolean;
  lastCorrectedAt: string | null;
}

export interface MobilePolicyList {
  organizationId: string;
  owedCount: number;
  policies: MobilePolicyListEntry[];
}

export interface MobilePolicyText {
  policyId: string;
  kind: PolicyKind;
  status: Extract<PolicyStatus, 'published' | 'retired'>;
  versionId: string;
  versionNumber: number;
  currentVersionNumber: number;
  isCurrent: boolean;
  needsAcknowledgement: boolean;
  publishedAt: string;
  /** RAW, exactly as stored. */
  title: string;
  /** RAW, exactly as stored: drawn only through core's parsePolicyText. */
  body: string;
  /** The hash that came WITH these words; sent back unchanged with "I have read and agree". */
  textHash: string;
  format: 'policy-text-1';
  owed: boolean;
  /** owed && isCurrent && published. NOT the whole answer: the device's own check comes on top (policy-view.ts). */
  canAcknowledge: boolean;
  myAcknowledgementOfThisVersion: { acknowledgedAt: string; method: PolicyAckMethod } | null;
  acknowledgedInCurrentRound: boolean;
  acknowledgedVersionNumber: number | null;
  acknowledgedAt: string | null;
  acknowledgedMethod: PolicyAckMethod | null;
  correctedSinceAcknowledged: boolean;
  lastCorrectedAt: string | null;
}

export interface MobilePolicyRead {
  organizationId: string;
  policy: MobilePolicyText;
}

export interface MobilePolicyAcknowledgement {
  acknowledgementId: string;
  policyId: string;
  versionId: string;
  versionNumber: number;
  acknowledgedAt: string;
  method: PolicyAckMethod;
  already: boolean;
}

/* ───────────────────────────── checking an answer ───────────────────────────── */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A version number as the route takes it: 1 to 999999. */
const VERSION_RE = /^[1-9][0-9]{0,5}$/;

export function isPolicyId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** `?version=` as the route takes it, or null (the current text). */
export function policyVersionParam(raw: unknown): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && VERSION_RE.test(v) ? Number(v) : null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const isIso = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));
const strOrNull = (v: unknown): v is string | null => v === null || isIso(v);
const intOrNull = (v: unknown): v is number | null => v === null || isPosInt(v);
const methodOrNull = (v: unknown): v is PolicyAckMethod | null => v === null || isPolicyAckMethod(v);
const shownStatus = (v: unknown): v is 'published' | 'retired' =>
  isPolicyStatus(v) && v !== 'draft';

/** One list entry, or null when any field is not the route's. */
export function parsePolicyListEntry(v: unknown): MobilePolicyListEntry | null {
  if (!isObj(v)) return null;
  if (
    !isPolicyId(v.policyId) ||
    !isPolicyKind(v.kind) ||
    !shownStatus(v.status) ||
    !isStr(v.title) ||
    !isPosInt(v.versionNumber) ||
    !isBool(v.needsAcknowledgement) ||
    !isIso(v.publishedAt) ||
    !isBool(v.owed) ||
    !isBool(v.acknowledged) ||
    !strOrNull(v.acknowledgedAt) ||
    !intOrNull(v.acknowledgedVersionNumber) ||
    !methodOrNull(v.acknowledgedMethod) ||
    !isBool(v.correctedSinceAcknowledged) ||
    !strOrNull(v.lastCorrectedAt)
  ) {
    return null;
  }
  return {
    policyId: v.policyId,
    kind: v.kind,
    status: v.status,
    title: v.title,
    versionNumber: v.versionNumber,
    needsAcknowledgement: v.needsAcknowledgement,
    publishedAt: v.publishedAt,
    owed: v.owed,
    acknowledged: v.acknowledged,
    acknowledgedAt: v.acknowledgedAt,
    acknowledgedVersionNumber: v.acknowledgedVersionNumber,
    acknowledgedMethod: v.acknowledgedMethod,
    correctedSinceAcknowledged: v.correctedSinceAcknowledged,
    lastCorrectedAt: v.lastCorrectedAt,
  };
}

/** GET /api/v1/policies's answer, or null when it is not the route's. */
export function parsePolicyList(v: unknown): MobilePolicyList | null {
  if (!isObj(v) || !isPolicyId(v.organizationId) || !Array.isArray(v.policies)) return null;
  if (typeof v.owedCount !== 'number' || !Number.isInteger(v.owedCount) || v.owedCount < 0) return null;
  const policies: MobilePolicyListEntry[] = [];
  for (const raw of v.policies) {
    const entry = parsePolicyListEntry(raw);
    if (!entry) return null;
    policies.push(entry);
  }
  return { organizationId: v.organizationId, owedCount: v.owedCount, policies };
}

function parseMyAcknowledgement(v: unknown): MobilePolicyText['myAcknowledgementOfThisVersion'] | undefined {
  if (v === null) return null;
  if (!isObj(v) || !isIso(v.acknowledgedAt) || !isPolicyAckMethod(v.method)) return undefined;
  return { acknowledgedAt: v.acknowledgedAt, method: v.method };
}

/** GET /api/v1/policies/<id>'s answer, or null when it is not the route's. */
export function parsePolicyRead(v: unknown): MobilePolicyRead | null {
  if (!isObj(v) || !isPolicyId(v.organizationId) || !isObj(v.policy)) return null;
  const p = v.policy;
  const mine = parseMyAcknowledgement(p.myAcknowledgementOfThisVersion);
  if (
    mine === undefined ||
    !isPolicyId(p.policyId) ||
    !isPolicyKind(p.kind) ||
    !shownStatus(p.status) ||
    !isPolicyId(p.versionId) ||
    !isPosInt(p.versionNumber) ||
    !isPosInt(p.currentVersionNumber) ||
    !isBool(p.isCurrent) ||
    !isBool(p.needsAcknowledgement) ||
    !isIso(p.publishedAt) ||
    !isStr(p.title) ||
    !isStr(p.body) ||
    !isStr(p.textHash) ||
    !POLICY_TEXT_HASH_RE.test(p.textHash) ||
    p.format !== 'policy-text-1' ||
    !isBool(p.owed) ||
    !isBool(p.canAcknowledge) ||
    !isBool(p.acknowledgedInCurrentRound) ||
    !intOrNull(p.acknowledgedVersionNumber) ||
    !strOrNull(p.acknowledgedAt) ||
    !methodOrNull(p.acknowledgedMethod) ||
    !isBool(p.correctedSinceAcknowledged) ||
    !strOrNull(p.lastCorrectedAt)
  ) {
    return null;
  }
  return {
    organizationId: v.organizationId,
    policy: {
      policyId: p.policyId,
      kind: p.kind,
      status: p.status,
      versionId: p.versionId,
      versionNumber: p.versionNumber,
      currentVersionNumber: p.currentVersionNumber,
      isCurrent: p.isCurrent,
      needsAcknowledgement: p.needsAcknowledgement,
      publishedAt: p.publishedAt,
      title: p.title,
      body: p.body,
      textHash: p.textHash,
      format: 'policy-text-1',
      owed: p.owed,
      canAcknowledge: p.canAcknowledge,
      myAcknowledgementOfThisVersion: mine,
      acknowledgedInCurrentRound: p.acknowledgedInCurrentRound,
      acknowledgedVersionNumber: p.acknowledgedVersionNumber,
      acknowledgedAt: p.acknowledgedAt,
      acknowledgedMethod: p.acknowledgedMethod,
      correctedSinceAcknowledged: p.correctedSinceAcknowledged,
      lastCorrectedAt: p.lastCorrectedAt,
    },
  };
}

/** POST .../acknowledge's answer, or null when it is not the route's. */
export function parseAcknowledgement(v: unknown): MobilePolicyAcknowledgement | null {
  if (!isObj(v) || !isObj(v.acknowledgement)) return null;
  const a = v.acknowledgement;
  if (
    !isPolicyId(a.acknowledgementId) ||
    !isPolicyId(a.policyId) ||
    !isPolicyId(a.versionId) ||
    !isPosInt(a.versionNumber) ||
    !isIso(a.acknowledgedAt) ||
    !isPolicyAckMethod(a.method) ||
    !isBool(a.already)
  ) {
    return null;
  }
  return {
    acknowledgementId: a.acknowledgementId,
    policyId: a.policyId,
    versionId: a.versionId,
    versionNumber: a.versionNumber,
    acknowledgedAt: a.acknowledgedAt,
    method: a.method,
    already: a.already,
  };
}

/* ───────────────────────────── reading ───────────────────────────── */

export type PolicyReadFailure =
  | { state: 'offline' }
  | { state: 'could_not_check' }
  | { state: 'not_found' }
  | { state: 'signed_out' }
  | { state: 'authenticator' };

export type PolicyListResult = { state: 'ok'; value: MobilePolicyList } | PolicyReadFailure;
export type PolicyTextResult = { state: 'ok'; value: MobilePolicyRead } | PolicyReadFailure;

/** The reason a refusal carries (`details.reason`), or null. */
function reasonOf(e: ApiError): string | null {
  const d = e.details;
  return isObj(d) && isStr(d.reason) ? d.reason : null;
}

/** The database's refusal word (`details.refusal`), or null. */
function refusalOf(e: ApiError): string | null {
  const d = e.details;
  return isObj(d) && isStr(d.refusal) ? d.refusal : null;
}

/**
 * A failed read, by status and reason. Anything that is not an answer from
 * the route (no answer, a timeout, a body that did not parse) is offline when
 * the phone says it has no connection, else could_not_check.
 */
export function readFailure(e: unknown, offline: boolean): PolicyReadFailure {
  if (!(e instanceof ApiError)) return offline ? { state: 'offline' } : { state: 'could_not_check' };
  if (e.status === 401) return { state: 'signed_out' };
  if (e.status === 403 && reasonOf(e) === 'mfa_required') return { state: 'authenticator' };
  if (e.status === 404 || e.status === 400) return { state: 'not_found' };
  // An owner or admin who opened a draft id or a missing version (409
  // policy_not_published / policy_version_not_found): the same as a member's 404.
  if (e.status === 409) {
    const refusal = refusalOf(e);
    if (refusal === 'policy_not_published' || refusal === 'policy_version_not_found') {
      return { state: 'not_found' };
    }
  }
  return { state: 'could_not_check' };
}

export interface PolicyReadDeps {
  /** Whether the phone says it has no connection right now (expo-network, read by the caller). */
  offline: () => boolean;
}

export async function readPolicyList(deps: PolicyReadDeps): Promise<PolicyListResult> {
  try {
    const raw = await api<unknown>('/api/v1/policies');
    const value = parsePolicyList(raw);
    return value ? { state: 'ok', value } : { state: 'could_not_check' };
  } catch (e) {
    return readFailure(e, deps.offline());
  }
}

/** The path of one policy's read: `/api/v1/policies/<id>`, with `?version=<n>` for an acknowledged version. */
export function policyReadPath(policyId: string, version: number | null): string {
  return `/api/v1/policies/${encodeURIComponent(policyId)}${version === null ? '' : `?version=${version}`}`;
}

export async function readPolicy(
  policyId: string,
  version: number | null,
  deps: PolicyReadDeps,
): Promise<PolicyTextResult> {
  // A malformed id or version never reaches the server (it would answer 400).
  if (!isPolicyId(policyId)) return { state: 'not_found' };
  try {
    const raw = await api<unknown>(policyReadPath(policyId, version));
    const value = parsePolicyRead(raw);
    if (!value || value.policy.policyId.toLowerCase() !== policyId.toLowerCase()) {
      return { state: 'could_not_check' };
    }
    return { state: 'ok', value };
  } catch (e) {
    return readFailure(e, deps.offline());
  }
}

/* ───────────────────────────── acknowledging ───────────────────────────── */

/** Exactly the body the route takes (extra keys are refused). */
export interface PolicyAcknowledgeBody {
  versionId: string;
  textHash: string;
  cannotShowEveryCharacter: false;
}

/**
 * What happened to "I have read and agree":
 *   saved          recorded (or recorded before: `already`)
 *   not_sent       nothing left the phone: offline, or the session is no
 *                  longer the account whose screen this is
 *   answer_lost    it left and no answer came back: it may have been saved
 *   reload         the words changed (a new version or a correction): read
 *                  the policy again and show the new words; never resend
 *                  the old hash
 *   step_up        403 aal2_required: the second sign-in step first, then send again
 *   signed_out     401
 *   retry          nothing was saved, and trying again may work: 409
 *                  could_not_check or busy, 429, 503 (a 500 may come after
 *                  the write: answer_lost)
 *   refused        nothing was saved, and trying again will not help: the
 *                  words are core's for the refusal
 */
export type PolicyAcknowledgeOutcome =
  | { kind: 'saved'; acknowledgement: MobilePolicyAcknowledgement }
  | { kind: 'not_sent'; why: 'offline' | 'session_changed' }
  | { kind: 'answer_lost' }
  | { kind: 'reload'; refusal: 'policy_version_not_current' | 'policy_text_changed' }
  | { kind: 'step_up' }
  | { kind: 'signed_out' }
  | { kind: 'retry'; why: 'could_not_check' | 'busy' | 'rate_limited' }
  | {
      kind: 'refused';
      why:
        | 'act_as_read_only'
        | 'authenticator'
        | 'not_allowed'
        | 'retired'
        | 'not_published'
        | 'cannot_show_all'
        | 'bad_request';
    };

/** A refused acknowledgement, by status, `details.reason` and `details.refusal`. */
export function acknowledgeFailure(e: ApiError): PolicyAcknowledgeOutcome {
  const reason = reasonOf(e);
  const refusal = refusalOf(e);
  if (e.status === 401) return { kind: 'signed_out' };
  if (e.status === 400) return { kind: 'refused', why: 'bad_request' };
  if (e.status === 403) {
    if (reason === 'aal2_required') return { kind: 'step_up' };
    if (reason === 'mfa_required') return { kind: 'refused', why: 'authenticator' };
    if (reason === 'policy_act_as_read_only') return { kind: 'refused', why: 'act_as_read_only' };
    return { kind: 'refused', why: 'not_allowed' };
  }
  if (e.status === 404) return { kind: 'refused', why: 'not_allowed' };
  if (e.status === 409) {
    if (refusal === 'policy_version_not_current' || refusal === 'policy_text_changed') {
      return { kind: 'reload', refusal };
    }
    if (refusal === 'policy_retired') return { kind: 'refused', why: 'retired' };
    if (refusal === 'policy_not_published') return { kind: 'refused', why: 'not_published' };
    if (reason === 'cannot_show_all') return { kind: 'refused', why: 'cannot_show_all' };
    if (reason === 'busy') return { kind: 'retry', why: 'busy' };
    return { kind: 'retry', why: 'could_not_check' };
  }
  if (e.status === 429) return { kind: 'retry', why: 'rate_limited' };
  // A 503 is answered before anything is written (a check that could not be
  // made). Any other server failure can come after the database took the
  // acknowledgement (its answer could not be read back): it may have been
  // saved, so it is said as an answer that did not arrive, never "nothing
  // was saved".
  if (e.status === 503) return { kind: 'retry', why: 'could_not_check' };
  if (e.status >= 500) return { kind: 'answer_lost' };
  return { kind: 'refused', why: 'not_allowed' };
}

export interface PolicyAcknowledgeDeps {
  offline: () => boolean;
  /** The account whose screen this is: api() refuses to send under any other session. */
  userId: string;
}

/**
 * Sends "I have read and agree" for the words a screen drew. `body` comes
 * from policy-view.ts acknowledgeBody, which builds one only when the device's
 * own check found every character showable; there is no other way to build
 * one here. `organizationId` is the workspace the words were read in.
 */
export async function acknowledgePolicy(
  policyId: string,
  organizationId: string,
  body: PolicyAcknowledgeBody,
  deps: PolicyAcknowledgeDeps,
): Promise<PolicyAcknowledgeOutcome> {
  if (deps.offline()) return { kind: 'not_sent', why: 'offline' };
  // The one value this function refuses to send whatever the caller built
  // (the route records nothing for true; the phone never asks it to).
  if (body.cannotShowEveryCharacter !== false) return { kind: 'refused', why: 'cannot_show_all' };
  try {
    const raw = await api<unknown>(`/api/v1/policies/${encodeURIComponent(policyId)}/acknowledge`, {
      method: 'POST',
      body: {
        versionId: body.versionId,
        textHash: body.textHash,
        cannotShowEveryCharacter: false,
      },
      orgId: organizationId,
      asUserId: deps.userId,
    });
    const acknowledgement = parseAcknowledgement(raw);
    // An answer that is not the route's: the request reached the server, so
    // it may have been saved. Check again reads the policy, which says.
    return acknowledgement ? { kind: 'saved', acknowledgement } : { kind: 'answer_lost' };
  } catch (e) {
    if (e instanceof OutboxSessionChangedError) return { kind: 'not_sent', why: 'session_changed' };
    if (e instanceof ApiError) return acknowledgeFailure(e);
    // No answer: the request may have reached the server.
    return { kind: 'answer_lost' };
  }
}
