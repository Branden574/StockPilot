import 'server-only';

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { checkPlatformAdmin } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { recordPlatformAudit, type PlatformAuditAction, type PlatformAuditOutcome } from './audit';
import { readAccountSessions } from './member-security';
import {
  platformPauseOf,
  readAuthenticatorRule,
  readFailureCode,
  readKeyPauseRecords,
  type PlatformKeyPause,
} from './org-security';

import { isUuid, readOrganizationMfaPolicy, type OrganizationMfaPolicy } from '@stockpilot/core';

/**
 * THE CONSOLE'S ORGANIZATION TOOLS (security tools part 5, stage 5, release
 * S5-R2b part 2; design 3.2 T4, T5, T6): pressed by hand by the platform
 * admin on one organization's security details
 * (components/platform/organization-tools.tsx), never by anything automatic.
 * Five presses:
 *
 *   pauseOrgApiKey              T4:  pause one API key, until released or
 *                                    for a fixed length (0486's function).
 *   releaseOrgApiKey            T4:  release it (0486's function; a pause
 *                                    made the earlier way: put its expiry
 *                                    back).
 *   revokeOrgApiKey             T5:  revoke one API key (cannot be undone).
 *   requireOrgAuthenticator     T6:  require the authenticator for everyone.
 *   restoreOrgAuthenticatorRule T6:  put the rule back as it was before.
 *
 * EVERY PRESS, IN THIS ORDER, each step only after the one before it;
 * nothing is written until all of them passed:
 *   1. checkPlatformAdmin({ requireStepUp: true }): the allowlisted, verified
 *      account on a session whose authenticator code is at most 15 minutes
 *      old, no passkey bridge. A stale code answers `not_authorized` with
 *      `stepUp`, so the dialog asks for the code in place and presses again.
 *      The actor is the pair Auth verified, and must be the session's account.
 *   2. The input (strict): the organization's id and the key's id are uuids;
 *      T5 carries the prefix the admin TYPED, T6's raise the name the admin
 *      TYPED. Nothing else is taken from the page.
 *   3. The target read again here with the service client: the key IN THE
 *      ORGANIZATION the view was opened from (its id, name, prefix, expiry
 *      and revocation: never key_hash), or the organization's row.
 *   4. The typed confirmation against what was just read: T5 the key's
 *      stored prefix (trimmed, exact), T6 the organization's name (trimmed,
 *      case aside).
 *   5. The state the press needs, from that read (and, for a release or a
 *      restore, the platform's own records).
 *   0. Before step 2: the database is ready for the record
 *      (checkToolsInPlace): migration 0485's words are accepted. Not ready
 *      answers `not_available`, nothing changed.
 * Then ONE guarded write (it changes the row only where it still holds the
 * value just read: zero rows is "it changed meanwhile") and its record. The
 * ORDER is by what each press can strand:
 *   - Require writes its record FIRST (the record is the only memory of what
 *     to put back). A record that is refused or gets no answer stops the
 *     press with NOTHING changed. If the guarded write then changes nothing
 *     (or is refused), one compensating record says the press was not
 *     applied, so the trail reads truthfully.
 *   - Pause, Release, Restore and Revoke act first and record second (a
 *     failed record is tried once more, then said plainly, never hidden:
 *     `recorded: false`). Pause and Release act through migration 0486's
 *     functions, whose answer is the truth of what they did, so the record
 *     is written from that answer; nothing has to be remembered to undo a
 *     pause (it lives on the key row, and a release clears it).
 * A write that got NO ANSWER writes ONE record of the attempt
 * (`{ outcome: 'unknown', step, ... }`) and says it may or may not have
 * happened. No row in the automatic response record (ruling M1). The
 * organization's admins are not told (design 7.1 Q8): no event is sent and
 * no record is added to the organization's own audit log by these tools.
 * Their own key list shows a paused key as "Paused by StockPilot" with the
 * pause's start and end (never who), read from the row.
 *
 * WHAT NEVER LEAVES THE SERVER: a key's hash (never selected) and the key
 * itself (never stored). A key is named by its row id and its display
 * prefix, the one the organization's own admins see. A failure is reported
 * by its tool, its step and its code only.
 *
 * THE PAUSE (T4; migration 0486; part-6x NOTES "CONTRACT" and "After
 * REVIEW-0486"): admin_pause_api_key(p_org, p_key, p_by, p_until) sets the
 * key row's platform_paused_at, _until and _by in one statement, for a key of
 * that organization that is neither revoked nor paused; its expiry is never
 * touched. withApiKey (lib/auth/api-key.ts) reads the row on every request
 * (no cache) and answers a paused key 401 "API key expired.", with no clock
 * check: a pause whose end has passed stays in force until the timed release
 * (app/api/cron/release-api-key-pauses) or a press clears it. The length is
 * one of PAUSE_LENGTHS (until released, or a fixed number of hours from the
 * server's clock). Only the three 0486 functions write those columns (the
 * database refuses anyone else); admin_release_api_key clears them.
 *
 * A PAUSE MADE THE EARLIER WAY (#682, before this release): the expiry set to
 * the pause's own time, paired with its record
 * `{ key_id, prefix, previous_expires_at, paused_at }` (platformPauseOf).
 * The console no longer makes one. Release still undoes one that exists, as
 * before (releaseEarlierPause: its previous expiry put back, guarded on the
 * pause's own time); converting such pauses to 0486's columns is a separate
 * step for the owner, never automatic.
 *
 * THE RULE (T6): the record `org_mfa_required { previous_policy }` first, then
 * mfa_policy := 'all_required'. 0467's trigger records the change in the
 * organization's own audit log with no actor (the service role's token names
 * no account), shown there as "System". Restore reads the newest raise and
 * puts its previous policy back, unless the organization's audit log records
 * another change of the rule since (readAuthenticatorRule).
 *
 * There is no organization of the platform's own in this product (no flag
 * or setting names one, and the remove-organization tool treats every
 * organization alike), so these tools serve any organization the view opens.
 */

