/**
 * THE PICK SCREEN'S RACKS, AS BEHAVIOUR (0495 review rulings). The digital pick
 * holds its racks and the picker's choices in one reducer (pickRacksReducer)
 * and runs Complete through one guard (createCompleteGate); vitest cannot
 * render the screen, so these drive the same functions the screen calls, in
 * the screen's order, and check what the picker sees and what Complete sends:
 *   - choosing a rack, and what Complete sends;
 *   - a re-read that fails (after a good read: racks and choices kept; never
 *     read well: no rack choice, the server's rule);
 *   - a re-read that succeeds (a choice kept while all its racks are listed,
 *     dropped when one is not);
 *   - a quantity cleared drops the line's choice;
 *   - the racks read again only when the connection comes back;
 *   - Complete runs once;
 *   - a rack refused by the server, after the racks are read again (the walk's
 *     F5), and where a refused split lands (F4);
 *   - "Split across racks" only with more than one listed rack (F8);
 *   - an item on more than one line of the order: the plain list, nothing
 *     sent, the update pop-up not held, the usual order in the confirmation,
 *     and the order's other lines still sending their choice.
 *
 * Made-up data only (the repository is public).
 */
import { PICK_RACKS_UNAVAILABLE_COPY, type PickRackOption } from '@stockpilot/core';
import { describe, expect, it, vi } from 'vitest';

import { completionConfirmButtons } from './pick-completion';
import {
  choiceDropped,
  chooserFocusAfter,
  chooserView,
  chosenPickRacks,
  createCompleteGate,
  firstTickedRack,
  PICK_RACKS_SESSION_START,
  pickCompleteBody,
  pickCompleteRefusal,
  pickCompletionRacks,
  pickRacksReducer,
  rackChoiceHoldsUpdate,
  racksByLine,
  rackToLandOn,
  racksForConfirm,
  racksOnScreen,
  racksUnavailable,
  racksUnavailableSentence,
  reconcileRackChoices,
  rereadOnReconnect,
  restingRacks,
  sameItemLines,
  splitOffered,
  totalAnnouncement,
  withPickRacks,
  type PickRackLine,
  type PickRacksEvent,
  type PickRacksSession,
} from './pick-racks';
import { PICK_RACKS_REFRESH_FAILED_KEPT_COPY } from './proposed-copy';

const LINE_A = '0e000000-0000-0000-0000-0000000000a1';
const LINE_B = '0e000000-0000-0000-0000-0000000000b1';
const ITEM_NOTEBOOK = '0e000000-0000-0000-0000-00000000aa01';
const ITEM_STAPLER = '0e000000-0000-0000-0000-00000000aa02';
const RC_A = '0e000000-0000-0000-0000-00000000d0a1';
const RC_B = '0e000000-0000-0000-0000-00000000d0b1';
const RC_C = '0e000000-0000-0000-0000-00000000d0c1';
const RC_E = '0e000000-0000-0000-0000-00000000d0e1';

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

/** Notebook (line A, owed 5): RC-A holds 3, RC-B 6. Stapler (line B, owed 2): RC-C holds 6. */
const RACKS: PickRackOption[] = [
  opt({ locationId: RC_A, locationName: 'RC-A', quantity: 3, listOrder: 1, suggestedTake: 3 }),
  opt({ locationId: RC_B, locationName: 'RC-B', quantity: 6, listOrder: 2, suggestedTake: 2 }),
  opt({
    lineId: LINE_B,
    itemId: ITEM_STAPLER,
    locationId: RC_C,
    locationName: 'RC-C',
    quantity: 6,
    suggestedFor: 2,
    suggestedTake: 2,
  }),
];

const LINES: PickRackLine[] = [
  { id: LINE_A, itemId: ITEM_NOTEBOOK, itemName: 'Notebook', picking: 5 },
  { id: LINE_B, itemId: ITEM_STAPLER, itemName: 'Stapler', picking: 2 },
];

function run(...events: PickRacksEvent[]): PickRacksSession {
  return events.reduce(pickRacksReducer, PICK_RACKS_SESSION_START);
}

/** What Complete sends from this screen: the check, then the request body. */
function sends(s: PickRacksSession, lines: readonly PickRackLine[] = LINES) {
  const chosen = chosenPickRacks(lines, s.choices, racksByLine(racksOnScreen(s)), s.read === 'ok');
  if (!chosen.ok) throw new Error(chosen.message);
  return pickCompleteBody(chosen.racks);
}

