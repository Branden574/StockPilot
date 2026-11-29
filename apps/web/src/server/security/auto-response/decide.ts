import 'server-only';

import { after } from 'next/server';

import { env } from '@/lib/env';
import { reportError, type ErrorContext } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import {
  AUTO_RESPONSE_ADMIN_EMAILS_MOST,
  AUTO_RESPONSE_KIND_FACTS,
  autoResponseSignedPayload,
  autoResponseSignedTime,
  checkAutoResponseAsk,
  readAutoResponseDecideAnswer,
  readAutoResponseFollowupAnswer,
  readAutoResponseKindsRead,
  type AutoResponseAsk,
  type AutoResponseKind,
  type AutoResponseKindsRead,
  type AutoResponseWhyNot,
} from '@stockpilot/core';

import { isArmed } from './armed';
import { autoResponseAdminList, callAutoResponse, type AutoResponseCallFailure } from './calls';
import { autoResponseModeSignatureOk } from './mode-signature';

/**
 * THE ONE DECISION MODULE of automatic response (design 2.6; CONTRACT 4).
 * Every later automatic action passes through here and nowhere else. In this
 * release (S5-R1) NOTHING ACTS: no detector calls this module, every kind is
 * off in the database, the host setting is not armed, and the table of
 * enforcements below is empty, so even an "acted" answer applies nothing.
 *
 * A decision, in order:
 *   1. The ask's shape (core's checkAutoResponseAsk): kind, signal, target,
 *      params and life by fixed formats, the organization where the web must
 *      always name it. A bad ask is refused and nothing is sent.
 *   2. isArmed(): this deployment's host setting, read now.
 *   3. When armed, the kinds (platform_auto_response_kinds_read). A read kept
 *      from the last 30 seconds is used ONLY to say no (the kind is not on,
 *      or its on does not verify): a yes is always read again, so the cache
 *      can make a decision act less, never more.
 *   4. For a kind that is on: its signature over the text the database wrote
 *      (version 2, with the epoch now), which must be exactly core's text of
 *      the same fields, and the epoch it was set under must be the epoch now.
 *      Anything else: signature_ok false (the database then records
 *      signature_invalid and nothing acts).
 *   5. The web's half of the platform admin's exemption (design 2.5): the
 *      allowlist must be read and hold 1 to 20 addresses, and the target
 *      account's sign-in email must be read and not be on it. Anything that
 *      cannot be read: admin_clear false (the database then records
 *      cannot_tell). A preservation targets an organization and skips it.
 *   6. platform_auto_response_decide(ask, the allowlist, the web's view), on
 *      the primary by POST, with a time limit. A wait for its lock (55P03) or
 *      the time limit means "did not act"; for the two "not me" kinds one
 *      retry on 55P03 (they share the decisions' lock with every decision,
 *      requirement 16).
 *   7. Only on `acted`: the decision becomes an ActedDecision, kept in a
 *      module-private WeakSet that an enforcement checks, so a made-up object
 *      does nothing. All-off and the kind's mode are read again just before
 *      anything would be applied (requirement 6), then the kind's enforcement
 *      is looked up. THERE IS NONE IN THIS RELEASE: the outcome is recorded as
 *      apply_failed (enforcement unavailable) and reported.
 *   8. The outcome is recorded with platform_auto_response_followup, alone in
 *      its own call (requirement 17).
 *
 * Callers never wait on it: scheduleAutoResponseDecision runs it after the
 * response (after()), never inline on a sign-in path (requirement 4), and
 * drops it when there is no response to run after. It never throws.
 *
 * Reports (counts and fixed words only, each at most once an hour on an
 * instance): a refused or unreadable answer, a runaway (requirement 14), a
 * trip, an action with no enforcement. Never an id, an email or an address.
 */

/** decide's time limit. Its lock waits 2 s; the rest is the round trip. */
export const AUTO_RESPONSE_DECIDE_TIMEOUT_MS = 5_000;
/** The kinds read's and a follow-up's time limit. */
export const AUTO_RESPONSE_READ_TIMEOUT_MS = 3_000;
/** The account email read's time limit (the web's half of the exemption). */
export const AUTO_RESPONSE_ACCOUNT_TIMEOUT_MS = 3_000;
/** The longest a kinds read is kept, and only to say no (design 2.6 step 3). */
export const AUTO_RESPONSE_KINDS_CACHE_MS = 30_000;
/** A report of one kind on one instance, at most once in this long. */
const REPORT_EVERY_MS = 60 * 60 * 1000;

