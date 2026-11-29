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
  isAutoResponseKind,
  readAutoResponseDecideAnswer,
  readAutoResponseFollowupAnswer,
  readAutoResponseKindsRead,
  type AutoResponseAsk,
  type AutoResponseAskCheck,
  type AutoResponseKind,
  type AutoResponseKindsRead,
  type AutoResponseMode,
  type AutoResponseWhyNot,
} from '@stockpilot/core';

import { isArmed } from './armed';
import {
  autoResponseAdminList,
  autoResponseAdminListMalformed,
  callAutoResponse,
  type AutoResponseCallFailure,
} from './calls';
import { autoResponseModeSignatureOk } from './mode-signature';
import { readAccountOrganization, readRestorePointBefore } from './targets';

/**
 * THE ONE DECISION MODULE of automatic response (design 2.6; CONTRACT 4).
 * Every later automatic action passes through here and nowhere else. NOTHING
 * ACTS: every kind is off in the database until the owner taps it to record
 * only, the host setting is not armed, and the table of enforcements below is
 * empty, so even an "acted" answer applies nothing.
 *
 * Release S5-R3a wires the first detectors to it, each through
 * scheduleAutoResponseDecision alone (auto-response.guard.test.ts pins each
 * caller and the one name it takes): the passkey detector, a sign-in's new
 * device or country, the export limiter's refusal, a mass delete or archive,
 * and a member's own "this was not me". What they add is a decision after
 * the response and, for a kind in record only, a row in the record.
 *
 * A decision, in order:
 *   1. The ask's shape (core's checkAutoResponseAsk): kind, signal, target,
 *      params and life by fixed formats, the organization where the web must
 *      always name it. A bad ask is refused and nothing is sent.
 *   2. Whether its kind is off (kindModeNow): the kinds are read at most once
 *      in AUTO_RESPONSE_KINDS_CACHE_MS on an instance, and a read that failed
 *      is not tried again for as long. An off kind, or kinds that cannot be
 *      read, end the decision here: nothing else is read and the database is
 *      not asked (the database itself writes nothing for an off kind). So a
 *      detector whose kinds are all off costs at most one kinds read in that
 *      time on an instance, after the response, and nothing more.
 *   3. What the detector could not know without a read (targets.ts): the
 *      account's organization from its current memberships, the restore
 *      point to keep. None to keep, or a read that failed: not asked.
 *   4. isArmed(): this deployment's host setting, read now.
 *   5. When armed, the kinds again. A read kept from the last 30 seconds is
 *      used ONLY to say no (the kind is not on, or its on does not verify).
 *      A yes comes from a read made for this decision: the one step 2 made
 *      when the kept read was stale, else a fresh one. So the cache can make
 *      a decision act less, never more; and the database reads the mode again
 *      under its lock, and an acted decision is read again before anything
 *      is applied.
 *   6. For a kind that is on: its signature over the text the database wrote
 *      (version 2, with the epoch now), which must be exactly core's text of
 *      the same fields, and the epoch it was set under must be the epoch now.
 *      Anything else: signature_ok false (the database then records
 *      signature_invalid and nothing acts).
 *   7. The web's half of the platform admin's exemption (design 2.5): the
 *      allowlist must be read and hold 1 to 20 addresses, each of an
 *      address's shape (an entry that is not one ends the decision before
 *      anything else is read, with no database call, as the database would
 *      answer cannot_tell), and the target account's sign-in email must be
 *      read and not be on it. Anything that
 *      cannot be read: admin_clear false (the database then records
 *      cannot_tell). A preservation targets an organization and skips it.
 *      The same account read says whether the account has a second step: a
 *      kind whose action asks for the code is passed the skip
 *      no_second_factor without one (design 4.2).
 *   8. platform_auto_response_decide(ask, the allowlist, the web's view), on
 *      the primary by POST, with a time limit. A wait for its lock (55P03) or
 *      the time limit means "did not act"; for the two "not me" kinds one
 *      retry on 55P03 (they share the decisions' lock with every decision,
 *      requirement 16), and when the database could not take the
 *      organization (org_mismatch, or cannot_tell with the web's half
 *      clear), the account's memberships are read again and the decision
 *      asked once more.
 *   9. Only on `acted`: the decision becomes an ActedDecision, kept in a
 *      module-private WeakSet that an enforcement checks, so a made-up object
 *      does nothing. All-off and the kind's mode are read again just before
 *      anything would be applied (requirement 6), then the kind's enforcement
 *      is looked up. THERE IS NONE IN THIS RELEASE: the outcome is recorded as
 *      apply_failed (enforcement unavailable) and reported.
 *  10. The outcome is recorded with platform_auto_response_followup, alone in
 *      its own call (requirement 17).
 *
 * Callers never wait on it: scheduleAutoResponseDecision runs it after the
 * response (after()), never inline on a sign-in path (requirement 4), and
 * drops it when there is no response to run after. It never throws.
 *
 * Reports (counts and fixed words only, each at most once an hour on an
 * instance): a refused or unreadable answer, a runaway (requirement 14), a
 * trip, an action with no enforcement, kinds or a target that could not be
 * read. Never an id, an email or an address.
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

/* ───────────────────────────────── the ask ───────────────────────────────── */

