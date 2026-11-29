import 'server-only';

import type { createAdminClient } from '@/lib/supabase/admin';

import { callAutoResponse } from './calls';

/**
 * What a decision reads to finish an ask that its detector could not finish
 * without a read of its own (release S5-R3a): the account's organization,
 * and a restore point. Called only from decide.ts, after the response, and
 * only for a kind that is not off, so a detector whose kinds are off costs no
 * read here.
 *
 * Reads only: plain selects on the primary through the service client the
 * decision already holds, each with a time limit. Never throws: a read that
 * fails, runs late or answers in a shape not expected is `read: false`, and
 * the decision is then not asked (nothing acts and nothing is recorded).
 */

/** Each read's time limit. */
export const AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS = 3_000;
/** The memberships read at most; past them the choice is among the oldest read. */
const MEMBERSHIPS_MOST = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type AdminClient = ReturnType<typeof createAdminClient>;

/** A list of rows, or null when the answer is not one. */
function rowsOf(data: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(data)) return null;
  return data.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r))
    ? (data as Array<Record<string, unknown>>)
    : null;
}

export type AccountOrganization = { read: true; organizationId: string | null } | { read: false };

/**
 * The account's organization as a decision names it (CONTRACT 4, requirement
 * 5; the integrator's note on R4: read from the account's CURRENT
 * memberships when the decision runs, never from an alert or a viewer). A
 * membership counts only when it is accepted and is not an act-as seat
 * (0474's rule, which decide's own membership check applies too). Of those:
 * the profile's default organization when it is one of them, else the
 * oldest (created_at, then the organization's id, the order the request
 * context's own choice uses), else none.
 */
export async function readAccountOrganization(
  admin: AdminClient,
  userId: string,
): Promise<AccountOrganization> {
  const [profile, members] = await Promise.all([
    callAutoResponse(AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS, (signal) =>
      admin
        .from('user_profiles')
        .select('default_organization_id')
        .eq('id', userId)
        .limit(1)
        .abortSignal(signal),
    ),
    callAutoResponse(AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS, (signal) =>
      admin
        .from('organization_members')
        .select('organization_id')
        .eq('user_id', userId)
        .not('accepted_at', 'is', null)
        .is('impersonation_expires_at', null)
        .order('created_at', { ascending: true })
        .order('organization_id', { ascending: true })
        .limit(MEMBERSHIPS_MOST)
        .abortSignal(signal),
    ),
  ]);
  if (!profile.ok || !members.ok) return { read: false };
  const profileRows = rowsOf(profile.data);
  const memberRows = rowsOf(members.data);
  if (profileRows === null || memberRows === null) return { read: false };

  const organizations: string[] = [];
  for (const row of memberRows) {
    const id = row.organization_id;
    if (typeof id !== 'string' || !UUID.test(id)) return { read: false };
    organizations.push(id);
  }
  const preferred = profileRows[0]?.default_organization_id;
  if (preferred !== undefined && preferred !== null && typeof preferred !== 'string') {
    return { read: false };
  }
  if (typeof preferred === 'string' && organizations.includes(preferred)) {
    return { read: true, organizationId: preferred };
  }
  return { read: true, organizationId: organizations[0] ?? null };
}

export type RestorePointBefore = { read: true; restorePointId: string | null } | { read: false };

/**
 * The organization's newest restore point made before `beforeIso` (the first
 * delete or archive of the burst): the one keep_restore_point would keep
 * (design 4.2 item 7). None when the organization has none from before (a
 * plan without restore points, or none taken yet). Its id only; never the
 * snapshot.
 */
export async function readRestorePointBefore(
  admin: AdminClient,
  organizationId: string,
  beforeIso: string,
): Promise<RestorePointBefore> {
  const call = await callAutoResponse(AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS, (signal) =>
    admin
      .from('restore_points')
      .select('id')
      .eq('organization_id', organizationId)
      .lt('created_at', beforeIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .abortSignal(signal),
  );
  if (!call.ok) return { read: false };
  const rows = rowsOf(call.data);
  if (rows === null) return { read: false };
  if (rows.length === 0) return { read: true, restorePointId: null };
  const id = rows[0]!.id;
  return typeof id === 'string' && UUID.test(id)
    ? { read: true, restorePointId: id }
    : { read: false };
}
