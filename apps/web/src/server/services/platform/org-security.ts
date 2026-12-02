import 'server-only';

import { checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapIdBatches } from '@/server/services/lib/fetch-by-ids';

import {
  daysBefore,
  reportBlockFailure,
  rowsOf,
  textOrNull,
  type SecurityDetailsBlock,
  type SecurityDetailsStop,
} from './security-details';

import {
  isDeletedPerson,
  isUuid,
  readOrganizationMfaPolicy,
  type OrganizationMfaPolicy,
} from '@stockpilot/core';

/**
 * ONE ORGANIZATION'S SECURITY DETAILS for the platform console, without
 * acting as it (part 5, stage 5, release S5-R2a, tool T1): the two reads,
 * findSecurityDetailsOrganization (the organization is there) and
 * readOrganizationSecurityBlocks (its blocks). The order of the steps (the
 * lookup, then the viewed_org row, then the blocks) and what each answers
 * are in ./security-details.ts. Both reads ask the console's rule
 * themselves, first, and write nothing.
 *
 * The blocks, each with its source, cap and order:
 *   - API keys: public.api_keys of the organization, newest first, at most
 *     100. The columns are named one by one (API_KEY_COLUMNS) and never
 *     include key_hash: the row's id (what the key tools name a key by), the
 *     name, the display prefix the organization's own admins see, the
 *     scopes, when made, last used, set to expire and revoked, and the
 *     platform's pause on the key row itself (migration 0486: since when,
 *     until when, and which platform admin; platformHoldOf). Beside them,
 *     whether the platform paused the key THE EARLIER WAY (release S5-R2b,
 *     T4, by its expiry, before 0486's columns were used): for the keys that
 *     could be paused that way (an expiry set and passed, not revoked, no
 *     pause on the row), ONE read of their pause records in the platform
 *     audit trail, newest first, with a hard cap (readPauseRecordsForKeys,
 *     platformPauseOf). A key whose records may have been cut, or whose read
 *     failed, says so on its own row and shows no Release; the keys still
 *     show;
 *   - authenticator rule (release S5-R2b, T6): the organization's
 *     mfa_policy, and whether the platform raised it and may restore it
 *     (readAuthenticatorRule);
 *   - audit log: public.audit_logs of the organization, the newest 50 (a
 *     fixed cap, no "more"): when, the event, who (name and email, or System,
 *     or Deleted user), the entity's type and the request address, as the
 *     organization's own audit page shows them. The metadata itself is not
 *     read, only its entity_type.
 *   - sign-in alerts: public.sign_in_alerts of the last 90 days of the
 *     organization's accepted members (not act-as seats), newest first, at
 *     most 100, with the device in the organization's words (device_family)
 *     and each member's name and email, as sign_in_alerts_for_organization
 *     answers the organization's own admins. Never a session id, the device
 *     row or the member's full device label. The members are read first (at
 *     most 1,000, the newest memberships first) and their alerts in batches
 *     of 100 accounts; the page says so when the member cap is reached.
 */

export const ORG_API_KEY_LIMIT = 100;
export const ORG_AUDIT_LIMIT = 50;
export const ORG_SIGN_IN_ALERT_DAYS = 90;
export const ORG_SIGN_IN_ALERT_LIMIT = 100;
/** Members whose alerts are read. */
export const ORG_ALERT_MEMBER_CAP = 1000;

/**
 * The api_keys columns read, named one by one. NEVER key_hash: the hash is
 * what a key is checked against, not something to show. The id is the row's
 * own id (what the key tools name a key by), not key material. The three
 * pause columns are migration 0486's: only its functions write them.
 */
export const API_KEY_COLUMNS =
  'id, name, key_prefix, scopes, created_at, last_used_at, expires_at, revoked_at, platform_paused_at, platform_paused_until, platform_paused_by';

/**
 * The most keys of one organization whose pause records the view reads (one
 * read per key, only for keys that could be paused: an expiry set and already
 * passed, not revoked). The view shows at most ORG_API_KEY_LIMIT keys, so this
 * equals it: no shown key is left unread. If it were ever lower, the keys
 * beyond it say so on their own row.
 */
export const ORG_KEY_PAUSE_READ_LIMIT = 100;
/** One key's pause and release records read by the key tools, newest first. */
export const KEY_PAUSE_RECORD_LIMIT = 20;
/** The organization's raise and restore records (T6) read, newest first. */
export const ORG_MFA_RECORD_LIMIT = 20;
/** The organization's own rule-change rows after a raise that are read (the platform's own change's row is among them). */
export const ORG_MFA_LATER_CHANGE_LIMIT = 50;
/** The platform audit columns the key and rule tools read: never the actor. */
export const PLATFORM_RECORD_COLUMNS = 'action, created_at, detail';
export const KEY_PAUSE_ACTIONS = ['api_key_paused', 'api_key_released'] as const;
export const MFA_RAISE_ACTIONS = ['org_mfa_required', 'org_mfa_requirement_restored'] as const;
/** The organization's own audit event for a change of its mfa_policy (written by 0467's trigger). */
export const MFA_POLICY_CHANGED_EVENT = 'organization.mfa_policy.changed';