/**
 * What a detector hands scheduleAutoResponseDecision: core's ask, or core's
 * ask with one part named instead of read, which this module reads when the
 * decision runs (after the response, and only for a kind that is not off),
 * so the detector adds no read of its own:
 *   - organizationFromAccount (a kind whose organization is the account's:
 *     I1, E4, H2): the target account's organization from its CURRENT
 *     accepted memberships (targets.ts), never the alert's or a viewer's.
 *     The ask then names no organization. An account in none is asked with
 *     none, which the database counts in its bucket of none.
 *   - restorePointBefore (keep_restore_point): the organization's newest
 *     restore point made before this time (ISO). The ask then names no
 *     object. With none, the decision is not asked: there is nothing to keep.
 *     restorePointFallbackBefore (only with it) is a second cut-off, tried
 *     only when the organization has no restore point before the first.
 */
export type AutoResponseDetectorAsk = AutoResponseAsk & {
  organizationFromAccount?: true;
  restorePointBefore?: string;
  restorePointFallbackBefore?: string;
};

/** Stands in for a part not read yet, only to check the rest of the ask's shape. Never sent. */
const NOT_READ_YET = '00000000-0000-4000-8000-000000000000';

interface SplitAsk {
  base: AutoResponseAsk;
  organizationFromAccount: boolean;
  restorePointBefore: string | null;
  restorePointFallbackBefore: string | null;
}

/** The detector's ask without its named parts, or the refusal word when they do not fit the kind. */
function splitAsk(raw: AutoResponseDetectorAsk): { ok: true; split: SplitAsk } | {
  ok: false;
  refused: 'not_an_ask' | 'not_a_target';
} {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, refused: 'not_an_ask' };
  }
  const { organizationFromAccount, restorePointBefore, restorePointFallbackBefore, ...base } = raw;
  const facts = isAutoResponseKind(base.kind) ? AUTO_RESPONSE_KIND_FACTS[base.kind] : null;
  const fromAccount = organizationFromAccount !== undefined;
  const before = restorePointBefore !== undefined;
  if (fromAccount) {
    const accountsOwn =
      facts !== null && !facts.preservation && facts.target !== 'source' && facts.organizationRequired;
    if (organizationFromAccount !== true || !accountsOwn || base.targetOrgId != null) {
      return { ok: false, refused: 'not_a_target' };
    }
  }
  if (before) {
    if (
      base.kind !== 'keep_restore_point' ||
      typeof restorePointBefore !== 'string' ||
      !Number.isFinite(Date.parse(restorePointBefore)) ||
      base.targetObjectId != null
    ) {
      return { ok: false, refused: 'not_a_target' };
    }
  }
  if (restorePointFallbackBefore !== undefined) {
    if (!before || !Number.isFinite(Date.parse(restorePointFallbackBefore))) {
      return { ok: false, refused: 'not_a_target' };
    }
  }
  return {
    ok: true,
    split: {
      base,
      restorePointFallbackBefore:
        restorePointFallbackBefore !== undefined
          ? new Date(Date.parse(restorePointFallbackBefore)).toISOString()
          : null,
      organizationFromAccount: fromAccount,
      restorePointBefore: before ? new Date(Date.parse(restorePointBefore!)).toISOString() : null,
    },
  };
}

