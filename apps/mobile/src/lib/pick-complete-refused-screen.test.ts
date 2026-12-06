/**
 * A REFUSED COMPLETE PICKING ON THE PHONE, RUN (review ruling 3). The pick
 * screen's own complete(), completeGate() and loadRacks() are read from
 * src/components/digital-pick.tsx and run (screen-functions.ts), with the
 * real rack helpers and the real reducer; only the network, the alert and
 * React's setters are stubs. The server refuses a rack; the screen reads the
 * racks again, and:
 *   - that read fails, or a newer read overtakes it: the alert says the
 *     refusal's first sentence alone (never "The racks shown are up to
 *     date; choose again."), busy ends, and Complete can be tapped again;
 *   - that read answers and is still the newest: the whole sentence;
 *   - a second Complete while the request is out sends nothing.
 *
 * Made-up data only (the repository is public).
 */
import type { PickRackOption } from '@stockpilot/core';
import { describe, expect, it, vi } from 'vitest';

import { screenCallback, screenFunction } from './__fixtures__/screen-functions';
import {
  chosenPickRacks,
  createCompleteGate,
  PICK_RACKS_SESSION_START,
  pickCompleteBody,
  pickCompleteRefusal,
  pickRacksReducer,
  racksByLine,
  racksOnScreen,
  type CompleteGate,
  type PickRackLine,
  type PickRacksEvent,
  type PickRacksSession,
} from './pick-racks';

const PICK = 'src/components/digital-pick.tsx';

const ORDER = '0f000000-0000-0000-0000-0000000000f1';
const LINE_A = '0f000000-0000-0000-0000-0000000000a1';
const ITEM_NOTEBOOK = '0f000000-0000-0000-0000-00000000aa01';
const RC_A = '0f000000-0000-0000-0000-00000000d0a1';
const RC_B = '0f000000-0000-0000-0000-00000000d0b1';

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

/** Notebook (line A, picking 5): RC-A holds 3, RC-B 6. */
const RACKS: PickRackOption[] = [
  opt({ locationId: RC_A, locationName: 'RC-A', quantity: 3, listOrder: 1, suggestedTake: 3 }),
  opt({ locationId: RC_B, locationName: 'RC-B', quantity: 6, listOrder: 2, suggestedTake: 2 }),
];
/** After another session took RC-B from 6 to 1. */
const RACKS_NOW = RACKS.map((o) => (o.locationId === RC_B ? { ...o, quantity: 1 } : o));

const PICK_LINES: PickRackLine[] = [{ id: LINE_A, itemId: ITEM_NOTEBOOK, itemName: 'Notebook', picking: 5 }];

/** The server's pick_rack_short, as api() throws it (the web's sentence, 409). */
function rackShort(): Error {
  return Object.assign(
    new Error('A rack you chose holds 1, less than the 5 you chose from it. Reload the page to see what it holds now.'),
    { status: 409, code: 'conflict', details: { reason: 'pick_rack_short', lineId: LINE_A, locationId: RC_B } },
  );
}

const FIRST_ALONE = 'Notebook: A rack you chose holds 1, less than the 5 you chose from it.';
const WITH_FRESH = `${FIRST_ALONE} The racks shown are up to date; choose again.`;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * The screen as it stands with RC-B chosen for the Notebook and the racks
 * read well once: the confirmation was shown and Complete picking tapped.
 * `racksReads` answers each read of the racks in turn.
 */
function pickScreen(opts: {
  transitionOrder: (orderId: string, body: unknown) => Promise<unknown>;
  racksReads: (() => Promise<PickRackOption[]>)[];
}) {
  let session: PickRacksSession = [
    { type: 'read_ok', options: RACKS },
    { type: 'choose', lineId: LINE_A, state: { mode: 'single', locationId: RC_B } },
  ].reduce<PickRacksSession>((s, e) => pickRacksReducer(s, e as PickRacksEvent), PICK_RACKS_SESSION_START);
  const dispatchRacks = (e: PickRacksEvent) => {
    session = pickRacksReducer(session, e);
  };

  const reads = [...opts.racksReads];
  const getPickRackOptions = vi.fn((_orderId: string) => {
    const next = reads.shift();
    if (!next) throw new Error('an unexpected read of the racks');
    return next();
  });
  const loadRacks = screenCallback<() => Promise<boolean>>(PICK, 'loadRacks', {
    racksRead: { current: 0 },
    getPickRackOptions,
    orderId: ORDER,
    dispatchRacks,
  });
  const completeGate = screenFunction<() => CompleteGate>(PICK, 'completeGate', {
    gateRef: { current: null },
    createCompleteGate,
  });

  const Alert = { alert: vi.fn() };
  const setCompleting = vi.fn();
  const landOn = vi.fn();
  const transitionOrder = vi.fn(opts.transitionOrder);
  const onCompleted = vi.fn();
  const rackChoice = session.choices;
  const complete = screenFunction<() => Promise<void>>(PICK, 'complete', {
    completeGate,
    lines: [{ id: LINE_A }],
    pickLines: () => PICK_LINES,
    chosenPickRacks,
    rackChoice,
    optionsByLine: racksByLine(racksOnScreen(session)),
    Alert,
    landOn,
    setCompleting,
    // Nothing typed and unsaved: the quantities were saved as they were typed.
    isDirty: () => false,
    clampFor: () => 0,
    qty: {},
    recordPickedLine: vi.fn(),
    setSaved: vi.fn(),
    transitionOrder,
    pickCompleteBody,
    dispatchRacks,
    onCompleted,
    orderId: ORDER,
    pickCompleteRefusal,
    loadRacks,
  });

  /** The alert's sentence, and what its OK does. */
  function alerted(): { title: string; message: string; ok: () => void } {
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = Alert.alert.mock.calls[0] as [string, string, { onPress: () => void }[]];
    return { title, message, ok: () => buttons[0]!.onPress() };
  }

  return {
    complete,
    completeGate,
    loadRacks,
    getPickRackOptions,
    transitionOrder,
    setCompleting,
    landOn,
    onCompleted,
    rackChoice,
    alerted,
    session: () => session,
  };
}

