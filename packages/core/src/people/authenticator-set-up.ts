import { can } from '../constants/permissions';
import { ROLES, type Role } from '../constants/roles';

/**
 * The Team page's Authenticator set-up list (migration 0628,
 * members_without_authenticator): the members of an organization who have no
 * verified authenticator, and whether the organization's setting asks that
 * member's role for one. Ids and role only: the person is matched from the
 * member list the page already loads.
 */
export interface AuthenticatorSetUpRow {
  /** The membership row's id (the key the Team page's member list carries). */
  memberId: string;
  userId: string;
  role: Role;
  acceptedAt: string | null;
  /** The organization's setting asks this role for an authenticator. */
  asked: boolean;
}

/** What the page holds for the section: the rows, or that they could not be read. */
export type AuthenticatorSetUpState =
  | { kind: 'ok'; rows: AuthenticatorSetUpRow[] }
  | { kind: 'failed' };

export const AUTHENTICATOR_SET_UP_HEADING = 'Authenticator set-up';
export const AUTHENTICATOR_SET_UP_LEAD = 'These members have not set up an authenticator.';
export const AUTHENTICATOR_SET_UP_ASKED = 'Needed by your setting';
export const AUTHENTICATOR_SET_UP_NOT_ASKED = 'Not needed by your setting';
export const AUTHENTICATOR_SET_UP_EMPTY = 'Every member has set up an authenticator.';
/** The failed sentence says how that surface reads again: the web reloads the page, the phone pulls down. */
export const AUTHENTICATOR_SET_UP_FAILED_WEB = 'Could not load this list. Reload the page to try again.';
export const AUTHENTICATOR_SET_UP_FAILED_PHONE = 'Could not load this list. Pull down to try again.';

const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/**
 * The database function's answer as rows, or null when it is not a list of
 * well-formed rows (the whole read is then a failed read, never part of a
 * list).
 */
export function readAuthenticatorSetUpRows(data: unknown): AuthenticatorSetUpRow[] | null {
  if (data === null || data === undefined) return [];
  if (!Array.isArray(data)) return null;
  const rows: AuthenticatorSetUpRow[] = [];
  for (const raw of data as unknown[]) {
    if (raw === null || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (
      typeof r.member_id !== 'string' ||
      r.member_id.length === 0 ||
      typeof r.user_id !== 'string' ||
      r.user_id.length === 0 ||
      !isRole(r.role) ||
      typeof r.asked !== 'boolean' ||
      !(r.accepted_at === null || r.accepted_at === undefined || typeof r.accepted_at === 'string')
    ) {
      return null;
    }
    rows.push({
      memberId: r.member_id,
      userId: r.user_id,
      role: r.role,
      acceptedAt: typeof r.accepted_at === 'string' ? r.accepted_at : null,
      asked: r.asked,
    });
  }
  return rows;
}

/**
 * Does this member see the Authenticator set-up list? An owner or admin who
 * holds members:invite: the saved effective set when it is known, else the
 * role's own defaults (the role floor of the database function is admin, so a
 * manager granted the permission is not offered a list it would refuse). An
 * unknown role is not offered it. Cosmetic: the database function decides.
 */
export function canSeeAuthenticatorSetUp(
  role: Role | null,
  permissions: ReadonlySet<string> | undefined,
): boolean {
  if (role !== 'owner' && role !== 'admin') return false;
  return permissions === undefined
    ? can({ role }, 'members:invite')
    : permissions.has('members:invite');
}