/** What the confirmation lists. */
function confirmRows(s: PickRacksSession, lines: readonly PickRackLine[] = LINES) {
  return pickCompletionRacks(lines, racksForConfirm(s), s.choices);
}

describe('choosing a rack, and what Complete sends', () => {
  it('nothing chosen: Complete sends complete_picking alone, as before', () => {
    const s = run({ type: 'read_ok', options: RACKS });
    expect(racksUnavailable(s)).toBe(false);
    expect(sends(s)).toEqual({ action: 'complete_picking' });
  });

  it('another rack chosen: that rack for the whole line, listed in the confirmation', () => {
    const s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    );
    expect(sends(s)).toEqual({
      action: 'complete_picking',
      racks: [{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 5 }] }],
    });
    expect(confirmRows(s).lines).toEqual(['Notebook: 5 from RC-B', 'Stapler: 2 from RC-C']);
  });

  it('"Use suggested" sends nothing for the line again', () => {
    const s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
      { type: 'choose', lineId: LINE_A, state: undefined },
    );
    expect(s.choices).toEqual({});
    expect(sends(s)).toEqual({ action: 'complete_picking' });
  });

  it('before any rack is read nothing can be chosen', () => {
    const s = run({ type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } });
    expect(s.choices).toEqual({});
  });

  it('a successful Complete clears the choices (nothing left to hold the update pop-up)', () => {
    const s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
      { type: 'sent' },
    );
    expect(s.choices).toEqual({});
    expect(rackChoiceHoldsUpdate(s.choices, LINES)).toBe(false);
  });
});

describe('a re-read that fails', () => {
  const chosen = run(
    { type: 'read_ok', options: RACKS },
    { type: 'choose', lineId: LINE_A, state: { mode: 'split', takes: { [RC_A]: 3, [RC_B]: 2 } } },
  );

  it('after a good read: the last racks and the choices stay, under the "couldn\'t be loaded" sentence', () => {
    const s = pickRacksReducer(chosen, { type: 'read_failed' });
    expect(racksUnavailable(s)).toBe(true);
    expect(racksOnScreen(s)).toBe(RACKS);
    expect(s.choices).toBe(chosen.choices);
  });

  it('after a good read: Complete sends the kept choice (the server re-checks it), and the confirmation lists it', () => {
    const s = pickRacksReducer(chosen, { type: 'read_failed' });
    expect(sends(s)).toEqual({
      action: 'complete_picking',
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
    const rows = confirmRows(s);
    expect(rows.lines).toEqual(['Notebook: 3 from RC-A, 2 from RC-B', 'Stapler: 2 from RC-C']);
    expect(rows.changeLabel).toBe('Change racks');
    // The list says exactly what is sent; the sentence is on the screen.
    expect(rows.unavailable).toBeNull();
  });

  it('never read well: no racks, no choice, Complete sends no racks (the server rule), the confirmation says so', () => {
    const s = run({ type: 'read_failed' });
    expect(racksUnavailable(s)).toBe(true);
    expect(racksOnScreen(s)).toEqual([]);
    expect(pickRacksReducer(s, { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_A } })).toBe(s);
    expect(sends(s)).toEqual({ action: 'complete_picking' });
    expect(confirmRows(s)).toEqual({
      heading: null,
      lines: [],
      unavailable: PICK_RACKS_UNAVAILABLE_COPY,
      changeLabel: null,
    });
  });

  it('a second failure changes nothing (no new state, no render)', () => {
    const once = pickRacksReducer(chosen, { type: 'read_failed' });
    expect(pickRacksReducer(once, { type: 'read_failed' })).toBe(once);
  });
});

describe('a re-read that succeeds', () => {
  it('keeps a choice whose racks are all still listed, and the sentence goes', () => {
    const before = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
      { type: 'read_failed' },
    );
    const moved = RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 9 } : o));
    const s = pickRacksReducer(before, { type: 'read_ok', options: moved });
    expect(racksUnavailable(s)).toBe(false);
    expect(s.choices).toBe(before.choices);
    expect(racksOnScreen(s)).toBe(moved);
  });

  it("drops a line's whole choice when one of its racks is no longer listed; the line shows the suggestion again", () => {
    const before = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'split', takes: { [RC_A]: 3, [RC_B]: 2 } } },
      { type: 'choose', lineId: LINE_B, state: { mode: 'single', locationId: RC_C } },
    );
    // RC-B no longer holds the notebooks; the stapler's rack is unchanged.
    const now = [
      opt({ locationId: RC_A, locationName: 'RC-A', quantity: 3, listOrder: 1, suggestedTake: 3, unlistedTake: 2 }),
      RACKS[2]!,
    ];
    const s = pickRacksReducer(before, { type: 'read_ok', options: now });
    expect(s.choices).toEqual({ [LINE_B]: { mode: 'single', locationId: RC_C } });
    // What the picker sees on the notebook line: the suggestion preselected,
    // as for a line never changed (no "Use suggested", nothing of theirs).
    const view = chooserView(racksByLine(now).get(LINE_A)!, 5, s.choices[LINE_A]);
    expect(view.effective).toEqual({ mode: 'split', takes: { [RC_A]: 3 } });
    expect(view.unlisted).toBe(2);
    // ...and Complete sends only the stapler's choice.
    expect(sends(s)).toEqual({
      action: 'complete_picking',
      racks: [{ lineId: LINE_B, racks: [{ locationId: RC_C, quantity: 2 }] }],
    });
  });

  it("a rack still listed but holding less is kept: the check before sending says so in the phone's words", () => {
    const before = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    );
    const less = RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 1 } : o));
    const s = pickRacksReducer(before, { type: 'read_ok', options: less });
    expect(s.choices[LINE_A]).toEqual({ mode: 'single', locationId: RC_B });
    expect(() => sends(s)).toThrow(
      'Notebook: A rack you chose holds 1, less than the 5 you chose from it. The racks shown are up to date; choose again.',
    );
  });

  it('reconcile keeps identity when nothing changes', () => {
    const choices = { [LINE_A]: { mode: 'single' as const, locationId: RC_A } };
    expect(reconcileRackChoices(choices, RACKS)).toBe(choices);
  });
});

