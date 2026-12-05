import { isDeepStrictEqual } from 'node:util';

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
// database then does, before 0497 and after it. A model of 0496 and 0497,
// written from their SQL, runs each order three ways:
//   - pick_rack_options: the rows the page reads (listed places, their takes
//     for each line's owed quantity, one unlisted number a line);
//   - order_readiness_facts: each item's numbers the projection reads;
//   - complete_picking: its lines ordered by item, then by line id since 0497
//     (not the projection's line order), so two lines of one item are drawn
//     in either order. One click (every quantity_picked null): each line
//     takes min(owed, on hand less other holds, what live places here hold
//     with Staging), the places as they are now, and on hand as the loop
//     fetched it, before any draw (0496), or as it is now, after this pick's
//     earlier lines (0497); saved quantities: min(picked, owed). Each
//     batch is drawn from live places in the order's warehouse or at
//     organization level, never Staging, Unplaced last, then by age; more
//     than those hold, or than on hand, and the whole pick is refused.
// The confirm's takes (core completionRackTakes over the projection and the
// rows) are compared with the draw's, item by item. Invented names and ids only.

type Kind = 'rack' | 'crate' | 'unplaced' | 'staging' | 'site';

interface Place {
  id: string;
  name: string;
  kind: Kind;
  /** The rack a crate sits on. */
  parent?: string;
  /** 'wh' is the order's warehouse; null is organization level. */
  warehouse: 'wh' | 'other' | null;
  /** locations.deleted_at set: still holds stock, never drawn or listed. */
  archived?: boolean;
  /** location_holdings_visible for the reader (default true). */
  visible?: boolean;
  quantity: number;
  /** locations.created_at, as an order. */
  created: number;
}

interface Item {
  id: string;
  name: string;
  places: Place[];
  /** Other orders' and rentals' holds. */
  heldOthers?: number;
}

interface Line {
  lineId: string;
  itemId: string;
  requested: number;
  fulfilled?: number;
  picked?: number | null;
}

interface Order {
  items: Item[];
  lines: Line[];
}

const ORDER = 'order-1';
const NOW = '2026-09-28T17:42:00.000Z';

const q4 = (n: number) => Math.round(n * 10_000) / 10_000;
const sum = (xs: readonly number[]) => q4(xs.reduce((t, n) => t + n, 0));
const here = (p: Place) => p.warehouse === null || p.warehouse === 'wh';
const live = (p: Place) => !p.archived;
const drawable = (p: Place) => p.quantity > 0 && p.kind !== 'staging' && here(p) && live(p);
const listed = (p: Place) => p.warehouse === 'wh' && live(p) && p.visible !== false;
const drawOrder = (a: Place, b: Place) =>
  (a.kind === 'unplaced' ? 1 : 0) - (b.kind === 'unplaced' ? 1 : 0) ||
  a.created - b.created ||
  a.id.localeCompare(b.id);
const owedOf = (l: Line) => Math.max(0, q4(l.requested - (l.fulfilled ?? 0)));

/** The draw of `want` units through places in order: what it takes from each. */
function walk(places: Place[], want: number): Array<{ place: Place; take: number }> {
  let before = 0;
  return places.map((place) => {
    const take = q4(Math.min(place.quantity, Math.max(0, want - before)));
    before = q4(before + place.quantity);
    return { place, take };
  });
}

/** 0496 pick_rack_options: every line's rows. */
function pickRackOptions(order: Order): PickRackOption[] {
  return order.lines.flatMap((l) => {
    const item = order.items.find((i) => i.id === l.itemId)!;
    const owed = owedOf(l);
    const drawn = walk(item.places.filter(drawable).sort(drawOrder), owed);
    const unlisted = sum(drawn.filter((d) => !listed(d.place)).map((d) => d.take));
    return drawn
      .filter((d) => listed(d.place))
      .map((d, i) => ({
        lineId: l.lineId,
        itemId: l.itemId,
        locationId: d.place.id,
        locationName: d.place.name,
        locationKind: d.place.kind === 'site' ? null : d.place.kind,
        parentName: d.place.parent ?? null,
        quantity: d.place.quantity,
        listOrder: i + 1,
        suggestedFor: owed,
        suggestedTake: d.take,
        unlistedTake: unlisted,
      }));
  });
}

