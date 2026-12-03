import { describe, expect, it } from 'vitest';

import {
  parsePickRackRefusalDetail,
  PICK_RACK_REFUSAL_CODES,
  PICK_RACK_REFUSAL_COPY,
  pickRackHoldingsByItem,
  pickRackPlaceLabel,
  pickRackRefusalCode,
  pickRackRefusalSentence,
  pickRacksChoiceSchema,
  pickRacksTotal,
  pickRacksUnlisted,
  suggestedPickRacks,
  type PickRackOption,
} from './pick-racks';

const LINE = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const A = '33333333-3333-4333-8333-333333333331';
const B = '33333333-3333-4333-8333-333333333332';
const C = '33333333-3333-4333-8333-333333333333';

function opt(locationId: string, name: string, quantity: number, drawRank: number, aheadQuantity: number): PickRackOption {
  return {
    lineId: LINE,
    itemId: ITEM,
    locationId,
    locationName: name,
    locationKind: 'rack',
    parentName: null,
    quantity,
    drawRank,
    aheadQuantity,
  };
}

// The 0495 pgTAP G1 shape: 6 units sit ahead in places the screen does not list.
const options = [opt(B, 'RC-B', 5, 5, 10), opt(A, 'RC-A', 4, 4, 6), opt(C, 'Unplaced', 8, 8, 28)];

describe('suggestedPickRacks', () => {
  it('takes in the draw order, each place up to what it holds, from what is ahead of it', () => {
    expect(suggestedPickRacks(options, 12)).toEqual([
      { locationId: A, quantity: 4 },
      { locationId: B, quantity: 2 },
    ]);
  });

  it('gives nothing from the list when the places ahead of it cover the pick (the 0495 G6 case)', () => {
    expect(suggestedPickRacks(options, 5)).toEqual([]);
    expect(pickRacksUnlisted(options, 5)).toBe(5);
  });

  it('counts what places not listed give', () => {
    expect(pickRacksUnlisted(options, 12)).toBe(6);
    expect(pickRacksUnlisted([opt(A, 'RC-A', 4, 1, 0)], 3)).toBe(0);
  });

  it('is empty for nothing picked', () => {
    expect(suggestedPickRacks(options, 0)).toEqual([]);
  });

  it('keeps four decimals', () => {
    expect(suggestedPickRacks([opt(A, 'RC-A', 1.5, 1, 0)], 0.12345)).toEqual([{ locationId: A, quantity: 0.1235 }]);
    expect(pickRacksTotal([{ locationId: A, quantity: 0.1 }, { locationId: B, quantity: 0.2 }])).toBe(0.3);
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

  it('refuses a zero, a fifth decimal, an empty rack list and a bad id', () => {
    for (const bad of [
      [{ lineId: LINE, racks: [{ locationId: A, quantity: 0 }] }],
      [{ lineId: LINE, racks: [{ locationId: A, quantity: 1.00001 }] }],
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

  it('never says "book" for a recorded quantity', () => {
    for (const s of Object.values(PICK_RACK_REFUSAL_COPY)) expect(s.toLowerCase()).not.toContain('book');
  });
});

describe('pickRackHoldingsByItem', () => {
  it('keeps racks and crates in the draw order for the pick slip', () => {
    const crate: PickRackOption = { ...opt(C, 'Blue 1', 6, 6, 15), locationKind: 'crate', parentName: 'RC-B' };
    const site: PickRackOption = { ...opt('33333333-3333-4333-8333-333333333334', 'Gym', 7, 7, 21), locationKind: null };
    const m = pickRackHoldingsByItem([crate, opt(B, 'RC-B', 5, 5, 10), site, opt(A, 'RC-A', 4, 4, 6)]);
    expect(m.get(ITEM)).toEqual([
      { name: 'RC-A', quantity: 4, kind: 'rack', drawOrder: 4 },
      { name: 'RC-B', quantity: 5, kind: 'rack', drawOrder: 5 },
      { name: 'Blue 1', quantity: 6, kind: 'crate', drawOrder: 6 },
    ]);
  });

  it('lists an item once when two lines carry it', () => {
    const other = { ...opt(A, 'RC-A', 4, 1, 0), lineId: '11111111-1111-4111-8111-111111111112' };
    const m = pickRackHoldingsByItem([opt(A, 'RC-A', 4, 1, 0), other]);
    expect(m.get(ITEM)).toHaveLength(1);
  });
});