type Admin = ReturnType<typeof createAdminClient>;

/** Why a press did not act, or did not finish. */
export type OrgToolRefusal =
  /** The console's gate said no; with `stepUp`, a fresh code would do. */
  | 'not_authorized'
  /** An id or a typed confirmation is malformed. */
  | 'invalid'
  /** A read before the change failed: nothing was changed. */
  | 'not_checked'
  /** No key with that id in this organization. */
  | 'key_not_found'
  /** The organization is not there. */
  | 'org_not_found'
  /** T4, T5: the key is revoked. */
  | 'key_revoked'
  /** T4 pause: the key's expiry has passed (expired, or paused the earlier way). */
  | 'key_expired'
  /** T4 pause: the platform already paused it. */
  | 'already_paused'
  /** T4 release: no open pause of the platform's for this key. */
  | 'not_paused'
  /** T4 release: the key was revoked after the pause. */
  | 'revoked_since_pause'
  /** T4 release (a pause made the earlier way): the key's expiry was cleared or moved after the pause. */
  | 'expiry_changed'
  /** T4: the key was held by another change for longer than the function waits (2 s, 55P03): nothing was changed. */
  | 'busy'
  /** T5: the typed prefix is not the key's. */
  | 'prefix_mismatch'
  /** T5: already revoked (now, or meanwhile). Nothing recorded. */
  | 'already_revoked'
  /** T6: the typed name is not the organization's. */
  | 'name_mismatch'
  /** T6 raise: everyone already must use an authenticator. */
  | 'already_required'
  /** T6 restore: no open raise of the platform's. */
  | 'not_raised'
  /** T6 restore: the organization changed its rule after the raise. */
  | 'policy_changed'
  /** The database is not ready (migration 0485's records, or 0486's pause functions, are not in place). */
  | 'not_available'
  /** Require: the record was REFUSED, so nothing was changed. */
  | 'record_refused'
  /** Require: the record got NO ANSWER, so nothing was changed. */
  | 'record_no_answer'
  /** The guarded write changed nothing: the row changed meanwhile. */
  | 'changed'
  /** The write was refused (an error answer): nothing was changed. */
  | 'write_failed'
  /** The write got NO ANSWER: it may or may not have happened (one record of the attempt). */
  | 'pause_unknown'
  | 'release_unknown'
  | 'revoke_unknown'
  | 'require_unknown'
  | 'restore_unknown';

export interface OrgToolRefused {
  ok: false;
  code: OrgToolRefusal;
  /** With `not_authorized`: the admin's code is stale; a fresh one would do. */
  stepUp?: true;
  /** With a `*_unknown` code: whether the attempt's record was written. */
  recorded?: boolean;
}

export type PauseKeyResult =
  | ({
      ok: true;
      /** When the timed release is due (null: until released by hand). */
      pausedUntil: string | null;
    } & AfterRecord)
  | OrgToolRefused;
export type ReleaseKeyResult =
  | ({
      ok: true;
      /** A pause made the earlier way (by the key's expiry) was undone: its expiry was put back. */
      earlierPause: boolean;
      /**
       * The key carried BOTH pauses (an old console page paused it the earlier
       * way on top of its row pause, during the rollout): the row pause was
       * released, and the earlier one too unless `earlierPauseLeft` says why
       * not.
       */
      bothPauses: boolean;
      /** With `bothPauses`: the earlier pause could not be undone (the row pause stays released). */
      earlierPauseLeft: 'changed' | 'write_failed' | 'release_unknown' | null;
      /** The key's own expiry now (null: none). */
      expiresAt: string | null;
      /** That expiry has already passed: the key stays refused. */
      stillExpired: boolean;
    } & AfterRecord)
  | OrgToolRefused;
export type RevokeKeyResult = { ok: true; recorded: boolean } | OrgToolRefused;
export type RequireAuthenticatorResult =
  { ok: true; recorded: boolean; previousPolicy: OrganizationMfaPolicy } | OrgToolRefused;
export type RestoreRuleResult =
  { ok: true; recorded: boolean; restoredPolicy: OrganizationMfaPolicy } | OrgToolRefused;

type Tool = 'pause' | 'release' | 'revoke' | 'require' | 'restore';

const uuid = z
  .string()
  .max(36)
  .refine((v) => isUuid(v));

const keyInput = z.object({ organizationId: uuid, keyId: uuid }).strict();