/** Busy ended, and Complete picking can be asked for again (the double-tap guard reopened). */
function expectReopened(screen: ReturnType<typeof pickScreen>) {
  expect(screen.setCompleting.mock.calls).toEqual([[true], [false]]);
  expect(screen.completeGate().phase).toBe('idle');
  expect(screen.completeGate().ask()).toBe(true);
}

describe('a refused Complete picking, run on the screen', () => {
  it('the re-read fails: the first sentence alone, busy ends, Complete can be tapped again', async () => {
    const screen = pickScreen({
      transitionOrder: () => Promise.reject(rackShort()),
      racksReads: [() => Promise.reject(new TypeError('Network request failed'))],
    });
    await screen.complete();

    expect(screen.transitionOrder).toHaveBeenCalledTimes(1);
    expect(screen.transitionOrder).toHaveBeenCalledWith(ORDER, {
      action: 'complete_picking',
      racks: [{ lineId: LINE_A, racks: [{ locationId: RC_B, quantity: 5 }] }],
    });
    expect(screen.getPickRackOptions).toHaveBeenCalledTimes(1);
    expect(screen.session().read).toBe('failed');
    const { title, message, ok } = screen.alerted();
    expect(title).toBe('Could not complete picking');
    expect(message).toBe(FIRST_ALONE);
    expect(message).not.toMatch(/up to date/);
    expect(screen.onCompleted).not.toHaveBeenCalled();
    expectReopened(screen);
    // OK lands on the refused rack of the Notebook's line.
    ok();
    expect(screen.landOn).toHaveBeenCalledWith({ lineId: LINE_A, on: 'racks', locationId: RC_B }, screen.rackChoice);
  });

  it('a newer read overtakes the re-read: the first sentence alone, though the overtaken read answered', async () => {
    const reread = deferred<PickRackOption[]>();
    const newer = deferred<PickRackOption[]>();
    const screen = pickScreen({
      transitionOrder: () => Promise.reject(rackShort()),
      racksReads: [() => reread.promise, () => newer.promise],
    });
    const completing = screen.complete();
    await vi.waitFor(() => expect(screen.getPickRackOptions).toHaveBeenCalledTimes(1));
    // A pull to refresh (or the connection coming back) reads the racks again
    // while Complete's re-read is still out.
    const pulled = screen.loadRacks();
    reread.resolve(RACKS_NOW);
    await completing;

    const { message } = screen.alerted();
    expect(message).toBe(FIRST_ALONE);
    expect(message).not.toMatch(/up to date/);
    expectReopened(screen);
    // The overtaken read changed nothing on screen; the newer one does.
    expect(screen.session().options).toEqual(RACKS);
    newer.resolve(RACKS_NOW);
    await expect(pulled).resolves.toBe(true);
    expect(screen.session().options).toEqual(RACKS_NOW);
  });

  it('the re-read answers and is still the newest: the whole sentence, and the racks shown are the new ones', async () => {
    const screen = pickScreen({
      transitionOrder: () => Promise.reject(rackShort()),
      racksReads: [() => Promise.resolve(RACKS_NOW)],
    });
    await screen.complete();

    expect(screen.alerted().message).toBe(WITH_FRESH);
    expect(screen.session().options).toEqual(RACKS_NOW);
    expectReopened(screen);
  });

  it('a second Complete while the request is out sends nothing; the guard reopens when it ends', async () => {
    const answer = deferred<unknown>();
    const screen = pickScreen({
      transitionOrder: () => answer.promise,
      racksReads: [() => Promise.reject(new TypeError('Network request failed'))],
    });
    const first = screen.complete();
    await screen.complete();
    expect(screen.transitionOrder).toHaveBeenCalledTimes(1);
    // The confirmation cannot open again while the request is out.
    expect(screen.completeGate().ask()).toBe(false);
    answer.reject(rackShort());
    await first;

    expect(screen.transitionOrder).toHaveBeenCalledTimes(1);
    expect(screen.alerted().message).toBe(FIRST_ALONE);
    expectReopened(screen);
  });
});
