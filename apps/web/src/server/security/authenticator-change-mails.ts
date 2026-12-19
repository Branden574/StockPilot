import 'server-only';

import { createHash } from 'node:crypto';

import { reportedMemberName } from '@/lib/auth/sign-in-alert-words';
import {
  authenticatorUnrecordedWords,
  renderAuthenticatorAddedUnrecordedEmail,
  renderAuthenticatorChangedEmail,
} from '@/lib/email/es/families/security';
import { sendEmail } from '@/lib/email/resend';
import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification } from '@/server/services/notifications';

type Admin = ReturnType<typeof createAdminClient>;

/**
 * WHEN THE DATABASE RECORDS AN AUTHENTICATOR ADDED OR REMOVED, THE PERSON IS
 * TOLD BY EMAIL, ONCE; AND WHEN IT RECORDS AN ADDED ONE THE APP HAS NO RECORD
 * OF ITS OWN SET-UP FOR, THE ORGANIZATION'S OWNERS AND ADMINS ARE TOLD, ONCE.
 *
 * Called by an existing frequent job (app/api/cron/schedule-reminders), after
 * that job's own work and behind its secret check. It reads the audit rows
 * the database wrote (migration 0572: auth_factor.enrolled and
 * auth_factor.unenrolled, metadata.source 'database') and never writes what
 * the database records. Never throws; its answer is counts only.
 *
 * WINDOW, WAIT, CAP. A row is looked at when it is at least WAIT old (the
 * app writes its own `mfa.enrolled` row after the database's, and a passkey's
 * hidden factor is recorded by then) and at most LOOKBACK old (an outage is
 * caught up inside it; nothing is sent for an older row). Rows are taken
 * oldest first; at most ROW_CAP rows are acted on per run, at most
 * SCAN_PAGES x SCAN_PAGE rows are read, at most ADMIN_CAP owners and admins
 * are told per row, and no row starts after the run's budget. What is left
 * waits for the next run.
 *
 * WHAT IS NOT MAILED. The hidden factor of a passkey (its "bridge") is not a
 * person's authenticator: an added one is the account's recorded bridge
 * (public.passkey_bridges); a removed one follows the account's last passkey
 * marked removed within minutes (public.member_passkeys.removed_at; see isHiddenFactor). Both
 * get a marker with outcome 'hidden_factor' and nothing is sent.
 *
 * ONCE PER EVENT. Two parts per recorded row, 'person' and 'admin', each with
 * its own MARKER: an audit row (event auth_factor.change_handled, no
 * organization) whose id is made from the recorded row's id and the part
 * (markerId), so the audit_logs primary key allows ONE marker per part: a
 * second insert is refused (23505), which is taken as "already handled". A
 * part is acted on only while its marker is missing. Around the send:
 *   1. a LEASE, a one-holder claim (checkRateLimit limit 1, LEASE_MS, closed
 *      mode: a limiter that cannot answer means "not now"), so two runs at
 *      once act on a row once; a run that crashes leaves the lease to lapse
 *      and the next run goes again;
 *   2. a TRY COUNT (MAX_TRIES per part per row, TRY_WINDOW_MS), so a mail that
 *      keeps failing, or a marker that cannot be written, ends after
 *      MAX_TRIES sends at most; the part is then marked 'gave_up'.
 * The marker is written AFTER the send. So the failure sides are:
 *   - mail sent, marker not written (the write failed, or the run died
 *     between): the lease lapses and a later run sends AGAIN, at most
 *     MAX_TRIES mails in all for that row. A duplicate, never a missing mail.
 *   - mail not sent: no marker; retried on later runs, up to MAX_TRIES.
 *   - the limiter cannot answer: nothing is sent this run; retried later.
 * The admin notice is the same: the notice audit row
 * (auth_factor.added_unrecorded, in the account's organization) is written
 * FIRST under its own made id (a second run cannot write a second one), then
 * the in-app notices and emails, then the marker.
 */

