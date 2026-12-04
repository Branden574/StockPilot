/**
 * The phone's half of "the picker chooses the rack" (0495/0496): the line
 * arithmetic (whole units), the request body, the check before sending, the
 * confirm's "Where the stock will come from:" list, a refused completion in
 * plain words, the racks read, and the fallback when the racks cannot be read
 * (offline, refused, a fault): no rack choice, the server's rule.
 *
 * Made-up data only (the repository is public).
 */
import {
  COMPLETION_CHANGE_RACKS_LABEL,
  COMPLETION_CONFIRM_LABEL,
  COMPLETION_CONFIRM_TITLE,
  COMPLETION_RACKS_HEADING,
  COMPLETION_REVIEW_LABEL,
  PICK_RACK_REFUSAL_COPY,
  PICK_RACKS_UNAVAILABLE_COPY,
  pickRacksChoiceSchema,
  pickRacksUnlistedSentence,
  pickShortInWarehouseSentence,
  type PickRackOption,
} from '@stockpilot/core';
import { describe, expect, it } from 'vitest';

import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';
import {
  chooserView,
  chosenPickRacks,
  hasRackChoice,
  parsePickRackOptions,
  parseRackQuantity,
  pickCompleteBody,
  pickCompleteRefusal,
  pickCompletionRacks,
  pickingFor,
  pickLineSaveSentence,
  pickLinesLoadSentence,
  pickRackQty,
  pickRackTakes,
  PickRacksShapeError,
  racksByLine,
  restingRacks,
  setSplitQuantity,
  splitFrom,
  toggleSplitRack,
  withPickRacks,
  type PickRackChoices,
  type PickRackLine,
} from './pick-racks';

const LINE_A = '0b000000-0000-0000-0000-0000000000a1';
const LINE_B = '0b000000-0000-0000-0000-0000000000b1';
const LINE_C = '0b000000-0000-0000-0000-0000000000c1';
const ITEM_NOTEBOOK = '0b000000-0000-0000-0000-00000000aa01';
const ITEM_STAPLER = '0b000000-0000-0000-0000-00000000aa02';
const RC_A = '0b000000-0000-0000-0000-00000000d0a1';
const RC_B = '0b000000-0000-0000-0000-00000000d0b1';
const RC_C = '0b000000-0000-0000-0000-00000000d0c1';
const BLUE_1 = '0b000000-0000-0000-0000-00000000c0b1';

function opt(over: Partial<PickRackOption>): PickRackOption {
  return {
    lineId: LINE_A,
    itemId: ITEM_NOTEBOOK,
    locationId: RC_A,
    locationName: 'RC-A',
    locationKind: 'rack',
    parentName: null,
    quantity: 10,
    listOrder: 1,
    suggestedFor: 5,
    suggestedTake: 5,
    unlistedTake: 0,
    ...over,
  };
}

/** Notebook, owed 5: RC-A holds 3 and RC-B 4; the automatic draw takes 3 then 2. */
const NOTEBOOK_RACKS: PickRackOption[] = [
  opt({ locationId: RC_B, locationName: 'RC-B', quantity: 4, listOrder: 2, suggestedTake: 2 }),
  opt({ locationId: RC_A, locationName: 'RC-A', quantity: 3, listOrder: 1, suggestedTake: 3 }),
];

const line = (over: Partial<PickRackLine> = {}): PickRackLine => ({
  id: LINE_A,
  itemId: ITEM_NOTEBOOK,
  itemName: 'Notebook',
  picking: 5,
  ...over,
});

function apiError(message: string, status: number, code: string, details?: unknown): Error {
  return Object.assign(new Error(message), { status, code, details });
}

