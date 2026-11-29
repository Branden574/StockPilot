import 'server-only';

import { checkPlatformConsoleRead } from '@/lib/auth/platform-admin';
import { carriesBridgeName } from '@/lib/auth/passkey-bridge-name';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import {
  daysBefore,
  reportBlockFailure,
  rowsOf,
  textOrNull,
  type SecurityDetailsBlock,
  type SecurityDetailsStop,
} from './security-details';

import { isUuid } from '@stockpilot/core';

/**
 * ONE MEMBER'S SECURITY DETAILS for the platform console, without acting as
 * anyone (part 5, stage 5, release S5-R2a, tool T1): the two reads. The order
 * of the steps (the lookup, then the viewed_org row, then the blocks) and what
 * each answers are in ./security-details.ts. Both reads ask the console's
 * rule themselves, first, and write nothing.
 *
 * findSecurityDetailsMember: opened from a member's row on an organization's
 * Users tab, so the member is looked up IN that organization: an accepted
 * membership that is not an act-as seat, as the Users tab counts members.
 *
 * readMemberSecurityBlocks: what is read is about the ACCOUNT, not the
 * organization: a member of two organizations shows the same details from
 * either.
 *
 * The blocks, each with its source, cap and order:
 *   - sessions: NOT READ in this release. auth.sessions is reached only
 *     through list_my_sessions() (0213/0214), which lists the caller's own
 *     sessions (auth.uid()); no service-role function lists another account's
 *     sessions one by one, and this release adds no migration.
 *   - authenticators: the Auth admin factor list (auth.admin.mfa.listFactors).
 *     Type, name, status and when added; never an id, a secret, a phone
 *     number or a credential. A passkey's bridge factor is named as such,
 *     never by its reserved name. Newest first, at most 20.
 *   - passkeys: public.member_passkeys, the active ones (removed_at null), as
 *     my_passkeys() lists them: name, when added, when last used, whether it
 *     is backed up. Never the credential id, the public key, the counter or
 *     the site. Newest first, at most 20.
 *   - recovery codes: public.mfa_recovery_codes, two counts (all, unused).
 *     No code and no hash is selected: the reads ask for a count only.
 *   - sign-in alerts: public.sign_in_alerts of the last 90 days, newest first,
 *     at most 50, with the device in the member's own words (device_label)
 *     as their own list shows it. Never the session id or the device row.
 */

export const MEMBER_SIGN_IN_ALERT_DAYS = 90;
export const MEMBER_SIGN_IN_ALERT_LIMIT = 50;
export const MEMBER_FACTOR_LIMIT = 20;
export const MEMBER_PASSKEY_LIMIT = 20;

/** The member_passkeys columns read: no key material, no credential id. */
export const MEMBER_PASSKEY_COLUMNS = 'name, created_at, last_used_at, backed_up';

/** The sign_in_alerts columns read: no session id, no device row. */
export const MEMBER_SIGN_IN_ALERT_COLUMNS =
  'new_device, new_country, client, device_label, country, city, status, resolved_at, created_at';

export type MemberFactorType = 'totp' | 'phone' | 'webauthn' | 'other';

export interface MemberFactor {
  type: MemberFactorType;
  /** The name the member gave it; null for none, and for a passkey's bridge. */
  name: string | null;
  /** A factor that carries the passkey bridge's reserved name. */
  bridge: boolean;
  verified: boolean;
  createdAt: string | null;
}

export interface MemberPasskey {
  name: string;
  createdAt: string | null;
  lastUsedAt: string | null;
  backedUp: boolean;
}

export type MemberRecoveryCodes =
  { state: 'ok'; total: number; unused: number } | { state: 'failed' };

export interface MemberSignInAlert {
  newDevice: boolean;
  newCountry: boolean;
  client: 'web' | 'phone';
  deviceLabel: string;
  country: string | null;
  city: string | null;
  status: 'open' | 'was_me' | 'not_me';
  resolvedAt: string | null;
  createdAt: string;
}

export interface SecurityDetailsMember {
  userId: string;
  name: string | null;
  email: string | null;
  role: string | null;
  disabled: boolean;
}

/** The member found in the organization: whose details a view is about. */
export interface MemberSecurityTarget {
  state: 'found';
  organization: { id: string; name: string };
  member: SecurityDetailsMember;
}

/** The account's blocks, each answering on its own. */
export interface MemberSecurityBlocks {
  state: 'blocks';
  /** Not read in this release (see above). */
  sessions: { state: 'not_available' };
  factors: SecurityDetailsBlock<MemberFactor>;
  passkeys: SecurityDetailsBlock<MemberPasskey>;
  recoveryCodes: MemberRecoveryCodes;
  signInAlerts: SecurityDetailsBlock<MemberSignInAlert>;
}