/**
 * How long a pause lasts: until released by hand, or a fixed number of hours
 * from the server's clock (never a time from the page). The timed release
 * runs every 5 minutes, so a pause ends up to about 5 minutes after its end.
 */
export const PAUSE_LENGTHS = {
  until_released: null,
  '1h': 1,
  '24h': 24,
  '7d': 7 * 24,
} as const satisfies Record<string, number | null>;
export type PauseLength = keyof typeof PAUSE_LENGTHS;

const pauseInput = z
  .object({
    organizationId: uuid,
    keyId: uuid,
    length: z.enum(Object.keys(PAUSE_LENGTHS) as [PauseLength, ...PauseLength[]]).optional(),
  })
  .strict();
const revokeInput = z
  .object({ organizationId: uuid, keyId: uuid, confirmPrefix: z.string().max(64) })
  .strict();
const requireInput = z.object({ organizationId: uuid, confirmName: z.string().max(200) }).strict();
const orgInput = z.object({ organizationId: uuid }).strict();

/**
 * The api_keys columns the key tools read, named one by one. NEVER
 * key_hash: the hash is what a key is checked against, never read here.
 * The pause columns (0486) are read, never written: only the database's
 * pause functions write them.
 */
export const KEY_TOOL_COLUMNS =
  'id, key_prefix, expires_at, revoked_at, platform_paused_at, platform_paused_until, platform_paused_by';

/** Report one failed step, once, by its tool, its step and its code only. */
function reportToolFailure(tool: Tool, step: string, error: unknown): void {
  const code = readFailureCode(error);
  void reportError(
    new Error(`platform organization tools: ${tool} ${step} failed (${code ?? 'no code'})`),
    { tag: 'platform.organization-tools', level: 'warning', extra: { tool, step, code } },
  );
}

const refused = (code: OrgToolRefusal): OrgToolRefused => ({ ok: false, code });

interface Actor {
  userId: string;
  email: string;
}

/** Step 1: the console's gate with a fresh code, and the verified actor. */
async function gate(): Promise<({ ok: true } & { actor: Actor }) | OrgToolRefused> {
  const check = await checkPlatformAdmin({ requireStepUp: true });
  if (!check.ok) {
    return check.reason === 'aal2_required'
      ? { ok: false, code: 'not_authorized', stepUp: true }
      : refused('not_authorized');
  }
  // The actor is the pair Auth verified, and it must be the session's account.
  if (!check.verifiedUserId || check.verifiedUserId !== check.session.userId) {
    return refused('not_authorized');
  }
  if (!check.verifiedEmail) return refused('not_authorized');
  return {
    ok: true,
    actor: { userId: check.verifiedUserId.toLowerCase(), email: check.verifiedEmail },
  };
}

function client(tool: Tool): Admin | null {
  try {
    return createAdminClient();
  } catch (e) {
    reportToolFailure(tool, 'client', e);
    return null;
  }
}

/** ONE platform audit row for the organization. */
function record(
  actor: Actor,
  action: PlatformAuditAction,
  organizationId: string,
  detail: Record<string, unknown>,
): Promise<boolean> {
  return recordPlatformAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action,
    targetOrganizationId: organizationId,
    detail,
  });
}

/** A key as the tools read it: never its hash. */
interface KeyRow {
  id: string;
  prefix: string;
  expiresAt: string | null;
  revokedAt: string | null;
  /** The platform's pause on the row (0486): when it took effect (null: not paused that way). */
  pausedAt: string | null;
}

/** Step 3 for a key: the key in THIS organization, read again here. */
async function readKey(
  tool: Tool,
  admin: Admin,
  organizationId: string,
  keyId: string,
): Promise<{ ok: true; key: KeyRow } | OrgToolRefused> {
  try {
    const { data, error } = await admin
      .from('api_keys')
      .select(KEY_TOOL_COLUMNS)
      .eq('organization_id', organizationId)
      .eq('id', keyId)
      .maybeSingle();
    if (error) {
      reportToolFailure(tool, 'key', error);
      return refused('not_checked');
    }
    if (!data) return refused('key_not_found');
    const row = data as Record<string, unknown>;
    if (typeof row.id !== 'string' || row.id.toLowerCase() !== keyId) {
      return refused('key_not_found');
    }
    const text = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
    return {
      ok: true,
      key: {
        id: keyId,
        prefix: text(row.key_prefix) ?? '',
        expiresAt: text(row.expires_at),
        revokedAt: text(row.revoked_at),
        pausedAt: text(row.platform_paused_at),
      },
    };
  } catch (e) {
    reportToolFailure(tool, 'key', e);
    return refused('not_checked');
  }
}

/**
 * A database answer's failure: a REFUSAL when the database itself answered
 * (its error carries a SQLSTATE or PostgREST code: the statement did not
 * commit), NO ANSWER otherwise (a timeout, a network failure, an error
 * without a code: it may or may not have committed). The same rule as the
 * session tools' (./session-tools.ts databaseAnswered).
 */
function databaseAnswered(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0;
}

/**
 * What one guarded write did: it changed its row (`done`), it changed
 * nothing because the row no longer held the value read (`none`), the
 * database refused it, or no answer came back.
 */
type WriteOutcome = 'done' | 'none' | 'refused' | 'no_answer';