/** The audit_logs columns read: the entity's type from the metadata, not the metadata. */
export const ORG_AUDIT_COLUMNS =
  'event, created_at, ip, user_id, deleted_users, entity_type:metadata->>entity_type, actor:user_id (full_name, email)';

/** The sign_in_alerts columns read: the organization's words for the device, no session id. */
export const ORG_SIGN_IN_ALERT_COLUMNS =
  'new_device, new_country, client, device_family, country, city, status, resolved_at, created_at, member:user_id (full_name, email)';

/**
 * The platform's pause of one key on the key row itself (migration 0486,
 * admin_pause_api_key): the key is refused by the public API from the moment
 * it is set until a release clears it. No clock decides it: an end that has
 * passed keeps the key refused until the timed release (the cron
 * release-api-key-pauses) or a press clears it, and the view says the
 * release is overdue.
 */
export interface PlatformKeyHold {
  /** When the pause took effect. */
  since: string;
  /** When the timed release is due (null: until released by hand). */
  until: string | null;
  /** The end has passed and the key is still paused: the timed release has not run yet. */
  releaseOverdue: boolean;
}

/** The platform's pause of one key made the EARLIER way (by its expiry, before 0486's columns), that Release would undo (T4). */
export interface PlatformKeyPause {
  /** When the pause took effect: the instant the key's expiry was set to (its record's `paused_at`). */
  since: string;
  /** The same instant as the record holds it. */
  pausedAt: string;
  /** The key's expiry before the pause, which Release puts back (null: none). */
  previousExpiresAt: string | null;
}

export interface OrgApiKey {
  /** The row's id (null only for a row that came back without one: no tools then). */
  id: string | null;
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  /** `paused`: paused by the platform and not released (platformHold or platformPause says since when). */
  status: 'active' | 'revoked' | 'expired' | 'paused';
  /** The platform's pause on the key row (0486), or null. */
  platformHold: PlatformKeyHold | null;
  /** The platform's pause made the earlier way (by its expiry), or null. */
  platformPause: PlatformKeyPause | null;
  /**
   * The platform's records for this key could not be read in full, so whether
   * the platform paused it is not known here: Release key is not offered.
   */
  pauseUnread?: true;
}

/**
 * The organization's authenticator rule (T6): its policy, and the platform's
 * raise that Restore would undo, if there is one.
 *   - `none`: no raise of the platform's is open (never raised, already
 *     restored, or a raise that never took effect);
 *   - `open`: the platform raised it, it is still Required for everyone, and
 *     nobody changed it since: Restore is offered;
 *   - `changed_by_org`: the platform raised it, and the organization's own
 *     audit log records a change of the rule after that: Restore is not
 *     offered, so the organization's change is never overwritten.
 */
export interface AuthenticatorRule {
  policy: OrganizationMfaPolicy;
  raise:
    | { state: 'none' }
    | {
        state: 'open' | 'changed_by_org';
        since: string;
        previousPolicy: OrganizationMfaPolicy;
        pressId: string;
      };
}

/**
 * The key block's pause records: read in full (`read`), read in full for some
 * keys only (`capped`: the keys that say so on their own row show no Release
 * key), or not read (`failed`: those keys show no Release key).
 */
export type KeyPauseRecordsState = 'read' | 'capped' | 'failed';

export interface OrgAuditRow {
  event: string;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
  /** No person on the row: a deleted account (true) or the system (false). */
  actorDeleted: boolean;
  entityType: string | null;
  ip: string | null;
}

export interface OrgSignInAlert {
  memberName: string | null;
  memberEmail: string | null;
  newDevice: boolean;
  newCountry: boolean;
  client: 'web' | 'phone';
  deviceFamily: string;
  country: string | null;
  city: string | null;
  status: 'open' | 'was_me' | 'not_me';
  resolvedAt: string | null;
  createdAt: string;
}

/** The organization found: whose details a view is about. */
export interface OrganizationSecurityTarget {
  state: 'found';
  organization: { id: string; name: string };
}

/** The organization's blocks, each answering on its own. */
export interface OrganizationSecurityBlocks {
  state: 'blocks';
  apiKeys: SecurityDetailsBlock<OrgApiKey> & { pauseRecords?: KeyPauseRecordsState };
  authenticatorRule: { state: 'ok'; rule: AuthenticatorRule } | { state: 'failed' };
  audit: SecurityDetailsBlock<OrgAuditRow>;
  /** `membersCapped`: the organization has more than ORG_ALERT_MEMBER_CAP members; only the most recently added ORG_ALERT_MEMBER_CAP were read. */
  signInAlerts: SecurityDetailsBlock<OrgSignInAlert> & { membersCapped?: boolean };
}

