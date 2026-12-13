import 'server-only';

import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { CALENDAR_EVENTS_LIMIT } from '@/lib/list-limit-copy';

import { audit } from './audit';
import { kitRefusal } from './bundles';
import {
  assertModuleEnabled,
  assertPermission,
  isModuleEnabled,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { dbGuardRefusal } from './lib/db-guard-refusal';
import { fetchAllRowsByIds, reportDegradedRead } from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { listRows } from './lib/list-rows';
import { postgrestErrorText } from './lib/postgrest-error';

import {
  canDistributeBundles,
  DELETED_USER_LABEL,
  isDeletedPerson,
  roleCanHandOutKits,
} from '@stockpilot/core';
import type {
  CreateScheduleEventInput,
  ScheduleStatus,
  UpdateScheduleEventInput,
} from '@stockpilot/core';

export interface ScheduleEventRow {
  id: string;
  organizationId: string;
  title: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  locationText: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  requesterName: string | null;
  details: string | null;
  status: ScheduleStatus;
  bundleId: string | null;
  bundleQuantity: number | null;
  bundleWarehouseId: string | null;
  /** True when at least one bundle_distributions row references this event. */
  bundleDistributed: boolean;
  /** Linked order (auto-created events, mig 0255) — null for manual events. */
  orderRequestId: string | null;
  /** null once the creator deleted their account (0393). */
  createdBy: string | null;
  /** The creator's name; "Deleted user" once they deleted their account
   *  (0393, the row's deleted_users stamp); null when it cannot be read. */
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What an event's distribution handed out: its bundle_distributions row. */
export interface ScheduleEventDistribution {
  bundleId: string;
  quantity: number;
  warehouseId: string;
}

/**
 * What update() answers: the saved event, and `notice`, one sentence for the
 * person when the save went through but something they may expect did not
 * happen (null otherwise). Today that is a completion whose kit was not
 * handed out because Bundles is turned off.
 */
export interface ScheduleEventUpdated extends ScheduleEventRow {
  notice: string | null;
}

/** One event as its page shows it (get()). */
export interface ScheduleEventDetail extends ScheduleEventRow {
  /** The event's bundle_distributions row (0082 allows one per event): the
   *  kit, quantity and warehouse it handed out, which a hand-out from a
   *  bundle page that named the event may set apart from the event's own
   *  bundle fields. null when it has none, or when the read failed
   *  (reported); bundleDistributed is false then too. */
  bundleDistribution: ScheduleEventDistribution | null;
  /**
   * B158 (r): the event is in progress with a kit, quantity and kit
   * warehouse, has no hand-out of its own, and the same kit was handed out
   * with no event named since the event was made (from the kit's page or the
   * API). That hand-out does not count for the event, so completing the event
   * hands the kit out again; the page asks before Mark complete. For display:
   * false when the read failed (reported).
   */
  kitHandedOutWithoutEvent: boolean;
}

// Embed only warehouse — that FK is unambiguous (warehouse_id →
// warehouses.id). Creator name is resolved in a separate batched
// query below; PostgREST can't reliably embed user_profiles via the
// auth.users → user_profiles chain, and a failed embed produces the
// dreaded "Something broke" page on the calendar.
const SELECT_COLUMNS = `
  id, organization_id, title, starts_at, ends_at, all_day,
  location_text, warehouse_id, requester_name, details, status,
  bundle_id, bundle_quantity, bundle_warehouse_id, order_request_id,
  created_by, updated_by, created_at, updated_at, deleted_users,
  warehouse:warehouses!warehouse_id (name)
`;

/**
 * Hard cap on a single range query — protects the calendar page from
 * a month with 10k events (unlikely but possible if a bulk-import
 * goes wrong). When hit, we log a warning so we know to paginate.
 */
const RANGE_LIMIT = CALENDAR_EVENTS_LIMIT;

/**
 * The refusals of create() and update(). None names a warehouse id: the
 * person may not be able to see that warehouse at all, and managers work in
 * every warehouse.
 */
const SCHEDULE_EVENT_WAREHOUSE_REFUSED =
  "You don't have write access to the warehouse set for this event, so nothing was saved. Choose a warehouse you work in, or ask a manager.";
const SCHEDULE_KIT_WAREHOUSE_REFUSED =
  "You don't have write access to the warehouse this event's kit comes from, so nothing was saved. Choose a warehouse you work in, or ask a manager.";
/** Completing hands out the kit from its warehouse, so that is checked before the status is saved. */
const SCHEDULE_COMPLETE_KIT_WAREHOUSE_REFUSED =
  "You can't complete this event because you don't have write access to the warehouse its kit comes from. Ask a manager to complete it, or to give you access to that warehouse.";
/** The row policy lets a member who holds schedule:manage change an event that has no warehouse or one they may write in; for anyone else the update matches no row. */
const SCHEDULE_EVENT_UPDATE_REFUSED = "You can't change this event. Ask a manager.";
/** A kit warehouse that changed between the check and the save, refused after the save (the hand-out's own failure words). */
const KIT_WAREHOUSE_REFUSED_AFTER_SAVE =
  "You don't have write access to the warehouse its kit comes from.";
/** Completing hands out the kit, which only a manager or above may do (roleCanHandOutKits), so the role is checked before the status is saved. */
const SCHEDULE_COMPLETE_KIT_HAND_OUT_REFUSED =
  "You can't complete this event because its kit has to be handed out by a manager. Ask a manager to complete it.";
/** The same rule, met after the save (a kit added to the row in between): the hand-out's own failure words. */
const KIT_HAND_OUT_REFUSED_AFTER_SAVE = 'Only a manager can hand out a kit.';
/** How the "marked complete, but" sentence ends: the next step, for a member who may hand the kit out from its page, and for one who may not. */
const KIT_HAND_OUT_RETRY = "Hand it out from the kit's page.";
const KIT_HAND_OUT_ASK_A_MANAGER = "Ask a manager to hand it out from the kit's page.";
/**
 * Completing an event that names a kit while the Bundles module is off: the
 * completion is saved and the kit is not handed out (the Bundles page and the
 * phone's Distribute refuse a hand-out while Bundles is off, and so does the
 * completion). update() answers this as its notice.
 */
export const SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF =
  "This event's kit was not handed out because Bundles is turned off.";

/**
 * Allowed status transitions. The form's status dropdown lets the
 * user pick any of the four, but the service rejects illegal moves
 * (e.g. completed → in_progress requires going through Reopen, which
 * the UI exposes as a one-click action). Keeps the lifecycle clean
 * and the audit trail readable.
 *
 * `scheduled` is the implicit reset target — Reopen flips both
 * 'completed' and 'cancelled' back to it.
 */
const ALLOWED_STATUS_TRANSITIONS: Record<ScheduleStatus, ReadonlyArray<ScheduleStatus>> = {
  scheduled: ['scheduled', 'in_progress', 'cancelled'],
  in_progress: ['in_progress', 'completed', 'cancelled', 'scheduled'],
  // Reopen flows: completed/cancelled → scheduled. Direct completed
  // ↔ cancelled flips are blocked — must reopen first. This matters
  // because going cancelled → completed used to silently re-fire
  // distribution (the auto-distribute gate was `!= 'completed'`,
  // which is true for 'cancelled' too).
  completed: ['completed', 'scheduled'],
  cancelled: ['cancelled', 'scheduled'],
};

function mapRow(
  raw: Record<string, unknown>,
  creatorByUserId: Map<string, string> = new Map(),
  distributedEventIds: Set<string> = new Set(),
): ScheduleEventRow {
  const wh = raw.warehouse as { name?: string } | { name?: string }[] | null | undefined;
  const warehouseName = Array.isArray(wh) ? wh[0]?.name ?? null : wh?.name ?? null;
  const createdBy = (raw.created_by as string | null) ?? null;
  const id = raw.id as string;
  return {
    id,
    organizationId: raw.organization_id as string,
    title: raw.title as string,
    startsAt: raw.starts_at as string,
    endsAt: (raw.ends_at as string | null) ?? null,
    allDay: Boolean(raw.all_day),
    locationText: (raw.location_text as string | null) ?? null,
    warehouseId: (raw.warehouse_id as string | null) ?? null,
    warehouseName,
    requesterName: (raw.requester_name as string | null) ?? null,
    details: (raw.details as string | null) ?? null,
    status: raw.status as ScheduleStatus,
    bundleId: (raw.bundle_id as string | null) ?? null,
    bundleQuantity:
      raw.bundle_quantity == null ? null : Number(raw.bundle_quantity),
    bundleWarehouseId: (raw.bundle_warehouse_id as string | null) ?? null,
    bundleDistributed: distributedEventIds.has(id),
    orderRequestId: (raw.order_request_id as string | null) ?? null,
    createdBy,
    createdByName: createdBy
      ? (creatorByUserId.get(createdBy) ?? null)
      : isDeletedPerson(createdBy, raw.deleted_users, 'created_by')
        ? DELETED_USER_LABEL
        : null,
    createdAt: raw.created_at as string,
    updatedAt: raw.updated_at as string,
  };
}

/**
 * Returns the set of schedule_event ids that already have at least one
 * bundle_distributions row pointing back at them. THROWS on a failed read:
 * update() uses it to decide whether bundle fields are locked and whether a
 * "Mark complete" must fire a distribution, and neither may be decided on a
 * read that did not happen (it used to ignore the error, which unlocked a
 * distributed event's bundle fields).
 *
 * Batched and paged: a calendar range has no cap on events, and one `.in()`
 * past ~215 ids fails.
 */
async function readDistributedEventIds(
  ctx: ServiceContext,
  eventIds: string[],
): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();
  const data = await fetchAllRowsByIds<{ schedule_event_id: string | null }>(
    eventIds,
    (batch) => (from, to) =>
      ctx.supabase
        .from('bundle_distributions')
        .select('schedule_event_id')
        .eq('organization_id', ctx.organizationId)
        .in('schedule_event_id', batch)
        .order('id')
        .range(from, to),
  );
  const set = new Set<string>();
  for (const row of data) {
    if (row.schedule_event_id) set.add(row.schedule_event_id);
  }
  return set;
}

/**
 * The same set for DISPLAY (the "distributed" badge on a list view, and the
 * row update() returns; the event's page reads loadEventDistribution below):
 * a failed read leaves every event unflagged and is reported, so a calendar
 * still renders. Never use this for a decision; see readDistributedEventIds.
 */
async function loadDistributedEventIds(
  ctx: ServiceContext,
  eventIds: string[],
): Promise<Set<string>> {
  try {
    return await readDistributedEventIds(ctx, eventIds);
  } catch (err) {
    reportDegradedRead('schedule.distributed_events', err, { events: eventIds.length });
    return new Set();
  }
}

/**
 * What one event's distribution handed out, for its page (B103): the kit,
 * quantity and warehouse of its bundle_distributions row, or null when it has
 * none. The page said the kit "will be distributed ... when this event is
 * marked complete" after it had been, because only the flag above was read.
 * For DISPLAY, like the flag: a failed read, or an answer that is not a list
 * (postgrest-js resolves an empty body as no data and no error), is reported
 * and reads as no distribution.
 */
async function loadEventDistribution(
  ctx: ServiceContext,
  eventId: string,
): Promise<ScheduleEventDistribution | null> {
  try {
    const res = await ctx.supabase
      .from('bundle_distributions')
      .select('bundle_id, quantity, warehouse_id')
      .eq('organization_id', ctx.organizationId)
      .eq('schedule_event_id', eventId)
      .limit(1);
    if (res.error) throw new Error(postgrestErrorText(res.error, res));
    const row = listRows<{ bundle_id: string; quantity: number | string; warehouse_id: string }>(
      'bundle_distributions',
      res,
    )[0];
    if (!row) return null;
    return {
      bundleId: row.bundle_id,
      quantity: Number(row.quantity),
      warehouseId: row.warehouse_id,
    };
  } catch (err) {
    reportDegradedRead('schedule.event_distribution', err, { events: 1 });
    return null;
  }
}

/**
 * ScheduleEventDetail.kitHandedOutWithoutEvent: whether the event's kit was
 * handed out with no event named since the event was made, read only for an
 * event in progress with a whole kit (anything else is false, unread). The
 * caller passes no event that has its own hand-out. For DISPLAY: a failed
 * read, or an answer that is not a list, is reported and reads false.
 */
async function loadKitHandedOutWithoutEvent(
  ctx: ServiceContext,
  event: Pick<
    ScheduleEventRow,
    'status' | 'bundleId' | 'bundleQuantity' | 'bundleWarehouseId' | 'createdAt'
  >,
): Promise<boolean> {
  if (event.status !== 'in_progress') return false;
  if (!event.bundleId || !event.bundleQuantity || !event.bundleWarehouseId) return false;
  try {
    const res = await ctx.supabase
      .from('bundle_distributions')
      .select('id')
      .eq('organization_id', ctx.organizationId)
      .eq('bundle_id', event.bundleId)
      .is('schedule_event_id', null)
      .gte('distributed_at', event.createdAt)
      .limit(1);
    if (res.error) throw new Error(postgrestErrorText(res.error, res));
    return listRows<{ id: string }>('bundle_distributions', res).length > 0;
  } catch (err) {
    reportDegradedRead('schedule.kit_handed_out_without_event', err, { events: 1 });
    return false;
  }
}

/**
 * Batched creator-name lookup. Takes the unique createdBy ids off a
 * page of events and returns Map<userId, displayName>. Skipped (empty
 * map returned) if user_profiles isn't readable for some reason —
 * then mapRow leaves createdByName null, which the UI handles cleanly.
 */
async function loadCreatorNames(
  ctx: ServiceContext,
  rows: Array<{ created_by?: string | null }>,
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.created_by).filter((v): v is string => Boolean(v)))];
  if (ids.length === 0) return new Map();
  // user_profiles.id is the PK and references auth.users(id) directly
  // (see migration 0001_init.sql) — no separate user_id column.
  // Batched; a failed read leaves names blank and is reported.
  let data: Array<{ id: string; full_name: string | null; email: string | null }>;
  try {
    data = await fetchAllRowsByIds<{ id: string; full_name: string | null; email: string | null }>(
      ids,
      (batch) => (from, to) =>
        ctx.supabase
          .from('user_profiles')
          .select('id, full_name, email')
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
  } catch (err) {
    reportDegradedRead('schedule.creator_names', err, { users: ids.length });
    return new Map();
  }
  const map = new Map<string, string>();
  for (const row of data) {
    const display = row.full_name?.trim() || row.email || null;
    if (display) map.set(row.id, display);
  }
  return map;
}