/** The write's error, reported once: refused or no answer. */
function failedWrite(tool: Tool, error: unknown): WriteOutcome {
  reportToolFailure(tool, 'write', error);
  return databaseAnswered(error) ? 'refused' : 'no_answer';
}

/** The write threw: no answer. */
function thrownWrite(tool: Tool, error: unknown): WriteOutcome {
  reportToolFailure(tool, 'write', error);
  return 'no_answer';
}

/** The "no such function" answers (a database older than 0485 or 0486): Postgres's and PostgREST's. */
const FUNCTION_MISSING = new Set(['42883', 'PGRST202']);

/** An account that does not exist: the readiness probe asks about it and is answered with no rows. */
const PROBE_ACCOUNT = '00000000-0000-0000-0000-000000000000';

/**
 * Before any read or write: migration 0485 is in place, so the platform audit
 * table accepts the words these presses record. Probed the way the session
 * tools probe it (./session-tools.ts checkToolsInPlace): 0485's own list
 * function (read-only, STABLE, asked about an account that does not exist, so
 * it answers an empty list) is missing (42883, PGRST202) on an older
 * database, which refuses `not_available`, reported. Any other failure of the
 * probe does not stop the press: Pause and Require write their record first
 * and stop on their own if it is refused, and the other presses say plainly
 * when theirs could not be written.
 */
async function checkToolsInPlace(tool: Tool, admin: Admin): Promise<OrgToolRefused | null> {
  const probe = await readAccountSessions(admin, PROBE_ACCOUNT);
  if (probe.ok || probe.code === null || !FUNCTION_MISSING.has(probe.code)) return null;
  reportToolFailure(tool, 'not_in_place', { code: probe.code });
  return refused('not_available');
}

/**
 * A record that must exist BEFORE the change: written first, and a refusal
 * (the database answered no) or no answer stops the press, nothing changed.
 */
async function recordFirst(
  actor: Actor,
  action: PlatformAuditAction,
  organizationId: string,
  detail: Record<string, unknown>,
): Promise<OrgToolRefused | null> {
  const result: { outcome: PlatformAuditOutcome } = { outcome: 'no_answer' };
  await recordPlatformAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action,
    targetOrganizationId: organizationId,
    detail,
    onOutcome: (o) => {
      result.outcome = o;
    },
  });
  if (result.outcome === 'written') return null;
  return refused(result.outcome === 'refused' ? 'record_refused' : 'record_no_answer');
}

/** 0486's pause functions answer a lock wait longer than their 2 s with this. */
const LOCK_TIMEOUT = '55P03';

/** What one call of a 0486 key function came back with. */
type FunctionCall =
  /** The function answered: its jsonb, as an object. */
  | { kind: 'answer'; answer: Record<string, unknown> }
  /** The function is not in the database (42883, PGRST202): nothing was changed. */
  | { kind: 'missing' }
  /** The key was held by another change longer than the function waits (55P03): nothing was changed. */
  | { kind: 'busy' }
  /** The database refused the call (an error with a code): nothing was changed. */
  | { kind: 'refused' }
  /** No answer, or one that cannot be read: the call may or may not have acted. */
  | { kind: 'no_answer' };

/**
 * ONE call of admin_pause_api_key or admin_release_api_key, its outcome
 * sorted as the presses need it. A failure is reported once, by its tool,
 * its step and its code only. Never throws.
 */