/** A whole view: the member and the blocks, after the view was recorded. */
export type MemberSecurityDetails = Omit<MemberSecurityTarget, 'state'> &
  Omit<MemberSecurityBlocks, 'state'> & {
    state: 'read';
    /** When the server read the blocks (ISO), taken once for the whole view. */
    readAt: string;
  };

export type MemberSecurityRead = SecurityDetailsStop | MemberSecurityDetails;

const VIEW = 'member';
type Admin = ReturnType<typeof createAdminClient>;
type Refused = Extract<SecurityDetailsStop, { state: 'refused' }>;

/**
 * The member, in the organization: the console's rule first, then the
 * organization's row and the member's accepted membership of it (not an
 * act-as seat). Reads only; never throws.
 */
export async function findSecurityDetailsMember(input: {
  organizationId: string;
  userId: string;
}): Promise<MemberSecurityTarget | Exclude<SecurityDetailsStop, { state: 'not_recorded' }>> {
  // The console's rule, before anything is looked at or read.
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { state: 'refused' };

  if (!isUuid(input.organizationId) || !isUuid(input.userId)) return { state: 'not_found' };
  try {
    const found = await findMember(
      createAdminClient(),
      input.organizationId.toLowerCase(),
      input.userId.toLowerCase(),
    );
    return found === null ? { state: 'not_found' } : { state: 'found', ...found };
  } catch (e) {
    void reportError(e, {
      tag: 'platform.security-details',
      extra: { view: VIEW, block: 'target' },
    });
    return { state: 'failed' };
  }
}

/**
 * The account's blocks, side by side: the console's rule first, then each
 * block on its own (one that fails is `failed`, reported once). Reads only;
 * never throws. Called only after the view was recorded. `now` is for tests.
 */
export async function readMemberSecurityBlocks(
  input: { userId: string },
  now: number = Date.now(),
): Promise<MemberSecurityBlocks | Refused> {
  const gate = await checkPlatformConsoleRead();
  if (!gate.ok) return { state: 'refused' };
  if (!isUuid(input.userId)) return { state: 'refused' };
  const userId = input.userId.toLowerCase();

  let admin: Admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    reportBlockFailure(VIEW, 'client', e);
    return {
      state: 'blocks',
      sessions: { state: 'not_available' },
      factors: { state: 'failed' },
      passkeys: { state: 'failed' },
      recoveryCodes: { state: 'failed' },
      signInAlerts: { state: 'failed' },
    };
  }
  const [factors, passkeys, recoveryCodes, signInAlerts] = await Promise.all([
    readFactors(admin, userId),
    readPasskeys(admin, userId),
    readRecoveryCodes(admin, userId),
    readSignInAlerts(admin, userId, now),
  ]);
  return {
    state: 'blocks',
    sessions: { state: 'not_available' },
    factors,
    passkeys,
    recoveryCodes,
    signInAlerts,
  };
}

/**
 * The organization, and the member's accepted membership of it (not an
 * act-as seat), or null when either is not there. Throws when either read
 * fails (the caller reports it).
 */
async function findMember(
  admin: Admin,
  organizationId: string,
  userId: string,
): Promise<Omit<MemberSecurityTarget, 'state'> | null> {
  const [org, membership] = await Promise.all([
    admin.from('organizations').select('id, name').eq('id', organizationId).maybeSingle(),
    admin
      .from('organization_members')
      .select('role, user_profiles:user_id (full_name, email, disabled_at)')
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .not('accepted_at', 'is', null)
      .is('impersonation_expires_at', null)
      .maybeSingle(),
  ]);
  if (org.error) throw org.error;
  if (membership.error) throw membership.error;
  const orgRow = org.data as { id?: unknown; name?: unknown } | null;
  const memberRow = membership.data as { role?: unknown; user_profiles?: unknown } | null;
  if (!orgRow || typeof orgRow.id !== 'string' || !memberRow) return null;
  const embedded = memberRow.user_profiles;
  const profile = (Array.isArray(embedded) ? embedded[0] : embedded) as
    { full_name?: unknown; email?: unknown; disabled_at?: unknown } | null | undefined;
  return {
    organization: { id: orgRow.id, name: textOrNull(orgRow.name) ?? 'This organization' },
    member: {
      userId,
      name: textOrNull(profile?.full_name),
      email: textOrNull(profile?.email),
      role: textOrNull(memberRow.role),
      disabled: textOrNull(profile?.disabled_at) !== null,
    },
  };
}

function factorTypeOf(v: unknown): MemberFactorType {
  return v === 'totp' || v === 'phone' || v === 'webauthn' ? v : 'other';
}