export const LOOKBACK_MS = 72 * 60 * 60_000;
export const WAIT_MS = 5 * 60_000;
export const ROW_CAP = 10;
export const ADMIN_CAP = 10;
export const SCAN_PAGE = 50;
export const SCAN_PAGES = 8;
export const LEASE_MS = 9 * 60_000;
export const MAX_TRIES = 3;
export const TRY_WINDOW_MS = 96 * 60 * 60_000;
export const SEND_GAP_MS = 600;
export const DEFAULT_BUDGET_MS = 40_000;
/** The app's own rows are written after the database's: look from a minute before it. */
const APP_ROW_BEFORE_MS = 60_000;
/** The passkey is marked removed shortly BEFORE its hidden factor is removed (a retry can take longer). */
const PASSKEY_REMOVAL_BEFORE_MS = 10 * 60_000;
const PASSKEY_REMOVAL_AFTER_MS = 60_000;
const MEMBERSHIP_ORGS_MAX = 25;

export const HANDLED_EVENT = 'auth_factor.change_handled';
export const NOTICE_EVENT = 'auth_factor.added_unrecorded';
export const NOTICE_TYPE = 'security.authenticator_added_unrecorded';
export const NOTICE_TITLE = "An authenticator was added to a member's account";
/** A real page (the organization's security activity); on the phone the dashboard catch-all opens Home. */
export const NOTICE_LINK = '/dashboard/settings/security/activity';
const ENROLLED = 'auth_factor.enrolled';
const UNENROLLED = 'auth_factor.unenrolled';

type Part = 'person' | 'admin';

interface Recorded {
  id: string;
  organizationId: string | null;
  userId: string;
  factorId: string;
  factorType: string | null;
  change: 'added' | 'removed';
  at: number;
}