/** A whole view: the organization and the blocks, after the view was recorded. */
export type OrganizationSecurityDetails = Omit<OrganizationSecurityTarget, 'state'> &
  Omit<OrganizationSecurityBlocks, 'state'> & {
    state: 'read';
    /** When the server read the blocks (ISO), taken once for the whole view. */
    readAt: string;
  };

export type OrganizationSecurityRead = SecurityDetailsStop | OrganizationSecurityDetails;

const VIEW = 'organization';
type Admin = ReturnType<typeof createAdminClient>;
type Refused = Extract<SecurityDetailsStop, { state: 'refused' }>;

/**
 * The organization: the console's rule first, then its row. Reads only;
 * never throws.
 */
export async function findSecurityDetailsOrganization(input: {
  organizationId: string;
}): Promise<OrganizationSecurityTarget | Exclude<SecurityDetailsStop, { state: 'not_recorded' }>> {
  // The console's rule, before anything is looked at or read.
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { state: 'refused' };

  if (!isUuid(input.organizationId)) return { state: 'not_found' };
  try {
    const org = await createAdminClient()
      .from('organizations')
      .select('id, name')
      .eq('id', input.organizationId.toLowerCase())
      .maybeSingle();
    if (org.error) throw org.error;
    const row = org.data as { id?: unknown; name?: unknown } | null;
    if (!row || typeof row.id !== 'string') return { state: 'not_found' };
    return {
      state: 'found',
      organization: { id: row.id, name: textOrNull(row.name) ?? 'This organization' },
    };
  } catch (e) {
    // By its code only: a database error's own text is not sent on.
    reportBlockFailure(VIEW, 'target', e);
    return { state: 'failed' };
  }
}

/**
 * The organization's blocks, side by side: the console's rule first, then
 * each block on its own (one that fails is `failed`, reported once). Reads
 * only; never throws. Called only after the view was recorded. `now` is for
 * tests.
 */
export async function readOrganizationSecurityBlocks(
  input: { organizationId: string },
  now: number = Date.now(),
): Promise<OrganizationSecurityBlocks | Refused> {
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { state: 'refused' };
  if (!isUuid(input.organizationId)) return { state: 'refused' };
  const organizationId = input.organizationId.toLowerCase();

  let admin: Admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    reportBlockFailure(VIEW, 'client', e);
    return {
      state: 'blocks',
      apiKeys: { state: 'failed' },
      authenticatorRule: { state: 'failed' },
      audit: { state: 'failed' },
      signInAlerts: { state: 'failed' },
    };
  }
  const [apiKeys, authenticatorRule, audit, signInAlerts] = await Promise.all([
    readApiKeys(admin, organizationId, now),
    readRuleBlock(admin, organizationId),
    readAudit(admin, organizationId),
    readSignInAlerts(admin, organizationId, now),
  ]);
  return { state: 'blocks', apiKeys, authenticatorRule, audit, signInAlerts };
}

// ── The platform's own records of its key pauses and rule raises ──────────

/** One pause or release record of one key (T4), as the platform audit trail holds it. */
export interface KeyPauseRecord {
  action: (typeof KEY_PAUSE_ACTIONS)[number];
  at: string;
  keyId: string;
  /** The press got no answer: whether it acted is not known. */
  unknown: boolean;
  /**
   * A pause's record: the expiry the key had before it (null: none);
   * undefined when the record does not carry a readable one.
   */
  previousExpiresAt?: string | null;
  /**
   * A pause's record: the exact instant the pause set the key's expiry to
   * (undefined when the record carries no readable one). A release's record
   * written because a pause was not applied names the same instant.
   */
  pausedAt?: string;
}

/** One raise or restore record of the organization's rule (T6). */
export interface MfaRaiseRecord {
  action: (typeof MFA_RAISE_ACTIONS)[number];
  at: string;
  unknown: boolean;
  /** A raise's record: the policy before it; undefined when not readable. */
  previousPolicy?: OrganizationMfaPolicy;
  /**
   * The press this record belongs to (a uuid made on the server for each
   * Require press): a raise's own, and the one a restore closes. Undefined
   * when the row names none.
   */
  pressId?: string;
}

