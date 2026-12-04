import { describe, expect, it } from 'vitest';

import {
  parsePickRackRefusalDetail,
  parsePickShortInWarehouseDetail,
  PICK_RACK_REFUSAL_CODES,
  PICK_SHORT_IN_WAREHOUSE,
  pickShortInWarehouseSentence,
  PICK_RACK_REFUSAL_COPY,
  pickRackHoldingsByItem,
  pickRackPlaceLabel,
  pickRackRefusalCode,
  pickRackRefusalSentence,
  pickRacksChoiceSchema,
  pickRacksSchemaRefusal,
  pickRacksTotal,
  roundPickQuantity,
  sameItemLineIds,
  suggestedPickRacks,
  type PickRackOption,
} from './pick-racks';

const LINE = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const A = '33333333-3333-4333-8333-333333333331';
const B = '33333333-3333-4333-8333-333333333332';
const C = '33333333-3333-4333-8333-333333333333';

function opt(
  locationId: string,
  name: string,
  quantity: number,
  listOrder: number,
  suggestedTake: number,
  line: { suggestedFor: number; unlistedTake: number },
): PickRackOption {
  return {
    lineId: LINE,
    itemId: ITEM,
    locationId,
    locationName: name,
    locationKind: 'rack',
    parentName: null,
    quantity,
    listOrder,
    suggestedFor: line.suggestedFor,
    suggestedTake,
    unlistedTake: line.unlistedTake,
  };
}

// The 0495 pgTAP H shape: owed 6; 3 sit in another warehouse ahead of RC-A.
const H = { suggestedFor: 6, unlistedTake: 3 };
const hidden = [opt(B, 'RC-B', 4, 2, 1, H), opt(A, 'RC-A', 2, 1, 2, H), opt(C, 'Unplaced', 5, 3, 0, H)];
// Every place the full pick reaches is listed.
const L = { suggestedFor: 6, unlistedTake: 0 };
const listed = [opt(B, 'RC-B', 4, 2, 2, L), opt(A, 'RC-A', 4, 1, 4, L), opt(C, 'Unplaced', 5, 3, 0, L)];

describe('suggestedPickRacks', () => {
  it('is the database\'s split for the quantity it was worked out for (the full pick)', () => {
    expect(suggestedPickRacks(hidden, 6)).toEqual({
      takes: [
        { locationId: A, quantity: 2 },
        { locationId: B, quantity: 1 },
      ],
      unlisted: 3,
    });
  });

  it('walks the listed places for a smaller pick when the full pick takes nothing unlisted', () => {
    expect(suggestedPickRacks(listed, 5)).toEqual({
      takes: [
        { locationId: A, quantity: 4 },
        { locationId: B, quantity: 1 },
      ],
      unlisted: 0,
    });
    expect(suggestedPickRacks(listed, 3)).toEqual({ takes: [{ locationId: A, quantity: 3 }], unlisted: 0 });
  });

  it('cannot know a smaller pick when unlisted places are involved, nor a quantity above the full one', () => {
    expect(suggestedPickRacks(hidden, 4)).toBeNull();
    expect(suggestedPickRacks(listed, 7)).toBeNull();
    expect(suggestedPickRacks([], 2)).toBeNull();
  });

  it('is empty for nothing picked', () => {
    expect(suggestedPickRacks(hidden, 0)).toEqual({ takes: [], unlisted: 0 });
  });

  it('works at four decimal places', () => {
    const F = { suggestedFor: 1, unlistedTake: 0 };
    const frac = [opt(A, 'RC-A', 0.7, 1, 0.7, F), opt(B, 'RC-B', 2, 2, 0.3, F)];
    // 1 - 0.7 is 0.30000000000000004 in floating point.
    expect(suggestedPickRacks(frac, 1)).toEqual({
      takes: [
        { locationId: A, quantity: 0.7 },
        { locationId: B, quantity: 0.3 },
      ],
      unlisted: 0,
    });
    expect(suggestedPickRacks(frac, 0.9)!.takes).toEqual([
      { locationId: A, quantity: 0.7 },
      { locationId: B, quantity: 0.2 },
    ]);
    expect(suggestedPickRacks(frac, 1.00000000001)!.takes[1]).toEqual({ locationId: B, quantity: 0.3 });
    expect(pickRacksTotal([{ locationId: A, quantity: 0.1 }, { locationId: B, quantity: 0.2 }])).toBe(0.3);
  });
});

describe('roundPickQuantity', () => {
  it('rounds to four decimal places and never gives -0', () => {
    expect(roundPickQuantity(1 - 0.7)).toBe(0.3);
    expect(roundPickQuantity(0.12345)).toBe(0.1235);
    expect(Object.is(roundPickQuantity(-0.00001), 0)).toBe(true);
  });
});

describe('pickRackPlaceLabel', () => {
  it('names the rack a crate sits on', () => {
    expect(pickRackPlaceLabel({ locationName: 'Blue 1', locationKind: 'crate', parentName: 'Rack 2-C' })).toBe(
      'Blue 1 (on Rack 2-C)',
    );
    expect(pickRackPlaceLabel({ locationName: 'Rack 2-C', locationKind: 'rack', parentName: null })).toBe('Rack 2-C');
    expect(pickRackPlaceLabel({ locationName: 'Gym', locationKind: null, parentName: null })).toBe('Gym');
  });
});