describe('the line arithmetic (whole units)', () => {
  it('a line takes min(entered, owed), never below zero', () => {
    expect(pickingFor(7, 5)).toBe(5);
    expect(pickingFor(3, 5)).toBe(3);
    expect(pickingFor(-2, 5)).toBe(0);
    expect(pickingFor(4, 0)).toBe(0);
  });

  it('a rack quantity is whole units: digits only, a decimal part dropped, empty is 0', () => {
    expect(parseRackQuantity('12')).toBe(12);
    expect(parseRackQuantity(' 7 ')).toBe(7);
    expect(parseRackQuantity('2.5')).toBe(2);
    expect(parseRackQuantity('3,9')).toBe(3);
    expect(parseRackQuantity('')).toBe(0);
    expect(parseRackQuantity('-4')).toBe(4);
    expect(parseRackQuantity('abc')).toBe(0);
  });

  it('quantities are written as the web chooser writes them', () => {
    expect(pickRackQty(30)).toBe('30');
    expect(pickRackQty(0.30000000000000004)).toBe('0.3');
  });

  it('rows are grouped by line, in the order the pick takes them', () => {
    const by = racksByLine([
      ...NOTEBOOK_RACKS,
      opt({ lineId: LINE_B, itemId: ITEM_STAPLER, locationId: RC_C, locationName: 'RC-C' }),
    ]);
    expect(by.get(LINE_A)!.map((o) => o.locationName)).toEqual(['RC-A', 'RC-B']);
    expect(by.get(LINE_B)!.map((o) => o.locationName)).toEqual(['RC-C']);
  });

  it('one rack takes the whole line; a split takes what each rack was given, a rack at 0 not sent', () => {
    expect(pickRackTakes({ mode: 'single', locationId: RC_B }, 5)).toEqual([
      { locationId: RC_B, quantity: 5 },
    ]);
    expect(pickRackTakes({ mode: 'single', locationId: RC_B }, 0)).toEqual([]);
    expect(pickRackTakes({ mode: 'split', takes: { [RC_A]: 3, [RC_B]: 0, [RC_C]: 2 } }, 5)).toEqual([
      { locationId: RC_A, quantity: 3 },
      { locationId: RC_C, quantity: 2 },
    ]);
  });

  it('at rest: the first four racks, "and N more", the first Suggested when the draw takes from it', () => {
    const six = ['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) =>
      opt({ locationId: `0b000000-0000-0000-0000-0000000000${i}${i}`, locationName: n, listOrder: i + 1, suggestedTake: i === 0 ? 5 : 0 }),
    );
    const r = restingRacks(six);
    expect(r.shown.map((o) => o.locationName)).toEqual(['A', 'B', 'C', 'D']);
    expect(r.more).toBe(2);
    expect(r.firstSuggested).toBe(true);
    // Places not listed cover it all first: nothing listed is Suggested.
    expect(restingRacks([opt({ suggestedTake: 0, unlistedTake: 5 })]).firstSuggested).toBe(false);
  });

  it('a full pick preselects the database split: two racks as a split, marked Suggested', () => {
    const v = chooserView(NOTEBOOK_RACKS, 5, undefined);
    expect(v.effective).toEqual({ mode: 'split', takes: { [RC_A]: 3, [RC_B]: 2 } });
    expect([...v.suggestedIds].sort()).toEqual([RC_A, RC_B].sort());
    expect(v.total).toBe(5);
  });

  it('a smaller pick with nothing from unlisted places is the same walk stopped sooner: one rack', () => {
    const v = chooserView(NOTEBOOK_RACKS, 2, undefined);
    expect(v.effective).toEqual({ mode: 'single', locationId: RC_A });
    expect(v.takes).toEqual([{ locationId: RC_A, quantity: 2 }]);
  });

  it('a smaller pick while unlisted places are involved cannot be known here: nothing preselected', () => {
    const rows = [opt({ quantity: 3, suggestedTake: 3, unlistedTake: 2 })];
    const v = chooserView(rows, 4, undefined);
    expect(v.suggestion).toBeNull();
    expect(v.effective).toBeUndefined();
    expect(v.takes).toEqual([]);
  });

  it("the picker's choice wins over the suggestion", () => {
    const v = chooserView(NOTEBOOK_RACKS, 2, { mode: 'single', locationId: RC_B });
    expect(v.takes).toEqual([{ locationId: RC_B, quantity: 2 }]);
  });

  it('"Split across racks" starts from what is shown now', () => {
    expect(splitFrom([{ locationId: RC_A, quantity: 2 }])).toEqual({ mode: 'split', takes: { [RC_A]: 2 } });
  });

  it('ticking a rack gives it what is still to choose, at most what it holds, in whole units', () => {
    const rcB = NOTEBOOK_RACKS[0]!;
    expect(toggleSplitRack({ [RC_A]: 3 }, rcB, true, 5)).toEqual({
      mode: 'split',
      takes: { [RC_A]: 3, [RC_B]: 2 },
    });
    // RC-B holds 4: at most 4 even when 5 is still to choose.
    expect(toggleSplitRack({}, rcB, true, 5)).toEqual({ mode: 'split', takes: { [RC_B]: 4 } });
    // Nothing left to choose: ticked at 0.
    expect(toggleSplitRack({ [RC_A]: 5 }, rcB, true, 5)).toEqual({
      mode: 'split',
      takes: { [RC_A]: 5, [RC_B]: 0 },
    });
    // A rack holding a part of a unit gives whole units only.
    expect(toggleSplitRack({}, { locationId: RC_C, quantity: 2.5 }, true, 5)).toEqual({
      mode: 'split',
      takes: { [RC_C]: 2 },
    });
  });

  it('clearing a rack drops it; typing sets it in whole units', () => {
    expect(toggleSplitRack({ [RC_A]: 3, [RC_B]: 2 }, NOTEBOOK_RACKS[0]!, false, 5)).toEqual({
      mode: 'split',
      takes: { [RC_A]: 3 },
    });
    expect(setSplitQuantity({ [RC_A]: 3 }, RC_B, '2')).toEqual({
      mode: 'split',
      takes: { [RC_A]: 3, [RC_B]: 2 },
    });
    expect(setSplitQuantity({ [RC_A]: 3 }, RC_A, '')).toEqual({ mode: 'split', takes: { [RC_A]: 0 } });
  });
});