describe('a quantity cleared drops the choice', () => {
  const chosen = run(
    { type: 'read_ok', options: RACKS },
    { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
  );

  it('cleared or 0: the choice goes, and nothing hidden holds the update pop-up', () => {
    expect(rackChoiceHoldsUpdate(chosen.choices, LINES)).toBe(true);
    const s = pickRacksReducer(chosen, { type: 'quantity', lineId: LINE_A, picking: 0 });
    expect(s.choices).toEqual({});
    expect(rackChoiceHoldsUpdate(s.choices, LINES)).toBe(false);
    // Typed again: the suggestion, not the old choice.
    expect(chooserView(racksByLine(RACKS).get(LINE_A)!, 5, s.choices[LINE_A]).effective).toEqual({
      mode: 'split',
      takes: { [RC_A]: 3, [RC_B]: 2 },
    });
  });

  it('another quantity keeps it (a single rack follows the line)', () => {
    const s = pickRacksReducer(chosen, { type: 'quantity', lineId: LINE_A, picking: 3 });
    expect(s).toBe(chosen);
    expect(sends(s, [{ ...LINES[0]!, picking: 3 }])).toEqual({
      action: 'complete_picking',
      racks: [{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 3 }] }],
    });
  });

  it('a choice on a line that now picks nothing never holds the pop-up', () => {
    expect(rackChoiceHoldsUpdate(chosen.choices, [{ ...LINES[0]!, picking: 0 }, LINES[1]!])).toBe(false);
  });
});

describe('the racks are read again only when the connection comes back', () => {
  it.each([
    [true, false, 'failed', true],
    [false, false, 'failed', false],
    [true, true, 'failed', false],
    [true, false, 'ok', false],
    [true, false, 'loading', false],
  ] as const)('was offline %s, offline %s, last read %s: read again %s', (was, now, read, want) => {
    expect(rereadOnReconnect(was, now, read)).toBe(want);
  });

  it('a read that keeps failing while online is not retried by itself (no loop)', () => {
    let reads = 0;
    let s = run({ type: 'read_failed' });
    let wasOffline = false;
    // The screen's effect, run after each render while online.
    for (let render = 0; render < 5; render++) {
      if (rereadOnReconnect(wasOffline, false, s.read)) {
        reads++;
        s = pickRacksReducer(s, { type: 'read_failed' });
      }
      wasOffline = false;
    }
    expect(reads).toBe(0);
  });
});

