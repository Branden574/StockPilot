import { describe, expect, it } from 'vitest';

import { completionRackTakes, type CompletionLineRacks, type PickRackOption } from './pick-racks';
import {
  assessOrderReadiness,
  orderReadinessPhase,
  projectCompletePicking,
  type OrderReadinessFacts,
  type ReadinessVisibleItemFacts,
} from './readiness';
import { describeCompletionConfirm } from './readiness-copy';

// What the confirm before "Mark picking complete" lists must be what the
// database then does. A model of 0496, written from its SQL, runs each
// scenario three ways:
//   - pick_rack_options: the rows the page reads (listed places, their
//     takes for the owed quantity, one unlisted number a line);
//   - order_readiness_facts: the item's numbers the projection reads;
//   - complete_picking, one click: the batch min(owed, on hand less other
//     holds, what live places here hold with Staging), then the draw of it
//     from live places in the order's warehouse or at organization level,
//     never Staging, Unplaced last, then by age; more than those hold is
//     pick_short_in_warehouse and nothing is taken.
// The confirm's takes (core completionRackTakes over the projection and the
// rows) are compared with the draw's. Invented names and ids only.

type Kind = 'rack' | 'crate' | 'unplaced' | 'staging' | 'site';

interface Place {
  id: string;
  name: string;
  kind: Kind;
  /** The rack a crate sits on. */
  parent?: string;
  /** 'wh' is the order's warehouse; null is organization level. */
  warehouse: 'wh' | 'other' | null;
  /** location_holdings_visible for the reader (default true). */
  visible?: boolean;
  quantity: number;
  /** locations.created_at, as an order. */
  created: number;
}

interface Scenario {
  owed: number;
  places: Place[];
  /** Other orders' and rentals' holds. */
  heldOthers?: number;
}

const ORDER = 'order-1';
const LINE = 'line-1';
const ITEM = 'item-1';
const NAME = 'Notebook';

const q4 = (n: number) => Math.round(n * 10_000) / 10_000;
const here = (p: Place) => p.warehouse === null || p.warehouse === 'wh';
const drawable = (p: Place) => p.quantity > 0 && p.kind !== 'staging' && here(p);
const drawOrder = (a: Place, b: Place) =>
  (a.kind === 'unplaced' ? 1 : 0) - (b.kind === 'unplaced' ? 1 : 0) ||
  a.created - b.created ||
  a.id.localeCompare(b.id);

/** The draw of `want` units: what it takes from each place, in order. */
function walk(places: Place[], want: number): Array<{ place: Place; take: number }> {
  let before = 0;
  return places.map((place) => {
    const take = q4(Math.min(place.quantity, Math.max(0, want - before)));
    before = q4(before + place.quantity);
    return { place, take };
  });
}

/** 0496 pick_rack_options for the one line. */
function pickRackOptions(s: Scenario, lineId = LINE, itemId = ITEM): PickRackOption[] {
  const drawn = walk(s.places.filter(drawable).sort(drawOrder), s.owed);
  const listed = (p: Place) => p.warehouse === 'wh' && p.visible !== false;
  const unlisted = q4(drawn.filter((d) => !listed(d.place)).reduce((t, d) => t + d.take, 0));
  return drawn
    .filter((d) => listed(d.place))
    .map((d, i) => ({
      lineId,
      itemId,
      locationId: d.place.id,
      locationName: d.place.name,
      locationKind: d.place.kind === 'site' ? null : d.place.kind,
      parentName: d.place.parent ?? null,
      quantity: d.place.quantity,
      listOrder: i + 1,
      suggestedFor: s.owed,
      suggestedTake: d.take,
      unlistedTake: unlisted,
    }));
}

