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
/** The memberships read at most (the oldest first); each is checked to be of its shape. */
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
 * the OLDEST (created_at, then the membership's own id, so the choice is
 * stable), else none. The account's "default organization" is not read at
 * all: the account's own session can change it, so it must not choose which
 * organization's counts a decision lands in.
 */
export async function readAccountOrganization(
  admin: AdminClient,
  userId: string,
): Promise<AccountOrganization> {
  const members = await callAutoResponse(AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS, (signal) =>
    admin
      .from('organization_members')
      .select('id, organization_id')
      .eq('user_id', userId)
      .not('accepted_at', 'is', null)
      .is('impersonation_expires_at', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(MEMBERSHIPS_MOST)
      .abortSignal(signal),
  );
  if (!members.ok) return { read: false };
  const memberRows = rowsOf(members.data);
  if (memberRows === null) return { read: false };

  let oldest: string | null = null;
  for (const row of memberRows) {
    const id = row.organization_id;
    if (typeof id !== 'string' || !UUID.test(id)) return { read: false };
    if (oldest === null) oldest = id;
  }
  return { read: true, organizationId: oldest };
}

export type RestorePointBefore = { read: true; restorePointId: string | null } | { read: false };

/**
 * The organization's newest restore point made before `beforeIso` (the start
 * of the window the burst was counted in: the older, safe choice), else, only
 * when there is none, its newest made before `fallbackIso` (the earliest
 * delete or archive counted), else none (a plan without restore points, or
 * none taken yet). A point made after the fallback is never named. Its id
 * only; never the snapshot.
 */
export async function readRestorePointBefore(
  admin: AdminClient,
  organizationId: string,
  beforeIso: string,
  fallbackIso: string | null = null,
): Promise<RestorePointBefore> {
  for (const cutoff of fallbackIso === null ? [beforeIso] : [beforeIso, fallbackIso]) {
    const found = await readNewestBefore(admin, organizationId, cutoff);
    if (!found.read || found.restorePointId !== null) return found;
  }
  return { read: true, restorePointId: null };
}

async function readNewestBefore(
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