describe('the check before sending (the server rules, in its sentences)', () => {
  const byLine = racksByLine(NOTEBOOK_RACKS);

  it('splits that do not add up to the line are refused with the item named, landing on the line', () => {
    const r = chosenPickRacks([line()], { [LINE_A]: { mode: 'split', takes: { [RC_A]: 3, [RC_B]: 1 } } }, byLine);
    expect(r).toEqual({
      ok: false,
      lineId: LINE_A,
      // No one rack to blame: the screen lands on the first ticked rack.
      locationId: null,
      message:
        'Notebook: The racks chosen add up to 4, but the line is picking 5. Make them match, or choose Use suggested.',
    });
  });

  // No read of the racks happens in this check, so its refusal is the first
  // sentence alone: never "The racks shown are up to date; choose again.".
  it("a rack given more than it holds is refused in the phone's words, naming that rack, in its first sentence alone", () => {
    const r = chosenPickRacks([line()], { [LINE_A]: { mode: 'split', takes: { [RC_A]: 5 } } }, byLine);
    expect(r).toEqual({
      ok: false,
      lineId: LINE_A,
      locationId: RC_A,
      message: 'Notebook: A rack you chose holds 3, less than the 5 you chose from it.',
    });
    if (r.ok) throw new Error('expected a refusal');
    expect(r.message).not.toMatch(/up to date/);
  });

  it('a valid choice is sent per changed line; lines left alone, or picking nothing, send nothing', () => {
    const lines = [
      line(),
      line({ id: LINE_B, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 2 }),
      line({ id: LINE_C, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 0 }),
    ];
    const choices: PickRackChoices = {
      [LINE_A]: { mode: 'split', takes: { [RC_A]: 3, [RC_B]: 2 } },
      [LINE_C]: { mode: 'single', locationId: RC_C },
    };
    expect(chosenPickRacks(lines, choices, byLine)).toEqual({
      ok: true,
      racks: [
        {
          lineId: LINE_A,
          racks: [
            { locationId: RC_A, quantity: 3 },
            { locationId: RC_B, quantity: 2 },
          ],
        },
      ],
    });
  });
});

describe('the request body', () => {
  it('no racks chosen: complete_picking exactly as before 0495 (no racks key)', () => {
    expect(pickCompleteBody([])).toEqual({ action: 'complete_picking' });
    expect('racks' in pickCompleteBody([])).toBe(false);
  });

  it("racks chosen: each changed line with its racks, in the route's shape", () => {
    const body = pickCompleteBody([{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 5 }] }]);
    expect(body).toEqual({
      action: 'complete_picking',
      racks: [{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 5 }] }],
    });
    expect(JSON.parse(JSON.stringify(body))).toEqual(body);
  });

  it("what the phone sends passes the route's own schema (core pickRacksChoiceSchema)", () => {
    const sent = chosenPickRacks(
      [line(), line({ id: LINE_B, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 2 })],
      {
        [LINE_A]: { mode: 'split', takes: { [RC_A]: 3, [RC_B]: 2, [RC_C]: 0 } },
        [LINE_B]: { mode: 'single', locationId: RC_C },
      },
      racksByLine([
        ...NOTEBOOK_RACKS,
        opt({ lineId: LINE_B, itemId: ITEM_STAPLER, locationId: RC_C, locationName: 'RC-C' }),
      ]),
    );
    expect(sent.ok).toBe(true);
    const body = pickCompleteBody(sent.ok ? sent.racks : []);
    expect(body.racks).toHaveLength(2);
    // A rack left at 0 is not sent (the schema refuses a zero).
    expect(body.racks![0]!.racks.map((r) => r.locationId)).toEqual([RC_A, RC_B]);
    expect(pickRacksChoiceSchema.safeParse(body.racks).success).toBe(true);
  });
});