/** order_readiness_facts' numbers for an item (0496: "here" is the pick's
 *  places; an archived place is counted nowhere, though on hand includes it). */
function itemFacts(item: Item, order: Order): ReadinessVisibleItemFacts {
  const of = (f: (p: Place) => boolean) => sum(item.places.filter(f).map((p) => p.quantity));
  const onHand = of(() => true);
  const owed = sum(order.lines.filter((l) => l.itemId === item.id).map(owedOf));
  return {
    itemId: item.id,
    visible: true,
    name: item.name,
    sku: null,
    supplierId: null,
    itemWarehouseId: 'wh',
    deleted: false,
    archived: false,
    isBundle: false,
    onHand,
    heldOwn: Math.min(owed, onHand),
    heldOtherOrders: item.heldOthers ?? 0,
    heldRentals: 0,
    here: {
      rack: of((p) => here(p) && live(p) && (p.kind === 'rack' || p.kind === 'crate')),
      site: of((p) => here(p) && live(p) && p.kind === 'site'),
      unplaced: of((p) => here(p) && live(p) && p.kind === 'unplaced'),
      staging: of((p) => here(p) && live(p) && p.kind === 'staging'),
    },
    elsewhere: {
      pickable: of((p) => !here(p) && live(p) && p.kind !== 'staging'),
      staging: of((p) => !here(p) && live(p) && p.kind === 'staging'),
    },
    stagingSources: [],
    stagingHiddenQty: 0,
    pendingOthers: { orders: 0, units: 0 },
    committedOtherShortfall: 0,
    inbound: { rows: [], hiddenRemaining: 0, truncated: false, truncatedRemaining: 0 },
    drafts: { rows: [], hiddenRemaining: 0, truncated: false, truncatedRemaining: 0 },
  };
}

function projectionOf(order: Order) {
  const status = 'picking_in_progress';
  const facts: OrderReadinessFacts = {
    v: 1,
    observedAt: NOW,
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
    lines: order.lines.map((l, i) => ({
      lineId: l.lineId,
      itemId: l.itemId,
      requested: l.requested,
      fulfilled: l.fulfilled ?? 0,
      picked: l.picked ?? null,
      createdAt: new Date(Date.UTC(2026, 8, 1, 0, 0, i)).toISOString(),
    })),
    items: order.items.map((it) => itemFacts(it, order)),
  };
  return projectCompletePicking(assessOrderReadiness(facts, { now: NOW }));
}

type Drawn = { refused: true } | { refused: false; byItem: Map<string, Map<string, number>> };

type Body = '0496' | '0497';