describe('pickRacksChoiceSchema', () => {
  it('accepts a split', () => {
    const r = pickRacksChoiceSchema.safeParse([
      { lineId: LINE, racks: [{ locationId: A, quantity: 2 }, { locationId: B, quantity: 1.25 }] },
    ]);
    expect(r.success).toBe(true);
  });

  it('accepts four decimal places exactly', () => {
    for (const q of [0.3, 0.7, 1.2345, 0.0001]) {
      expect(pickRacksChoiceSchema.safeParse([{ lineId: LINE, racks: [{ locationId: A, quantity: q }] }]).success).toBe(true);
    }
  });

  it('refuses a zero, a fifth decimal, floating-point noise, an empty rack list and a bad id', () => {
    for (const bad of [
      [{ lineId: LINE, racks: [{ locationId: A, quantity: 0 }] }],
      [{ lineId: LINE, racks: [{ locationId: A, quantity: 1.00001 }] }],
      // 1 - 0.7: the database refuses it (more than four decimals), so the schema does too.
      [{ lineId: LINE, racks: [{ locationId: A, quantity: 1 - 0.7 }] }],
      [{ lineId: LINE, racks: [] }],
      [{ lineId: 'line-1', racks: [{ locationId: A, quantity: 1 }] }],
    ]) {
      expect(pickRacksChoiceSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('bounds its lists', () => {
    const racks = Array.from({ length: 51 }, () => ({ locationId: A, quantity: 1 }));
    expect(pickRacksChoiceSchema.safeParse([{ lineId: LINE, racks }]).success).toBe(false);
  });
});

describe('refusals', () => {
  it('has one sentence per database code', () => {
    for (const code of PICK_RACK_REFUSAL_CODES) {
      expect(PICK_RACK_REFUSAL_COPY[code]).toMatch(/\.$/);
      expect(pickRackRefusalCode(code)).toBe(code);
    }
    expect(pickRackRefusalCode('forbidden')).toBeNull();
    expect(pickRackRefusalCode('pick_rack_short_extra')).toBeNull();
    expect(pickRackRefusalCode(null)).toBeNull();
  });

  it('reads the JSON detail and fills its numbers in', () => {
    const d = parsePickRackRefusalDetail(
      JSON.stringify({ holds: 2, chosen: 3, line_id: LINE, location_id: A }),
    );
    expect(d).toEqual({ lineId: LINE, locationId: A, holds: 2, chosen: 3, picking: null });
    expect(pickRackRefusalSentence('pick_rack_short', d, 'Pen, black')).toBe(
      'Pen, black: A rack you chose holds 2, less than the 3 you chose from it. Reload the page to see what it holds now.',
    );
    expect(pickRackRefusalSentence('pick_racks_sum_mismatch', { chosen: 3, picking: 4 })).toBe(
      'The racks chosen add up to 3, but the line is picking 4. Make them match, or choose Use suggested.',
    );
    expect(parsePickRackRefusalDetail('approved')).toEqual({
      lineId: null,
      locationId: null,
      holds: null,
      chosen: null,
      picking: null,
    });
  });

  it('a choice the schema refuses answers like the database: the code, its sentence, and the line and rack', () => {
    const refusal = (input: unknown) => {
      const r = pickRacksChoiceSchema.safeParse(input);
      if (r.success) throw new Error('expected a refusal');
      // The way the web action and /api/v1 see it: under the body's `racks`.
      const issues = r.error.issues.map((i) => ({ ...i, path: ['racks', ...i.path] }));
      return pickRacksSchemaRefusal(issues, { racks: input });
    };
    // A zero on the second rack of the second line: that line and rack.
    expect(
      refusal([
        { lineId: B, racks: [{ locationId: A, quantity: 1 }] },
        { lineId: LINE, racks: [{ locationId: A, quantity: 1 }, { locationId: B, quantity: 0 }] },
      ]),
    ).toEqual({
      code: 'pick_rack_quantity_invalid',
      message: PICK_RACK_REFUSAL_COPY.pick_rack_quantity_invalid,
      lineId: LINE,
      locationId: B,
    });
    // A fifth decimal: the same.
    expect(refusal([{ lineId: LINE, racks: [{ locationId: A, quantity: 1.00001 }] }])).toMatchObject({
      code: 'pick_rack_quantity_invalid',
      lineId: LINE,
      locationId: A,
    });
    // A line id that is not one: no line to name.
    expect(refusal([{ lineId: 'line-1', racks: [{ locationId: A, quantity: 1 }] }])).toEqual({
      code: 'pick_racks_invalid',
      message: PICK_RACK_REFUSAL_COPY.pick_racks_invalid,
      lineId: null,
      locationId: null,
    });
    expect(refusal('RC-A')).toMatchObject({ code: 'pick_racks_invalid', lineId: null, locationId: null });
    // Nothing about racks: not this helper's to answer.
    expect(pickRacksSchemaRefusal([{ path: ['id'] }], {})).toBeNull();
  });

  it('never says "book" for a recorded quantity', () => {
    for (const s of Object.values(PICK_RACK_REFUSAL_COPY)) expect(s.toLowerCase()).not.toContain('book');
  });
});

describe('pickRackHoldingsByItem', () => {
  it('keeps racks and crates in the draw order for the pick slip', () => {
    const crate: PickRackOption = { ...opt(C, 'Blue 1', 6, 3, 0, H), locationKind: 'crate', parentName: 'RC-B' };
    const site: PickRackOption = { ...opt('33333333-3333-4333-8333-333333333334', 'Gym', 7, 4, 0, H), locationKind: null };
    const m = pickRackHoldingsByItem([crate, opt(B, 'RC-B', 5, 2, 1, H), site, opt(A, 'RC-A', 4, 1, 2, H)]);
    expect(m.get(ITEM)).toEqual([
      { name: 'RC-A', quantity: 4, kind: 'rack', drawOrder: 1 },
      { name: 'RC-B', quantity: 5, kind: 'rack', drawOrder: 2 },
      { name: 'Blue 1', quantity: 6, kind: 'crate', drawOrder: 3 },
    ]);
  });

  it('lists an item once when two lines carry it', () => {
    const other = { ...opt(A, 'RC-A', 4, 1, 0, L), lineId: '11111111-1111-4111-8111-111111111112' };
    const m = pickRackHoldingsByItem([opt(A, 'RC-A', 4, 1, 0, L), other]);
    expect(m.get(ITEM)).toHaveLength(1);
  });
});

describe('sameItemLineIds', () => {
  const ln = (lineId: string, itemId: string | null | undefined) => ({ lineId, itemId });

  it('names every line of an item that is on more than one line, and no other', () => {
    expect(
      sameItemLineIds([
        ln('line-1', 'item-pens'),
        ln('line-2', 'item-paper'),
        ln('line-3', 'item-pens'),
        ln('line-4', 'item-ink'),
        ln('line-5', 'item-pens'),
      ]),
    ).toEqual(new Set(['line-1', 'line-3', 'line-5']));
  });

  it('is empty when each item is on one line', () => {
    expect(sameItemLineIds([ln('line-1', 'item-pens'), ln('line-2', 'item-paper')]).size).toBe(0);
    expect(sameItemLineIds([]).size).toBe(0);
  });

  it('compares item ids without regard to case, and keeps the line ids as given', () => {
    expect(sameItemLineIds([ln('Line-A', ITEM), ln('line-b', ITEM.toUpperCase())])).toEqual(
      new Set(['Line-A', 'line-b']),
    );
  });

  it('never counts a line whose item is not known', () => {
    expect(sameItemLineIds([ln('line-1', null), ln('line-2', null), ln('line-3', undefined)]).size).toBe(0);
    expect(sameItemLineIds([ln('line-1', null), ln('line-2', 'item-pens')]).size).toBe(0);
  });
});

describe('pick_short_in_warehouse (0496)', () => {
  it('is its own code, never one of the rack refusals', () => {
    expect(PICK_SHORT_IN_WAREHOUSE).toBe('pick_short_in_warehouse');
    expect(pickRackRefusalCode(PICK_SHORT_IN_WAREHOUSE)).toBeNull();
  });

  it('reads the JSON detail leniently', () => {
    expect(parsePickShortInWarehouseDetail(JSON.stringify({ item_id: ITEM, available: 2, picking: 5, staging: 1.5 }))).toEqual({
      itemId: ITEM,
      available: 2,
      picking: 5,
      staging: 1.5,
    });
    for (const bad of [null, undefined, '', 'not json', '[1]', '"x"', JSON.stringify({ available: '2', picking: -1 })]) {
      expect(parsePickShortInWarehouseDetail(bad)).toEqual({ itemId: null, available: null, picking: null, staging: null });
    }
  });

  it('says what this warehouse has, what the pick needs, and what to do', () => {
    expect(pickShortInWarehouseSentence({ available: 2, picking: 5, staging: 0 }, 'Pen, black')).toBe(
      'Pen, black: This warehouse has only 2 to pick, and this pick needs 5. Transfer stock in from another warehouse, or pick fewer.',
    );
    expect(pickShortInWarehouseSentence({ available: 0, picking: 1, staging: 3 })).toBe(
      'This warehouse has none to pick, and this pick needs 1. Transfer stock in from another warehouse, or pick fewer. 3 more are in Staging here; put them away first.',
    );
    expect(pickShortInWarehouseSentence({ available: 0.7, picking: 1 - 0.7 + 0.7, staging: 1 })).toBe(
      'This warehouse has only 0.7 to pick, and this pick needs 1. Transfer stock in from another warehouse, or pick fewer. 1 more is in Staging here; put it away first.',
    );
    expect(pickShortInWarehouseSentence(null, 'Pen, black')).toBe(
      "Pen, black: This warehouse doesn't hold enough of this item for the pick. Transfer stock in from another warehouse, or pick fewer.",
    );
  });
});
