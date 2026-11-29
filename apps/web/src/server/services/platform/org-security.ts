import 'server-only';

import { checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { reportError } from '@/lib/error-reporter';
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

import { isDeletedPerson, isUuid } from '@stockpilot/core';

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
 *     include key_hash: the name, the display prefix the organization's own
 *     admins see, the scopes, when made, last used, set to expire and
 *     revoked.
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
 * what a key is checked against, not something to show.
 */
export const API_KEY_COLUMNS =
  'name, key_prefix, scopes, created_at, last_used_at, expires_at, revoked_at';

/** The audit_logs columns read: the entity's type from the metadata, not the metadata. */
export const ORG_AUDIT_COLUMNS =
  'event, created_at, ip, user_id, deleted_users, entity_type:metadata->>entity_type, actor:user_id (full_name, email)';

/** The sign_in_alerts columns read: the organization's words for the device, no session id. */
export const ORG_SIGN_IN_ALERT_COLUMNS =
  'new_device, new_country, client, device_family, country, city, status, resolved_at, created_at, member:user_id (full_name, email)';

export interface OrgApiKey {
  name: string;
  keyPrefix: string;
  scopes: string[];
  createdAt: string | null;
  lastUsedAt: string | null;
  status: 'active' | 'revoked' | 'expired';
}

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
  apiKeys: SecurityDetailsBlock<OrgApiKey>;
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
    void reportError(e, {
      tag: 'platform.security-details',
      extra: { view: VIEW, block: 'target' },
    });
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
      audit: { state: 'failed' },
      signInAlerts: { state: 'failed' },
    };
  }
  const [apiKeys, audit, signInAlerts] = await Promise.all([
    readApiKeys(admin, organizationId, now),
    readAudit(admin, organizationId),
    readSignInAlerts(admin, organizationId, now),
  ]);
  return { state: 'blocks', apiKeys, audit, signInAlerts };
}

function keyStatusOf(row: Record<string, unknown>, now: number): OrgApiKey['status'] {
  if (textOrNull(row.revoked_at) !== null) return 'revoked';
  const expires = textOrNull(row.expires_at);
  if (expires !== null && Date.parse(expires) <= now) return 'expired';
  return 'active';
}

/** The organization's API keys, never their hash. */
async function readApiKeys(
  admin: Admin,
  organizationId: string,
  now: number,
): Promise<SecurityDetailsBlock<OrgApiKey>> {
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
    const keys = rows.map((r): OrgApiKey => ({
      name: textOrNull(r.name) ?? 'API key',
      keyPrefix: textOrNull(r.key_prefix) ?? '',
      scopes: Array.isArray(r.scopes)
        ? (r.scopes as unknown[]).filter((s): s is string => typeof s === 'string')
        : [],
      createdAt: textOrNull(r.created_at),
      lastUsedAt: textOrNull(r.last_used_at),
      status: keyStatusOf(r, now),
    }));
    return {
      state: 'ok',
      rows: keys.slice(0, ORG_API_KEY_LIMIT),
      capped: keys.length > ORG_API_KEY_LIMIT,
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
