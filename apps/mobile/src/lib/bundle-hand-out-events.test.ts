import { describe, expect, it } from 'vitest';

import { fakePostgrest, filterValue, inValues, type RecordedCall } from './__fixtures__/fake-postgrest';
import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  HAND_OUT_EVENT_LABEL,
  HAND_OUT_EVENT_PLACEHOLDER,
  HAND_OUT_EVENT_TAKEN,
  HAND_OUT_NOT_FOR_AN_EVENT,
  NOT_FOR_AN_EVENT,
  eventFollowUpAfterRefusal,
  handOutEventState,
  readOpenKitEvents,
  type KitEventCandidate,
} from './bundle-hand-out-events';

const ev = (id: string, warehouseId: string): KitEventCandidate => ({
  id,
  title: `Event ${id}`,
  startsAt: '2027-01-10T15:00:00Z',
  warehouseId,
});

describe('the words (approved 2026-12-08, OWNER-LIST-2026-12-08.md lines 199-202)', () => {
  it('are the four sentences, character for character', () => {
    expect(HAND_OUT_EVENT_LABEL).toBe('Linked event');
    expect(HAND_OUT_EVENT_PLACEHOLDER).toBe('Pick an event');
    expect(HAND_OUT_NOT_FOR_AN_EVENT).toBe('Not for an event');
    expect(HAND_OUT_EVENT_CHOICE_REQUIRED).toBe(
      'An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed.',
    );
  });
});

describe('handOutEventState', () => {
  const base = { warehouseId: 'wh-1', choice: null, askedByServer: false };

  it('does not ask, and sends nothing, when the events could not be read', () => {
    const s = handOutEventState({ ...base, candidates: null });
    expect(s).toMatchObject({ asked: false, missing: false, fields: {} });
  });

  it('does not ask when no open event takes the kit from this warehouse, and says so on the request', () => {
    const s = handOutEventState({ ...base, candidates: [ev('e1', 'wh-2')] });
    expect(s).toMatchObject({ asked: false, missing: false, events: [] });
    expect(s.fields).toEqual({ notForAnEvent: false });
  });

  it('asks, with nothing chosen, when an open event takes the kit from this warehouse', () => {
    const s = handOutEventState({ ...base, candidates: [ev('e1', 'wh-1'), ev('e2', 'wh-2')] });
    expect(s.asked).toBe(true);
    expect(s.missing).toBe(true);
    expect(s.events.map((e) => e.id)).toEqual(['e1']);
  });

  it('sends the event chosen, as that event\'s hand-out', () => {
    const s = handOutEventState({ ...base, candidates: [ev('e1', 'wh-1')], choice: 'e1' });
    expect(s.missing).toBe(false);
    expect(s.fields).toEqual({ scheduleEventId: 'e1', notForAnEvent: false });
  });

  it('sends "not for an event" as that choice and no event', () => {
    const s = handOutEventState({ ...base, candidates: [ev('e1', 'wh-1')], choice: NOT_FOR_AN_EVENT });
    expect(s.missing).toBe(false);
    expect(s.fields).toEqual({ notForAnEvent: true });
  });

  it('forgets a choice made for another warehouse', () => {
    const s = handOutEventState({
      ...base,
      warehouseId: 'wh-2',
      candidates: [ev('e1', 'wh-1'), ev('e2', 'wh-2')],
      choice: 'e1',
    });
    expect(s.missing).toBe(true);
    expect(s.fields).toEqual({});
  });

  it('server asked and the list could not be read: still says no event was chosen, so the server keeps refusing', () => {
    const s = handOutEventState({ ...base, candidates: null, askedByServer: true });
    expect(s.fields).toEqual({ notForAnEvent: false });
  });

  it('asks after the server said an event exists, even with none listed', () => {
    const s = handOutEventState({ ...base, candidates: [], askedByServer: true });
    expect(s.asked).toBe(true);
    expect(s.missing).toBe(true);
    const chosen = handOutEventState({
      ...base,
      candidates: [],
      askedByServer: true,
      choice: NOT_FOR_AN_EVENT,
    });
    expect(chosen.fields).toEqual({ notForAnEvent: true });
  });
});

describe('readOpenKitEvents', () => {
  const rowsFor = (call: RecordedCall): unknown[] => {
    if (call.table === 'schedule_events') {
      return [
        { id: 'e1', title: 'Spring fair', starts_at: '2027-01-10T15:00:00Z', bundle_warehouse_id: 'wh-1' },
        { id: 'e2', title: 'Open house', starts_at: '2027-01-12T15:00:00Z', bundle_warehouse_id: 'wh-1' },
      ];
    }
    return [{ schedule_event_id: 'e2' }];
  };
  const server = () =>
    fakePostgrest((call) => ({
      data: rowsFor(call).slice(call.from, call.to + 1),
      error: null,
      status: 200,
    }));

  it('reads this organization\'s open events that name this kit and have no hand-out', async () => {
    const client = server();
    const out = await readOpenKitEvents(client, 'org-1', 'bundle-1');
    expect(out).toEqual([
      { id: 'e1', title: 'Spring fair', startsAt: '2027-01-10T15:00:00Z', warehouseId: 'wh-1' },
    ]);
    const events = client.calls.find((c) => c.table === 'schedule_events')!;
    expect(filterValue(events, 'eq', 'organization_id')).toBe('org-1');
    expect(filterValue(events, 'eq', 'bundle_id')).toBe('bundle-1');
    expect(inValues(events, 'status')).toEqual(['scheduled', 'in_progress']);
    expect(filterValue(events, 'gt', 'bundle_quantity')).toBe(0);
    const done = client.calls.find((c) => c.table === 'bundle_distributions')!;
    expect(inValues(done, 'schedule_event_id')).toEqual(['e1', 'e2']);
  });

  it('is null, never an empty list, when a read fails', async () => {
    const failing = fakePostgrest(() => ({ data: null, error: { message: 'offline' }, status: 0 }));
    expect(await readOpenKitEvents(failing, 'org-1', 'bundle-1')).toBeNull();
    const second = fakePostgrest((call) =>
      call.table === 'schedule_events'
        ? { data: [{ id: 'e1', title: 'A', starts_at: '2027-01-10T15:00:00Z', bundle_warehouse_id: 'wh-1' }], error: null, status: 200 }
        : { data: null, error: { message: 'offline' }, status: 0 },
    );
    expect(await readOpenKitEvents(second, 'org-1', 'bundle-1')).toBeNull();
  });

  it('makes no hand-out read when no event names the kit', async () => {
    const none = fakePostgrest(() => ({ data: [], error: null, status: 200 }));
    expect(await readOpenKitEvents(none, 'org-1', 'bundle-1')).toEqual([]);
    expect(none.calls.map((c) => c.table)).toEqual(['schedule_events']);
  });
});

describe('eventFollowUpAfterRefusal (N50)', () => {
  it('asks from now on when the server says an event exists the phone had not read', () => {
    expect(eventFollowUpAfterRefusal(HAND_OUT_EVENT_CHOICE_REQUIRED)).toBe('ask');
  });
  it('reads the events again when the event chosen already has its hand-out, so it is no longer offered', () => {
    expect(HAND_OUT_EVENT_TAKEN).toBe('That event already has its hand-out. Nothing was distributed.');
    expect(eventFollowUpAfterRefusal(HAND_OUT_EVENT_TAKEN)).toBe('reread');
  });
  it('does nothing for any other refusal', () => {
    expect(eventFollowUpAfterRefusal('Not enough stock')).toBe('none');
  });
});