function detailOf(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A timestamp that parses, or null; undefined for anything else. */
function instantOrNull(v: unknown): string | null | undefined {
  if (v === null) return null;
  if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return v;
  return undefined;
}

/** A pause or release row as the trail holds it, or null when it names no key. */
export function keyPauseRecordOf(r: Record<string, unknown>): KeyPauseRecord | null {
  const action = r.action;
  if (action !== 'api_key_paused' && action !== 'api_key_released') return null;
  const at = textOrNull(r.created_at);
  const detail = detailOf(r.detail);
  const keyId = textOrNull(detail?.key_id);
  if (!at || !detail || !keyId || !isUuid(keyId)) return null;
  const record: KeyPauseRecord = {
    action,
    at,
    keyId: keyId.toLowerCase(),
    unknown: detail.outcome === 'unknown',
  };
  const pausedAt = instantOrNull(detail.paused_at);
  if (typeof pausedAt === 'string') record.pausedAt = pausedAt;
  if (action === 'api_key_paused') {
    record.previousExpiresAt = Object.prototype.hasOwnProperty.call(detail, 'previous_expires_at')
      ? instantOrNull(detail.previous_expires_at)
      : undefined;
  }
  return record;
}

/** A raise or restore row as the trail holds it, or null. */
export function mfaRaiseRecordOf(r: Record<string, unknown>): MfaRaiseRecord | null {
  const action = r.action;
  if (action !== 'org_mfa_required' && action !== 'org_mfa_requirement_restored') return null;
  const at = textOrNull(r.created_at);
  const detail = detailOf(r.detail);
  if (!at || !detail) return null;
  const record: MfaRaiseRecord = { action, at, unknown: detail.outcome === 'unknown' };
  const pressId = textOrNull(detail.press_id);
  if (pressId && isUuid(pressId)) record.pressId = pressId.toLowerCase();
  if (action === 'org_mfa_required') {
    record.previousPolicy =
      readOrganizationMfaPolicy({ mfa_policy: detail.previous_policy }) ?? undefined;
  }
  return record;
}

/**
 * An instant as exact digits, so two readings of one stored time compare equal
 * whatever way they are written ("Z" or "+00:00", a "T" or a space, trailing
 * zeros kept or dropped) and two times a microsecond apart do not. Null when
 * it is not a time.
 */
export function instantKey(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(
      v.trim(),
    );
  if (!m) return null;
  let zone = m[4]!.toUpperCase();
  if (zone !== 'Z') {
    zone =
      zone.length === 3
        ? `${zone}:00`
        : zone.length === 5
          ? `${zone.slice(0, 3)}:${zone.slice(3)}`
          : zone;
  }
  const whole = Date.parse(`${m[1]}T${m[2]}${zone}`);
  if (!Number.isFinite(whole)) return null;
  return `${whole}.${(m[3] ?? '').padEnd(9, '0')}`;
}

/** Whether two stored times are exactly the same instant. */
export function sameInstant(a: unknown, b: unknown): boolean {
  const x = instantKey(a);
  return x !== null && x === instantKey(b);
}

/**
 * THE PAIRING (T4), for a pause made THE EARLIER WAY (by the key's expiry,
 * before 0486's columns were used; the console no longer makes one, and
 * Release still undoes one that exists). A pause record made through
 * admin_pause_api_key carries no `previous_expires_at`, so it never pairs
 * here. A key is paused this way by the platform exactly when it is not
 * revoked and its `expires_at` is the same instant (instantKey) as the
 * `paused_at` of SOME `api_key_paused` record of that key that carries a
 * readable previous expiry; if several match, the newest decides. Release
 * and "not applied" records are the trail only and decide nothing: a
 * release that acted moved the key off that instant, and a pause that did
 * not act never put the key on it. A pause that got no answer counts like
 * any other (the key itself decides). `records` are the key's, NEWEST FIRST.
 */
export function platformPauseOf(
  key: { expires_at?: unknown; revoked_at?: unknown },
  records: readonly KeyPauseRecord[],
): PlatformKeyPause | null {
  if (textOrNull(key.revoked_at) !== null) return null;
  const expires = textOrNull(key.expires_at);
  if (expires === null) return null;
  for (const r of records) {
    if (r.action !== 'api_key_paused') continue;
    if (r.pausedAt === undefined || r.previousExpiresAt === undefined) continue;
    if (!sameInstant(expires, r.pausedAt)) continue;
    return { since: r.pausedAt, pausedAt: r.pausedAt, previousExpiresAt: r.previousExpiresAt };
  }
  return null;
}

/**
 * The platform's raise that is still open (T6), from records NEWEST FIRST: a
 * raise (with a `press_id` and a readable previous policy) that no answered
 * restore record names. A restore closes only the raise whose `press_id` it
 * names, never another, so a late or "not applied" restore cannot hide a
 * raise in force. A restore that got no answer closes nothing. A raise row
 * without a `press_id` is not open. Null: none open. The newest open raise
 * is returned.
 */
export function openMfaRaise(
  records: readonly MfaRaiseRecord[],
): { since: string; previousPolicy: OrganizationMfaPolicy; pressId: string } | null {
  const closed = new Set<string>();
  for (const r of records) {
    if (r.action === 'org_mfa_requirement_restored' && !r.unknown && r.pressId) {
      closed.add(r.pressId);
    }
  }
  for (const r of records) {
    if (r.action !== 'org_mfa_required') continue;
    if (!r.pressId || !r.previousPolicy || closed.has(r.pressId)) continue;
    return { since: r.at, previousPolicy: r.previousPolicy, pressId: r.pressId };
  }
  return null;
}

/**
 * A failed read's code only (the database's code, or an HTTP status), for a
 * report: never the error itself, nor its text.
 */
export function readFailureCode(failure: unknown): string | null {
  if (!failure || typeof failure !== 'object') return null;
  const f = failure as { code?: unknown; status?: unknown };
  if (typeof f.code === 'string' && f.code.length > 0) return f.code;
  if (typeof f.status === 'number') return String(f.status);
  return null;
}

/** The columns of a pause record's row are PLATFORM_RECORD_COLUMNS; only pause rows are read for pairing. */
type PauseRead =
  { ok: true; records: KeyPauseRecord[]; capped: boolean } | { ok: false; code: string | null };

/**
 * One key's pause records, newest first (at most KEY_PAUSE_RECORD_LIMIT;
 * `capped`: there are older ones). Release records are not read: they decide
 * nothing (platformPauseOf). Never throws; a failed read answers its code
 * only.
 */
export async function readKeyPauseRecords(
  admin: Admin,
  organizationId: string,
  keyId: string,
): Promise<PauseRead> {
  const limit = KEY_PAUSE_RECORD_LIMIT;
  try {
    const answer = await admin
      .from('platform_admin_audit')
      .select(PLATFORM_RECORD_COLUMNS)
      .eq('target_organization_id', organizationId)
      .eq('action', 'api_key_paused')
      .eq('detail->>key_id', keyId)
      .order('created_at', { ascending: false })
      .limit(limit + 1);
    const rows = rowsOf(answer);
    if (rows === null) return { ok: false, code: readFailureCode(answer.error) };
    const records = rows
      .slice(0, limit)
      .map(keyPauseRecordOf)
      .filter((r): r is KeyPauseRecord => r !== null);
    return { ok: true, records, capped: rows.length > limit };
  } catch (e) {
    return { ok: false, code: readFailureCode(e) };
  }
}

/** The most pause rows the view reads in its one read. */
export const ORG_KEY_PAUSE_ROW_CAP = 1000;

/**
 * The view's ONE read of pause records, for the candidate keys of the
 * organization (at most ORG_KEY_PAUSE_READ_LIMIT of them), newest first with
 * a hard cap. Grouped per key (each key's newest KEY_PAUSE_RECORD_LIMIT);
 * `cut`: the cap was reached, so a key's rows may be missing.
 */
async function readPauseRecordsForKeys(
  admin: Admin,
  organizationId: string,
  keyIds: readonly string[],
): Promise<
  | { ok: true; byKey: Map<string, { records: KeyPauseRecord[]; more: boolean }>; cut: boolean }
  | { ok: false; code: string | null }
> {
  const cap = Math.min(keyIds.length * KEY_PAUSE_RECORD_LIMIT, ORG_KEY_PAUSE_ROW_CAP);
  try {
    const answer = await admin
      .from('platform_admin_audit')
      .select(PLATFORM_RECORD_COLUMNS)
      .eq('target_organization_id', organizationId)
      .eq('action', 'api_key_paused')
      // in-list-bound: the candidate keys of one organization, at most ORG_KEY_PAUSE_READ_LIMIT
      .in('detail->>key_id', [...keyIds])
      .order('created_at', { ascending: false })
      .limit(cap + 1);
    const rows = rowsOf(answer);
    if (rows === null) return { ok: false, code: readFailureCode(answer.error) };
    const byKey = new Map<string, { records: KeyPauseRecord[]; more: boolean }>();
    for (const r of rows.slice(0, cap)) {
      const rec = keyPauseRecordOf(r);
      if (!rec) continue;
      const g = byKey.get(rec.keyId) ?? { records: [], more: false };
      if (g.records.length < KEY_PAUSE_RECORD_LIMIT) g.records.push(rec);
      else g.more = true;
      byKey.set(rec.keyId, g);
    }
    return { ok: true, byKey, cut: rows.length > cap };
  } catch (e) {
    return { ok: false, code: readFailureCode(e) };
  }
}

/**
 * The organization's authenticator rule (T6), for the view and the rule
 * tools: its policy as stored, the platform's open raise (openMfaRaise), and
 * whether the organization's own audit log records a change of the rule
 * after that raise (0467's trigger writes one row for every change, by
 * anyone, in the change's own transaction). The platform writes its record
 * BEFORE its change, so the row for its own change is later than the record;
 * exactly one such row per raise is set aside (see below).
 * Never throws. `missing`: the organization is not there.
 */
export async function readAuthenticatorRule(
  admin: Admin,
  organizationId: string,
): Promise<
  { ok: true; rule: AuthenticatorRule } | { ok: false; missing: boolean; code: string | null }
> {
  try {
    const org = await admin
      .from('organizations')
      .select('mfa_policy')
      .eq('id', organizationId)
      .maybeSingle();
    if (org.error) return { ok: false, missing: false, code: readFailureCode(org.error) };
    if (!org.data) return { ok: false, missing: true, code: null };
    const policy = readOrganizationMfaPolicy(org.data as { mfa_policy?: unknown });
    if (policy === null) return { ok: false, missing: false, code: 'policy_unreadable' };

    const answer = await admin
      .from('platform_admin_audit')
      .select(PLATFORM_RECORD_COLUMNS)
      .eq('target_organization_id', organizationId)
      // in-list-bound: the two fixed action names of a raise and a restore
      .in('action', [...MFA_RAISE_ACTIONS])
      .order('created_at', { ascending: false })
      .limit(ORG_MFA_RECORD_LIMIT);
    const rows = rowsOf(answer);
    if (rows === null) return { ok: false, missing: false, code: readFailureCode(answer.error) };
    const open = openMfaRaise(
      rows.map(mfaRaiseRecordOf).filter((r): r is MfaRaiseRecord => r !== null),
    );
    if (!open) return { ok: true, rule: { policy, raise: { state: 'none' } } };

    // The platform's own raise writes its record BEFORE it changes the rule,
    // so 0467's row for that very change is later than the record. Exactly
    // ONE row is set aside for it: the earliest later row made by the service
    // role with no actor, from the policy the raise replaced to Required for
    // everyone. Every other later row is the organization's change.
    const later = await admin
      .from('audit_logs')
      .select(
        'created_at, user_id, made_as:metadata->>made_as, before_policy:metadata->before->>mfa_policy, after_policy:metadata->after->>mfa_policy',
      )
      .eq('organization_id', organizationId)
      .eq('event', MFA_POLICY_CHANGED_EVENT)
      .gt('created_at', open.since)
      .order('created_at', { ascending: true })
      .limit(ORG_MFA_LATER_CHANGE_LIMIT);
    const laterRows = rowsOf(later);
    if (laterRows === null)
      return { ok: false, missing: false, code: readFailureCode(later.error) };
    const own = laterRows.findIndex(
      (r) =>
        r.user_id === null &&
        r.made_as === 'service_role' &&
        r.before_policy === open.previousPolicy &&
        r.after_policy === 'all_required',
    );
    const byOrg = laterRows.length - (own >= 0 ? 1 : 0) > 0;
    if (byOrg) {
      return { ok: true, rule: { policy, raise: { state: 'changed_by_org', ...open } } };
    }
    // No change since the raise, yet not Required for everyone: the raise
    // never took effect (a press that got no answer and did not act).
    if (policy !== 'all_required') return { ok: true, rule: { policy, raise: { state: 'none' } } };
    return { ok: true, rule: { policy, raise: { state: 'open', ...open } } };
  } catch (e) {
    return { ok: false, missing: false, code: readFailureCode(e) };
  }
}

async function readRuleBlock(
  admin: Admin,
  organizationId: string,
): Promise<OrganizationSecurityBlocks['authenticatorRule']> {
  const read = await readAuthenticatorRule(admin, organizationId);
  if (read.ok) return { state: 'ok', rule: read.rule };
  reportBlockFailure(VIEW, 'authenticator_rule', { code: read.code });
  return { state: 'failed' };
}

/**
 * The platform's pause on a key row (0486's columns), or null: none, or a
 * revoked key (a revoked key keeps its pause as the record of it; it is
 * revoked, not paused). `now` decides only whether the release is overdue.
 */
export function platformHoldOf(row: Record<string, unknown>, now: number): PlatformKeyHold | null {
  if (textOrNull(row.revoked_at) !== null) return null;
  const since = textOrNull(row.platform_paused_at);
  if (since === null) return null;
  const until = textOrNull(row.platform_paused_until);
  const end = until === null ? Number.NaN : Date.parse(until);
  return { since, until, releaseOverdue: Number.isFinite(end) && end <= now };
}

function keyStatusOf(
  row: Record<string, unknown>,
  hold: PlatformKeyHold | null,
  pause: PlatformKeyPause | null,
  now: number,
): OrgApiKey['status'] {
  if (textOrNull(row.revoked_at) !== null) return 'revoked';
  if (hold || pause) return 'paused';
  const expires = textOrNull(row.expires_at);
  if (expires !== null && Date.parse(expires) <= now) return 'expired';
  return 'active';
}

/**
 * A key that could be under the platform's pause made the earlier way: not
 * revoked, no pause on the row (0486), its expiry set and already passed.
 */
function couldBePaused(row: Record<string, unknown>, now: number): boolean {
  if (textOrNull(row.revoked_at) !== null) return false;
  if (textOrNull(row.platform_paused_at) !== null) return false;
  const expires = textOrNull(row.expires_at);
  if (expires === null) return false;
  const at = Date.parse(expires);
  return Number.isFinite(at) && at <= now;
}

/** The organization's API keys, never their hash, each with the platform's pause on the row or its open pause made the earlier way. */
async function readApiKeys(
  admin: Admin,
  organizationId: string,
  now: number,
): Promise<OrganizationSecurityBlocks['apiKeys']> {
  try {
    const answer = await admin
      .from('api_keys')
      .select(API_KEY_COLUMNS)
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(ORG_API_KEY_LIMIT + 1);
    const rows = rowsOf(answer);
    if (rows === null) {
      reportBlockFailure(VIEW, 'api_keys', answer.error);
      return { state: 'failed' };
    }
    const shown = rows.slice(0, ORG_API_KEY_LIMIT);

    // The pause records are read for the keys that could be paused, one key
    // at a time, so the read is bounded by those keys and a pause can never
    // be pushed out of view by other keys' records.
    const candidates = shown
      .filter((r) => couldBePaused(r, now))
      .map((r) => textOrNull(r.id))
      .filter((id): id is string => id !== null && isUuid(id))
      .map((id) => id.toLowerCase());
    const toRead = candidates.slice(0, ORG_KEY_PAUSE_READ_LIMIT);
    const read =
      toRead.length > 0 ? await readPauseRecordsForKeys(admin, organizationId, toRead) : null;
    if (read && !read.ok) reportBlockFailure(VIEW, 'api_key_pauses', { code: read.code });
    const readable = new Set(toRead);
    const anyFailed = read !== null && !read.ok;
    let anyUnread = candidates.length > toRead.length;
    const keys = shown.map((r): OrgApiKey => {
      const id = textOrNull(r.id);
      const keyId = id !== null && isUuid(id) ? id.toLowerCase() : null;
      let platformPause: PlatformKeyPause | null = null;
      let unread = keyId !== null && couldBePaused(r, now) && !readable.has(keyId);
      if (keyId && readable.has(keyId)) {
        if (!read || !read.ok) {
          unread = true;
        } else {
          const group = read.byKey.get(keyId);
          platformPause = group ? platformPauseOf(r, group.records) : null;
          // No pause among the rows read, yet rows may have been cut: not known.
          if (!platformPause && (read.cut || group?.more)) unread = true;
        }
      }
      if (unread) anyUnread = true;
      return {
        id: keyId,
        name: textOrNull(r.name) ?? 'API key',
        keyPrefix: textOrNull(r.key_prefix) ?? '',
        scopes: Array.isArray(r.scopes)
          ? (r.scopes as unknown[]).filter((s): s is string => typeof s === 'string')
          : [],
        createdAt: textOrNull(r.created_at),
        lastUsedAt: textOrNull(r.last_used_at),
        expiresAt: textOrNull(r.expires_at),
        status: keyStatusOf(r, platformHoldOf(r, now), platformPause, now),
        platformHold: platformHoldOf(r, now),
        platformPause,
        ...(unread ? { pauseUnread: true as const } : {}),
      };
    });
    return {
      state: 'ok',
      rows: keys,
      capped: rows.length > ORG_API_KEY_LIMIT,
      pauseRecords: anyFailed ? 'failed' : anyUnread ? 'capped' : 'read',
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'api_keys', e);
    return { state: 'failed' };
  }
}

/** One embedded person (object or one-row array), or null. */
function personOf(v: unknown): { full_name?: unknown; email?: unknown } | null {
  const one = Array.isArray(v) ? v[0] : v;
  return one && typeof one === 'object' ? (one as { full_name?: unknown; email?: unknown }) : null;
}

/** The organization's newest audit entries. */
async function readAudit(
  admin: Admin,
  organizationId: string,
): Promise<SecurityDetailsBlock<OrgAuditRow>> {
  try {
    const answer = await admin
      .from('audit_logs')
      .select(ORG_AUDIT_COLUMNS)
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(ORG_AUDIT_LIMIT + 1);
    const rows = rowsOf(answer);
    if (rows === null) {
      reportBlockFailure(VIEW, 'audit', answer.error);
      return { state: 'failed' };
    }
    const entries = rows
      .map((r): OrgAuditRow | null => {
        const event = textOrNull(r.event);
        const createdAt = textOrNull(r.created_at);
        if (!event || !createdAt) return null;
        const actor = personOf(r.actor);
        const userId = textOrNull(r.user_id);
        return {
          event,
          createdAt,
          actorName: textOrNull(actor?.full_name),
          actorEmail: textOrNull(actor?.email),
          actorDeleted: isDeletedPerson(userId, r.deleted_users, 'user_id'),
          entityType: textOrNull(r.entity_type),
          ip: textOrNull(r.ip),
        };
      })
      .filter((r): r is OrgAuditRow => r !== null);
    return {
      state: 'ok',
      rows: entries.slice(0, ORG_AUDIT_LIMIT),
      capped: rows.length > ORG_AUDIT_LIMIT,
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'audit', e);
    return { state: 'failed' };
  }
}

function alertStatusOf(v: unknown): OrgSignInAlert['status'] | null {
  return v === 'open' || v === 'was_me' || v === 'not_me' ? v : null;
}

function alertOf(r: Record<string, unknown>): OrgSignInAlert | null {
  const status = alertStatusOf(r.status);
  const createdAt = textOrNull(r.created_at);
  if (!status || !createdAt) return null;
  const member = personOf(r.member);
  return {
    memberName: textOrNull(member?.full_name),
    memberEmail: textOrNull(member?.email),
    newDevice: r.new_device === true,
    newCountry: r.new_country === true,
    client: r.client === 'phone' ? 'phone' : 'web',
    deviceFamily: textOrNull(r.device_family) ?? 'Unknown device',
    country: textOrNull(r.country),
    city: textOrNull(r.city),
    status,
    resolvedAt: textOrNull(r.resolved_at),
    createdAt,
  };
}

/**
 * The sign-in alerts of the organization's members: the members first (at
 * most ORG_ALERT_MEMBER_CAP), then each batch of 100 accounts' newest alerts
 * of the window, merged and cut to the newest ORG_SIGN_IN_ALERT_LIMIT. Any
 * read that fails fails the block: a half list is never shown as the list.
 */
async function readSignInAlerts(
  admin: Admin,
  organizationId: string,
  now: number,
): Promise<OrganizationSecurityDetails['signInAlerts']> {
  try {
    const membersAnswer = await admin
      .from('organization_members')
      .select('user_id', { count: 'exact' })
      .eq('organization_id', organizationId)
      .not('accepted_at', 'is', null)
      .is('impersonation_expires_at', null)
      // Newest members first: past the cap, the accounts left out are the
      // oldest, never the most recently added.
      .order('accepted_at', { ascending: false })
      .order('user_id', { ascending: false })
      .limit(ORG_ALERT_MEMBER_CAP);
    const memberRows = rowsOf(membersAnswer);
    if (memberRows === null) {
      reportBlockFailure(VIEW, 'sign_in_alerts', membersAnswer.error);
      return { state: 'failed' };
    }
    const userIds = memberRows
      .map((r) => textOrNull(r.user_id))
      .filter((id): id is string => id !== null);
    // The exact total says whether there are more than the cap (a page can
    // never hold more than the cap); without a total, a full page is not proof.
    const total = typeof membersAnswer.count === 'number' ? membersAnswer.count : null;
    const membersCapped =
      total !== null ? total > ORG_ALERT_MEMBER_CAP : memberRows.length > ORG_ALERT_MEMBER_CAP;
    if (userIds.length === 0) return { state: 'ok', rows: [], capped: false, membersCapped };

    const since = daysBefore(now, ORG_SIGN_IN_ALERT_DAYS);
    // Each batch's own newest (a top-k per batch), at most 6 batches at once.
    const answers = await mapIdBatches(
      userIds,
      async (batch): Promise<{ data: unknown; error: unknown }> =>
        await admin
          .from('sign_in_alerts')
          .select(ORG_SIGN_IN_ALERT_COLUMNS)
          .in('user_id', batch)
          .gte('created_at', since)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .limit(ORG_SIGN_IN_ALERT_LIMIT + 1),
    );
    const merged: OrgSignInAlert[] = [];
    let read = 0;
    for (const answer of answers) {
      const rows = rowsOf(answer);
      if (rows === null) {
        reportBlockFailure(VIEW, 'sign_in_alerts', answer.error);
        return { state: 'failed' };
      }
      read += rows.length;
      for (const r of rows) {
        const alert = alertOf(r);
        if (alert) merged.push(alert);
      }
    }
    // Newest first across the batches (each batch is already newest first).
    merged.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    return {
      state: 'ok',
      rows: merged.slice(0, ORG_SIGN_IN_ALERT_LIMIT),
      capped: read > ORG_SIGN_IN_ALERT_LIMIT,
      membersCapped,
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'sign_in_alerts', e);
    return { state: 'failed' };
  }
}