/* ───────────────────────────────── answers ───────────────────────────────── */

export type AutoResponseDecision =
  /** The ask was not of its shape (the web's check or the database's): nothing written. */
  | { status: 'refused'; word: string }
  /**
   * The database was not asked: the kind is off, the kinds or a part of the
   * target could not be read, there is no restore point to keep, or the
   * platform admin allowlist holds an entry the database would not take
   * (cannot_tell, which asking again cannot change). Nothing acted and
   * nothing was recorded.
   */
  | {
      status: 'not_asked';
      why:
        | 'kind_off'
        | 'kinds_unreadable'
        | 'target_unreadable'
        | 'no_restore_point'
        | 'cannot_tell';
    }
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

/**
 * ONE state per server instance. A production build can put this module in
 * more than one chunk (a server action's and a route handler's), and each
 * copy evaluates it again; with the state in module variables each copy kept
 * its own read of the kinds and its own report times. The state is kept on
 * globalThis under a registered symbol instead, so every copy in the instance
 * reads and writes the same one (decide.shared-state.test.ts).
 */
type DecideState = {
  /** When each report was last made, for the once-an-hour limit. */
  reported: Map<string, number>;
  kept: { at: number; read: AutoResponseKindsRead } | null;
  /** When the last read for kindModeNow failed: for the cache's life it is not tried again. */
  failedAt: number | null;
  /** The read kindModeNow started, shared by the decisions that start while it runs. */
  reading: Promise<AutoResponseKindsRead | null> | null;
};

const DECIDE_STATE = Symbol.for('stockpilot.autoResponse.decideState.v1');
const state: DecideState = ((globalThis as { [DECIDE_STATE]?: DecideState })[DECIDE_STATE] ??= {
  reported: new Map(),
  kept: null,
  failedAt: null,
  reading: null,
});

function reportOnce(
  key: string,
  message: string,
  extra: ErrorContext['extra'],
  level: 'warning' | 'error',
): void {
  const now = Date.now();
  const last = state.reported.get(key);
  if (last !== undefined && now - last < REPORT_EVERY_MS) return;
  state.reported.set(key, now);
  void reportError(new Error(message), { tag: `auto-response.${key.split(':')[0]}`, level, extra });
}

/* ───────────────────────────────── the kinds ───────────────────────────────── */

/** For this module's tests: forget the kept read, a failed one, and the report times. */
export function __resetAutoResponseDecideForTests(): void {
  state.kept = null;
  state.failedAt = null;
  state.reading = null;
  state.reported.clear();
}

type AdminClient = ReturnType<typeof createAdminClient>;

async function readKinds(admin: AdminClient): Promise<AutoResponseKindsRead | null> {
  const call = await callAutoResponse(AUTO_RESPONSE_READ_TIMEOUT_MS, (signal) =>
    admin.rpc('platform_auto_response_kinds_read').abortSignal(signal),
  );
  if (!call.ok) return null;
  const read = readAutoResponseKindsRead(call.data);
  if (read !== null) state.kept = { at: Date.now(), read };
  return read;
}

/** The kind's mode in the read kept less than AUTO_RESPONSE_KINDS_CACHE_MS ago; null when none is. */
function keptMode(kind: AutoResponseKind): AutoResponseMode | null {
  if (state.kept === null || Date.now() - state.kept.at >= AUTO_RESPONSE_KINDS_CACHE_MS)
    return null;
  return state.kept.read.kinds.find((k) => k.kind === kind)?.mode ?? null;
}

/**
 * Step 2: the kind's mode, from a read kept less than
 * AUTO_RESPONSE_KINDS_CACHE_MS, else one read shared by every decision that
 * starts while it runs (then also returned as `readNow`, a read made for this
 * decision, which step 5 may take as fresh). Null when the kinds cannot be
 * read; a failed read is not tried again for the cache's life. Either answer
 * can only make a decision act less: off and null end it before anything
 * else is read, and any other mode goes on to the database, which reads the
 * kind again itself.
 */