/* ───────────────────────────────── the acted gate ───────────────────────────────── */

declare const actedBrand: unique symbol;

/**
 * A decision the database answered `acted` for, made only here. An
 * enforcement takes one as its first parameter and checks
 * isActedDecision() before it does anything: an object of the same shape
 * made anywhere else is not in the set, and does nothing.
 */
export interface ActedDecision {
  readonly [actedBrand]: true;
  readonly responseId: string;
  readonly kind: AutoResponseKind;
  readonly expiresAt: string;
  /** The ask as the database took it (ids, a hash, fixed words). */
  readonly ask: Readonly<Record<string, unknown>>;
}

const ACTED = new WeakSet<object>();

/** True only for an ActedDecision this module made. */
export function isActedDecision(value: unknown): value is ActedDecision {
  return typeof value === 'object' && value !== null && ACTED.has(value);
}

/** What an enforcement answers: applied, or failed with one fixed word. */
type Enforcement = (decision: ActedDecision) => Promise<'applied' | 'failed'>;

/**
 * Each kind's enforcement (enforce/<kind>.ts, reached only from here). EMPTY
 * in this release: nothing can be applied. auto-response.guard.test.ts fails
 * when an entry is added without the review that adds its kind.
 */
const ENFORCEMENTS: Readonly<Partial<Record<AutoResponseKind, Enforcement>>> = Object.freeze({});

/* ───────────────────────────────── answers ───────────────────────────────── */

export type AutoResponseDecision =
  /** The ask was not of its shape (the web's check or the database's): nothing written. */
  | { status: 'refused'; word: string }
  /** No answer: a lock waited, the time ran out, the answer could not be read. Nothing acted. */
  | {
      status: 'did_not_act';
      why: AutoResponseCallFailure | 'unreadable';
    }
  /** The database decided not to act, and said why. */
  | {
      status: 'decided';
      outcome: 'would_have' | 'skipped';
      whyNot: AutoResponseWhyNot | null;
      responseId: string | null;
    }
  /** The database answered acted; what was applied (nothing, in this release). */
  | {
      status: 'acted';
      responseId: string;
      applied: false;
      why: 'stopped' | 'no_enforcement';
    };

/* ───────────────────────────────── reports ───────────────────────────────── */

const reported = new Map<string, number>();

function reportOnce(
  key: string,
  message: string,
  extra: ErrorContext['extra'],
  level: 'warning' | 'error',
): void {
  const now = Date.now();
  const last = reported.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return;
  reported.set(key, now);
  void reportError(new Error(message), { tag: `auto-response.${key.split(':')[0]}`, level, extra });
}

/* ───────────────────────────────── the kinds ───────────────────────────────── */

let kept: { at: number; read: AutoResponseKindsRead } | null = null;

/** For this module's tests: forget the kept read and the report times. */
export function __resetAutoResponseDecideForTests(): void {
  kept = null;
  reported.clear();
}

type AdminClient = ReturnType<typeof createAdminClient>;

async function readKinds(admin: AdminClient): Promise<AutoResponseKindsRead | null> {
  const call = await callAutoResponse(AUTO_RESPONSE_READ_TIMEOUT_MS, (signal) =>
    admin.rpc('platform_auto_response_kinds_read').abortSignal(signal),
  );
  if (!call.ok) return null;
  const read = readAutoResponseKindsRead(call.data);
  if (read !== null) kept = { at: Date.now(), read };
  return read;
}

/**
 * Whether `kind` is on with a signature this server made over the database's
 * text of its fields, set under the epoch now. All-off is the database's to
 * judge (its gate is first); this answers for the signature only.
 */
function onVerifies(read: AutoResponseKindsRead, kind: AutoResponseKind): boolean {
  const row = read.kinds.find((k) => k.kind === kind);
  if (!row || row.mode !== 'on') return false;
  if (read.clusterEpoch === null || row.modeEpoch !== read.clusterEpoch) return false;
  const changedAt = autoResponseSignedTime(row.modeChangedAt);
  if (changedAt === null || row.modeChangedBy === null || row.modeChangeId === null) return false;
  const text = autoResponseSignedPayload({
    kind,
    changedAt,
    actorUserId: row.modeChangedBy,
    changeId: row.modeChangeId,
    clusterEpoch: read.clusterEpoch,
  });
  if (text === null || row.signedPayload !== text) return false;
  return autoResponseModeSignatureOk({
    kind,
    payload: text,
    signature: row.modeSignature,
    changeId: row.modeChangeId,
  });
}