describe('Complete runs once', () => {
  it('a second tap while the confirmation is open does nothing', () => {
    const gate = createCompleteGate();
    expect(gate.ask()).toBe(true);
    expect(gate.ask()).toBe(false);
    expect(gate.phase).toBe('asking');
  });

  it('Complete picking in the confirmation sends once; a second send while it is out is refused', () => {
    const gate = createCompleteGate();
    gate.ask();
    expect(gate.send()).toBe(true);
    expect(gate.send()).toBe(false);
    expect(gate.ask()).toBe(false);
    // A close while sending changes nothing.
    gate.close();
    expect(gate.phase).toBe('sending');
    gate.done();
    expect(gate.ask()).toBe(true);
  });

  it('Change racks, Review short lines and Cancel each let Complete be tapped again', () => {
    const racks = pickCompletionRacks(LINES, RACKS, {});
    const failed = pickCompletionRacks(LINES, 'failed', {});
    const cases = [
      { copy: withPickRacks(null, racks)!, label: 'Change racks' },
      {
        copy: { ...withPickRacks(null, racks)!, paragraphs: ['Short.'], focusLineId: LINE_A },
        label: 'Review short lines',
      },
      { copy: withPickRacks(null, failed)!, label: 'Cancel' },
    ];
    for (const { copy, label } of cases) {
      const gate = createCompleteGate();
      gate.ask();
      const onComplete = vi.fn();
      const buttons = completionConfirmButtons(copy, {
        onReview: vi.fn(),
        onComplete,
        onClose: gate.close,
      });
      buttons.find((b) => b.text === label)!.onPress!();
      expect(gate.phase, label).toBe('idle');
      expect(onComplete).not.toHaveBeenCalled();
    }
  });

  it('a refusal or a success releases it', () => {
    const gate = createCompleteGate();
    gate.ask();
    gate.send();
    gate.done();
    expect(gate.phase).toBe('idle');
    expect(gate.ask()).toBe(true);
  });
});

describe('where focus lands', () => {
  const lineA = racksByLine(RACKS).get(LINE_A)!;

  it('a refused split: the first ticked rack in pick order (its quantity can be typed in)', () => {
    expect(firstTickedRack({ mode: 'split', takes: { [RC_B]: 5 } }, lineA)).toBe(RC_B);
    expect(firstTickedRack({ mode: 'split', takes: { [RC_B]: 2, [RC_A]: 3 } }, lineA)).toBe(RC_A);
    expect(firstTickedRack({ mode: 'single', locationId: RC_B }, lineA)).toBeNull();
    expect(firstTickedRack(undefined, lineA)).toBeNull();
  });

  it('after "Split across racks": the first ticked rack quantity, else the first rack box', () => {
    expect(chooserFocusAfter('split', { mode: 'split', takes: { [RC_B]: 5 } }, lineA)).toEqual({
      kind: 'quantity',
      locationId: RC_B,
    });
    expect(chooserFocusAfter('split', { mode: 'split', takes: {} }, lineA)).toEqual({
      kind: 'box',
      locationId: RC_A,
    });
  });

  it('after "Use suggested": "Split across racks" when shown, else the first rack box', () => {
    expect(chooserFocusAfter('suggested', { mode: 'single', locationId: RC_A }, lineA)).toEqual({
      kind: 'split',
    });
    expect(chooserFocusAfter('suggested', undefined, lineA)).toEqual({ kind: 'split' });
    expect(chooserFocusAfter('suggested', { mode: 'split', takes: { [RC_A]: 3 } }, lineA)).toEqual({
      kind: 'box',
      locationId: RC_A,
    });
  });

  it('after "Use suggested" on a one-rack line (no "Split across racks"): the rack itself', () => {
    const lineB = racksByLine(RACKS).get(LINE_B)!;
    expect(chooserFocusAfter('suggested', { mode: 'single', locationId: RC_C }, lineB)).toEqual({
      kind: 'box',
      locationId: RC_C,
    });
    // The chooser passes what it shows; shown, it is still the target.
    expect(chooserFocusAfter('suggested', undefined, lineB, true)).toEqual({ kind: 'split' });
  });

  it('the running total is said when it changes, in the words on screen', () => {
    expect(totalAnnouncement(null, '5 of 5 chosen')).toBeNull();
    expect(totalAnnouncement('5 of 5 chosen', '4 of 5 chosen')).toBe('4 of 5 chosen');
    expect(totalAnnouncement('4 of 5 chosen', '4 of 5 chosen')).toBeNull();
    expect(totalAnnouncement('4 of 5 chosen', null)).toBeNull();
  });
});

