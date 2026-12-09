import { fetchAllPages, fetchAllRowsByIds, idReadSelect, type IdReadClient, type PageResult } from './id-batches';

/**
 * B162 on the phone: the kit page's Distribute asks which event a hand-out is
 * for when an open event names this kit from the chosen warehouse. Web's
 * words and rule (apps/web/src/lib/bundles/hand-out-event-words.ts,
 * server/services/kit-hand-out-events.ts), the same four sentences, approved
 * by the owner 2026-12-08 (OWNER-LIST-2026-12-08.md lines 199-202).
 *
 * An event that names a kit hands it out when it is marked complete. A
 * hand-out made from the kit's page counts for the event only when it names
 * the event, so without the question the kit is drawn twice. Nothing is
 * matched by quantity or by time: only what the person chooses links a
 * hand-out to an event.
 */

/** The field's label while a choice is asked. */
export const HAND_OUT_EVENT_LABEL = 'Linked event';
/** The field before anything is chosen. */
export const HAND_OUT_EVENT_PLACEHOLDER = 'Pick an event';
/** The choice that records the hand-out with no event, as it always was. */
export const HAND_OUT_NOT_FOR_AN_EVENT = 'Not for an event';
/** Nothing chosen: said before sending, and by the server to a request that
 *  named neither (the same sentence). */
export const HAND_OUT_EVENT_CHOICE_REQUIRED =
  'An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed.';

/** The event chosen already has its own hand-out (one per event): the server's
 *  sentence, shown as it comes (apps/web/src/lib/bundles/hand-out-event-words.ts). */
export const HAND_OUT_EVENT_TAKEN = 'That event already has its hand-out. Nothing was distributed.';

/**
 * N50: what the kit page does after the server refuses a hand-out, beyond
 * showing the sentence. 'ask': an event exists that the phone had not read.
 * 'reread': the event chosen has its hand-out now, so the choice is cleared
 * and the events are read again, and it is no longer offered.
 */
export function eventFollowUpAfterRefusal(message: string): 'ask' | 'reread' | 'none' {
  if (message === HAND_OUT_EVENT_CHOICE_REQUIRED) return 'ask';
  if (message === HAND_OUT_EVENT_TAKEN) return 'reread';
  return 'none';
}

/** The choice value for "Not for an event" (an event's own value is its id). */
export const NOT_FOR_AN_EVENT = '__not_for_an_event';

/** An open event that will hand out the kit when it is marked complete. */
export interface KitEventCandidate {
  id: string;
  title: string;
  startsAt: string;
  /** The warehouse the event's kit comes from. */
  warehouseId: string;
}

interface EventRow {
  id: string;
  title: string;
  starts_at: string;
  bundle_warehouse_id: string;
}

/**
 * The open events a hand-out of this kit could be for: in this organization,
 * scheduled or in progress, naming this kit with a quantity and a kit
 * warehouse, and with no hand-out of their own. Null when a read did not
 * answer: never an empty list standing for "nothing", since the caller treats
 * the two differently.
 */
export async function readOpenKitEvents(
  client: IdReadClient,
  orgId: string,
  bundleId: string,
): Promise<KitEventCandidate[] | null> {
  try {
    const events = await fetchAllPages<EventRow>(
      (from, to) =>
        idReadSelect(client, 'schedule_events', 'id, title, starts_at, bundle_warehouse_id')
          .eq('organization_id', orgId)
          .eq('bundle_id', bundleId)
          .in('status', ['scheduled', 'in_progress'])
          .not('bundle_warehouse_id', 'is', null)
          .gt('bundle_quantity', 0)
          .order('starts_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<EventRow>>,
    );
    if (events.length === 0) return [];
    const done = await fetchAllRowsByIds<{ schedule_event_id: string | null }>(
      events.map((e) => e.id),
      (batch) => (from, to) =>
        idReadSelect(client, 'bundle_distributions', 'schedule_event_id')
          .eq('organization_id', orgId)
          .in('schedule_event_id', batch)
          .order('id', { ascending: true })
          .range(from, to) as PromiseLike<PageResult<{ schedule_event_id: string | null }>>,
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
  } catch {
    return null;
  }
}

/** What the request says about the event. */
export interface HandOutEventFields {
  scheduleEventId?: string;
  notForAnEvent?: boolean;
}

export interface HandOutEventState {
  /** The question is on screen. */
  asked: boolean;
  /** The open events from the chosen warehouse, to pick from. */
  events: KitEventCandidate[];
  /** Asked and nothing valid chosen yet: Distribute is refused. */
  missing: boolean;
  /** For the request (and the queued copy of it). */
  fields: HandOutEventFields;
}

/**
 * Whether the question is asked, and what the request then says.
 *
 * `candidates` null: the events could not be read (no connection, or a read
 * that failed). The question is not asked and the request carries no event
 * field, so it is answered as before and a hand-out can still be queued
 * offline; the event's page still asks before Mark complete draws a second
 * time. `askedByServer`: the server refused a request that named neither
 * (an event was made after the phone read).
 */
export function handOutEventState(input: {
  candidates: KitEventCandidate[] | null;
  warehouseId: string | null;
  choice: string | null;
  askedByServer: boolean;
}): HandOutEventState {
  const { candidates, warehouseId, choice, askedByServer } = input;
  // Not read: no question, and no field, so a hand-out is answered as before
  // (and can be queued offline). Once the server has said an event exists it
  // keeps refusing a request that names none until the events are read.
  if (candidates === null) {
    return {
      asked: false,
      events: [],
      missing: false,
      fields: askedByServer ? { notForAnEvent: false } : {},
    };
  }
  const events = candidates.filter((e) => e.warehouseId === warehouseId);
  const asked = events.length > 0 || askedByServer;
  if (!asked) return { asked, events, missing: false, fields: { notForAnEvent: false } };
  if (choice === NOT_FOR_AN_EVENT) {
    return { asked, events, missing: false, fields: { notForAnEvent: true } };
  }
  if (choice !== null && events.some((e) => e.id === choice)) {
    return { asked, events, missing: false, fields: { scheduleEventId: choice, notForAnEvent: false } };
  }
  return { asked, events, missing: true, fields: {} };
}