/** Step 3 and 4: the cache says no, or a fresh read says yes. */
async function signatureOk(admin: AdminClient, kind: AutoResponseKind): Promise<boolean> {
  if (kept !== null && Date.now() - kept.at < AUTO_RESPONSE_KINDS_CACHE_MS) {
    if (!onVerifies(kept.read, kind)) return false;
  }
  const fresh = await readKinds(admin);
  return fresh !== null && onVerifies(fresh, kind);
}

/* ───────────────────────────────── the admin's exemption ───────────────────────────────── */

/** Step 5: the web's half. False whenever anything cannot be read. */
async function adminClear(
  admin: AdminClient,
  kind: AutoResponseKind,
  ask: Record<string, unknown>,
  list: string[] | null,
): Promise<boolean> {
  if (AUTO_RESPONSE_KIND_FACTS[kind].preservation) return true;
  if (list === null || list.length < 1 || list.length > AUTO_RESPONSE_ADMIN_EMAILS_MOST) {
    return false;
  }
  const user = ask.target_user_id;
  if (typeof user !== 'string') {
    // A source: the database checks the admin's networks (a noted row of
    // that day, or cannot_tell); the web holds none of its own yet.
    return AUTO_RESPONSE_KIND_FACTS[kind].target === 'source';
  }
  const read = await callAutoResponse(AUTO_RESPONSE_ACCOUNT_TIMEOUT_MS, () =>
    admin.auth.admin.getUserById(user),
  );
  if (!read.ok) return false;
  const found = (read.data as { user?: { email?: unknown } | null } | null)?.user;
  if (found === null || found === undefined) return false;
  const email = found.email;
  // No email to compare is not an admin: the allowlist is of addresses.
  if (typeof email === 'string' && list.includes(email.trim().toLowerCase())) return false;
  return true;
}

/* ───────────────────────────────── the decision ───────────────────────────────── */

async function callDecide(
  admin: AdminClient,
  args: Record<string, unknown>,
): ReturnType<typeof callAutoResponse> {
  return callAutoResponse(AUTO_RESPONSE_DECIDE_TIMEOUT_MS, (signal) =>
    admin.rpc('platform_auto_response_decide', args).abortSignal(signal),
  );
}

/** Records what became of an acted decision: one call of its own. Never throws. */
async function followup(admin: AdminClient, responseId: string, detail: Record<string, unknown>) {
  const call = await callAutoResponse(AUTO_RESPONSE_READ_TIMEOUT_MS, (signal) =>
    admin
      .rpc('platform_auto_response_followup', {
        p_response_id: responseId,
        p_step: 'apply_failed',
        p_detail: detail,
      })
      .abortSignal(signal),
  );
  if (!call.ok || readAutoResponseFollowupAnswer(call.data)?.recorded !== true) {
    reportOnce(
      'followup:failed',
      'An automatic response follow-up was not recorded',
      {},
      'warning',
    );
  }
}

/**
 * Step 7: an acted decision. All-off and the kind's mode are read again
 * first; then the kind's enforcement, of which there is none in this release.
 */
async function handleActed(
  admin: AdminClient,
  kind: AutoResponseKind,
  responseId: string,
  expiresAt: string,
  ask: Record<string, unknown>,
): Promise<AutoResponseDecision> {
  const decision = Object.freeze({ responseId, kind, expiresAt, ask: Object.freeze({ ...ask }) });
  ACTED.add(decision);

  const now = await readKinds(admin);
  if (now === null || now.state.allOff || !onVerifies(now, kind) || !isArmed()) {
    await followup(admin, responseId, { stopped: true });
    return { status: 'acted', responseId, applied: false, why: 'stopped' };
  }

  const enforce = ENFORCEMENTS[kind];
  if (enforce === undefined) {
    await followup(admin, responseId, { enforcement: 'unavailable' });
    reportOnce(
      `acted_without_enforcement:${kind}`,
      'An automatic response decision acted, and its kind has no enforcement in this release',
      { kind },
      'error',
    );
    return { status: 'acted', responseId, applied: false, why: 'no_enforcement' };
  }
  // Unreachable while ENFORCEMENTS is empty. The release that adds an
  // enforcement adds its applied/apply_failed recording here, with its review.
  await followup(admin, responseId, { enforcement: 'unavailable' });
  return { status: 'acted', responseId, applied: false, why: 'no_enforcement' };
}