describe('the confirm: where the stock will come from', () => {
  it('the racks chosen, the suggested split for a line left alone, its unlisted part, and Change racks', () => {
    const rows = [
      ...NOTEBOOK_RACKS,
      opt({
        lineId: LINE_B,
        itemId: ITEM_STAPLER,
        locationId: BLUE_1,
        locationName: 'Blue 1',
        locationKind: 'crate',
        parentName: 'RC-C',
        quantity: 6,
        suggestedFor: 8,
        suggestedTake: 6,
        unlistedTake: 2,
      }),
    ];
    const copy = pickCompletionRacks(
      [line(), line({ id: LINE_B, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 8 })],
      rows,
      { [LINE_A]: { mode: 'single', locationId: RC_B } },
    );
    expect(copy).toEqual({
      heading: 'Where the stock will come from:',
      lines: [
        'Notebook: 5 from RC-B',
        `Stapler: 6 from Blue 1 (on RC-C). ${pickRacksUnlistedSentence('2')}`,
      ],
      unavailable: null,
      changeLabel: 'Change racks',
    });
    expect(copy.heading).toBe(COMPLETION_RACKS_HEADING);
    expect(copy.changeLabel).toBe(COMPLETION_CHANGE_RACKS_LABEL);
  });

  it('a line left alone on a full pick lists the database split', () => {
    expect(pickCompletionRacks([line()], NOTEBOOK_RACKS, {}).lines).toEqual([
      'Notebook: 3 from RC-A, 2 from RC-B',
    ]);
  });

  it('a split chosen is listed as chosen', () => {
    expect(
      pickCompletionRacks([line()], NOTEBOOK_RACKS, {
        [LINE_A]: { mode: 'split', takes: { [RC_B]: 4, [RC_A]: 1 } },
      }).lines,
    ).toEqual(['Notebook: 4 from RC-B, 1 from RC-A']);
  });

  it('nothing is claimed that is not known: the usual order', () => {
    const usual = (n: number, name = 'Notebook') =>
      `${name}: ${n}, taken in the usual order, which can include places not listed here.`;
    // A smaller pick while places not listed are involved.
    expect(
      pickCompletionRacks([line({ picking: 4 })], [opt({ quantity: 3, suggestedTake: 3, unlistedTake: 2 })], {})
        .lines,
    ).toEqual([usual(4)]);
    // No listed place holds the item.
    expect(pickCompletionRacks([line()], [], {}).lines).toEqual([usual(5)]);
    // An item on two lines, left alone: the database draws them one after the other.
    const twoLines = [
      line({ picking: 2 }),
      line({ id: LINE_B, picking: 2 }),
    ];
    const rows = [...NOTEBOOK_RACKS, ...NOTEBOOK_RACKS.map((o) => ({ ...o, lineId: LINE_B }))];
    expect(pickCompletionRacks(twoLines, rows, {}).lines).toEqual([usual(2), usual(2)]);
    // ...and a choice on one of its lines names no rack either (none can be
    // made on the screen, and none is sent: sameItemLines).
    expect(
      pickCompletionRacks(twoLines, rows, { [LINE_B]: { mode: 'single', locationId: RC_B } }).lines,
    ).toEqual([usual(2), usual(2)]);
  });

  it('while the racks are still being read, every line is the usual order (and Change racks goes back)', () => {
    const copy = pickCompletionRacks([line()], 'loading', { [LINE_A]: { mode: 'single', locationId: RC_B } });
    expect(copy.lines).toEqual([
      'Notebook: 5, taken in the usual order, which can include places not listed here.',
    ]);
    expect(copy.changeLabel).toBe('Change racks');
  });

  it('lines picking nothing are left out; nothing picked, no heading', () => {
    const copy = pickCompletionRacks([line({ picking: 0 })], NOTEBOOK_RACKS, {});
    expect(copy.lines).toEqual([]);
    expect(copy.heading).toBeNull();
  });

  it('racks that could not be read: the pick screen sentence, and nothing to change', () => {
    expect(pickCompletionRacks([line()], 'failed', {})).toEqual({
      heading: null,
      lines: [],
      unavailable: PICK_RACKS_UNAVAILABLE_COPY,
      changeLabel: null,
    });
  });

  it('with the list the confirm shows every time, even with nothing short; core paragraphs stay first', () => {
    const racks = pickCompletionRacks([line()], NOTEBOOK_RACKS, {});
    expect(withPickRacks(null, racks)).toEqual({
      title: COMPLETION_CONFIRM_TITLE,
      paragraphs: [],
      reviewLabel: COMPLETION_REVIEW_LABEL,
      confirmLabel: COMPLETION_CONFIRM_LABEL,
      focusLineId: null,
      racks,
    });
    const core = {
      title: COMPLETION_CONFIRM_TITLE,
      paragraphs: ['Not everything will be picked.'],
      reviewLabel: COMPLETION_REVIEW_LABEL,
      confirmLabel: COMPLETION_CONFIRM_LABEL,
      focusLineId: LINE_A,
    };
    expect(withPickRacks(core, racks)).toEqual({ ...core, racks });
    // Nothing to list: core's confirm as it was (null completes at once).
    expect(withPickRacks(null, pickCompletionRacks([line({ picking: 0 })], NOTEBOOK_RACKS, {}))).toBeNull();
  });
});