/** The Auth admin factor list: type, name, status and when added; nothing else. */
async function readFactors(
  admin: Admin,
  userId: string,
): Promise<SecurityDetailsBlock<MemberFactor>> {
  try {
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
    const listed = (data as { factors?: unknown } | null)?.factors;
    if (error || !Array.isArray(listed)) {
      reportBlockFailure(VIEW, 'factors', error);
      return { state: 'failed' };
    }
    const rows = (listed as Array<Record<string, unknown>>)
      .map((f): MemberFactor => {
        const bridge = carriesBridgeName(f);
        return {
          type: factorTypeOf(f.factor_type),
          name: bridge ? null : textOrNull(f.friendly_name),
          bridge,
          verified: f.status === 'verified',
          createdAt: textOrNull(f.created_at),
        };
      })
      .sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0));
    return {
      state: 'ok',
      rows: rows.slice(0, MEMBER_FACTOR_LIMIT),
      capped: rows.length > MEMBER_FACTOR_LIMIT,
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'factors', e);
    return { state: 'failed' };
  }
}

/** The member's active passkeys, as my_passkeys() lists them, with no key material. */
async function readPasskeys(
  admin: Admin,
  userId: string,
): Promise<SecurityDetailsBlock<MemberPasskey>> {
  try {
    const answer = await admin
      .from('member_passkeys')
      .select(MEMBER_PASSKEY_COLUMNS)
      .eq('user_id', userId)
      .is('removed_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(MEMBER_PASSKEY_LIMIT + 1);
    const rows = rowsOf(answer);
    if (rows === null) {
      reportBlockFailure(VIEW, 'passkeys', answer.error);
      return { state: 'failed' };
    }
    const passkeys = rows.map((r): MemberPasskey => ({
      name: textOrNull(r.name) ?? 'Passkey',
      createdAt: textOrNull(r.created_at),
      lastUsedAt: textOrNull(r.last_used_at),
      backedUp: r.backed_up === true,
    }));
    return {
      state: 'ok',
      rows: passkeys.slice(0, MEMBER_PASSKEY_LIMIT),
      capped: passkeys.length > MEMBER_PASSKEY_LIMIT,
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'passkeys', e);
    return { state: 'failed' };
  }
}

/** How many recovery codes the account has, and how many are unused: counts only. */
async function readRecoveryCodes(admin: Admin, userId: string): Promise<MemberRecoveryCodes> {
  try {
    const [all, unused] = await Promise.all([
      admin
        .from('mfa_recovery_codes')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId),
      admin
        .from('mfa_recovery_codes')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('used_at', null),
    ]);
    if (
      all.error ||
      unused.error ||
      typeof all.count !== 'number' ||
      typeof unused.count !== 'number'
    ) {
      reportBlockFailure(VIEW, 'recovery_codes', all.error ?? unused.error);
      return { state: 'failed' };
    }
    return { state: 'ok', total: all.count, unused: unused.count };
  } catch (e) {
    reportBlockFailure(VIEW, 'recovery_codes', e);
    return { state: 'failed' };
  }
}

function alertStatusOf(v: unknown): MemberSignInAlert['status'] | null {
  return v === 'open' || v === 'was_me' || v === 'not_me' ? v : null;
}

/** The member's sign-in alerts of the last 90 days, in their own device words. */
async function readSignInAlerts(
  admin: Admin,
  userId: string,
  now: number,
): Promise<SecurityDetailsBlock<MemberSignInAlert>> {
  try {
    const answer = await admin
      .from('sign_in_alerts')
      .select(MEMBER_SIGN_IN_ALERT_COLUMNS)
      .eq('user_id', userId)
      .gte('created_at', daysBefore(now, MEMBER_SIGN_IN_ALERT_DAYS))
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(MEMBER_SIGN_IN_ALERT_LIMIT + 1);
    const rows = rowsOf(answer);
    if (rows === null) {
      reportBlockFailure(VIEW, 'sign_in_alerts', answer.error);
      return { state: 'failed' };
    }
    const alerts = rows
      .map((r): MemberSignInAlert | null => {
        const status = alertStatusOf(r.status);
        const createdAt = textOrNull(r.created_at);
        if (!status || !createdAt) return null;
        return {
          newDevice: r.new_device === true,
          newCountry: r.new_country === true,
          client: r.client === 'phone' ? 'phone' : 'web',
          deviceLabel: textOrNull(r.device_label) ?? 'Unknown device',
          country: textOrNull(r.country),
          city: textOrNull(r.city),
          status,
          resolvedAt: textOrNull(r.resolved_at),
          createdAt,
        };
      })
      .filter((r): r is MemberSignInAlert => r !== null);
    return {
      state: 'ok',
      rows: alerts.slice(0, MEMBER_SIGN_IN_ALERT_LIMIT),
      capped: rows.length > MEMBER_SIGN_IN_ALERT_LIMIT,
    };
  } catch (e) {
    reportBlockFailure(VIEW, 'sign_in_alerts', e);
    return { state: 'failed' };
  }
}