// The walk's F4: a split that gives a rack more than it holds lands on that
// rack's quantity; a total that does not add up lands on the first ticked one.
describe('a refused split lands on the rack to fix', () => {
  // Notebook (line A, 6): RC-A holds 8, RC-E holds 2.
  const AE: PickRackOption[] = [
    opt({ locationId: RC_A, locationName: 'RC-A', quantity: 8, listOrder: 1, suggestedTake: 6 }),
    opt({ locationId: RC_E, locationName: 'RC-E', quantity: 2, listOrder: 2, suggestedTake: 0 }),
  ];
  const lines: PickRackLine[] = [{ id: LINE_A, itemId: ITEM_NOTEBOOK, itemName: 'Notebook', picking: 6 }];

  function refusedBeforeSending(takes: Record<string, number>) {
    const s = run(
      { type: 'read_ok', options: AE },
      { type: 'choose', lineId: LINE_A, state: { mode: 'split', takes } },
    );
    const chosen = chosenPickRacks(lines, s.choices, racksByLine(racksOnScreen(s)), s.read === 'ok');
    if (chosen.ok) throw new Error('expected a refusal');
    return { s, chosen };
  }

  it('A 3 + E 3 (E holds 2): refused before sending, landing on E, not on A', () => {
    const { s, chosen } = refusedBeforeSending({ [RC_A]: 3, [RC_E]: 3 });
    expect(chosen.message).toBe(
      'Notebook: A rack you chose holds 2, less than the 3 you chose from it. The racks shown are up to date; choose again.',
    );
    expect(chosen.locationId).toBe(RC_E);
    expect(rackToLandOn(s.choices[LINE_A], AE, chosen.locationId)).toBe(RC_E);
  });

  it('A 3 + E 2 (adds up to 5 of 6): the first ticked rack, A', () => {
    const { s, chosen } = refusedBeforeSending({ [RC_A]: 3, [RC_E]: 2 });
    expect(chosen.locationId).toBeNull();
    expect(rackToLandOn(s.choices[LINE_A], AE, chosen.locationId)).toBe(RC_A);
  });

  it("the server's pick_rack_short names its rack and lands there; its other refusals keep the first ticked rack", () => {
    const err = (reason: string, locationId: string) =>
      Object.assign(new Error(reason), {
        status: 409,
        code: 'conflict',
        details: { reason, lineId: LINE_A, locationId },
      });
    const split = { mode: 'split' as const, takes: { [RC_A]: 4, [RC_E]: 2 } };
    const short = pickCompleteRefusal(err('pick_rack_short', RC_E.toUpperCase()), lines);
    expect(short.focus).toEqual({ lineId: LINE_A, on: 'racks', locationId: RC_E.toUpperCase() });
    expect(rackToLandOn(split, AE, short.focus?.locationId)).toBe(RC_E);
    const notHolding = pickCompleteRefusal(err('pick_rack_not_holding', RC_E), lines);
    expect(notHolding.focus).toEqual({ lineId: LINE_A, on: 'racks' });
    expect(rackToLandOn(split, AE, notHolding.focus?.locationId)).toBe(RC_A);
  });

  it('a named rack that is not ticked, or a single rack: the first ticked rack, or nowhere', () => {
    expect(rackToLandOn({ mode: 'split', takes: { [RC_A]: 6 } }, AE, RC_E)).toBe(RC_A);
    expect(rackToLandOn({ mode: 'single', locationId: RC_E }, AE, RC_E)).toBeNull();
    expect(rackToLandOn(undefined, AE, RC_E)).toBeNull();
  });
});