describe('a refused Complete picking, in plain words', () => {
  const lines = [line(), line({ id: LINE_B, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 2 })];

  it("a rack refusal names the line's item and lands on its racks; the racks are read again", () => {
    const sentence = PICK_RACK_REFUSAL_COPY.pick_rack_not_holding;
    const r = pickCompleteRefusal(
      apiError(sentence, 409, 'conflict', { reason: 'pick_rack_not_holding', lineId: LINE_B, locationId: RC_C }),
      lines,
    );
    // The phone's words, never the web's "Reload the page ...": "up to date"
    // once the racks were read again, the first half alone when they were not.
    expect(r).toEqual({
      message: 'Stapler: A rack you chose no longer holds this item. The racks shown are up to date; choose again.',
      unrefreshedMessage: 'Stapler: A rack you chose no longer holds this item.',
      focus: { lineId: LINE_B, on: 'racks' },
      rereadRacks: true,
    });
  });

  it("the server's numbers are kept, in the phone's words", () => {
    const server =
      'A rack you chose holds 1, less than the 2 you chose from it. Reload the page to see what it holds now.';
    const r = pickCompleteRefusal(
      apiError(server, 409, 'conflict', { reason: 'pick_rack_short', lineId: LINE_A, locationId: RC_A }),
      lines,
    );
    expect(r.message).toBe(
      'Notebook: A rack you chose holds 1, less than the 2 you chose from it. The racks shown are up to date; choose again.',
    );
    expect(r.unrefreshedMessage).toBe('Notebook: A rack you chose holds 1, less than the 2 you chose from it.');
    expect(r.focus).toEqual({ lineId: LINE_A, on: 'racks', locationId: RC_A });
    // Decimals as the server writes them.
    const decimals = pickCompleteRefusal(
      apiError(
        'A rack you chose holds 1.5, less than the 2.25 you chose from it. Reload the page to see what it holds now.',
        409,
        'conflict',
        { reason: 'pick_rack_short', lineId: LINE_A, locationId: RC_A },
      ),
      lines,
    );
    expect(decimals.unrefreshedMessage).toBe(
      'Notebook: A rack you chose holds 1.5, less than the 2.25 you chose from it.',
    );
  });

  it('every rack refusal whose web sentence says to reload the page is in the phone words', () => {
    const cases: [string, string, string][] = [
      [
        'pick_rack_not_found',
        'Notebook: A rack you chose no longer exists. The racks shown are up to date; choose again.',
        'Notebook: A rack you chose no longer exists.',
      ],
      [
        'pick_rack_short',
        'Notebook: A rack you chose holds less than the quantity you chose from it. The racks shown are up to date; choose again.',
        'Notebook: A rack you chose holds less than the quantity you chose from it.',
      ],
      [
        'pick_racks_invalid',
        'Notebook: The rack choices could not be read. Choose them again.',
        'Notebook: The rack choices could not be read. Choose them again.',
      ],
      [
        'pick_racks_duplicate_line',
        'Notebook: The rack choices could not be read. Choose them again.',
        'Notebook: The rack choices could not be read. Choose them again.',
      ],
      [
        'pick_racks_line_not_on_order',
        'Notebook: The rack choices could not be read. Choose them again.',
        'Notebook: The rack choices could not be read. Choose them again.',
      ],
    ];
    for (const [reason, fresh, stale] of cases) {
      // With and without the server's sentence: the same phone words.
      for (const message of [PICK_RACK_REFUSAL_COPY[reason as keyof typeof PICK_RACK_REFUSAL_COPY], reason]) {
        const r = pickCompleteRefusal(apiError(message, 409, 'conflict', { reason, lineId: LINE_A }), lines);
        expect(r.message).toBe(fresh);
        expect(r.unrefreshedMessage).toBe(stale);
        expect(r.message).not.toMatch(/Reload the page/);
        expect(r.rereadRacks).toBe(true);
      }
    }
  });

  it("an answer with no sentence gets core's (a code is never shown)", () => {
    const r = pickCompleteRefusal(
      apiError('validation_error', 400, 'validation_error', { reason: 'pick_racks_sum_mismatch', lineId: LINE_A }),
      lines,
    );
    expect(r.message).toBe(`Notebook: ${PICK_RACK_REFUSAL_COPY.pick_racks_sum_mismatch}`);
    expect(r.unrefreshedMessage).toBe(r.message);
    const unknownLine = pickCompleteRefusal(
      apiError('pick_rack_staging', 400, 'validation_error', { reason: 'pick_rack_staging', lineId: null }),
      lines,
    );
    expect(unknownLine).toEqual({
      message: PICK_RACK_REFUSAL_COPY.pick_rack_staging,
      unrefreshedMessage: PICK_RACK_REFUSAL_COPY.pick_rack_staging,
      focus: null,
      rereadRacks: true,
    });
  });

  it("pick_short_in_warehouse: the server's sentence (it names the item), landing on the line's quantity", () => {
    const server =
      'Stapler: This warehouse has only 1 to pick, and this pick needs 2. Transfer stock in from another warehouse, or pick fewer.';
    const r = pickCompleteRefusal(
      apiError(server, 409, 'conflict', {
        reason: 'pick_short_in_warehouse',
        itemId: ITEM_STAPLER,
        lineId: LINE_B,
        available: 1,
        picking: 2,
        staging: 0,
      }),
      lines,
    );
    expect(r).toEqual({
      message: server,
      unrefreshedMessage: server,
      focus: { lineId: LINE_B, on: 'quantity' },
      rereadRacks: true,
    });
  });

  it("pick_short_in_warehouse with no sentence: core's, from the details and the line's item", () => {
    const details = {
      reason: 'pick_short_in_warehouse',
      itemId: ITEM_STAPLER,
      lineId: null,
      available: 0,
      picking: 2,
      staging: 3,
    };
    const r = pickCompleteRefusal(apiError('conflict', 409, 'conflict', details), lines);
    expect(r.message).toBe(pickShortInWarehouseSentence({ available: 0, picking: 2, staging: 3 }, 'Stapler'));
    expect(r.message).toBe(
      'Stapler: This warehouse has none to pick, and this pick needs 2. Transfer stock in from another warehouse, or pick fewer. 3 more are in Staging here; put them away first.',
    );
    // Found by its item when the line was not given.
    expect(r.focus).toEqual({ lineId: LINE_B, on: 'quantity' });
  });

  it('anything else the server said: its message as before, nowhere to land, nothing read again', () => {
    expect(pickCompleteRefusal(apiError('Order is not in a pickable status.', 400, 'validation_error'), lines)).toEqual({
      message: 'Order is not in a pickable status.',
      unrefreshedMessage: 'Order is not in a pickable status.',
      focus: null,
      rereadRacks: false,
    });
  });

  it("no answer from the server: the app's connection sentence, never the network library's text", () => {
    // What iOS rejected with when the server could not be reached at Complete
    // (no HTTP status: api() re-throws it unchanged).
    const lost = new TypeError(
      'fetch failed: UnexpectedException: The network connection was lost. (at ExpoModulesCore/Promise.swift:56)',
    );
    expect(pickCompleteRefusal(lost, lines)).toEqual({
      message: CONNECTION_FAILURE_COPY,
      unrefreshedMessage: CONNECTION_FAILURE_COPY,
      focus: null,
      rereadRacks: false,
    });
    expect(CONNECTION_FAILURE_COPY).toBe('Could not reach the server. Check your connection and try again.');
    // api()'s own timeout keeps its sentence; anything thrown that is not an
    // answer gets the connection sentence too.
    expect(pickCompleteRefusal(new Error(REQUEST_TIMED_OUT_COPY), lines).message).toBe(REQUEST_TIMED_OUT_COPY);
    expect(pickCompleteRefusal('boom', lines).message).toBe(CONNECTION_FAILURE_COPY);
    // A server answer with an empty sentence: the plain fallback, as before.
    expect(pickCompleteRefusal(apiError('', 500, 'internal'), lines).message).toBe('Please try again.');
  });
});

