import 'server-only';

import type { ServiceContext } from './context';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { listRows } from './lib/list-rows';
import { postgrestErrorText } from './lib/postgrest-error';

/** An open event that will hand out a kit when it is marked complete. */
export interface KitHandOutEvent {
  id: string;
  title: string;
  startsAt: string;
  /** The warehouse the event's kit comes from. */
  warehouseId: string;
}

/**
 * B162: the open events a hand-out of this kit could be for. An event counts
 * when it is in this organization, is scheduled or in progress, names this
 * kit with a quantity and a kit warehouse, and has no hand-out of its own
 * (0082 allows one per event). `warehouseId` narrows to events whose kit
 * comes from that warehouse.
 *
 * Only what the event itself names is read: nothing is matched by quantity or
 * by time. THROWS on a failed read or an answer that is not a list: the
 * caller decides whether a hand-out may go ahead, and that is never decided
 * on a read that did not answer.
 */
export async function readOpenEventsForKit(
  supabase: ServiceContext['supabase'],
  organizationId: string,
  bundleId: string,
  warehouseId?: string,
): Promise<KitHandOutEvent[]> {
  let query = supabase
    .from('schedule_events')
    .select('id, title, starts_at, bundle_quantity, bundle_warehouse_id')
    .eq('organization_id', organizationId)
    .eq('bundle_id', bundleId)
    .in('status', ['scheduled', 'in_progress'])
    .not('bundle_warehouse_id', 'is', null);
  if (warehouseId) query = query.eq('bundle_warehouse_id', warehouseId);
  const res = await query.order('starts_at', { ascending: true }).limit(200);
  if (res.error) throw new Error(postgrestErrorText(res.error, res));
  const events = listRows<{
    id: string;
    title: string;
    starts_at: string;
    bundle_quantity: number | string | null;
    bundle_warehouse_id: string;
  }>('schedule_events', res).filter((e) => Number(e.bundle_quantity) > 0);
  if (events.length === 0) return [];

  // Batched and paged, as every id-list read is.
  const done = await fetchAllRowsByIds<{ schedule_event_id: string | null }>(
    events.map((e) => e.id),
    (batch) => (from, to) =>
      supabase
        .from('bundle_distributions')
        .select('schedule_event_id')
        .eq('organization_id', organizationId)
        .in('schedule_event_id', batch)
        .order('id')
        .range(from, to),
    { requireList: 'bundle_distributions' },
  );
  const handedOut = new Set(done.map((d) => d.schedule_event_id));
  return events
    .filter((e) => !handedOut.has(e.id))
    .map((e) => ({
      id: e.id,
      title: e.title,
      startsAt: e.starts_at,
      warehouseId: e.bundle_warehouse_id,
    }));
}