// The walk's F5: the server refuses a rack that now holds less, and the
// screen reads the racks again. The rack is still listed, so the choice is
// kept (ticked, now showing what it holds); the next Complete is refused on
// the phone in the same sentence, and nothing is sent.
describe('after the server refuses a rack and the racks are read again', () => {
  const refusal = (lineId: string, locationId: string, holds: number, chosen: number) =>
    Object.assign(
      new Error(
        `A rack you chose holds ${holds}, less than the ${chosen} you chose from it. Reload the page to see what it holds now.`,
      ),
      { status: 409, code: 'conflict', details: { reason: 'pick_rack_short', lineId, locationId } },
    );

  it('one rack: it stays chosen with what it holds now, and the retry is refused before sending', () => {
    let s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    );
    // Sent; another session took RC-B from 6 to 1; the server refused.
    const r = pickCompleteRefusal(refusal(LINE_A, RC_B, 1, 5), LINES);
    expect(r.rereadRacks).toBe(true);
    expect(r.message).toBe(
      'Notebook: A rack you chose holds 1, less than the 5 you chose from it. The racks shown are up to date; choose again.',
    );
    // Said only once the re-read answered; if it fails, the first half alone.
    expect(r.unrefreshedMessage).toBe('Notebook: A rack you chose holds 1, less than the 5 you chose from it.');
    const now = RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 1 } : o));
    s = pickRacksReducer(s, { type: 'read_ok', options: now });
    // What the picker sees: RC-B still chosen, holding 1.
    expect(s.choices[LINE_A]).toEqual({ mode: 'single', locationId: RC_B });
    const view = chooserView(racksByLine(racksOnScreen(s)).get(LINE_A)!, 5, s.choices[LINE_A]);
    expect(view.effective).toEqual({ mode: 'single', locationId: RC_B });
    expect(racksByLine(racksOnScreen(s)).get(LINE_A)!.find((o) => o.locationId === RC_B)!.quantity).toBe(1);
    // The retry: refused here, in the same sentence, before anything is sent.
    const retry = chosenPickRacks(LINES, s.choices, racksByLine(racksOnScreen(s)), s.read === 'ok');
    expect(retry).toEqual({ ok: false, lineId: LINE_A, locationId: RC_B, message: r.message });
  });

  it('a split: the refused rack stays ticked; the retry is refused before sending and lands on it', () => {
    let s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'split', takes: { [RC_A]: 2, [RC_B]: 3 } } },
    );
    const now = RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 2 } : o));
    s = pickRacksReducer(s, { type: 'read_ok', options: now });
    expect(s.choices[LINE_A]).toEqual({ mode: 'split', takes: { [RC_A]: 2, [RC_B]: 3 } });
    const retry = chosenPickRacks(LINES, s.choices, racksByLine(racksOnScreen(s)), s.read === 'ok');
    if (retry.ok) throw new Error('expected a refusal');
    expect(retry.message).toBe(
      'Notebook: A rack you chose holds 2, less than the 3 you chose from it. The racks shown are up to date; choose again.',
    );
    expect(rackToLandOn(s.choices[LINE_A], now, retry.locationId)).toBe(RC_B);
  });

  it('a rack the read no longer lists: the choice is dropped and the line is on the suggestion again', () => {
    let s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    );
    s = pickRacksReducer(s, { type: 'read_ok', options: RACKS.filter((o) => o.locationId !== RC_B) });
    expect(s.choices[LINE_A]).toBeUndefined();
  });

  it('a failed re-read after the refusal: the retry never says the racks shown are up to date', () => {
    let s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    );
    // The racks were read well once, RC-B held less after; the newest read failed.
    s = pickRacksReducer(s, { type: 'read_ok', options: RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 1 } : o)) });
    s = pickRacksReducer(s, { type: 'read_failed' });
    expect(() => sends(s)).toThrow(
      /^Notebook: A rack you chose holds 1, less than the 5 you chose from it\.$/,
    );
  });
});