describe('the racks read, and the fallback when they cannot be read', () => {
  const raw = {
    racks: [
      {
        lineId: LINE_A,
        itemId: ITEM_NOTEBOOK,
        locationId: RC_A,
        locationName: 'RC-A',
        locationKind: 'rack',
        parentName: null,
        quantity: 3,
        listOrder: 1,
        suggestedFor: 5,
        suggestedTake: 3,
        unlistedTake: 0,
        somethingNew: true,
      },
    ],
  };

  it('reads the route answer row by row, ignoring keys it does not know', () => {
    expect(parsePickRackOptions(raw)).toEqual([
      opt({ quantity: 3, suggestedTake: 3 }),
    ]);
    expect(parsePickRackOptions({ racks: [] })).toEqual([]);
  });

  it('an answer it cannot read is an error, never a guessed rack', () => {
    expect(() => parsePickRackOptions({})).toThrow(PickRacksShapeError);
    expect(() => parsePickRackOptions(null)).toThrow(PickRacksShapeError);
    expect(() =>
      parsePickRackOptions({ racks: [{ ...raw.racks[0], quantity: '3' }] }),
    ).toThrow(PickRacksShapeError);
    expect(() =>
      parsePickRackOptions({ racks: [{ ...raw.racks[0], locationName: '' }] }),
    ).toThrow(PickRacksShapeError);
  });

  it('a choice not yet sent is work in progress (it holds the update pop-up)', () => {
    expect(hasRackChoice({})).toBe(false);
    expect(hasRackChoice({ [LINE_A]: undefined })).toBe(false);
    expect(hasRackChoice({ [LINE_A]: { mode: 'single', locationId: RC_A } })).toBe(true);
  });
});