async function callKeyFunction(
  tool: 'pause' | 'release',
  call: () => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<FunctionCall> {
  try {
    const { data, error } = await call();
    if (error) {
      const code = readFailureCode(error);
      reportToolFailure(tool, 'function', error);
      if (code !== null && FUNCTION_MISSING.has(code)) return { kind: 'missing' };
      if (code === LOCK_TIMEOUT) return { kind: 'busy' };
      return databaseAnswered(error) ? { kind: 'refused' } : { kind: 'no_answer' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      reportToolFailure(tool, 'function', { code: 'answer_unreadable' });
      return { kind: 'no_answer' };
    }
    return { kind: 'answer', answer: data as Record<string, unknown> };
  } catch (e) {
    reportToolFailure(tool, 'function', e);
    return { kind: 'no_answer' };
  }
}

/** A text or time from a function's answer, or null. */
function answerText(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** How a record written after its change ended. */
interface AfterRecord {
  /** It landed. */
  recorded: boolean;
  /** No answer came back: it may or may not have landed (it is not written again). */
  recordUnconfirmed: boolean;
}

/**
 * A record written AFTER the change it records. Tried once more only when the
 * trail REFUSED it (its error carries a code: nothing was written). When no
 * answer came back (a timeout, a dropped connection) the row may have landed,
 * so it is NOT inserted again, which could write it twice: the answer says it
 * may not be recorded. Each failure is reported by the recorder.
 */
async function recordAfter(
  actor: Actor,
  action: PlatformAuditAction,
  organizationId: string,
  detail: Record<string, unknown>,
): Promise<AfterRecord> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result: { outcome: PlatformAuditOutcome } = { outcome: 'no_answer' };
    await recordPlatformAudit({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action,
      targetOrganizationId: organizationId,
      detail,
      onOutcome: (o) => {
        result.outcome = o;
      },
    });
    if (result.outcome === 'written') return { recorded: true, recordUnconfirmed: false };
    if (result.outcome === 'no_answer') return { recorded: false, recordUnconfirmed: true };
  }
  return { recorded: false, recordUnconfirmed: false };
}

/** The refusals admin_pause_api_key answers, as the presses say them. */
const PAUSE_REFUSALS: Readonly<Record<string, OrgToolRefusal>> = {
  invalid: 'invalid',
  key_not_found: 'key_not_found',
  key_revoked: 'key_revoked',
  already_paused: 'already_paused',
  changed: 'changed',
};

/**
 * T4: PAUSE one API key, until released or for one of PAUSE_LENGTHS. The key
 * is read again in this organization first: revoked, already paused (on the
 * row), or with an expiry that has passed (it expired, or the platform paused
 * it the earlier way) is refused with nothing changed. Then ONE call of
 * admin_pause_api_key(p_org, p_key, p_by = the verified admin, p_until = null
 * or now plus the length), whose answer is the truth: `paused` true, or the
 * reason it did not (key_not_found, key_revoked, already_paused, invalid,
 * changed: `changed` is asked once more). THEN ONE record `api_key_paused`
 * from the answer: `{ key_id, prefix, paused_at, paused_until, paused_by,
 * expires_at }` (no `previous_expires_at`: nothing is put back on release).
 * No answer: ONE record of the attempt, and `pause_unknown`.
 */
export async function pauseOrgApiKey(raw: unknown): Promise<PauseKeyResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = pauseInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const keyId = parsed.data.keyId.toLowerCase();
  const hours = PAUSE_LENGTHS[parsed.data.length ?? 'until_released'];

  const admin = client('pause');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('pause', admin);
  if (missing) return missing;
  const read = await readKey('pause', admin, organizationId, keyId);
  if (!read.ok) return read;
  const { key } = read;
  if (key.revokedAt !== null) return refused('key_revoked');
  if (key.pausedAt !== null) return refused('already_paused');
  if (key.expiresAt !== null) {
    const at = Date.parse(key.expiresAt);
    if (!Number.isFinite(at)) {
      reportToolFailure('pause', 'key', { code: 'expiry_unreadable' });
      return refused('not_checked');
    }
    // Expired, or paused the earlier way (its expiry is the pause's own
    // time): either way the public API already refuses it.
    if (at <= Date.now()) return refused('key_expired');
  }

  // The end, from the server's clock; null: until released.
  const until = hours === null ? null : new Date(Date.now() + hours * 3_600_000).toISOString();
  const by = gated.actor.userId;
  const pause = () =>
    admin.rpc('admin_pause_api_key', {
      p_org: organizationId,
      p_key: keyId,
      p_by: by,
      p_until: until,
    });
  let call = await callKeyFunction('pause', pause);
  // `changed`: the key changed between the function's check and its re-read; asked once more.
  if (call.kind === 'answer' && call.answer.paused === false && call.answer.refused === 'changed') {
    call = await callKeyFunction('pause', pause);
  }

  if (call.kind === 'missing') return refused('not_available');
  if (call.kind === 'busy') return refused('busy');
  if (call.kind === 'refused') return refused('write_failed');
  const answer = call.kind === 'answer' ? call.answer : null;
  if (answer && answer.paused === false) {
    const why = PAUSE_REFUSALS[String(answer.refused)];
    if (why) return refused(why);
  }
  if (!answer || answer.paused !== true) {
    if (answer) reportToolFailure('pause', 'function', { code: 'answer_unreadable' });
    return {
      ok: false,
      code: 'pause_unknown',
      recorded: await record(gated.actor, 'api_key_paused', organizationId, {
        outcome: 'unknown',
        step: 'pause',
        key_id: keyId,
        prefix: key.prefix,
        paused_until: until,
      }),
    };
  }

  const pausedUntil = answerText(answer.paused_until);
  const after = await recordAfter(gated.actor, 'api_key_paused', organizationId, {
    key_id: keyId,
    prefix: answerText(answer.key_prefix) ?? key.prefix,
    paused_at: answerText(answer.paused_at),
    paused_until: pausedUntil,
    paused_by: answerText(answer.paused_by),
    expires_at: answerText(answer.expires_at),
  });
  return { ok: true, ...after, pausedUntil };
}

/** The refusals admin_release_api_key answers, as the presses say them. */
const RELEASE_REFUSALS: Readonly<Record<string, OrgToolRefusal>> = {
  invalid: 'invalid',
  key_not_found: 'key_not_found',
  not_paused: 'not_paused',
};

/**
 * T4: RELEASE a key the platform paused.
 *   - Paused on the row (0486), or not paused at all as read here: ONE call
 *     of admin_release_api_key(p_org, p_key), whose answer is the truth:
 *     `released` true, or not_paused, key_revoked (a revoked key keeps its
 *     pause as the record of it: said as revoked after the pause),
 *     key_not_found or invalid. THEN ONE record `api_key_released` from the
 *     answer: `{ key_id, prefix, paused_at, paused_until, paused_by,
 *     released_at, by: 'admin' }`. The key's own expiry is untouched; the
 *     answer says when it has already passed. No answer: ONE record of the
 *     attempt, and `release_unknown`.
 *   - Paused the EARLIER way (no pause on the row; its expiry is the
 *     `paused_at` of a pause record: platformPauseOf): releaseEarlierPause,
 *     as before this release.
 *   - BOTH (during the rollout an old console page could still pause a key
 *     the earlier way on top of its row pause): the row pause through the
 *     function, THEN the earlier one through releaseEarlierPause, in the
 *     same press, each with its own record. If the earlier one cannot be
 *     undone, the row release stands and the answer says what is left
 *     (`earlierPauseLeft`). If the function finds the row pause already
 *     gone (its timed release came first), the earlier one is undone alone.
 * The pause records are read first in every case (refused `not_checked`
 * when they cannot be read).
 */