// A choice a new read dropped: the line says so (it is no longer what the
// picker chose, and nothing on screen would tell them otherwise).
describe('a line whose choice a new read dropped says so', () => {
  const chosen = run(
    { type: 'read_ok', options: RACKS },
    { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
    { type: 'choose', lineId: LINE_B, state: { mode: 'single', locationId: RC_C } },
  );
  const withoutB = RACKS.filter((o) => o.locationId !== RC_B);

  it('only the line whose rack went; never before a read, never for a line with no choice', () => {
    expect(choiceDropped(PICK_RACKS_SESSION_START, LINE_A)).toBe(false);
    expect(choiceDropped(chosen, LINE_A)).toBe(false);
    const s = pickRacksReducer(chosen, { type: 'read_ok', options: withoutB });
    expect(choiceDropped(s, LINE_A)).toBe(true);
    expect(choiceDropped(s, LINE_B)).toBe(false);
    // A line never changed: the same read says nothing on it.
    const untouched = run({ type: 'read_ok', options: RACKS }, { type: 'read_ok', options: withoutB });
    expect(choiceDropped(untouched, LINE_A)).toBe(false);
  });

  it('stays through more reads, failed or not, until the picker chooses on the line again', () => {
    let s = pickRacksReducer(chosen, { type: 'read_ok', options: withoutB });
    s = pickRacksReducer(s, { type: 'read_failed' });
    expect(choiceDropped(s, LINE_A)).toBe(true);
    s = pickRacksReducer(s, { type: 'read_ok', options: RACKS });
    expect(choiceDropped(s, LINE_A)).toBe(true);
    expect(s.dropped).toEqual([LINE_A]);
    // Choosing again answers it.
    const chose = pickRacksReducer(s, { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_A } });
    expect(choiceDropped(chose, LINE_A)).toBe(false);
    // So does "Use suggested" (nothing to undo, the note still goes).
    const suggested = pickRacksReducer(s, { type: 'choose', lineId: LINE_A, state: undefined });
    expect(choiceDropped(suggested, LINE_A)).toBe(false);
    expect(suggested.choices).toBe(s.choices);
  });

  it('goes when the quantity is cleared or the pick is sent', () => {
    const s = pickRacksReducer(chosen, { type: 'read_ok', options: withoutB });
    expect(choiceDropped(pickRacksReducer(s, { type: 'quantity', lineId: LINE_A, picking: 0 }), LINE_A)).toBe(false);
    // Another quantity: still said.
    expect(pickRacksReducer(s, { type: 'quantity', lineId: LINE_A, picking: 3 })).toBe(s);
    const sent = pickRacksReducer(s, { type: 'sent' });
    expect(sent.dropped).toEqual([]);
    expect(sent.choices).toEqual({});
  });

  it('chosen again and dropped again: said again, once', () => {
    let s = pickRacksReducer(chosen, { type: 'read_ok', options: withoutB });
    s = pickRacksReducer(s, { type: 'read_ok', options: RACKS });
    s = pickRacksReducer(s, { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } });
    s = pickRacksReducer(s, { type: 'read_ok', options: withoutB });
    expect(s.dropped).toEqual([LINE_A]);
  });
});

// The sentence over the pick when the newest read of the racks failed.
describe('the racks could not be read again: what the screen says', () => {
  it('never read well: core sentence (each line is taken in the usual order, which is what happens)', () => {
    expect(racksUnavailableSentence(run({ type: 'read_failed' }), LINES)).toBe(PICK_RACKS_UNAVAILABLE_COPY);
  });

  it('read well before, with no choice kept: core sentence too', () => {
    const s = run({ type: 'read_ok', options: RACKS }, { type: 'read_failed' });
    expect(racksUnavailableSentence(s, LINES)).toBe(PICK_RACKS_UNAVAILABLE_COPY);
  });

  it('read well before, with a choice kept that Complete will send: the choices are kept and checked', () => {
    const s = run(
      { type: 'read_ok', options: RACKS },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
      { type: 'read_failed' },
    );
    expect(racksUnavailableSentence(s, LINES)).toBe(PICK_RACKS_REFRESH_FAILED_KEPT_COPY);
    expect(racksUnavailableSentence(s, LINES)).toBe(
      "The racks couldn't be refreshed. Your rack choices are kept and will be checked when you complete picking.",
    );
    // ...and Complete does send it.
    expect(sends(s).racks).toEqual([{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 5 }] }]);
    // A kept choice on a line now picking nothing is not sent: core sentence.
    expect(racksUnavailableSentence(s, [{ ...LINES[0]!, picking: 0 }, LINES[1]!])).toBe(
      PICK_RACKS_UNAVAILABLE_COPY,
    );
  });
});

// The walk's F8.
describe('"Split across racks" needs more than one listed rack', () => {
  it('one rack: not offered; two or more: offered', () => {
    expect(splitOffered(racksByLine(RACKS).get(LINE_B)!)).toBe(false);
    expect(splitOffered(racksByLine(RACKS).get(LINE_A)!)).toBe(true);
    expect(splitOffered([])).toBe(false);
  });
});

