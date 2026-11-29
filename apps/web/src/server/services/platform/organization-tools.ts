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
} from './org-security';

import { isUuid, readOrganizationMfaPolicy, type OrganizationMfaPolicy } from '@stockpilot/core';

/**
 * THE CONSOLE'S ORGANIZATION TOOLS (security tools part 5, stage 5, release
 * S5-R2b part 2; design 3.2 T4, T5, T6): pressed by hand by the platform
 * admin on one organization's security details
 * (components/platform/organization-tools.tsx), never by anything automatic.
 * Five presses:
 *
 *   pauseOrgApiKey              T4:  pause one API key until released.
 *   releaseOrgApiKey            T4:  release it: put its expiry back.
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
 *   - Pause and Require write their record FIRST (the record is the only
 *     memory of what to put back). A record that is refused or gets no
 *     answer stops the press with NOTHING changed. If the guarded write then
 *     changes nothing (or is refused), one compensating record says the
 *     press was not applied, so the trail reads truthfully.
 *   - Release, Restore and Revoke act first and record second (a failed
 *     record leaves the state in place and is said plainly, never hidden:
 *     `recorded: false`).
 * A write that got NO ANSWER writes ONE record of the attempt
 * (`{ outcome: 'unknown', step, ... }`) and says it may or may not have
 * happened. No row in the automatic response record (ruling M1). The
 * organization's admins are not told (design 7.1 Q8): no event is sent and
 * no record is added to the organization's own audit log by these tools.
 *
 * WHAT NEVER LEAVES THE SERVER: a key's hash (never selected) and the key
 * itself (never stored). A key is named by its row id and its display
 * prefix, the one the organization's own admins see. A failure is reported
 * by its tool, its step and its code only.
 *
 * THE PAUSE (T4, integrator ruling for S5-R2b part 2): pause until released,
 * no timer. The server takes ONE time, `paused_at`, writes the record
 * `{ key_id, prefix, previous_expires_at, paused_at }`, and only then sets
 * `expires_at` to that exact value; withApiKey (lib/auth/api-key.ts) reads
 * the key's row on every request (no cache) and answers a past expiry 401
 * "API key expired.", so the key is refused from its next request. A key is
 * "paused by the platform" only while its expiry is exactly that `paused_at`
 * (platformPauseOf); Release puts the record's previous expiry back.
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
  /** T4 pause, T5: the key is revoked. */
  | 'key_revoked'
  /** T4 pause: the key's expiry has passed (paused or expired). */
  | 'key_expired'
  /** T4 pause: the platform already paused it. */
  | 'already_paused'
  /** T4 release: no open pause of the platform's for this key. */
  | 'not_paused'
  /** T4 release: the key was revoked after the pause. */
  | 'revoked_since_pause'
  /** T4 release: the key's expiry was cleared or moved after the pause. */
  | 'expiry_changed'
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
  /** The database is not ready for these presses' records (migration 0485 is not in place). */
  | 'not_available'
  /** Pause, Require: the record was REFUSED, so nothing was changed. */
  | 'record_refused'
  /** Pause, Require: the record got NO ANSWER, so nothing was changed. */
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
  { ok: true; recorded: boolean; previousExpiresAt: string | null } | OrgToolRefused;
export type ReleaseKeyResult =
  | {
      ok: true;
      recorded: boolean;
      /** The expiry put back (null: none). */
      restoredExpiresAt: string | null;
      /** The expiry put back has already passed: the key stays refused. */
      stillExpired: boolean;
    }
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
const revokeInput = z
  .object({ organizationId: uuid, keyId: uuid, confirmPrefix: z.string().max(64) })
  .strict();
const requireInput = z.object({ organizationId: uuid, confirmName: z.string().max(200) }).strict();
const orgInput = z.object({ organizationId: uuid }).strict();

/**
 * The api_keys columns the key tools read, named one by one. NEVER
 * key_hash: the hash is what a key is checked against, never read here.
 */
export const KEY_TOOL_COLUMNS = 'id, key_prefix, expires_at, revoked_at';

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

/** The "older than 0485" answers of a database function: Postgres's and PostgREST's. */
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

/**
 * T4: PAUSE one API key until released. The key must be active (not
 * revoked, no expiry or one still ahead) and not already under the
 * platform's pause. The record comes FIRST: ONE time `paused_at` is taken
 * here, ONE record `api_key_paused` with
 * `{ key_id, prefix, previous_expires_at, paused_at }` is written (refused or
 * no answer: stop, nothing changed), and only then ONE guarded update sets
 * expires_at to exactly that `paused_at` where the key still has the expiry
 * just read. No row changed (or a refusal): the key is NOT paused, and ONE
 * record `api_key_released { key_id, prefix, by: 'pause_not_applied',
 * paused_at }` closes that pause record.
 */