export class ScheduleService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new ScheduleService(await withContext());
  }

  /**
   * List events whose [starts_at, ends_at) intersects [from, to). Open-
   * ended events (ends_at is null) are treated as ending at starts_at
   * for filtering purposes — they always show on their start day.
   *
   * So an open-ended event is read only when it STARTS in the range. The
   * filter was `ends_at is null or ends_at >= from`, which read every
   * open-ended event that ever started before `to`, oldest first under the
   * cap below, so an organization with 500 of them saw none of this month's
   * (small fixes slice 8 review).
   */
  async listInRange(from: Date, to: Date): Promise<ScheduleEventRow[]> {
    assertModuleEnabled(this.ctx, 'schedule');
    const fromIso = from.toISOString();
    const { data, error } = await this.ctx.supabase
      .from('schedule_events')
      .select(SELECT_COLUMNS)
      .eq('organization_id', this.ctx.organizationId)
      .lt('starts_at', to.toISOString())
      .or(`and(ends_at.is.null,starts_at.gte.${fromIso}),ends_at.gte.${fromIso}`)
      .order('starts_at', { ascending: true })
      // Hard cap so a runaway month doesn't OOM the calendar page.
      // If we ever legitimately hit this, the WARN below tells us to
      // paginate the calendar instead of bumping the limit.
      .limit(RANGE_LIMIT);
    if (error) throw new ServiceError('internal_error', error.message);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    if (rows.length >= RANGE_LIMIT) {
      console.warn(
        `[schedule.listInRange] hit cap of ${RANGE_LIMIT} events for org ` +
          `${this.ctx.organizationId} (${from.toISOString()} → ${to.toISOString()}). ` +
          `Consider paginating — some events are missing from the view.`,
      );
    }
    const ids = rows.map((r) => r.id as string);
    const [creators, distributed] = await Promise.all([
      loadCreatorNames(this.ctx, rows as Array<{ created_by?: string }>),
      loadDistributedEventIds(this.ctx, ids),
    ]);
    return rows.map((r) => mapRow(r, creators, distributed));
  }

  /**
   * How many events listInRange's own filters keep for [from, to), with no
   * cap (B55). The calendar asks only when listInRange came back full, to
   * tell a range that holds exactly the cap from one that holds more.
   */
  async countInRange(from: Date, to: Date): Promise<number> {
    assertModuleEnabled(this.ctx, 'schedule');
    const fromIso = from.toISOString();
    const { count, error } = await this.ctx.supabase
      .from('schedule_events')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .lt('starts_at', to.toISOString())
      .or(`and(ends_at.is.null,starts_at.gte.${fromIso}),ends_at.gte.${fromIso}`);
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /** All upcoming events from now forward, capped — used for dashboards. */
  async listUpcoming(limit = 25): Promise<ScheduleEventRow[]> {
    assertModuleEnabled(this.ctx, 'schedule');
    const { data, error } = await this.ctx.supabase
      .from('schedule_events')
      .select(SELECT_COLUMNS)
      .eq('organization_id', this.ctx.organizationId)
      .gte('starts_at', new Date().toISOString())
      .in('status', ['scheduled', 'in_progress'])
      .order('starts_at', { ascending: true })
      .limit(Math.min(limit, 100));
    if (error) throw new ServiceError('internal_error', error.message);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    const ids = rows.map((r) => r.id as string);
    const [creators, distributed] = await Promise.all([
      loadCreatorNames(this.ctx, rows as Array<{ created_by?: string }>),
      loadDistributedEventIds(this.ctx, ids),
    ]);
    return rows.map((r) => mapRow(r, creators, distributed));
  }

  async get(id: string): Promise<ScheduleEventDetail> {
    assertModuleEnabled(this.ctx, 'schedule');
    const { data, error } = await this.ctx.supabase
      .from('schedule_events')
      .select(SELECT_COLUMNS)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Event not found');
    // One read gives both the flag and what was handed out, so the page's
    // badge and its kit line never disagree.
    const [creators, distribution] = await Promise.all([
      loadCreatorNames(this.ctx, [data as { created_by?: string }]),
      loadEventDistribution(this.ctx, id),
    ]);
    const row = mapRow(data as Record<string, unknown>, creators);
    return {
      ...row,
      bundleDistributed: distribution !== null,
      bundleDistribution: distribution,
      kitHandedOutWithoutEvent:
        distribution === null && (await loadKitHandedOutWithoutEvent(this.ctx, row)),
    };
  }

  /**
   * The warehouse check of create() and update(). A refusal of the caller's
   * real scope is the ServiceError 'forbidden' with `refusal`, a sentence that
   * names no warehouse id. A refusal that comes from a failed read of the
   * caller's own access (ForbiddenError's accessUnreadable) is thrown as it
   * is, so the callers' shared answers keep it apart: the web action's
   * actionErrorResult answers the "could not check" sentence as a retryable
   * conflict, and an API route's forbiddenOrInternalResponse answers 503
   * check_failed.
   */
  private async assertWarehouseWrite(warehouseId: string, refusal: string): Promise<void> {
    try {
      await assertWarehouseAccess(warehouseId, 'write', this.ctx);
    } catch (e) {
      if (e instanceof ForbiddenError && !e.accessUnreadable) {
        throw new ServiceError('forbidden', refusal);
      }
      throw e;
    }
  }

  /**
   * The kit is read under the member's own client inside the active
   * organization: a kit of another organization (or none) is not found, with
   * the kit pages' own sentence, which names no id. A failed read is the
   * internal error, so a save never goes on without the check.
   */
  private async assertKitInOrganization(kitId: string): Promise<void> {
    await readInActiveOrg(this.ctx, 'bundles', kitId, 'Bundle not found');
  }

  async create(input: CreateScheduleEventInput): Promise<ScheduleEventRow> {
    assertModuleEnabled(this.ctx, 'schedule');
    assertPermission(this.ctx, 'schedule:manage');

    // Verify the caller can write to the event's warehouse + (if a
    // bundle is linked) the distribute-from warehouse. RLS already
    // gates the event's own warehouse, but it does NOT check
    // bundle_warehouse_id — that field doesn't show up in the
    // schedule_events RLS policy at all. Without this guard, a
    // warehouse-scoped manager could schedule a kit to be auto-
    // distributed FROM a warehouse they have no rights to.
    if (input.warehouseId) {
      await this.assertWarehouseWrite(input.warehouseId, SCHEDULE_EVENT_WAREHOUSE_REFUSED);
    }
    if (input.bundleWarehouseId) {
      await this.assertWarehouseWrite(input.bundleWarehouseId, SCHEDULE_KIT_WAREHOUSE_REFUSED);
    }
    // The kit must be the organization's own: it is read here, before the save.
    if (input.bundleId) await this.assertKitInOrganization(input.bundleId);

    const { data, error } = await this.ctx.supabase
      .from('schedule_events')
      .insert({
        organization_id: this.ctx.organizationId,
        title: input.title,
        starts_at: input.startsAt,
        ends_at: input.endsAt ?? null,
        all_day: input.allDay,
        location_text: input.locationText ?? null,
        warehouse_id: input.warehouseId ?? null,
        requester_name: input.requesterName ?? null,
        details: input.details ?? null,
        status: input.status,
        bundle_id: input.bundleId ?? null,
        bundle_quantity: input.bundleQuantity ?? null,
        bundle_warehouse_id: input.bundleWarehouseId ?? null,
        created_by: this.ctx.userId,
        updated_by: this.ctx.userId,
      })
      .select(SELECT_COLUMNS)
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    const creators = await loadCreatorNames(this.ctx, [data as { created_by?: string }]);
    const row = mapRow(data as Record<string, unknown>, creators);

    await audit(
      {
        event: 'schedule.created',
        entityType: 'schedule_event',
        entityId: row.id,
        warehouseId: row.warehouseId,
        after: {
          title: row.title,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          status: row.status,
          bundleId: row.bundleId,
          bundleQuantity: row.bundleQuantity,
          bundleWarehouseId: row.bundleWarehouseId,
        },
      },
      this.ctx,
    );

    return row;
  }

  async update(id: string, patch: UpdateScheduleEventInput): Promise<ScheduleEventUpdated> {
    assertModuleEnabled(this.ctx, 'schedule');
    assertPermission(this.ctx, 'schedule:manage');

    // Load the current row up-front so we can: enforce the status
    // transition matrix, gate auto-distribute on the *prior* status,
    // and lock down bundle fields once a distribution has fired.
    const { data: beforeRow, error: beforeErr } = await this.ctx.supabase
      .from('schedule_events')
      .select(
        'status, starts_at, bundle_id, bundle_quantity, bundle_warehouse_id, warehouse_id',
      )
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (beforeErr) throw new ServiceError('internal_error', beforeErr.message);
    if (!beforeRow) throw new ServiceError('not_found', 'Event not found');
    const beforeStatus = beforeRow.status as ScheduleStatus;

    // Validate status transition before we touch anything else.
    if (patch.status !== undefined && patch.status !== beforeStatus) {
      const allowed = ALLOWED_STATUS_TRANSITIONS[beforeStatus] ?? [];
      if (!allowed.includes(patch.status)) {
        throw new ServiceError(
          'validation_error',
          `Cannot move event from "${beforeStatus}" to "${patch.status}". ` +
            `Reopen the event first.`,
        );
      }
    }

    // Verify caller has write access to any warehouse mentioned in the
    // patch — both the event-pin warehouse and the bundle-source
    // warehouse. Same reasoning as create(): bundle_warehouse_id isn't
    // covered by RLS on schedule_events. A check that could not read the
    // caller's access is thrown as it is (assertWarehouseWrite), so the web
    // action answers it as retryable.
    if (patch.warehouseId) {
      await this.assertWarehouseWrite(patch.warehouseId, SCHEDULE_EVENT_WAREHOUSE_REFUSED);
    }
    if (patch.bundleWarehouseId) {
      await this.assertWarehouseWrite(patch.bundleWarehouseId, SCHEDULE_KIT_WAREHOUSE_REFUSED);
    }
    // A kit the patch changes must be the organization's own. A kit left as
    // stored (the form resends it on every save) is not read, so an unrelated
    // edit is never refused for it, and clearing a kit is always allowed.
    if (patch.bundleId && patch.bundleId !== (beforeRow.bundle_id as string | null)) {
      await this.assertKitInOrganization(patch.bundleId);
    }

    // Lock down bundle fields after distribution has fired — once kits
    // are out the door the linkage is historical and must not change.
    // The form already disables these inputs, but the service is the
    // source of truth.
    const distributedBefore = await readDistributedEventIds(this.ctx, [id]);
    const lockedAfterDistribution = distributedBefore.has(id);
    if (lockedAfterDistribution) {
      const touchesBundle =
        patch.bundleId !== undefined ||
        patch.bundleQuantity !== undefined ||
        patch.bundleWarehouseId !== undefined;
      if (touchesBundle) {
        const wouldChange =
          (patch.bundleId !== undefined &&
            (patch.bundleId ?? null) !== (beforeRow.bundle_id as string | null)) ||
          (patch.bundleQuantity !== undefined &&
            Number(patch.bundleQuantity ?? -1) !==
              Number(beforeRow.bundle_quantity ?? -1)) ||
          (patch.bundleWarehouseId !== undefined &&
            (patch.bundleWarehouseId ?? null) !==
              (beforeRow.bundle_warehouse_id as string | null));
        if (wouldChange) {
          throw new ServiceError(
            'validation_error',
            'Bundle linkage is locked: this event already triggered a ' +
              'distribution. Adjust on the bundle page if needed.',
          );
        }
      }
    }

    // Completing an in-progress event hands out its kit from the kit's
    // warehouse (below, after the save). The caller's write access to that
    // warehouse is checked HERE, before the status is written, so a refusal
    // writes nothing: an event saved as completed is never handed out by a
    // later save (that only happens on the move from in progress). The kit is
    // the one the save leaves: the patch's kit fields over the stored ones. A
    // kit warehouse named in the patch was checked just above.
    //
    // The caller's role is checked first, against the same floor
    // distribute_bundle applies (roleCanHandOutKits): it is the refusal that
    // stands whatever warehouse access the person is given, so its sentence is
    // the step that lets the event be completed, and it needs no read. The
    // role only: distribute_bundle lets the Schedule's own completion through
    // without bundles:distribute (0415), so a manager whose permission is
    // revoked completes and the kit is handed out.
    const completing = patch.status === 'completed' && beforeStatus === 'in_progress';
    // With Bundles off, completing hands nothing out (below), so neither
    // check guards anything and neither refuses the completion. Whether
    // Bundles is on is read HERE, before the status write, on every
    // completion that has not handed a kit out, kit or not: the saved row's
    // kit decides the hand-out below, and isModuleEnabled throws
    // (ModulesUnavailableError) when the module state could not be read.
    // Asked after the save, that throw would leave a completion saved without
    // its audit row; asked here, it refuses the completion before anything is
    // saved. Any other save never asks, so it is never stopped by it.
    const bundlesOn =
      completing && !distributedBefore.has(id) ? isModuleEnabled(this.ctx, 'bundles') : null;
    if (completing && !distributedBefore.has(id)) {
      const kitId =
        patch.bundleId !== undefined ? patch.bundleId : (beforeRow.bundle_id as string | null);
      const kitQuantity =
        patch.bundleQuantity !== undefined
          ? patch.bundleQuantity
          : beforeRow.bundle_quantity == null
            ? null
            : Number(beforeRow.bundle_quantity);
      const kitWarehouseId =
        patch.bundleWarehouseId !== undefined
          ? patch.bundleWarehouseId
          : (beforeRow.bundle_warehouse_id as string | null);
      // A kit with Bundles off is not handed out, so its checks are skipped.
      if (!kitId || !kitQuantity || !kitWarehouseId || bundlesOn) {
        if (kitId && kitQuantity && kitWarehouseId && !roleCanHandOutKits(this.ctx.role)) {
          throw new ServiceError('forbidden', SCHEDULE_COMPLETE_KIT_HAND_OUT_REFUSED);
        }
        if (kitId && kitQuantity && kitWarehouseId && kitWarehouseId !== patch.bundleWarehouseId) {
          await this.assertWarehouseWrite(kitWarehouseId, SCHEDULE_COMPLETE_KIT_WAREHOUSE_REFUSED);
        }
      }
    }

    const updates: Record<string, unknown> = {
      updated_by: this.ctx.userId,
    };
    if (patch.title !== undefined) updates.title = patch.title;
    if (patch.startsAt !== undefined) {
      updates.starts_at = patch.startsAt;
      // A MOVED start re-arms its reminders (F2 D23). The reminder cron sends
      // one day-ahead and one one-hour reminder per event and remembers each
      // in reminded_24h_at / reminded_1h_at; it sends a day-ahead reminder
      // only while both are null. Moving the start and keeping the stamps
      // meant an event reminded for its old time was never reminded for its
      // new one. So the stamps are cleared in this same update, only when the
      // instant actually changes (the form resends the start on every save,
      // sometimes in another spelling of the same instant). The user client
      // may write them: authenticated holds UPDATE on both columns, and
      // schedule_events_update (creator or manager) is the same row gate the
      // start itself passes. The order needed-by revision clears them the
      // same way, inside revise_order_needed_by (0383).
      const before = Date.parse(String(beforeRow.starts_at ?? ''));
      const after = Date.parse(patch.startsAt);
      if (!(Number.isFinite(before) && Number.isFinite(after) && before === after)) {
        updates.reminded_24h_at = null;
        updates.reminded_1h_at = null;
      }
    }
    if (patch.endsAt !== undefined) updates.ends_at = patch.endsAt ?? null;
    if (patch.allDay !== undefined) updates.all_day = patch.allDay;
    if (patch.locationText !== undefined)
      updates.location_text = patch.locationText ?? null;
    if (patch.warehouseId !== undefined)
      updates.warehouse_id = patch.warehouseId ?? null;
    if (patch.requesterName !== undefined)
      updates.requester_name = patch.requesterName ?? null;
    if (patch.details !== undefined) updates.details = patch.details ?? null;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.bundleId !== undefined) updates.bundle_id = patch.bundleId ?? null;
    if (patch.bundleQuantity !== undefined)
      updates.bundle_quantity = patch.bundleQuantity ?? null;
    if (patch.bundleWarehouseId !== undefined)
      updates.bundle_warehouse_id = patch.bundleWarehouseId ?? null;

    // The updated rows come back as a list. The row was read above, so an
    // empty list is an update the row policy refused (schedule_events_update:
    // the event's creator or a manager), or a row deleted in between. A
    // database fault (`error`) and an answer that is not a list (an empty
    // body) decide nothing and are the internal error.
    const { data: updatedRows, error } = await this.ctx.supabase
      .from('schedule_events')
      .update(updates)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select(SELECT_COLUMNS);
    if (error) throw new ServiceError('internal_error', error.message);
    if (!Array.isArray(updatedRows)) {
      throw new ServiceError('internal_error', 'schedule_events update answered no list');
    }
    const data = updatedRows[0];
    if (!data) throw new ServiceError('forbidden', SCHEDULE_EVENT_UPDATE_REFUSED);

    // Auto-distribute on first transition INTO 'completed' FROM
    // 'in_progress'. The old gate (status !== 'completed') let a
    // cancelled event re-fire on completion. We tighten to require
    // the prior status to be exactly 'in_progress' — the normal
    // workflow path. Reopen → in_progress → complete still works.
    // `message` is a refusal distribute_bundle words (0365, 0415); null for
    // any other failure, whose text is reported, never shown (S31).
    let autoDistFailed: { message: string | null; bundleId: string } | null = null;
    // Whether the event has a distribution once this call is done, from what
    // the call itself saw. The completion audit records it; the re-read below
    // is for display and degrades to "not distributed" when it fails.
    let distributedNow = distributedBefore.has(id);
    // A completion that named a kit and handed nothing out because Bundles is
    // off: the completion stands, the audit row says why, and the person
    // reads SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF.
    let kitSkippedBundlesOff = false;
    if (
      patch.status === 'completed' &&
      beforeStatus === 'in_progress'
    ) {
      // The kit, quantity and warehouse the event was just SAVED with: what
      // the person sees on the event, and what distribute_bundle checks the
      // Schedule's call against (0415: a caller without bundles:distribute is
      // let through only for a completed event naming this kit, quantity and
      // warehouse). The old `patch.bundleId ?? before` read a kit cleared in
      // this same save as "unchanged" and handed out the old one.
      const saved = data as Record<string, unknown>;
      const bundleId = (saved.bundle_id as string | null | undefined) ?? null;
      const bundleQuantity =
        saved.bundle_quantity == null ? null : Number(saved.bundle_quantity);
      const bundleWarehouseId =
        (saved.bundle_warehouse_id as string | null | undefined) ?? null;

      if (
        bundleId &&
        bundleQuantity &&
        bundleWarehouseId &&
        !distributedBefore.has(id) &&
        bundlesOn === false
      ) {
        // Bundles is off: distribute_bundle is not called (the database does
        // not check the Bundles switch on this path, B108).
        kitSkippedBundlesOff = true;
      } else if (bundleId && bundleQuantity && bundleWarehouseId) {
        // Defense in depth: the in-process duplicate check + the new
        // unique partial index on bundle_distributions(schedule_event_id)
        // together prevent double-fire. If the unique constraint trips
        // (23505) we treat it as benign — another concurrent caller
        // already distributed for this event.
        //
        // The saved kit warehouse is checked here, before the hand-out. It is
        // the one checked before the save unless the row changed in between;
        // then this is the only check of the warehouse the hand-out draws
        // from. The status is already saved, so a refusal here is the
        // hand-out's own failure: the completion audit row is written and the
        // person reads the "marked complete, but" sentence below, with no
        // warehouse id.
        let mayHandOut = true;
        if (!distributedBefore.has(id) && !roleCanHandOutKits(this.ctx.role)) {
          // The kit was not on the row when the role was checked before the
          // save. distribute_bundle would refuse this caller, so it is not
          // called; the person reads the "marked complete, but" sentence.
          mayHandOut = false;
          autoDistFailed = { message: KIT_HAND_OUT_REFUSED_AFTER_SAVE, bundleId };
        } else if (!distributedBefore.has(id)) {
          try {
            await assertWarehouseAccess(bundleWarehouseId, 'write', this.ctx);
          } catch (e) {
            if (!(e instanceof ForbiddenError)) throw e;
            mayHandOut = false;
            if (e.accessUnreadable) {
              void reportError(e, {
                tag: 'schedule.auto_distribute',
                organizationId: this.ctx.organizationId,
                level: 'warning',
                extra: { bundleId, scheduleEventId: id },
              });
            }
            autoDistFailed = {
              message: e.accessUnreadable ? null : KIT_WAREHOUSE_REFUSED_AFTER_SAVE,
              bundleId,
            };
          }
        }
        if (!distributedBefore.has(id) && mayHandOut) {
          const { error: distErr } = await this.ctx.supabase.rpc(
            'distribute_bundle',
            {
              p_bundle_id: bundleId,
              p_quantity: bundleQuantity,
              p_warehouse_id: bundleWarehouseId,
              p_allow_shortage: true, // event-driven: log shortage rather than block
              p_schedule_event_id: id,
              p_notes: 'Auto-distributed on event completion',
            },
          );
          if (!distErr) {
            distributedNow = true;
            // distribute_bundle drew every component off the shelf. The only
            // caller, updateScheduleEventAction, revalidates the schedule pages
            // alone, so completing an event left the Items list showing the
            // pre-distribution quantities for up to the 60s TTL.
            invalidateInventoryListAfterWrite(
              this.ctx.organizationId,
              'schedule.distribute_bundle',
            );
          } else {
            // 23505 = unique_violation. The unique partial index on
            // bundle_distributions(schedule_event_id) is the source
            // of truth — if it trips, somebody else already
            // distributed. Swallow + move on.
            const code = (distErr as { code?: string }).code;
            const msg = distErr.message ?? '';
            const isDup =
              code === '23505' ||
              msg.includes('bundle_distributions_event_uniq') ||
              msg.toLowerCase().includes('duplicate key');
            if (isDup) {
              distributedNow = true;
            } else {
              // Status flip already succeeded. Capture the failure
              // so we can surface a soft error to the UI after
              // emitting audit events. distribute_bundle's refusals are
              // codes (0365, 0415) or the permission hint (0415); the
              // manager reads the sentence instead.
              const refusal =
                dbGuardRefusal(distErr, 'kit_distribute')?.message ?? kitRefusal(msg)?.message ?? null;
              if (refusal === null) {
                void reportError(new Error(msg || 'distribute_bundle failed'), {
                  tag: 'schedule.auto_distribute',
                  organizationId: this.ctx.organizationId,
                  extra: { code: code ?? null, bundleId, scheduleEventId: id },
                });
              }
              autoDistFailed = { message: refusal, bundleId };
            }
          }
        }
      }
    }

    const [creators, distributedAfter] = await Promise.all([
      loadCreatorNames(this.ctx, [data as { created_by?: string }]),
      loadDistributedEventIds(this.ctx, [id]),
    ]);
    const row = mapRow(data as Record<string, unknown>, creators, distributedAfter);

    // Audit: emit a status-specific event for completed/canceled
    // transitions, plus a generic .updated for everything else
    // (title, time, bundle reassignment, etc.).
    if (patch.status === 'completed' && beforeStatus !== 'completed') {
      await audit(
        {
          event: 'schedule.completed',
          entityType: 'schedule_event',
          entityId: id,
          warehouseId: row.warehouseId,
          before: { status: beforeStatus },
          after: { status: 'completed' },
          extra: {
            autoDistributed: distributedNow,
            ...(kitSkippedBundlesOff ? { kitNotHandedOut: 'bundles_off' } : {}),
          },
        },
        this.ctx,
      );
    } else if (patch.status === 'cancelled' && beforeStatus !== 'cancelled') {
      await audit(
        {
          event: 'schedule.canceled',
          entityType: 'schedule_event',
          entityId: id,
          warehouseId: row.warehouseId,
          before: { status: beforeStatus },
          after: { status: 'cancelled' },
        },
        this.ctx,
      );
    } else {
      // Non-status updates (title, time, bundle reassignment, etc.) get
      // a generic schedule.updated entry. The patch shape doesn't carry
      // updated_by, so we forward it as-is — audit_logs already records
      // user_id separately.
      await audit(
        {
          event: 'schedule.updated',
          entityType: 'schedule_event',
          entityId: id,
          warehouseId: row.warehouseId,
          before: { status: beforeStatus },
          after: patch,
        },
        this.ctx,
      );
    }

    if (autoDistFailed) {
      // The next step names no path or id. A member the kit's page offers
      // Distribute to (canDistributeBundles, the page's own rule) is told to
      // hand it out there, and `details.kitId` lets the Schedule page put a
      // link to that page on the message; anyone else is told to ask a manager.
      //
      // `details.savedStatus` says the completion itself was saved, so the
      // event page shows the event as completed at once and draws itself
      // again (B158 n, q). It kept offering Mark complete, and a second press
      // answered "Event marked complete." with nothing handed out.
      const mayRetry = canDistributeBundles(this.ctx);
      const next = mayRetry ? KIT_HAND_OUT_RETRY : KIT_HAND_OUT_ASK_A_MANAGER;
      throw new ServiceError(
        'conflict',
        autoDistFailed.message === null
          ? `Event marked complete, but the bundle could not be distributed. ${next}`
          : `Event marked complete, but bundle distribution failed: ` +
              `${autoDistFailed.message.replace(/\.$/, '')}. ${next}`,
        mayRetry
          ? { kitId: autoDistFailed.bundleId, savedStatus: 'completed' }
          : { savedStatus: 'completed' },
      );
    }

    return {
      ...row,
      notice: kitSkippedBundlesOff ? SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF : null,
    };
  }

  async delete(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'schedule');
    assertPermission(this.ctx, 'schedule:manage');

    // Read the row first so the audit entry can record what was
    // removed (title + status + warehouse). Cheap; the index covers it.
    // A miss refuses (S41), so the audit entry always has the row it
    // describes. A failed read refuses too, never "no such event".
    const { data: prior, error: priorError } = await this.ctx.supabase
      .from('schedule_events')
      .select('title, status, warehouse_id, bundle_id, starts_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (priorError) throw new ServiceError('internal_error', priorError.message);
    if (!prior) throw new ServiceError('not_found', 'Event not found');

    // The deleted row is asked back: a filtered delete that matches no row
    // is not an error, so only the returned row proves the event was deleted.
    const { data: gone, error } = await this.ctx.supabase
      .from('schedule_events')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!gone) throw new ServiceError('not_found', 'Event not found');

    await audit(
      {
        event: 'schedule.deleted',
        entityType: 'schedule_event',
        entityId: id,
        warehouseId: (prior.warehouse_id as string | null) ?? null,
        before: prior,
      },
      this.ctx,
    );
  }
}