export async function releaseOrgApiKey(raw: unknown): Promise<ReleaseKeyResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = keyInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const keyId = parsed.data.keyId.toLowerCase();

  const admin = client('release');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('release', admin);
  if (missing) return missing;
  const read = await readKey('release', admin, organizationId, keyId);
  if (!read.ok) return read;
  const { key } = read;

  // The pause made the earlier way (by the key's expiry), if there is one:
  // read whether or not the row is paused, as an old console page could
  // still stack one on a row pause during the rollout.
  const records = await readKeyPauseRecords(admin, organizationId, keyId);
  if (!records.ok) {
    reportToolFailure('release', 'records', { code: records.code });
    return refused('not_checked');
  }
  const open = platformPauseOf(
    { expires_at: key.expiresAt, revoked_at: key.revokedAt },
    records.records,
  );

  if (key.pausedAt === null) {
    // Not paused on the row: the earlier pause alone, if there is one.
    if (open) return releaseEarlierPause(gated.actor, admin, organizationId, key, open);
    // Revoked after a pause made the earlier way: said apart from "not paused".
    if (
      key.revokedAt !== null &&
      platformPauseOf({ expires_at: key.expiresAt, revoked_at: null }, records.records) !== null
    ) {
      return refused('revoked_since_pause');
    }
    // Otherwise the function decides (a pause may have landed since the read).
  }

  const call = await callKeyFunction('release', () =>
    admin.rpc('admin_release_api_key', { p_org: organizationId, p_key: keyId }),
  );
  if (call.kind === 'missing') return refused('not_available');
  if (call.kind === 'busy') return refused('busy');
  if (call.kind === 'refused') return refused('write_failed');
  const answer = call.kind === 'answer' ? call.answer : null;
  if (answer && answer.released === false) {
    if (answer.refused === 'key_revoked') {
      return refused(answerText(answer.paused_at) !== null ? 'revoked_since_pause' : 'key_revoked');
    }
    // The row pause ended meanwhile (its timed release): the earlier one is what is left.
    if (answer.refused === 'not_paused' && open) {
      return releaseEarlierPause(gated.actor, admin, organizationId, key, open);
    }
    const why = RELEASE_REFUSALS[String(answer.refused)];
    if (why) return refused(why);
  }
  if (!answer || answer.released !== true) {
    if (answer) reportToolFailure('release', 'function', { code: 'answer_unreadable' });
    return {
      ok: false,
      code: 'release_unknown',
      recorded: await record(gated.actor, 'api_key_released', organizationId, {
        outcome: 'unknown',
        step: 'release',
        key_id: keyId,
        prefix: key.prefix,
        by: 'admin',
      }),
    };
  }

  const expiresAt = answerText(answer.expires_at);
  const after = await recordAfter(gated.actor, 'api_key_released', organizationId, {
    key_id: keyId,
    prefix: answerText(answer.key_prefix) ?? key.prefix,
    paused_at: answerText(answer.paused_at),
    paused_until: answerText(answer.paused_until),
    paused_by: answerText(answer.paused_by),
    released_at: answerText(answer.released_at),
    by: 'admin',
  });
  const rowReleased = {
    ok: true as const,
    ...after,
    earlierPause: false,
    bothPauses: false,
    earlierPauseLeft: null,
    expiresAt,
    stillExpired: expiresAt !== null && Date.parse(expiresAt) <= Date.now(),
  };
  if (!open) return rowReleased;

  // BOTH pauses: the earlier one is undone in the same press, through its own
  // guarded path, with its own record.
  const earlier = await releaseEarlierPause(gated.actor, admin, organizationId, key, open);
  if (!earlier.ok) {
    const left =
      earlier.code === 'changed' || earlier.code === 'release_unknown'
        ? earlier.code
        : 'write_failed';
    return { ...rowReleased, bothPauses: true, earlierPauseLeft: left };
  }
  return {
    ...earlier,
    recorded: after.recorded && earlier.recorded,
    recordUnconfirmed: after.recordUnconfirmed || earlier.recordUnconfirmed,
    bothPauses: true,
  };
}

/**
 * T4, a pause made THE EARLIER WAY (by the key's expiry, before 0486's
 * columns): its expiry must be exactly the `paused_at` of a pause record
 * (`open`, from platformPauseOf), and it must not be revoked. ONE guarded
 * update (where expires_at still equals that `paused_at`) puts the pause's
 * previous expiry back (null stays null; one that has passed is put back
 * too, and the answer says the key stays expired); THEN ONE record
 * `api_key_released` with `{ key_id, prefix, by: 'admin' }`. The act comes
 * first: a record that fails after it leaves the key working, and the pause
 * already reads as not in force (its expiry is no longer the pause's), so
 * nothing is stranded. This is the only place the console writes a key's
 * expiry; it goes once no pause of this kind remains.
 */