/** order_readiness_facts' numbers for the item (0496: "here" is the pick's places). */
function itemFacts(s: Scenario, itemId = ITEM, name = NAME): ReadinessVisibleItemFacts {
  const sum = (f: (p: Place) => boolean) =>
    q4(s.places.filter(f).reduce((t, p) => t + p.quantity, 0));
  const onHand = sum(() => true);
  return {
    itemId,
    visible: true,
    name,
    sku: null,
    supplierId: null,
    itemWarehouseId: 'wh',
    deleted: false,
    archived: false,
    isBundle: false,
    onHand,
    heldOwn: Math.min(s.owed, onHand),
    heldOtherOrders: s.heldOthers ?? 0,
    heldRentals: 0,
    here: {
      rack: sum((p) => here(p) && (p.kind === 'rack' || p.kind === 'crate')),
      site: sum((p) => here(p) && p.kind === 'site'),
      unplaced: sum((p) => here(p) && p.kind === 'unplaced'),
      staging: sum((p) => here(p) && p.kind === 'staging'),
    },
    elsewhere: {
      pickable: sum((p) => !here(p) && p.kind !== 'staging'),
      staging: sum((p) => !here(p) && p.kind === 'staging'),
    },
    stagingSources: [],
    stagingHiddenQty: 0,
    pendingOthers: { orders: 0, units: 0 },
    committedOtherShortfall: 0,
    inbound: { rows: [], hiddenRemaining: 0, truncated: false, truncatedRemaining: 0 },
    drafts: { rows: [], hiddenRemaining: 0, truncated: false, truncatedRemaining: 0 },
  };
}

function projection(
  lines: Array<{ lineId: string; itemId: string; owed: number }>,
  items: ReadinessVisibleItemFacts[],
) {
  const status = 'picking_in_progress';
  const facts: OrderReadinessFacts = {
    v: 1,
    observedAt: '2026-09-28T17:42:00.000Z',
    phase: orderReadinessPhase(status),
    linesCapped: false,
    order: {
      id: ORDER,
      orderNumber: 100,
      status,
      warehouseId: 'wh',
      neededBy: null,
      fulfillmentType: 'delivery',
      timeZone: 'America/Los_Angeles',
    },
    lines: lines.map((l, i) => ({
      lineId: l.lineId,
      itemId: l.itemId,
      requested: l.owed,
      fulfilled: 0,
      picked: null,
      createdAt: new Date(Date.UTC(2026, 8, 1, 0, 0, i)).toISOString(),
    })),
    items,
  };
  return projectCompletePicking(assessOrderReadiness(facts, { now: '2026-09-28T17:42:00.000Z' }));
}

/** 0496 complete_picking, one click: what it takes from each place, or refused. */
function completePicking(
  s: Scenario,
): { refused: true } | { refused: false; takes: Map<string, number> } {
  const available = Math.max(
    0,
    q4(s.places.reduce((t, p) => t + p.quantity, 0) - (s.heldOthers ?? 0)),
  );
  const localWithStaging = q4(s.places.filter((p) => here(p)).reduce((t, p) => t + p.quantity, 0));
  const batch = Math.min(s.owed, available, localWithStaging);
  const places = s.places.filter(drawable).sort(drawOrder);
  if (batch > q4(places.reduce((t, p) => t + p.quantity, 0))) return { refused: true };
  const takes = new Map<string, number>();
  for (const d of walk(places, batch)) if (d.take > 0) takes.set(d.place.id, d.take);
  return { refused: false, takes };
}

/** What the confirm lists for the scenario's one line. */
function confirmLists(s: Scenario): CompletionLineRacks[] {
  return completionRackTakes(
    projection([{ lineId: LINE, itemId: ITEM, owed: s.owed }], [itemFacts(s)]),
    pickRackOptions(s),
  );
}