async function kindModeNow(
  admin: AdminClient,
  kind: AutoResponseKind,
): Promise<{ mode: AutoResponseMode | null; readNow: AutoResponseKindsRead | null }> {
  const modeIn = (read: AutoResponseKindsRead) =>
    read.kinds.find((k) => k.kind === kind)?.mode ?? null;
  const now = Date.now();
  if (state.kept !== null && now - state.kept.at < AUTO_RESPONSE_KINDS_CACHE_MS) {
    return { mode: modeIn(state.kept.read), readNow: null };
  }
  if (state.failedAt !== null && now - state.failedAt < AUTO_RESPONSE_KINDS_CACHE_MS) {
    return { mode: null, readNow: null };
  }
  if (state.reading === null) {
    state.reading = readKinds(admin).finally(() => {
      state.reading = null;
    });
  }
  const read = await state.reading;
  if (read === null) {
    state.failedAt = Date.now();
    return { mode: null, readNow: null };
  }
  state.failedAt = null;
  return { mode: modeIn(read), readNow: read };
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

/**
 * Steps 5 and 6: a read made for this decision decides; otherwise the cache
 * says no, or a fresh read says yes.
 */
async function signatureOk(
  admin: AdminClient,
  kind: AutoResponseKind,
  readNow: AutoResponseKindsRead | null,
): Promise<boolean> {
  if (readNow !== null) return onVerifies(readNow, kind);
  if (state.kept !== null && Date.now() - state.kept.at < AUTO_RESPONSE_KINDS_CACHE_MS) {
    if (!onVerifies(state.kept.read, kind)) return false;
  }
  const fresh = await readKinds(admin);
  return fresh !== null && onVerifies(fresh, kind);
}

/* ───────────────────────────────── the admin's exemption ───────────────────────────────── */

/**
 * Step 7, the web's half, from one read of the target account: `clear` is
 * false whenever anything cannot be read; `secondStep` says whether the
 * account has a verified second step (null when it was not read).
 */
async function readTargetAccount(
  admin: AdminClient,
  kind: AutoResponseKind,
  ask: Record<string, unknown>,
  list: string[] | null,
): Promise<{ clear: boolean; secondStep: boolean | null }> {
  if (AUTO_RESPONSE_KIND_FACTS[kind].preservation) return { clear: true, secondStep: null };
  if (list === null || list.length < 1 || list.length > AUTO_RESPONSE_ADMIN_EMAILS_MOST) {
    return { clear: false, secondStep: null };
  }
  const user = ask.target_user_id;
  if (typeof user !== 'string') {
    // A source: the database checks the admin's networks (a noted row of
    // that day, or cannot_tell); the web holds none of its own yet.
    return { clear: AUTO_RESPONSE_KIND_FACTS[kind].target === 'source', secondStep: null };
  }
  const read = await callAutoResponse(AUTO_RESPONSE_ACCOUNT_TIMEOUT_MS, () =>
    admin.auth.admin.getUserById(user),
  );
  if (!read.ok) return { clear: false, secondStep: null };
  const found = (read.data as { user?: { email?: unknown; factors?: unknown } | null } | null)
    ?.user;
  if (found === null || found === undefined) return { clear: false, secondStep: null };
  // The Auth server leaves the list out for an account with none.
  const secondStep =
    Array.isArray(found.factors) &&
    found.factors.some(
      (f) =>
        typeof f === 'object' && f !== null && (f as { status?: unknown }).status === 'verified',
    );
  const email = found.email;
  // No email to compare is not an admin: the allowlist is of addresses.
  if (typeof email === 'string' && list.includes(email.trim().toLowerCase())) {
    return { clear: false, secondStep };
  }
  return { clear: true, secondStep };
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
 * Step 9: an acted decision. All-off and the kind's mode are read again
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

/** Step 3: the ask with what the detector named instead of read, read now; then its shape. */
async function finishAsk(
  admin: AdminClient,
  split: SplitAsk,
): Promise<
  | { status: 'ready'; checked: Extract<AutoResponseAskCheck, { ok: true }> }
  | Extract<AutoResponseDecision, { status: 'refused' | 'not_asked' }>
> {
  const ask: AutoResponseAsk = { ...split.base };
  let organizationReadNone = false;
  if (split.organizationFromAccount) {
    const read = await readAccountOrganization(admin, String(split.base.targetUserId));
    if (!read.read) {
      reportOnce(
        'target_unreadable:organization',
        "An automatic response decision could not read the account's organization",
        {},
        'warning',
      );
      return { status: 'not_asked', why: 'target_unreadable' };
    }
    ask.targetOrgId = read.organizationId;
    organizationReadNone = read.organizationId === null;
  }
  if (split.restorePointBefore !== null) {
    const read = await readRestorePointBefore(
      admin,
      String(split.base.targetOrgId),
      split.restorePointBefore,
      split.restorePointFallbackBefore,
    );
    if (!read.read) {
      reportOnce(
        'target_unreadable:restore_point',
        'An automatic response decision could not read the restore points',
        {},
        'warning',
      );
      return { status: 'not_asked', why: 'target_unreadable' };
    }
    if (read.restorePointId === null) return { status: 'not_asked', why: 'no_restore_point' };
    ask.targetObjectId = read.restorePointId;
  }
  const checked = checkAutoResponseAsk(ask, Date.now(), { organizationReadNone });
  if (!checked.ok) {
    reportOnce(
      `refused:${checked.refused}`,
      'An automatic response ask was refused by the web',
      { word: checked.refused },
      'warning',
    );
    return { status: 'refused', word: checked.refused };
  }
  return { status: 'ready', checked };
}

/**
 * Steps 4 to 10 for an ask whose shape is checked and whose kind is not off:
 * the decision, and whether the web's half of the exemption was clear.
 */
async function askDatabase(
  admin: AdminClient,
  kind: AutoResponseKind,
  checked: Extract<AutoResponseAskCheck, { ok: true }>,
  readNow: AutoResponseKindsRead | null,
): Promise<{ decision: AutoResponseDecision; clear: boolean }> {
  const armed = isArmed();
  const signature = armed ? await signatureOk(admin, kind, readNow) : false;
  const list = autoResponseAdminList(() => env.STOCKPILOT_PLATFORM_ADMIN_EMAILS);
  const account = await readTargetAccount(admin, kind, checked.ask, list);
  const skip =
    checked.skip ??
    (AUTO_RESPONSE_KIND_FACTS[kind].secondStepOnly && account.secondStep === false
      ? 'no_second_factor'
      : null);

  const args = {
    p_ask: checked.ask,
    p_admin_emails: list,
    p_web: { armed, signature_ok: signature, admin_clear: account.clear, skip },
  };
  const answered = (decision: AutoResponseDecision) => ({ decision, clear: account.clear });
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
    return answered({ status: 'did_not_act', why: call.failure });
  }

  const answer = readAutoResponseDecideAnswer(call.data);
  if (answer === null) {
    reportOnce(
      'unreadable',
      'An automatic response decision answered in a shape this build does not read',
      {},
      'error',
    );
    return answered({ status: 'did_not_act', why: 'unreadable' });
  }
  if (answer.refused !== null) {
    reportOnce(
      `refused:${answer.refused}`,
      'An automatic response ask was refused by the database',
      { word: answer.refused },
      'warning',
    );
    return answered({ status: 'refused', word: answer.refused });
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
    return answered(
      await handleActed(admin, kind, answer.responseId!, answer.expiresAt!, checked.ask),
    );
  }
  return answered({
    status: 'decided',
    outcome: answer.outcome === 'would_have' ? 'would_have' : 'skipped',
    whyNot: answer.whyNot,
    responseId: answer.responseId,
  });
}

/**
 * Whether the database could not take the organization read for a "not me"
 * kind: it is not one the account belongs to now (org_mismatch), or its read
 * failed there (cannot_tell while the web's own half was clear). The
 * account's memberships are then read again and the decision asked once more
 * (the integrator's note on R4).
 */
function organizationNotTaken(
  split: SplitAsk,
  kind: AutoResponseKind,
  result: { decision: AutoResponseDecision; clear: boolean },
): boolean {
  const d = result.decision;
  return (
    split.organizationFromAccount &&
    AUTO_RESPONSE_KIND_FACTS[kind].pool === 'own' &&
    d.status === 'decided' &&
    d.outcome === 'skipped' &&
    (d.whyNot === 'org_mismatch' || (d.whyNot === 'cannot_tell' && result.clear))
  );
}

/**
 * One decision, now. NOT EXPORTED (review M3): the only way in is
 * scheduleAutoResponseDecision, which runs it after the response, so no
 * caller can run it inline on a sign-in path. auto-response.guard.test.ts
 * pins this module's exports and the names each importer may take from it.
 * Never throws.
 */
async function decideNow(raw: AutoResponseDetectorAsk): Promise<AutoResponseDecision> {
  // Step 1: the shape, with any part still to be read standing in.
  const refuse = (word: string): AutoResponseDecision => {
    reportOnce(
      `refused:${word}`,
      'An automatic response ask was refused by the web',
      { word },
      'warning',
    );
    return { status: 'refused', word };
  };
  const parts = splitAsk(raw);
  if (!parts.ok) return refuse(parts.refused);
  const { split } = parts;
  const shape = checkAutoResponseAsk(
    {
      ...split.base,
      ...(split.organizationFromAccount ? { targetOrgId: NOT_READ_YET } : {}),
      ...(split.restorePointBefore !== null ? { targetObjectId: NOT_READ_YET } : {}),
    },
    Date.now(),
  );
  if (!shape.ok) return refuse(shape.refused);
  const kind = shape.ask.kind as AutoResponseKind;

  // Step 2, the kept answer first: a kind the kept read (under 30 seconds old)
  // says is off ends the decision before any client is built.
  if (keptMode(kind) === 'off') return { status: 'not_asked', why: 'kind_off' };

  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch {
    reportOnce('unavailable', 'Automatic response could not reach the database', {}, 'warning');
    return { status: 'did_not_act', why: 'error' };
  }

  // Step 2: an off kind ends here, before anything else is read.
  const { mode, readNow } = await kindModeNow(admin, kind);
  if (mode === null) {
    reportOnce(
      'kinds_unreadable',
      'Automatic response could not read its kinds; decisions are not asked for a while',
      {},
      'warning',
    );
    return { status: 'not_asked', why: 'kinds_unreadable' };
  }
  if (mode === 'off') return { status: 'not_asked', why: 'kind_off' };

  // Step 7's first check, before anything else is read for this decision: an
  // allowlist entry the database would not take as an address is cannot_tell
  // there for every kind but a preservation, and no re-read can change it. So
  // it is handled here once: no database call, no second ask, one report.
  if (!AUTO_RESPONSE_KIND_FACTS[kind].preservation) {
    const list = autoResponseAdminList(() => env.STOCKPILOT_PLATFORM_ADMIN_EMAILS);
    if (list !== null && autoResponseAdminListMalformed(list)) {
      reportOnce(
        'allowlist_malformed',
        'The platform admin allowlist holds an entry that is not an address; decisions are not asked',
        {},
        'warning',
      );
      return { status: 'not_asked', why: 'cannot_tell' };
    }
  }

  // Step 3, then steps 4 to 10.
  const finished = await finishAsk(admin, split);
  if (finished.status !== 'ready') return finished;
  const result = await askDatabase(admin, kind, finished.checked, readNow);
  if (!organizationNotTaken(split, kind, result)) return result.decision;
  const again = await finishAsk(admin, split);
  if (again.status !== 'ready') return result.decision;
  return (await askDatabase(admin, kind, again.checked, null)).decision;
}

/**
 * THE WAY A DETECTOR ASKS FOR A DECISION, and the only export that decides:
 * after the response, never inline (CONTRACT 4, requirement 4). When there is
 * no response to run after (a call outside a request), the decision is
 * dropped and reported: it never runs on the caller's path. Returns at once;
 * never throws. (The work handed to after() resolves with the decision, which
 * after() ignores; this module's tests read it there.)
 */
export function scheduleAutoResponseDecision(ask: AutoResponseDetectorAsk): void {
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
