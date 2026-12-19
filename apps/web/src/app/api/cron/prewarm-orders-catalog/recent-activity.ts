import 'server-only';

import type { createAdminClient } from '@/lib/supabase/admin';
import { fetchAllRows } from '@/server/services/lib/paginate';

import { ACTIVITY_READ_CAP, RECENT_ACTIVITY_MS } from './org-sweep';

/**
 * The organizations a member has had StockPilot open in within the last
 * RECENT_ACTIVITY_MS (public.member_activity, 0352: one row per member, kept
 * current by touch_member_last_seen). Ids only, a page at a time, at most
 * ACTIVITY_READ_CAP rows: an organization left out by that cap just counts
 * as idle, which the sweep still reaches (one slot in four); `capped` says the
 * cap was reached, so the route can say so. Throws on a failed read; the
 * caller then treats every organization as recent.
 */
export async function readRecentlyActiveOrgIds(
  admin: ReturnType<typeof createAdminClient>,
  now: number,
): Promise<{ orgIds: Set<string>; capped: boolean }> {
  const since = new Date(now - RECENT_ACTIVITY_MS).toISOString();
  const rows = await fetchAllRows<{ organization_id: string }>(
    (from, to) =>
      admin
        .from('member_activity')
        .select('organization_id')
        .gte('last_seen_at', since)
        .order('organization_id', { ascending: true })
        .order('user_id', { ascending: true })
        .range(from, to),
    { cap: ACTIVITY_READ_CAP },
  );
  return {
    orgIds: new Set(rows.map((r) => r.organization_id)),
    capped: rows.length >= ACTIVITY_READ_CAP,
  };
}