export interface AuthenticatorMailsSummary {
  scanned: number;
  acted: number;
  mailed: number;
  adminNotices: number;
  hidden: number;
  deferred: number;
  failed: number;
  stoppedAtBudget: boolean;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function metaText(meta: unknown, key: string): string | null {
  if (meta === null || typeof meta !== 'object') return null;
  return text((meta as Record<string, unknown>)[key]);
}

/** The id of a recorded row's marker (or notice): a version 8 uuid made from the row's id and the part. */
export function markerId(recordedId: string, part: Part | 'notice'): string {
  const h = createHash('sha256').update(`authenticator-change:${recordedId}:${part}`).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const whenWords = (ms: number) =>
  `${new Date(ms).toLocaleString('en-US', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC`;

function kindWords(factorType: string | null): string | null {
  switch (factorType) {
    case 'totp':
      return 'Authenticator app';
    case 'phone':
      return 'Phone number';
    case 'webauthn':
      return 'Security key or passkey';
    default:
      return null;
  }
}

function fail(step: string, error: { code?: string; message?: string } | null, extra: Record<string, string | number> = {}) {
  void reportError(new Error(`Authenticator change mails: ${step}`), {
    tag: 'cron.authenticator-change-mails',
    level: 'warning',
    extra: { step, code: error?.code ?? 'none', ...extra },
  });
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface RunOptions {
  /** How long this run may start new work. */
  budgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Writes a marker (or the notice row); true when it is there afterwards (written now, or already). */
async function writeRow(
  admin: Admin,
  row: {
    id: string;
    organization_id: string | null;
    user_id: string | null;
    event: string;
    metadata: Record<string, unknown>;
  },
): Promise<boolean> {
  const first = await admin.from('audit_logs').insert(row);
  if (!first.error || first.error.code === '23505') return true;
  // The account's profile is gone (23503): the row is still written, without it.
  if (first.error.code === '23503' && row.user_id !== null) {
    const second = await admin.from('audit_logs').insert({ ...row, user_id: null });
    if (!second.error || second.error.code === '23505') return true;
    fail('row_not_written', second.error, { event: row.event });
    return false;
  }
  fail('row_not_written', first.error, { event: row.event });
  return false;
}

function markerRow(rec: Recorded, part: Part, outcome: string, extra: Record<string, unknown> = {}) {
  return {
    id: markerId(rec.id, part),
    organization_id: null,
    user_id: null,
    event: HANDLED_EVENT,
    metadata: {
      entity_type: 'audit_row',
      entity_id: rec.id,
      warehouse_id: null,
      before: null,
      after: null,
      reason: null,
      source: 'web',
      is_system: true,
      recorded_audit_id: rec.id,
      part,
      outcome,
      ...extra,
    },
  };
}

/** The one-holder lease and the try count of one part of one row. */
async function takeTurn(rec: Recorded, part: Part): Promise<'go' | 'busy' | 'spent'> {
  const lease = await checkRateLimit(`auth-change-lease:${rec.id}:${part}`, 1, LEASE_MS, 'closed');
  if (!lease.allowed) return 'busy';
  const tries = await checkRateLimit(`auth-change-tries:${rec.id}:${part}`, MAX_TRIES, TRY_WINDOW_MS, 'closed');
  if (tries.failed) return 'busy';
  return tries.allowed ? 'go' : 'spent';
}

async function readRecorded(admin: Admin, fromIso: string, toIso: string, page: number): Promise<Array<Record<string, unknown>> | null> {
  const { data, error } = await admin
    .from('audit_logs')
    .select('id, organization_id, user_id, event, metadata, created_at')
    .in('event', ['auth_factor.enrolled', 'auth_factor.unenrolled'])
    .eq('metadata->>source', 'database')
    .gte('created_at', fromIso)
    .lte('created_at', toIso)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range(page * SCAN_PAGE, page * SCAN_PAGE + SCAN_PAGE - 1);
  if (error || !Array.isArray(data)) {
    fail('read_recorded', error);
    return null;
  }
  return data as Array<Record<string, unknown>>;
}

function recordedOf(r: Record<string, unknown>): Recorded | null {
  const id = text(r.id);
  const event = text(r.event);
  const at = Date.parse(String(r.created_at));
  const userId = metaText(r.metadata, 'target_user_id') ?? text(r.user_id);
  const factorId = metaText(r.metadata, 'factor_id');
  if (!id || !userId || !factorId || !Number.isFinite(at)) return null;
  if (event !== ENROLLED && event !== UNENROLLED) return null;
  return {
    id,
    organizationId: text(r.organization_id),
    userId,
    factorId,
    factorType: metaText(r.metadata, 'factor_type'),
    change: event === ENROLLED ? 'added' : 'removed',
    at,
  };
}

/** The ids of the markers that exist among `ids`; null when they could not be read. */
async function existingMarkers(admin: Admin, ids: string[]): Promise<Set<string> | null> {
  const found = new Set<string>();
  const { data, error } = await admin
    .from('audit_logs')
    .select('id')
    // in-list-bound: at most 2 ids for each of SCAN_PAGE (50) rows
    .in('id', ids);
  if (error || !Array.isArray(data)) {
    fail('read_markers', error);
    return null;
  }
  for (const r of data as Array<{ id?: unknown }>) {
    const id = text(r.id);
    if (id) found.add(id);
  }
  return found;
}

/** Whether the row is the hidden factor of a passkey, not a person's authenticator. */
async function isHiddenFactor(admin: Admin, rec: Recorded): Promise<boolean> {
  try {
    if (rec.change === 'added') {
      const { data, error } = await admin
        .from('passkey_bridges')
        .select('factor_id')
        .eq('user_id', rec.userId)
        .eq('factor_id', rec.factorId)
        .maybeSingle();
      if (error) {
        fail('read_bridge', error);
        return false;
      }
      return data !== null && data !== undefined;
    }
    // The bridge record is deleted BEFORE its factor, and the app's own
    // record of a removed passkey (passkey.removed) does not carry the
    // factor id, so a removed hidden factor cannot be matched by id. It is
    // told by what the database keeps: the account's last passkey was marked
    // removed (member_passkeys.removed_at, whatever path removed it,
    // recovery code and support included) in the minutes before the factor
    // went, and no passkey is active now. A real authenticator removed in
    // those minutes by someone who has just removed their last passkey is
    // not mailed.
    const removed = await admin
      .from('member_passkeys')
      .select('id')
      .eq('user_id', rec.userId)
      .gte('removed_at', new Date(rec.at - PASSKEY_REMOVAL_BEFORE_MS).toISOString())
      .lte('removed_at', new Date(rec.at + PASSKEY_REMOVAL_AFTER_MS).toISOString())
      .limit(1);
    if (removed.error || !Array.isArray(removed.data)) {
      fail('read_passkey_removal', removed.error);
      return false;
    }
    if (removed.data.length === 0) return false;
    const active = await admin
      .from('member_passkeys')
      .select('id')
      .eq('user_id', rec.userId)
      .is('removed_at', null)
      .limit(1);
    if (active.error || !Array.isArray(active.data)) {
      fail('read_passkey_removal', active.error);
      return false;
    }
    return active.data.length === 0;
  } catch {
    return false;

  }
}

type Person = { id: string; fullName: string | null; email: string | null; disabled: boolean };

async function profilesOf(admin: Admin, ids: string[]): Promise<Map<string, Person> | null> {
  const out = new Map<string, Person>();
  if (ids.length === 0) return out;
  const { data, error } = await admin
    .from('user_profiles')
    .select('id, full_name, email, disabled_at')
    // in-list-bound: the member and at most 50 owners and admins of one organization
    .in('id', ids);
  if (error || !Array.isArray(data)) {
    fail('read_profiles', error);
    return null;
  }
  for (const r of data as Array<Record<string, unknown>>) {
    const id = text(r.id);
    if (!id) continue;
    out.set(id, { id, fullName: text(r.full_name), email: text(r.email), disabled: Boolean(r.disabled_at) });
  }
  return out;
}

interface Totals {
  mailed: number;
  adminNotices: number;
  hidden: number;
  deferred: number;
  failed: number;
}

async function personPart(admin: Admin, rec: Recorded, t: Totals): Promise<void> {
  const turn = await takeTurn(rec, 'person');
  if (turn === 'busy') {
    t.deferred += 1;
    return;
  }
  if (turn === 'spent') {
    fail('gave_up', null, { part: 'person' });
    await writeRow(admin, markerRow(rec, 'person', 'gave_up'));
    t.failed += 1;
    return;
  }
  let address: string | null = null;
  try {
    const got = await admin.auth.admin.getUserById(rec.userId);
    if (got.error && got.error.status === 404) {
      await writeRow(admin, markerRow(rec, 'person', 'no_account'));
      return;
    }
    if (got.error) fail('read_account', got.error);
    address = text(got.data?.user?.email);
  } catch {
    fail('read_account', null);
  }
  if (!address) {
    // A try is used; the account is read again on the next run.
    t.failed += 1;
    return;
  }
  let sent = false;
  try {
    const message = renderAuthenticatorChangedEmail({
      email: address,
      change: rec.change,
      kind: kindWords(rec.factorType),
      when: whenWords(rec.at),
      appUrl: env.NEXT_PUBLIC_APP_URL,
    });
    const answer = await sendEmail({
      to: address,
      subject: message.subject,
      html: message.html,
      text: message.text,
      from: message.from,
    });
    sent = answer.ok === true;
    if (!sent) fail('person_mail_not_sent', null, { status: answer.status ?? 0 });
  } catch {
    fail('person_mail_threw', null);
  }
  if (!sent) {
    t.failed += 1;
    return;
  }
  t.mailed += 1;
  await writeRow(admin, markerRow(rec, 'person', 'sent'));
}

/** The account's organizations, the row's first: where the app's own row can be. */
async function accountOrganizations(admin: Admin, rec: Recorded): Promise<string[] | null> {
  const { data, error } = await admin
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', rec.userId)
    .not('accepted_at', 'is', null)
    .is('impersonation_expires_at', null)
    .order('created_at', { ascending: true })
    .limit(MEMBERSHIP_ORGS_MAX);
  if (error || !Array.isArray(data)) {
    fail('read_memberships', error);
    return null;
  }
  const ids = (data as Array<{ organization_id?: unknown }>)
    .map((r) => text(r.organization_id))
    .filter((id): id is string => id !== null);
  return [...new Set([...(rec.organizationId ? [rec.organizationId] : []), ...ids])];
}

/** Whether the app wrote its own set-up row for this factor: true, false, or null when it could not be read. */
async function appRecordExists(admin: Admin, rec: Recorded): Promise<boolean | null> {
  const orgs = await accountOrganizations(admin, rec);
  if (orgs === null) return null;
  if (orgs.length === 0) return false;
  const { data, error } = await admin
    .from('audit_logs')
    .select('id')
    .eq('event', 'mfa.enrolled')
    // in-list-bound: the account's organizations, at most 26
    .in('organization_id', orgs)
    .eq('metadata->>entity_id', rec.userId)
    .eq('metadata->>factorId', rec.factorId)
    .gte('created_at', new Date(rec.at - APP_ROW_BEFORE_MS).toISOString())
    .limit(1);
  if (error || !Array.isArray(data)) {
    fail('read_app_record', error);
    return null;
  }
  return data.length > 0;
}

async function adminPart(
  admin: Admin,
  rec: Recorded,
  t: Totals,
  clock: { over: () => boolean; sleep: (ms: number) => Promise<void> },
): Promise<void> {
  const organizationId = rec.organizationId;
  if (!organizationId) return;
  const found = await appRecordExists(admin, rec);
  if (found === null) {
    t.deferred += 1;
    return;
  }
  if (found) {
    await writeRow(admin, markerRow(rec, 'admin', 'app_record_found'));
    return;
  }
  const turn = await takeTurn(rec, 'admin');
  if (turn === 'busy') {
    t.deferred += 1;
    return;
  }
  if (turn === 'spent') {
    fail('gave_up', null, { part: 'admin' });
    await writeRow(admin, markerRow(rec, 'admin', 'gave_up'));
    t.failed += 1;
    return;
  }

  // The notice's record first, under its made id: one of it, however many runs.
  const wrote = await writeRow(admin, {
    id: markerId(rec.id, 'notice'),
    organization_id: organizationId,
    user_id: rec.userId,
    event: NOTICE_EVENT,
    metadata: {
      entity_type: 'user',
      entity_id: rec.userId,
      warehouse_id: null,
      before: null,
      after: null,
      reason: null,
      source: 'web',
      is_system: true,
      target_user_id: rec.userId,
      recorded_audit_id: rec.id,
      factor_type: rec.factorType,
    },
  });
  if (!wrote) {
    t.failed += 1;
    return;
  }

  const members = await admin
    .from('organization_members')
    .select('user_id, role')
    .eq('organization_id', organizationId)
    .in('role', ['owner', 'admin'])
    .not('accepted_at', 'is', null)
    .is('impersonation_expires_at', null)
    .order('created_at', { ascending: true })
    .limit(50);
  if (members.error || !Array.isArray(members.data)) {
    fail('read_admins', members.error);
    t.failed += 1;
    return;
  }
  const told = (members.data as Array<{ user_id?: unknown; role?: unknown }>)
    .map((m) => ({ userId: text(m.user_id), owner: m.role === 'owner' }))
    .filter((m): m is { userId: string; owner: boolean } => m.userId !== null && m.userId !== rec.userId)
    .sort((a, b) => Number(b.owner) - Number(a.owner))
    .slice(0, ADMIN_CAP);
  if (told.length === 0) {
    await writeRow(admin, markerRow(rec, 'admin', 'no_recipients'));
    return;
  }
  const people = await profilesOf(admin, [rec.userId, ...told.map((m) => m.userId)]);
  if (people === null) {
    t.failed += 1;
    return;
  }
  const orgRead = await admin.from('organizations').select('name').eq('id', organizationId).maybeSingle();
  const organizationName = text((orgRead.data as { name?: unknown } | null)?.name) ?? 'your organization';
  const member = people.get(rec.userId);
  const memberName = reportedMemberName(member?.fullName) ?? member?.email ?? 'the member';
  const words = authenticatorUnrecordedWords(memberName);

  let reached = 0;
  for (const m of told) {
    const person = people.get(m.userId);
    if (!person || person.disabled) continue;
    const id = await createNotification({
      organizationId,
      userId: m.userId,
      type: NOTICE_TYPE,
      title: NOTICE_TITLE,
      body: words,
      link: NOTICE_LINK,
      metadata: { member_id: rec.userId, recorded_audit_id: rec.id },
    });
    if (id) {
      reached += 1;
      t.adminNotices += 1;
    }
    if (person.email && !clock.over()) {
      try {
        const message = renderAuthenticatorAddedUnrecordedEmail({
          adminEmail: person.email,
          adminFirstName: person.fullName?.split(/\s+/)[0] ?? null,
          memberName,
          organizationName,
          when: whenWords(rec.at),
          appUrl: env.NEXT_PUBLIC_APP_URL,
        });
        const answer = await sendEmail({
          to: person.email,
          subject: message.subject,
          html: message.html,
          text: message.text,
          from: message.from,
        });
        if (answer.ok === true) {
          reached += 1;
          t.mailed += 1;
        } else {
          fail('admin_mail_not_sent', null, { status: answer.status ?? 0 });
        }
      } catch {
        fail('admin_mail_threw', null);
      }
      await clock.sleep(SEND_GAP_MS);
    }
  }
  if (reached === 0) {
    t.failed += 1;
    return;
  }
  await writeRow(admin, markerRow(rec, 'admin', 'notified', { reached }));
}

export async function runAuthenticatorChangeMails(options: RunOptions = {}): Promise<AuthenticatorMailsSummary> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepMs;
  const startedAt = now();
  const deadline = startedAt + (options.budgetMs ?? DEFAULT_BUDGET_MS);
  const over = () => now() >= deadline;
  const t: Totals = { mailed: 0, adminNotices: 0, hidden: 0, deferred: 0, failed: 0 };
  const summary: AuthenticatorMailsSummary = {
    scanned: 0,
    acted: 0,
    mailed: 0,
    adminNotices: 0,
    hidden: 0,
    deferred: 0,
    failed: 0,
    stoppedAtBudget: false,
  };
  try {
    const admin = createAdminClient();
    const fromIso = new Date(startedAt - LOOKBACK_MS).toISOString();
    const toIso = new Date(startedAt - WAIT_MS).toISOString();

    // Oldest first: the rows still owed a part, up to ROW_CAP of them.
    const owed: Recorded[] = [];
    for (let page = 0; page < SCAN_PAGES && owed.length < ROW_CAP; page += 1) {
      const rows = await readRecorded(admin, fromIso, toIso, page);
      if (rows === null) break;
      summary.scanned += rows.length;
      const recs = rows.map(recordedOf).filter((r): r is Recorded => r !== null);
      if (recs.length > 0) {
        const markers = await existingMarkers(
          admin,
          recs.flatMap((r) => [markerId(r.id, 'person'), markerId(r.id, 'admin')]),
        );
        if (markers === null) break;
        for (const r of recs) {
          const personOwed = !markers.has(markerId(r.id, 'person'));
          const adminOwed = r.change === 'added' && r.organizationId !== null && !markers.has(markerId(r.id, 'admin'));
          if ((personOwed || adminOwed) && owed.length < ROW_CAP) owed.push(r);
        }
      }
      if (rows.length < SCAN_PAGE) break;
    }

    const clock = { over, sleep };
    for (const rec of owed) {
      if (over()) {
        summary.stoppedAtBudget = true;
        break;
      }
      summary.acted += 1;
      try {
        // Both parts' markers, read again for this row (a run at once may have written them).
        const markers = await existingMarkers(admin, [markerId(rec.id, 'person'), markerId(rec.id, 'admin')]);
        if (markers === null) {
          t.deferred += 1;
          continue;
        }
        if (await isHiddenFactor(admin, rec)) {
          if (!markers.has(markerId(rec.id, 'person'))) await writeRow(admin, markerRow(rec, 'person', 'hidden_factor'));
          if (rec.change === 'added' && !markers.has(markerId(rec.id, 'admin'))) {
            await writeRow(admin, markerRow(rec, 'admin', 'hidden_factor'));
          }
          t.hidden += 1;
          continue;
        }
        if (!markers.has(markerId(rec.id, 'person'))) {
          await personPart(admin, rec, t);
          if (!over()) await sleep(SEND_GAP_MS);
        }
        if (rec.change === 'added' && rec.organizationId !== null && !markers.has(markerId(rec.id, 'admin'))) {
          await adminPart(admin, rec, t, clock);
        }
      } catch {
        fail('row_threw', null);
        t.failed += 1;
      }
    }
  } catch {
    fail('run_threw', null);
    t.failed += 1;
  }
  Object.assign(summary, t);
  console.info('[cron.authenticator-change-mails]', JSON.stringify(summary));
  return summary;
}