describe('a line that did not save, or lines that did not load: the connection sentence, never the network text', () => {
  // Walk of the follow-up release: iOS rejected with this and the screen
  // showed it as it was, under "Could not save pick" and over the lines.
  const lost = new TypeError(
    'fetch failed: UnexpectedException: The network connection was lost. (at ExpoModulesCore/Promise.swift:56)',
  );

  it('no answer from the server', () => {
    expect(pickLineSaveSentence(lost)).toBe(CONNECTION_FAILURE_COPY);
    expect(pickLinesLoadSentence(lost)).toBe(CONNECTION_FAILURE_COPY);
    expect(pickLineSaveSentence('boom')).toBe(CONNECTION_FAILURE_COPY);
    expect(pickLinesLoadSentence(undefined)).toBe(CONNECTION_FAILURE_COPY);
  });

  it("api()'s own 20 s timeout keeps its sentence", () => {
    expect(pickLineSaveSentence(new Error(REQUEST_TIMED_OUT_COPY))).toBe(REQUEST_TIMED_OUT_COPY);
    expect(pickLinesLoadSentence(new Error(REQUEST_TIMED_OUT_COPY))).toBe(REQUEST_TIMED_OUT_COPY);
  });

  it("a server answer keeps the server's sentence exactly; an empty one the screen's fallback, as before", () => {
    const refused = apiError('Picked quantity cannot exceed the requested quantity.', 400, 'over_pick');
    expect(pickLineSaveSentence(refused)).toBe('Picked quantity cannot exceed the requested quantity.');
    expect(pickLinesLoadSentence(apiError('Order not found.', 404, 'not_found'))).toBe('Order not found.');
    expect(pickLineSaveSentence(apiError('', 500, 'internal'))).toBe('Please try again.');
    expect(pickLinesLoadSentence(apiError('', 500, 'internal'))).toBe('Could not load order lines.');
  });
});