/**
 * One decision, now. NOT EXPORTED (review M3): the only way in is
 * scheduleAutoResponseDecision, which runs it after the response, so no
 * caller can run it inline on a sign-in path. auto-response.guard.test.ts
 * pins this module's exports and the names each importer may take from it.
 * Never throws.
 */
async function decideNow(raw: AutoResponseAsk): Promise<AutoResponseDecision> {
  const checked = checkAutoResponseAsk(raw, Date.now());
  if (!checked.ok) {
    reportOnce(
      `refused:${checked.refused}`,
      'An automatic response ask was refused by the web',
      { word: checked.refused },
      'warning',
    );
    return { status: 'refused', word: checked.refused };
  }
  const kind = checked.ask.kind as AutoResponseKind;

  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    reportOnce('unavailable', 'Automatic response could not reach the database', {}, 'warning');
    return { status: 'did_not_act', why: 'error' };
  }

  const armed = isArmed();
  const signature = armed ? await signatureOk(admin, kind) : false;
  const list = autoResponseAdminList(() => env.STOCKPILOT_PLATFORM_ADMIN_EMAILS);
  const clear = await adminClear(admin, kind, checked.ask, list);

  const args = {
    p_ask: checked.ask,
    p_admin_emails: list,
    p_web: { armed, signature_ok: signature, admin_clear: clear, skip: checked.skip },
  };
  let call = await callDecide(admin, args);
  // The two "not me" kinds share the decisions' lock with every decision:
  // one more try on a wait (CONTRACT 4, requirement 16). Never more.
  if (!call.ok && call.failure === 'busy' && AUTO_RESPONSE_KIND_FACTS[kind].pool === 'own') {
    call = await callDecide(admin, args);
  }
  if (!call.ok) {
    if (call.failure !== 'busy' && call.failure !== 'timeout') {
      reportOnce(
        `call_failed:${call.code}`,
        'An automatic response decision could not be asked',
        { code: call.code },
        'warning',
      );
    }
    return { status: 'did_not_act', why: call.failure };
  }

  const answer = readAutoResponseDecideAnswer(call.data);
  if (answer === null) {
    reportOnce(
      'unreadable',
      'An automatic response decision answered in a shape this build does not read',
      {},
      'error',
    );
    return { status: 'did_not_act', why: 'unreadable' };
  }
  if (answer.refused !== null) {
    reportOnce(
      `refused:${answer.refused}`,
      'An automatic response ask was refused by the database',
      { word: answer.refused },
      'warning',
    );
    return { status: 'refused', word: answer.refused };
  }
  if (answer.runaway) {
    reportOnce(`runaway:${kind}`, 'Automatic response met a runaway limit', { kind }, 'error');
  }
  if (answer.tripped !== null) {
    reportOnce(
      `tripped:${kind}`,
      'Automatic response stopped a kind at its limit',
      { kind, cap: answer.tripped },
      'error',
    );
  }
  if (answer.outcome === 'acted') {
    return handleActed(admin, kind, answer.responseId!, answer.expiresAt!, checked.ask);
  }
  return {
    status: 'decided',
    outcome: answer.outcome === 'would_have' ? 'would_have' : 'skipped',
    whyNot: answer.whyNot,
    responseId: answer.responseId,
  };
}

/**
 * THE WAY A DETECTOR ASKS FOR A DECISION, and the only export that decides:
 * after the response, never inline (CONTRACT 4, requirement 4). When there is
 * no response to run after (a call outside a request), the decision is
 * dropped and reported: it never runs on the caller's path. Returns at once;
 * never throws. (The work handed to after() resolves with the decision, which
 * after() ignores; this module's tests read it there.)
 */
export function scheduleAutoResponseDecision(ask: AutoResponseAsk): void {
  try {
    after(() =>
      decideNow(ask).catch((): AutoResponseDecision => {
        reportOnce('threw', 'An automatic response decision failed', {}, 'warning');
        return { status: 'did_not_act', why: 'error' };
      }),
    );
  } catch {
    reportOnce(
      'not_scheduled',
      'An automatic response decision had no response to run after',
      {},
      'warning',
    );
  }
}