/** The confirm's takes, as the draw's: listed places by id, places not listed as one number. */
function agree(s: Scenario): void {
  const listed = confirmLists(s);
  const draw = completePicking(s);
  if (draw.refused) {
    expect(listed).toEqual([]);
    return;
  }
  const total = q4([...draw.takes.values()].reduce((t, n) => t + n, 0));
  if (total === 0) {
    expect(listed).toEqual([]);
    return;
  }
  expect(listed).toHaveLength(1);
  const line = listed[0]!;
  expect(line.quantity).toBe(total);
  if (!line.split) return; // "taken in the usual order": no claim made
  const visibleHere = new Set(
    s.places.filter((p) => p.warehouse === 'wh' && p.visible !== false).map((p) => p.id),
  );
  const drawnListed = [...draw.takes].filter(([id]) => visibleHere.has(id));
  const drawnUnlisted = q4(
    [...draw.takes].filter(([id]) => !visibleHere.has(id)).reduce((t, [, n]) => t + n, 0),
  );
  expect(line.split.takes.map((t) => [t.locationId, t.quantity])).toEqual(drawnListed);
  expect(line.split.unlisted).toBe(drawnUnlisted);
}

const rack = (
  id: string,
  name: string,
  quantity: number,
  created: number,
  over: Partial<Place> = {},
): Place => ({
  id,
  name,
  kind: 'rack',
  warehouse: 'wh',
  quantity,
  created,
  ...over,
});