async function releaseEarlierPause(
  actor: Actor,
  admin: Admin,
  organizationId: string,
  key: KeyRow,
  open: PlatformKeyPause,
): Promise<ReleaseKeyResult> {
  const keyId = key.id;
  const restored = open.previousExpiresAt;
  const detail = { key_id: keyId, prefix: key.prefix, by: 'admin' };
  // Only where the key still holds the pause's own expiry.
  let outcome: WriteOutcome;
  try {
    const { data: changed, error } = await admin
      .from('api_keys')
      .update({ expires_at: restored })
      .eq('organization_id', organizationId)
      .eq('id', keyId)
      .is('revoked_at', null)
      .eq('expires_at', open.pausedAt)
      .select('id');
    outcome = error
      ? failedWrite('release', error)
      : !changed || changed.length === 0
        ? 'none'
        : 'done';
  } catch (e) {
    outcome = thrownWrite('release', e);
  }
  if (outcome === 'refused') return refused('write_failed');
  if (outcome === 'no_answer') {
    return {
      ok: false,
      code: 'release_unknown',
      recorded: await record(actor, 'api_key_released', organizationId, {
        outcome: 'unknown',
        step: 'release',
        ...detail,
      }),
    };
  }
  if (outcome === 'none') return refused('changed');

  const after = await recordAfter(actor, 'api_key_released', organizationId, detail);
  return {
    ok: true,
    ...after,
    earlierPause: true,
    bothPauses: false,
    earlierPauseLeft: null,
    expiresAt: restored,
    stillExpired: restored !== null && Date.parse(restored) <= Date.now(),
  };
}

/**
 * T5: REVOKE one API key, as the platform, for (organization, key). The
 * write is ApiKeysService.revoke's own (server/services/api-keys.ts):
 * revoked_at := now where the key is this organization's and not yet
 * revoked. That method cannot be reused: it runs on a member's context and
 * refuses anyone but the organization's admin, and it also writes the
 * organization's audit row and sends the organization's security event,
 * which these tools never do. So the write is mirrored here exactly. The
 * prefix the admin TYPED must be the key's stored prefix (trimmed, exact).
 * ONE record `api_key_revoked_by_platform` with `{ key_id, prefix }`.
 */
export async function revokeOrgApiKey(raw: unknown): Promise<RevokeKeyResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = revokeInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const keyId = parsed.data.keyId.toLowerCase();

  const admin = client('revoke');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('revoke', admin);
  if (missing) return missing;
  const read = await readKey('revoke', admin, organizationId, keyId);
  if (!read.ok) return read;
  const { key } = read;
  if (key.prefix.length === 0 || parsed.data.confirmPrefix.trim() !== key.prefix) {
    return refused('prefix_mismatch');
  }
  if (key.revokedAt !== null) return refused('already_revoked');

  const detail = { key_id: keyId, prefix: key.prefix };
  // ApiKeysService.revoke's write: this organization's key, not yet revoked.
  let outcome: WriteOutcome;
  try {
    const { data: changed, error } = await admin
      .from('api_keys')
      .update({ revoked_at: new Date().toISOString() })
      .eq('organization_id', organizationId)
      .eq('id', keyId)
      .is('revoked_at', null)
      .select('id');
    outcome = error
      ? failedWrite('revoke', error)
      : !changed || changed.length === 0
        ? 'none'
        : 'done';
  } catch (e) {
    outcome = thrownWrite('revoke', e);
  }
  if (outcome === 'refused') return refused('write_failed');
  if (outcome === 'no_answer') {
    return {
      ok: false,
      code: 'revoke_unknown',
      recorded: await record(gated.actor, 'api_key_revoked_by_platform', organizationId, {
        outcome: 'unknown',
        step: 'revoke',
        ...detail,
      }),
    };
  }
  if (outcome === 'none') {
    // As ApiKeysService.revoke: the filtered write matched no row, so read the
    // key again and say which it was. Revoked meanwhile: nothing recorded.
    const again = await readKey('revoke', admin, organizationId, keyId);
    if (!again.ok) return again;
    return again.key.revokedAt !== null ? refused('already_revoked') : refused('changed');
  }

  const recorded = await record(gated.actor, 'api_key_revoked_by_platform', organizationId, detail);
  return { ok: true, recorded };
}

/** The organization's row as the rule tools read it. */
async function readOrganization(
  tool: Tool,
  admin: Admin,
  organizationId: string,
): Promise<{ ok: true; name: string; policy: OrganizationMfaPolicy } | OrgToolRefused> {
  try {
    const { data, error } = await admin
      .from('organizations')
      .select('id, name, mfa_policy')
      .eq('id', organizationId)
      .maybeSingle();
    if (error) {
      reportToolFailure(tool, 'organization', error);
      return refused('not_checked');
    }
    if (!data) return refused('org_not_found');
    const row = data as { id?: unknown; name?: unknown; mfa_policy?: unknown };
    const policy = readOrganizationMfaPolicy(row);
    if (policy === null) {
      reportToolFailure(tool, 'organization', { code: 'policy_unreadable' });
      return refused('not_checked');
    }
    return { ok: true, name: typeof row.name === 'string' ? row.name : '', policy };
  } catch (e) {
    reportToolFailure(tool, 'organization', e);
    return refused('not_checked');
  }
}