// An item on more than one line of the order (core sameItemLineIds; the web
// pick page since #754). The rule is worked out over ALL the order's lines,
// picking or not.
describe('an item on more than one line of the order', () => {
  const LINE_D = '0e000000-0000-0000-0000-0000000000d1';
  // Notebook on line A (picking 5) and line D (picking 0 so far); Stapler on line B.
  const ALL: PickRackLine[] = [
    LINES[0]!,
    LINES[1]!,
    { id: LINE_D, itemId: ITEM_NOTEBOOK.toUpperCase(), itemName: 'Notebook', picking: 0 },
  ];
  const RACKS_D = [...RACKS, ...RACKS.filter((o) => o.lineId === LINE_A).map((o) => ({ ...o, lineId: LINE_D }))];
  const usual = (n: number) => `Notebook: ${n}, taken in the usual order, which can include places not listed here.`;

  it("counts every line of the order, picking or not, and compares item ids without case", () => {
    expect([...sameItemLines(ALL)].sort()).toEqual([LINE_A, LINE_D].sort());
    // Line D alone (picking nothing) still puts line A under the rule.
    expect(sameItemLines(ALL.filter((l) => l.picking > 0)).size).toBe(0);
    // An unknown item is never counted.
    expect(sameItemLines([{ id: LINE_A, itemId: null }, { id: LINE_D, itemId: null }]).size).toBe(0);
  });

  it('with a quantity typed the line shows the plain list: the racks and what each holds, first four and "and N more"', () => {
    // The chooser draws restingRacks with no hint and no "Suggested" when
    // choice is false (pick-racks-wiring.test.ts pins that); there is no view
    // to choose from. Six racks: four shown, "and 2 more".
    const six = Array.from({ length: 6 }, (_, i) =>
      opt({ lineId: LINE_A, locationId: `0e000000-0000-0000-0000-00000000f0${i}1`, locationName: `RC-${i}`, listOrder: i + 1 }),
    );
    const r = restingRacks(six);
    expect(r.shown.map((o) => o.locationName)).toEqual(['RC-0', 'RC-1', 'RC-2', 'RC-3']);
    expect(r.more).toBe(2);
  });

  it('nothing is sent for it, even with a choice left from before; the order\'s other lines still send theirs', () => {
    const s = run(
      { type: 'read_ok', options: RACKS_D },
      { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
      { type: 'choose', lineId: LINE_B, state: { mode: 'single', locationId: RC_C } },
    );
    expect(sends(s, ALL)).toEqual({
      action: 'complete_picking',
      racks: [{ lineId: LINE_B, racks: [{ locationId: RC_C, quantity: 2 }] }],
    });
    // A refused rack on it is not checked either: nothing of it is sent.
    const less = RACKS_D.map((o) => (o.locationId === RC_B ? { ...o, quantity: 1 } : o));
    expect(chosenPickRacks(ALL, s.choices, racksByLine(less)).ok).toBe(true);
  });

  it('it never holds the update pop-up; a choice on another line still does', () => {
    expect(rackChoiceHoldsUpdate({ [LINE_A]: { mode: 'single', locationId: RC_B } }, ALL)).toBe(false);
    expect(rackChoiceHoldsUpdate({ [LINE_B]: { mode: 'single', locationId: RC_C } }, ALL)).toBe(true);
  });

  it('the confirmation says "taken in the usual order" for it, and names the other lines\' racks', () => {
    const copy = pickCompletionRacks(ALL, RACKS_D, {
      [LINE_A]: { mode: 'single', locationId: RC_B },
      [LINE_B]: { mode: 'single', locationId: RC_C },
    });
    expect(copy.lines).toEqual([usual(5), 'Stapler: 2 from RC-C']);
    expect(copy.heading).toBe('Where the stock will come from:');
    // Left alone too: the usual order, not the suggestion worked out for line A alone.
    expect(pickCompletionRacks(ALL, RACKS_D, {}).lines).toEqual([usual(5), 'Stapler: 2 from RC-C']);
    // With line D gone from the order, line A is named again (its suggestion).
    expect(pickCompletionRacks(LINES, RACKS, {}).lines[0]).toBe('Notebook: 3 from RC-A, 2 from RC-B');
  });
});