export async function pauseOrgApiKey(raw: unknown): Promise<PauseKeyResult> {
  const gated = await gate();
  if (!gated.ok) return gated;
  const parsed = keyInput.safeParse(raw);
  if (!parsed.success) return refused('invalid');
  const organizationId = parsed.data.organizationId.toLowerCase();
  const keyId = parsed.data.keyId.toLowerCase();

  const admin = client('pause');
  if (!admin) return refused('not_checked');
  const missing = await checkToolsInPlace('pause', admin);
  if (missing) return missing;
  const read = await readKey('pause', admin, organizationId, keyId);
  if (!read.ok) return read;
  const { key } = read;
  if (key.revokedAt !== null) return refused('key_revoked');
  // Never a second pause over a pause still in force: its record would keep
  // the first pause's time as "the previous expiry", and Release would put
  // that back. Asked before the expiry: a paused key's expiry is the pause's
  // own time, already past, and it is told it is paused, not that it expired.
  const records = await readKeyPauseRecords(admin, organizationId, keyId);
  if (!records.ok) {
    reportToolFailure('pause', 'records', { code: records.code });
    return refused('not_checked');
  }
  if (platformPauseOf({ expires_at: key.expiresAt, revoked_at: key.revokedAt }, records.records)) {
    return refused('already_paused');
  }
  if (key.expiresAt !== null) {
    const at = Date.parse(key.expiresAt);
    if (!Number.isFinite(at)) {
      reportToolFailure('pause', 'key', { code: 'expiry_unreadable' });
      return refused('not_checked');
    }
    if (at <= Date.now()) return refused('key_expired');
  }

  const previous = key.expiresAt;
  // ONE time: the value the record holds and the update writes.
  const pausedAt = new Date().toISOString();
  const detail = {
    key_id: keyId,
    prefix: key.prefix,
    previous_expires_at: previous,
    paused_at: pausedAt,
  };
  const notRecorded = await recordFirst(gated.actor, 'api_key_paused', organizationId, detail);
  if (notRecorded) return notRecorded;

  // Only where the key still holds the expiry just read (none: `is null`).
  let outcome: WriteOutcome;
  try {
    const { data: changed, error } = await admin
      .from('api_keys')
      .update({ expires_at: pausedAt })
      .eq('organization_id', organizationId)
      .eq('id', keyId)
      .is('revoked_at', null)
      .filter('expires_at', previous === null ? 'is' : 'eq', previous ?? 'null')
      .select('id');
    outcome = error
      ? failedWrite('pause', error)
      : !changed || changed.length === 0
        ? 'none'
        : 'done';
  } catch (e) {
    outcome = thrownWrite('pause', e);
  }
  if (outcome === 'no_answer') {
    // The record before the change already holds everything Release needs;
    // the attempt's own row says the outcome is not known.
    return {
      ok: false,
      code: 'pause_unknown',
      recorded: await record(gated.actor, 'api_key_paused', organizationId, {
        outcome: 'unknown',
        step: 'pause',
        ...detail,
      }),
    };
  }
  if (outcome !== 'done') {
    // Not paused: the record before the change must not read as a pause.
    await record(gated.actor, 'api_key_released', organizationId, {
      key_id: keyId,
      prefix: key.prefix,
      by: 'pause_not_applied',
      paused_at: pausedAt,
    });
    return refused(outcome === 'refused' ? 'write_failed' : 'changed');
  }
  return { ok: true, recorded: true, previousExpiresAt: previous };
}

/**
 * T4: RELEASE a key the platform paused: its expiry must be exactly the
 * `paused_at` of a pause record no release closes, and it must not be
 * revoked (platformPauseOf). A change by the organization's own admins since
 * is never overwritten. ONE guarded update (where expires_at still equals
 * that `paused_at`) puts the pause's previous expiry back (null stays null;
 * one that has passed is put back too, and the answer says the key stays
 * expired); THEN ONE record `api_key_released` with
 * `{ key_id, prefix, by: 'admin' }`. The act comes first here: a record that
 * fails after it leaves the key working, and the pause already reads as not
 * in force (its expiry is no longer the pause's), so nothing is stranded.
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

  const records = await readKeyPauseRecords(admin, organizationId, keyId);
  if (!records.ok) {
    reportToolFailure('release', 'records', { code: records.code });
    return refused('not_checked');
  }
  const open = platformPauseOf(
    { expires_at: key.expiresAt, revoked_at: key.revokedAt },
    records.records,
  );
  if (!open) {
    // Revoked after the pause: said apart from "not paused".
    const wasPaused =
      key.revokedAt !== null &&
      platformPauseOf({ expires_at: key.expiresAt, revoked_at: null }, records.records) !== null;
    return refused(wasPaused ? 'revoked_since_pause' : 'not_paused');
  }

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
      recorded: await record(gated.actor, 'api_key_released', organizationId, {
        outcome: 'unknown',
        step: 'release',
        ...detail,
      }),
    };
  }
  if (outcome === 'none') return refused('changed');

  const recorded = await record(gated.actor, 'api_key_released', organizationId, detail);
  return {
    ok: true,
    recorded,
    restoredExpiresAt: restored,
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