describe('the completion confirm lists what the pick then takes (0496)', () => {
  it('one rack enough: all of it from the first rack', () => {
    const s: Scenario = { owed: 60, places: [rack('a', 'RC-A', 80, 1), rack('b', 'RC-B', 70, 2)] };
    agree(s);
    expect(confirmLists(s)).toEqual([
      {
        lineId: LINE,
        itemName: NAME,
        quantity: 60,
        split: { takes: [{ locationId: 'a', place: 'RC-A', quantity: 60 }], unlisted: 0 },
        noneListed: false,
      },
    ]);
  });

  it('spill across two racks: the first emptied, the rest from the next', () => {
    const s: Scenario = { owed: 60, places: [rack('b', 'RC-B', 70, 2), rack('a', 'RC-A', 40, 1)] };
    agree(s);
    expect(confirmLists(s)[0]!.split?.takes).toEqual([
      { locationId: 'a', place: 'RC-A', quantity: 40 },
      { locationId: 'b', place: 'RC-B', quantity: 20 },
    ]);
  });

  it('short locally (backorder): what the warehouse holds, place for place, the rest owed', () => {
    const s: Scenario = {
      owed: 60,
      places: [
        rack('a', 'RC-A', 30, 1),
        rack('c', 'Blue 1', 15, 2, { kind: 'crate', parent: 'RC-B' }),
        rack('x', 'Far rack', 50, 0, { warehouse: 'other' }),
      ],
    };
    agree(s);
    expect(confirmLists(s)[0]).toMatchObject({
      quantity: 45,
      split: {
        takes: [
          { locationId: 'a', place: 'RC-A', quantity: 30 },
          { locationId: 'c', place: 'Blue 1 (on RC-B)', quantity: 15 },
        ],
        unlisted: 0,
      },
    });
  });

  it('short locally with an organization-level place drawn first: the backorder takes everything, so its share is known', () => {
    const s: Scenario = {
      owed: 60,
      places: [rack('a', 'RC-A', 30, 1), rack('o', 'Overflow', 10, 0, { warehouse: null })],
    };
    agree(s);
    expect(confirmLists(s)[0]).toMatchObject({
      quantity: 40,
      split: { takes: [{ locationId: 'a', quantity: 30 }], unlisted: 10 },
    });
  });

  it('short because other orders hold stock: a smaller pick walks the racks', () => {
    const s: Scenario = {
      owed: 60,
      heldOthers: 70,
      places: [rack('a', 'RC-A', 50, 1), rack('b', 'RC-B', 50, 2)],
    };
    agree(s);
    expect(confirmLists(s)[0]).toMatchObject({
      quantity: 30,
      split: { takes: [{ locationId: 'a', quantity: 30 }], unlisted: 0 },
    });
  });

  it('Staging-only shortfall: the pick is refused and takes nothing, so nothing is listed', () => {
    const s: Scenario = {
      owed: 60,
      places: [rack('a', 'RC-A', 40, 1), rack('s', 'Staging', 20, 0, { kind: 'staging' })],
    };
    expect(completePicking(s)).toEqual({ refused: true });
    agree(s);
    expect(confirmLists(s)).toEqual([]);
    // The confirm says why instead, and still offers Change racks.
    const p = projection([{ lineId: LINE, itemId: ITEM, owed: 60 }], [itemFacts(s)]);
    expect(describeCompletionConfirm(p, false, pickRackOptions(s))).toMatchObject({
      paragraphs: ["Picking can't finish until 20 of Notebook in Staging are put away."],
      racks: { heading: null, lines: [], unavailable: null, changeLabel: 'Change racks' },
    });
  });

  it('a smaller pick while a hidden place comes first: no claim, the usual order', () => {
    const s: Scenario = {
      owed: 60,
      heldOthers: 70,
      places: [rack('h', 'Hidden', 50, 0, { visible: false }), rack('a', 'RC-A', 50, 1)],
    };
    agree(s);
    expect(confirmLists(s)[0]).toMatchObject({ quantity: 30, split: null });
  });

  it('only places the reader may not see: all of it from places not listed', () => {
    const s: Scenario = { owed: 5, places: [rack('h', 'Hidden', 50, 0, { visible: false })] };
    agree(s);
    expect(confirmLists(s)[0]).toMatchObject({
      quantity: 5,
      split: { takes: [], unlisted: 5 },
      noneListed: true,
    });
  });

  it('an item on two lines: no claim for either (the database draws one after the other)', () => {
    const s: Scenario = { owed: 10, places: [rack('a', 'RC-A', 50, 1)] };
    const p = projection(
      [
        { lineId: 'l1', itemId: ITEM, owed: 10 },
        { lineId: 'l2', itemId: ITEM, owed: 10 },
      ],
      [itemFacts({ ...s, owed: 20 })],
    );
    const listed = completionRackTakes(p, [
      ...pickRackOptions(s, 'l1'),
      ...pickRackOptions(s, 'l2'),
    ]);
    expect(listed.map((l) => [l.lineId, l.quantity, l.split])).toEqual([
      ['l1', 10, null],
      ['l2', 10, null],
    ]);
  });

  it('agrees with the draw over many made-up warehouses, and never claims a split it cannot know', () => {
    // A small seeded generator: the same scenarios every run.
    let seed = 0x5eed;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
    let known = 0;
    let unknownSplits = 0;
    let refused = 0;
    for (let n = 0; n < 600; n += 1) {
      const count = 1 + Math.floor(next() * 5);
      const places: Place[] = [];
      for (let i = 0; i < count; i += 1) {
        const kind = pick<Kind>(['rack', 'rack', 'crate', 'unplaced', 'site', 'staging']);
        places.push({
          id: `p${i}`,
          name: `Place ${i}`,
          kind,
          parent: kind === 'crate' ? 'RC-Z' : undefined,
          warehouse: pick<Place['warehouse']>(['wh', 'wh', 'wh', 'other', null]),
          visible: next() > 0.2,
          quantity: pick([1, 5, 10, 20, 0.5, 2.25]),
          created: Math.floor(next() * 4),
        });
      }
      const s: Scenario = {
        owed: pick([1, 5, 10, 25, 40, 2.75]),
        places,
        heldOthers: pick([0, 0, 0, 5, 20]),
      };
      agree(s);
      const line = confirmLists(s)[0];
      if (completePicking(s).refused) refused += 1;
      else if (line?.split) known += 1;
      else if (line) unknownSplits += 1;
    }
    // Not vacuous: most picks are listed exactly, and each path is taken.
    expect(known).toBeGreaterThan(300);
    expect(refused).toBeGreaterThan(10);
    expect(unknownSplits).toBeGreaterThan(0);
  });
});