/** complete_picking. `laterFirst` draws the later of an item's lines first. */
function completePicking(order: Order, laterFirst: boolean, body: Body): Drawn {
  const allNull = order.lines.every((l) => l.picked == null);
  const remaining = new Map(
    order.items.flatMap((it) => it.places.map((p) => [p.id, p.quantity] as const)),
  );
  const fetchedOnHand = new Map(
    order.items.map((it) => [it.id, sum(it.places.map((p) => p.quantity))]),
  );
  const onHand = new Map(fetchedOnHand);
  const indexed = order.lines.map((l, i) => ({ l, i }));
  indexed.sort(
    (a, b) => a.l.itemId.localeCompare(b.l.itemId) || (laterFirst ? b.i - a.i : a.i - b.i),
  );
  const byItem = new Map<string, Map<string, number>>();
  for (const { l } of indexed) {
    const item = order.items.find((it) => it.id === l.itemId)!;
    const owed = owedOf(l);
    let batch: number;
    if (allNull) {
      // 0497 re-reads on hand for each line; 0496 used the loop's first read.
      const seen = body === '0497' ? onHand : fetchedOnHand;
      const available = Math.max(0, q4(seen.get(item.id)! - (item.heldOthers ?? 0)));
      const local = sum(
        item.places.filter((p) => here(p) && live(p)).map((p) => remaining.get(p.id)!),
      );
      batch = Math.min(owed, available, local);
    } else {
      batch = Math.min(l.picked ?? 0, owed);
    }
    if (!(batch > 0)) continue;
    const places = item.places
      .filter((p) => drawable(p) && remaining.get(p.id)! > 0)
      .map((p) => ({ ...p, quantity: remaining.get(p.id)! }))
      .sort(drawOrder);
    if (batch > sum(places.map((p) => p.quantity)) || batch > onHand.get(item.id)!)
      return { refused: true };
    onHand.set(item.id, q4(onHand.get(item.id)! - batch));
    const takes = byItem.get(item.id) ?? new Map<string, number>();
    for (const d of walk(places, batch)) {
      if (!(d.take > 0)) continue;
      remaining.set(d.place.id, q4(remaining.get(d.place.id)! - d.take));
      takes.set(d.place.id, q4((takes.get(d.place.id) ?? 0) + d.take));
    }
    byItem.set(item.id, takes);
  }
  return { refused: false, byItem };
}

function confirmLists(order: Order): CompletionLineRacks[] {
  return completionRackTakes(projectionOf(order), pickRackOptions(order));
}

/** What a draw takes of each item, in total. */
function totals(draw: Drawn): Map<string, number> {
  return draw.refused
    ? new Map()
    : new Map([...draw.byItem].map(([id, takes]) => [id, sum([...takes.values()])]));
}

/**
 * Whatever the confirm states, the draw does, under 0496 and 0497 and in
 * either order of an item's lines: an item's quantity is its total, a split is
 * the places it is drawn from (listed by id, the rest as one number). A
 * refused pick lists nothing it would claim. And the projection's batches,
 * item by item, are what 0497 draws. Returns what the confirm said, for the
 * tallies.
 */
