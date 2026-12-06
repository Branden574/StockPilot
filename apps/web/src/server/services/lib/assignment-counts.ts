import 'server-only';

import type { ServiceContext } from '../context';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from './lookup-ceiling';
import { fetchAllRows } from './paginate';

type AssignmentRow = {
  id: string;
  user_id: string;
  warehouse_id: string | null;
  charter_id: string | null;
};

/** Distinct users per warehouse and per charter, or null when not known. */
export interface AssignmentUserCounts {
  byWarehouse: Map<string, number>;
  byCharter: Map<string, number>;
}

/** One time limit for all of an Admin page's count reads together, so a slow
 *  count cannot hold the page: past it every unfinished count is null. */
export const ADMIN_COUNTS_TIME_LIMIT_MS = 8_000;

/**
 * How many distinct people are assigned to each warehouse and each charter of
 * the organization, for the Users columns of Admin > Warehouses and
 * Admin > Charters (docket B90, part 2).
 *
 * Those columns counted a to-many embed in JavaScript, and PostgREST cuts
 * every embed at max_rows (1000) with no error, so a cell stopped at the
 * distinct users among the first 1000 assignment rows. This reads every
 * assignment of the organization, page by page, ordered by id (the primary
 * key), up to LOOKUP_ROW_CEILING plus one row. Past the ceiling it answers
 * null (reported once): the columns then show a dash, never a number that
 * may be short. A failed read throws; the caller decides what the page shows.
 *
 * The read is under RLS (uwa_select_own: own rows, or an admin), as the
 * embeds were. `signal` stops every page at the caller's time limit (an
 * aborted page fails the read).
 */
export async function readAssignmentUserCounts(
  ctx: ServiceContext,
  lookup: string,
  signal?: AbortSignal,
): Promise<AssignmentUserCounts | null> {
  const ceiling = LOOKUP_ROW_CEILING;
  const rows = await fetchAllRows<AssignmentRow>(
    (from, to) => {
      const q = ctx.supabase
        .from('user_warehouse_assignments')
        .select('id, user_id, warehouse_id, charter_id')
        .eq('organization_id', ctx.organizationId)
        .order('id', { ascending: true })
        .range(from, to);
      return signal ? q.abortSignal(signal) : q;
    },
    { cap: ceiling + 1, requireList: 'user_warehouse_assignments' },
  );
  if (rows.length > ceiling) {
    reportLookupCeiling(lookup, { organizationId: ctx.organizationId });
    return null;
  }
  const byWarehouse = new Map<string, Set<string>>();
  const byCharter = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string | null, user: string) => {
    if (!key) return;
    const set = map.get(key) ?? new Set<string>();
    set.add(user);
    map.set(key, set);
  };
  for (const r of rows) {
    add(byWarehouse, r.warehouse_id, r.user_id);
    add(byCharter, r.charter_id, r.user_id);
  }
  const sizes = (map: Map<string, Set<string>>) =>
    new Map([...map].map(([k, v]) => [k, v.size] as const));
  return { byWarehouse: sizes(byWarehouse), byCharter: sizes(byCharter) };
}