const normalName = (name: string) => name.trim().toLowerCase();

/**
 * T6: REQUIRE THE AUTHENTICATOR for everyone in one organization. The name
 * the admin TYPED must be the organization's (trimmed, case aside); the rule
 * must not already be Required for everyone. The record comes FIRST: ONE
 * record `org_mfa_required` with `{ previous_policy }` (refused or no answer:
 * stop, nothing changed), then ONE guarded update sets mfa_policy to
 * 'all_required' where it still holds the policy just read. No row changed
 * (or a refusal): the rule was not raised, and ONE record
 * `org_mfa_requirement_restored { restored_policy, by: 'not_applied' }`
 * closes the raise. The organization's own audit row for the change (0467) is
 * later than the record, which readAuthenticatorRule knows.
 */
export async function requireOrgAuthenticator(raw: unknown): Promise<RequireAuthenticatorResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = requireInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();

  const admin = client('require');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('require', admin);
  if (missing) return missing;
  const org = await readOrganization('require', admin, organizationId);
  if (!org.ok) return org;
  if (
    normalName(org.name).length === 0 ||
    normalName(parsed.data.confirmName) !== normalName(org.name)
  ) {
    return refused('name_mismatch');
  }
  if (org.policy === 'all_required') return refused('already_required');

  const previous = org.policy;
  // One id for this press: its restore (or its "not applied" record) names it.
  const pressId = randomUUID();
  const notRecorded = await recordFirst(gated.actor, 'org_mfa_required', organizationId, {
    previous_policy: previous,
    press_id: pressId,
  });
  if (notRecorded) return notRecorded;

  // Only where the organization still holds the policy just read.
  let outcome: WriteOutcome;
  try {
    const { data: changed, error } = await admin
      .from('organizations')
      .update({ mfa_policy: 'all_required' })
      .eq('id', organizationId)
      .eq('mfa_policy', previous)
      .select('id');
    outcome = error
      ? failedWrite('require', error)
      : !changed || changed.length === 0
        ? 'none'
        : 'done';
  } catch (e) {
    outcome = thrownWrite('require', e);
  }
  if (outcome === 'no_answer') {
    return {
      ok: false,
      code: 'require_unknown',
      recorded: await record(gated.actor, 'org_mfa_required', organizationId, {
        outcome: 'unknown',
        step: 'require',
        previous_policy: previous,
        press_id: pressId,
      }),
    };
  }
  if (outcome !== 'done') {
    // Not raised: the record before the change must not read as a raise.
    await record(gated.actor, 'org_mfa_requirement_restored', organizationId, {
      restored_policy: previous,
      by: 'not_applied',
      press_id: pressId,
    });
    return refused(outcome === 'refused' ? 'write_failed' : 'changed');
  }
  return { ok: true, recorded: true, previousPolicy: previous };
}

/**
 * T6: RESTORE the rule the platform raised. The newest raise must be open
 * and untouched since (readAuthenticatorRule: still Required for everyone,
 * and no change of the rule in the organization's own audit log after the
 * raise). ONE guarded update puts the raise's previous policy back where the
 * rule is still 'all_required'; ONE record `org_mfa_requirement_restored`
 * with `{ restored_policy }`.
 */
export async function restoreOrgAuthenticatorRule(raw: unknown): Promise<RestoreRuleResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = orgInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();

  const admin = client('restore');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('restore', admin);
  if (missing) return missing;
  const read = await readAuthenticatorRule(admin, organizationId);
  if (!read.ok) {
    if (read.missing) return refused('org_not_found');
    reportToolFailure('restore', 'rule', { code: read.code });
    return refused('not_checked');
  }
  const { raise } = read.rule;
  if (raise.state === 'none') return refused('not_raised');
  if (raise.state === 'changed_by_org') return refused('policy_changed');

  const restored = raise.previousPolicy;
  // Only where the rule is still Required for everyone.
  let outcome: WriteOutcome;
  try {
    const { data: changed, error } = await admin
      .from('organizations')
      .update({ mfa_policy: restored })
      .eq('id', organizationId)
      .eq('mfa_policy', 'all_required')
      .select('id');
    outcome = error
      ? failedWrite('restore', error)
      : !changed || changed.length === 0
        ? 'none'
        : 'done';
  } catch (e) {
    outcome = thrownWrite('restore', e);
  }
  if (outcome === 'refused') return refused('write_failed');
  if (outcome === 'no_answer') {
    return {
      ok: false,
      code: 'restore_unknown',
      recorded: await record(gated.actor, 'org_mfa_requirement_restored', organizationId, {
        outcome: 'unknown',
        step: 'restore',
        restored_policy: restored,
        press_id: raise.pressId,
      }),
    };
  }
  if (outcome === 'none') return refused('changed');

  const recorded = await record(gated.actor, 'org_mfa_requirement_restored', organizationId, {
    restored_policy: restored,
    press_id: raise.pressId,
  });
  return { ok: true, recorded, restoredPolicy: restored };
}