function agree(order: Order): 'refused' | 'split' | 'quantity' | 'nothing' {
  const listedNow = confirmLists(order);
  const draws = (['0496', '0497'] as const).flatMap((body) => [
    completePicking(order, false, body),
    completePicking(order, true, body),
  ]);
  const after = draws.slice(2);
  if (!after.some((d) => d.refused)) {
    // 0497: an item's total no longer depends on which of its lines goes
    // first, and it is the projection's.
    const projected = new Map<string, number>();
    for (const l of projectionOf(order)!.lines) {
      projected.set(l.itemId, q4((projected.get(l.itemId) ?? 0) + (l.batch ?? 0)));
    }
    const drawn = totals(after[0]!);
    expect(totals(after[1]!)).toEqual(drawn);
    for (const [itemId, total] of projected) expect(drawn.get(itemId) ?? 0).toBe(total);
  }
  if (draws.some((d) => d.refused)) {
    for (const entry of listedNow) expect(entry.quantity).toBeNull();
    return 'refused';
  }
  let said: 'split' | 'quantity' | 'nothing' = 'nothing';
  for (const draw of draws) {
    if (draw.refused) continue;
    const drawnItems = [...draw.byItem].filter(([, t]) => sum([...t.values()]) > 0);
    // Every item the pick takes from is listed, once, and nothing else.
    expect(
      listedNow.map((e) => order.lines.find((l) => l.lineId === e.lineIds[0])!.itemId).sort(),
    ).toEqual(drawnItems.map(([id]) => id).sort());
    for (const entry of listedNow) {
      const itemId = order.lines.find((l) => l.lineId === entry.lineIds[0])!.itemId;
      const item = order.items.find((it) => it.id === itemId)!;
      expect(entry.lineIds).toEqual(
        order.lines.filter((l) => l.itemId === itemId).map((l) => l.lineId),
      );
      const takes = draw.byItem.get(itemId)!;
      if (entry.quantity === null) continue;
      said = said === 'split' ? 'split' : 'quantity';
      expect(entry.quantity).toBe(sum([...takes.values()]));
      if (!entry.split) continue;
      said = 'split';
      const shown = new Set(item.places.filter(listed).map((p) => p.id));
      const drawnListed = item.places
        .filter(drawable)
        .sort(drawOrder)
        .filter((p) => shown.has(p.id) && (takes.get(p.id) ?? 0) > 0)
        .map((p) => [p.id, takes.get(p.id)!]);
      expect(entry.split.takes.map((t) => [t.locationId, t.quantity])).toEqual(drawnListed);
      expect(entry.split.unlisted).toBe(
        sum([...takes].filter(([id]) => !shown.has(id)).map(([, n]) => n)),
      );
    }
  }
  return said;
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

/** One line of Notebook, owing `owed`, over these places. */
function oneLine(owed: number, places: Place[], heldOthers = 0): Order {
  return {
    items: [{ id: 'item-1', name: 'Notebook', places, heldOthers }],
    lines: [{ lineId: 'line-1', itemId: 'item-1', requested: owed }],
  };
}

describe('the completion confirm lists what the pick then takes (0496)', () => {
  it('one rack enough: all of it from the first rack', () => {
    const o = oneLine(60, [rack('a', 'RC-A', 80, 1), rack('b', 'RC-B', 70, 2)]);
    agree(o);
    expect(confirmLists(o)).toEqual([
      {
        lineIds: ['line-1'],
        itemName: 'Notebook',
        quantity: 60,
        split: { takes: [{ locationId: 'a', place: 'RC-A', quantity: 60 }], unlisted: 0 },
        noneListed: false,
      },
    ]);
  });

  it('spill across two racks: the first emptied, the rest from the next', () => {
    const o = oneLine(60, [rack('b', 'RC-B', 70, 2), rack('a', 'RC-A', 40, 1)]);
    agree(o);
    expect(confirmLists(o)[0]!.split?.takes).toEqual([
      { locationId: 'a', place: 'RC-A', quantity: 40 },
      { locationId: 'b', place: 'RC-B', quantity: 20 },
    ]);
  });

  it('short locally (backorder): what the warehouse holds, place for place, the rest owed', () => {
    const o = oneLine(60, [
      rack('a', 'RC-A', 30, 1),
      rack('c', 'Blue 1', 15, 2, { kind: 'crate', parent: 'RC-B' }),
      rack('x', 'Far rack', 50, 0, { warehouse: 'other' }),
      rack('z', 'Old rack', 40, 0, { archived: true }),
    ]);
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({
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
    const o = oneLine(60, [
      rack('a', 'RC-A', 30, 1),
      rack('o', 'Overflow', 10, 0, { warehouse: null }),
    ]);
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({
      quantity: 40,
      split: { takes: [{ locationId: 'a', quantity: 30 }], unlisted: 10 },
    });
  });

  it('short because other orders hold stock: a smaller pick walks the racks', () => {
    const o = oneLine(60, [rack('a', 'RC-A', 50, 1), rack('b', 'RC-B', 50, 2)], 70);
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({
      quantity: 30,
      split: { takes: [{ locationId: 'a', quantity: 30 }], unlisted: 0 },
    });
  });

  it('Staging-only shortfall: the pick is refused and takes nothing, so nothing is listed', () => {
    const o = oneLine(60, [
      rack('a', 'RC-A', 40, 1),
      rack('s', 'Staging', 20, 0, { kind: 'staging' }),
    ]);
    expect(completePicking(o, false, '0497')).toEqual({ refused: true });
    expect(agree(o)).toBe('refused');
    expect(confirmLists(o)).toEqual([]);
    // The confirm says why instead, and still offers Change racks.
    expect(describeCompletionConfirm(projectionOf(o), false, pickRackOptions(o))).toMatchObject({
      paragraphs: ["Picking can't finish until 20 of Notebook in Staging are put away."],
      racks: { heading: null, lines: [], unavailable: null, changeLabel: 'Change racks' },
    });
  });

  it('a smaller pick while a hidden place comes first: no split claimed, the usual order', () => {
    const o = oneLine(
      60,
      [rack('h', 'Hidden', 50, 0, { visible: false }), rack('a', 'RC-A', 50, 1)],
      70,
    );
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({ quantity: 30, split: null });
  });

  it('only places the reader may not see: all of it from places not listed', () => {
    const o = oneLine(5, [rack('h', 'Hidden', 50, 0, { visible: false })]);
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({
      quantity: 5,
      split: { takes: [], unlisted: 5 },
      noneListed: true,
    });
  });

  it('saved quantities and a partly handed-over line: what was saved, up to what is still owed', () => {
    const o: Order = {
      items: [
        {
          id: 'item-1',
          name: 'Notebook',
          places: [rack('a', 'RC-A', 20, 1), rack('b', 'RC-B', 50, 2)],
        },
      ],
      lines: [{ lineId: 'line-1', itemId: 'item-1', requested: 60, fulfilled: 25, picked: 40 }],
    };
    agree(o);
    expect(confirmLists(o)[0]).toMatchObject({
      quantity: 35,
      split: {
        takes: [
          { locationId: 'a', quantity: 20 },
          { locationId: 'b', quantity: 15 },
        ],
        unlisted: 0,
      },
    });
  });

  describe('an item on two lines: listed once, combined (complete_picking reads them by line id)', () => {
    const twoLines = (
      heldOthers: number,
      picked: [number | null, number | null] = [null, null],
    ): Order => ({
      items: [
        {
          id: 'item-1',
          name: 'Pens',
          places: [rack('a', 'RC-A', 30, 1), rack('b', 'RC-B', 50, 2)],
          heldOthers,
        },
      ],
      lines: [
        { lineId: 'l1', itemId: 'item-1', requested: 20, picked: picked[0] },
        { lineId: 'l2', itemId: 'item-1', requested: 40, picked: picked[1] },
      ],
    });

    it("nothing short: one entry for both lines with their total; the usual order, since each line's rows were worked out for that line alone", () => {
      const o = twoLines(0);
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)).toEqual([
        { lineIds: ['l1', 'l2'], itemName: 'Pens', quantity: 60, split: null, noneListed: false },
      ]);
    });

    it('short while other orders hold stock: no quantity and no split (under 0496 a later line takes more than projected)', () => {
      const o = twoLines(50);
      // 80 on hand, 50 held for other orders: 30 free. 0496's later line
      // counted on hand from before the earlier line drew, so the two took
      // 50, in either order; 0497 takes the 30 the projection names.
      for (const laterFirst of [false, true]) {
        expect(totals(completePicking(o, laterFirst, '0496')).get('item-1')).toBe(50);
        expect(totals(completePicking(o, laterFirst, '0497')).get('item-1')).toBe(30);
      }
      expect(projectionOf(o)!.lines.map((l) => l.batch)).toEqual([20, 10]);
      agree(o);
      expect(confirmLists(o)).toEqual([
        { lineIds: ['l1', 'l2'], itemName: 'Pens', quantity: null, split: null, noneListed: false },
      ]);
    });

    it('the 0497 example: on hand 10, other orders hold 6, lines 3 and 3: the projection picks 3 and 1 and leaves 2 owed, as 0497 draws (0496 drew 6)', () => {
      const o: Order = {
        items: [
          {
            id: 'item-1',
            name: 'Pens',
            places: [rack('a', 'RC-A', 6, 1), rack('b', 'RC-B', 4, 2)],
            heldOthers: 6,
          },
        ],
        lines: [
          { lineId: 'l1', itemId: 'item-1', requested: 3 },
          { lineId: 'l2', itemId: 'item-1', requested: 3 },
        ],
      };
      const p = projectionOf(o)!;
      expect(p.lines.map((l) => l.batch)).toEqual([3, 1]);
      expect(p.shortLines.map((l) => l.lineId)).toEqual(['l2']);
      expect(p.willFail).toBe(false);
      for (const laterFirst of [false, true]) {
        expect(totals(completePicking(o, laterFirst, '0497'))).toEqual(new Map([['item-1', 4]]));
        expect(totals(completePicking(o, laterFirst, '0496'))).toEqual(new Map([['item-1', 6]]));
      }
      agree(o);
      expect(confirmLists(o)).toEqual([
        { lineIds: ['l1', 'l2'], itemName: 'Pens', quantity: null, split: null, noneListed: false },
      ]);
    });

    it('saved quantities: each line takes what was saved, so the total is known', () => {
      const o = twoLines(50, [10, 25]);
      // The total, but no rack: an item on two lines is taken in the usual order.
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)[0]).toMatchObject({
        lineIds: ['l1', 'l2'],
        quantity: 35,
        split: null,
      });
    });

    // Pens on two lines: what each line's rows suggest was worked out for that
    // line alone, and what the earlier line takes depends on what was entered
    // there. So no rack is named for an item on more than one line, whatever
    // the quantities: the usual order (sameItemLineIds, the pick screens' rule).
    const pens = (places: Place[], lines: Line[]): Order => ({
      items: [{ id: 'item-1', name: 'Pens', places }],
      lines,
    });
    const usual = (o: Order) =>
      describeCompletionConfirm(projectionOf(o), false, pickRackOptions(o))?.racks?.lines;

    it('lines owing 3 and 2, entered 1 and 2, RC-A holding 4 and RC-B 5: the total, taken in the usual order', () => {
      const o = pens(
        [rack('a', 'RC-A', 4, 1), rack('b', 'RC-B', 5, 2)],
        [
          { lineId: 'l1', itemId: 'item-1', requested: 3, picked: 1 },
          { lineId: 'l2', itemId: 'item-1', requested: 2, picked: 2 },
        ],
      );
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)).toEqual([
        { lineIds: ['l1', 'l2'], itemName: 'Pens', quantity: 3, split: null, noneListed: false },
      ]);
      expect(usual(o)).toEqual([
        'Pens: 3, taken in the usual order, which can include places not listed here.',
      ]);
    });

    it('lines owing 2 and 3, the first left at 0: the usual order', () => {
      const o = pens(
        [rack('a', 'RC-A', 2, 1), rack('b', 'RC-B', 10, 2)],
        [
          { lineId: 'l1', itemId: 'item-1', requested: 2, picked: 0 },
          { lineId: 'l2', itemId: 'item-1', requested: 3, picked: 3 },
        ],
      );
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)[0]).toMatchObject({ quantity: 3, split: null });
    });

    it('one-click with the other line handed over in full: still on two lines, so the usual order', () => {
      const o = pens(
        [rack('a', 'RC-A', 4, 1), rack('b', 'RC-B', 5, 2)],
        [
          { lineId: 'l1', itemId: 'item-1', requested: 2, fulfilled: 2 },
          { lineId: 'l2', itemId: 'item-1', requested: 3 },
        ],
      );
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)[0]).toMatchObject({ quantity: 3, split: null });
    });

    it('no listed place holds it: the usual order too, nothing said about places not listed', () => {
      const o = pens(
        [rack('h', 'Hidden', 9, 1, { visible: false })],
        [
          { lineId: 'l1', itemId: 'item-1', requested: 1 },
          { lineId: 'l2', itemId: 'item-1', requested: 2 },
        ],
      );
      expect(agree(o)).toBe('quantity');
      expect(confirmLists(o)).toEqual([
        { lineIds: ['l1', 'l2'], itemName: 'Pens', quantity: 3, split: null, noneListed: true },
      ]);
    });

    it('an item on one line beside it keeps its racks', () => {
      const o: Order = {
        items: [
          { id: 'item-1', name: 'Pens', places: [rack('a', 'RC-A', 4, 1)] },
          { id: 'item-2', name: 'Notebook', places: [rack('n', 'RC-N', 9, 1)] },
        ],
        lines: [
          { lineId: 'l1', itemId: 'item-1', requested: 1 },
          { lineId: 'l2', itemId: 'item-2', requested: 5 },
          { lineId: 'l3', itemId: 'item-1', requested: 2 },
        ],
      };
      expect(agree(o)).toBe('split');
      expect(usual(o)).toEqual([
        'Pens: 3, taken in the usual order, which can include places not listed here.',
        'Notebook: 5 from RC-N',
      ]);
    });
  });

  it('agrees with the draw over many made-up orders, and never claims what it cannot know', () => {
    // A small seeded generator: the same orders every run.
    let seed = 0x5eed;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
    const tally = { refused: 0, split: 0, quantity: 0, nothing: 0 };
    let twoLineItems = 0;
    let savedOrders = 0;
    let movedBy0497 = 0;
    for (let n = 0; n < 1500; n += 1) {
      const items: Item[] = [];
      const lines: Line[] = [];
      const saved = next() < 0.3;
      if (saved) savedOrders += 1;
      for (let k = 0; k < 1 + Math.floor(next() * 2); k += 1) {
        const id = `item-${k}`;
        const places: Place[] = [];
        for (let i = 0; i < 1 + Math.floor(next() * 5); i += 1) {
          const kind = pick<Kind>(['rack', 'rack', 'crate', 'unplaced', 'site', 'staging']);
          places.push({
            id: `${id}-p${i}`,
            name: `Place ${k}.${i}`,
            kind,
            parent: kind === 'crate' ? 'RC-Z' : undefined,
            warehouse: pick<Place['warehouse']>(['wh', 'wh', 'wh', 'other', null]),
            archived: next() < 0.15,
            visible: next() > 0.2,
            quantity: pick([1, 5, 10, 20, 0.5, 2.25]),
            created: Math.floor(next() * 4),
          });
        }
        items.push({ id, name: `Item ${k}`, places, heldOthers: pick([0, 0, 0, 5, 20]) });
        const count = next() < 0.35 ? 2 : 1;
        if (count === 2) twoLineItems += 1;
        for (let j = 0; j < count; j += 1) {
          const requested = pick([1, 5, 10, 25, 40, 2.75]);
          lines.push({
            lineId: `${id}-l${j}`,
            itemId: id,
            requested,
            fulfilled: next() < 0.25 ? pick([0.5, 1, 5, 10]) : 0,
            picked: saved && next() < 0.8 ? pick([0, 1, 3, 10, 25, 0.25]) : null,
          });
        }
      }
      tally[agree({ items, lines })] += 1;
      const before = completePicking({ items, lines }, false, '0496');
      const after = completePicking({ items, lines }, false, '0497');
      if (!before.refused && !after.refused && !isDeepStrictEqual(totals(before), totals(after))) {
        movedBy0497 += 1;
      }
    }
    // Not vacuous: most orders are listed exactly, and each path is taken.
    expect(tally.split).toBeGreaterThan(500);
    expect(tally.refused).toBeGreaterThan(50);
    expect(tally.quantity).toBeGreaterThan(20);
    expect(twoLineItems).toBeGreaterThan(300);
    expect(savedOrders).toBeGreaterThan(300);
    // Orders where 0497 takes less than 0496 did: the projection is checked
    // against those draws too.
    expect(movedBy0497).toBeGreaterThan(15);
  });
});
