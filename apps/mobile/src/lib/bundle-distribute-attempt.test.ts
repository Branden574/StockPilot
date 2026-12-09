import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { screenFunction } from './__fixtures__/screen-functions';
import {
  distributeKeyFor,
  distributeNotSavedAlert,
  distributeQueuedAlert,
  distributeSignature,
  type DistributeKey,
} from './bundle-distribute-attempt';
import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  HAND_OUT_EVENT_TAKEN,
  eventFollowUpAfterRefusal,
} from './bundle-hand-out-events';
import { OutboxOwnerUnknownError, OutboxWorkspaceLoadingError } from './outbox-scope';
import { reportPhoneSaveFailure } from './phone-save-report';

/**
 * docket B10, integrator decision 2: the outbox now refuses a new row while
 * the saved workspace is another account's (OutboxWorkspaceLoadingError), and
 * every enqueue caller says the refusal in the outbox's own sentence. The
 * Distribute screen let the refusal escape (an unhandled rejection: nothing
 * said), and a person who tried again sent a NEW idempotency key, so a first
 * try that had reached the server was distributed twice. Its distribute() is
 * RUN here from the screen's source (screen-functions.ts).
 */

const LOADING = 'Your workspace is still loading. Try again in a moment.';

// reportPhoneSaveFailure runs for real; only Sentry itself is stood in for.
const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('./sentry', () => ({ Sentry: sentry }));

describe('one distribution, one key', () => {
  const req = { bundleId: 'b1', quantity: 2, warehouseId: 'w1', allowShortage: false };

  it("the signature is what the server's idempotency check compares", () => {
    const same = distributeSignature({ ...req });
    expect(distributeSignature(req)).toBe(same);
    for (const other of [
      { ...req, bundleId: 'b2' },
      { ...req, quantity: 3 },
      { ...req, warehouseId: 'w2' },
      { ...req, allowShortage: true },
    ]) {
      expect(distributeSignature(other)).not.toBe(same);
    }
  });

  it('the kept key is used again for the same request; another request mints a new one', () => {
    const mint = vi.fn(() => 'fresh');
    const kept: DistributeKey = { signature: distributeSignature(req), key: 'kept' };
    expect(distributeKeyFor(kept, distributeSignature(req), mint)).toBe(kept);
    expect(mint).not.toHaveBeenCalled();
    const other = distributeSignature({ ...req, quantity: 3 });
    expect(distributeKeyFor(kept, other, mint)).toEqual({ signature: other, key: 'fresh' });
    expect(distributeKeyFor(null, other, mint)).toEqual({ signature: other, key: 'fresh' });
  });

  it("the alert names the connection failure and the outbox's sentence, never the store's raw text", () => {
    const offline = new Error('Network request failed');
    expect(distributeNotSavedAlert(offline, new OutboxWorkspaceLoadingError())).toEqual({
      title: 'Could not save offline',
      message: `Couldn't reach the server, and the distribution could not be saved on this phone: ${LOADING}`,
    });
    expect(distributeNotSavedAlert(offline, new OutboxOwnerUnknownError()).message).toMatch(
      /No signed-in account to queue this change for\. Sign in and try again\.$/,
    );
    expect(distributeNotSavedAlert(null, new Error('SQLITE_FULL')).message).toBe(
      "Couldn't reach the server, and the distribution could not be saved on this phone: This phone could not save it. Try again.",
    );
  });
});

describe('the Distribute screen (app/bundles/[id].tsx) when the queue refuses', () => {
  const SCREEN = 'app/bundles/[id].tsx';

  /** api()'s refusal, as the screen tells it apart (status only). */
  class ApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  }

  // One screen visit: the ref survives re-renders, each render builds a new
  // distribute() over the quantity typed at that moment.
  let keptKey: { current: DistributeKey | null };
  let minted: number;
  let qty: string;
  let handOut: { missing: boolean; fields: Record<string, unknown> };
  const askAboutEvent = vi.fn();
  const api = vi.fn();
  const enqueue = vi.fn();
  const alert = vi.fn();
  const setBusy = vi.fn();
  const syncNow = vi.fn();

  beforeEach(() => {
    keptKey = { current: null };
    minted = 0;
    qty = '2';
    handOut = { missing: false, fields: {} };
    for (const fn of [askAboutEvent, api, enqueue, alert, setBusy, syncNow, sentry.captureException]) {
      fn.mockReset();
    }
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function distribute(): Promise<void> {
    return screenFunction<() => Promise<void>>(SCREEN, 'distribute', {
      bundle: { id: 'bundle-1' },
      preview: { hasShortage: false, totalShortageUnits: 0 },
      warehouseId: 'wh-1',
      qty,
      Alert: { alert },
      distributeSignature,
      distributeKeyFor,
      distributeNotSavedAlert,
      distributeQueuedAlert,
      keptKey,
      newIdempotencyKey: () => `key-${++minted}`,
      setBusy,
      api,
      ApiError,
      router: { back: vi.fn() },
      enqueue,
      syncNow,
      reportPhoneSaveFailure,
      // One account and workspace throughout (a change is gated-lists-keyed.test.ts).
      shownForRef: { current: 'user-a:org-a' },
      // B162: what the event question says about this request, and the words.
      handOut,
      HAND_OUT_EVENT_CHOICE_REQUIRED,
      eventFollowUpAfterRefusal,
      askAboutEvent,
      setEventChoice: vi.fn(),
      loadKitEvents: vi.fn(),
    })();
  }

  const sentKeys = () =>
    api.mock.calls.map(
      ([, opts]) => (opts as { body: { idempotencyKey: string } }).body.idempotencyKey,
    );
  const queuedKeys = () =>
    enqueue.mock.calls.map(([, , opts]) => (opts as { idempotencyKey: string }).idempotencyKey);

  it("server not reached and the queue refused: said in the outbox's sentence, never left unhandled", async () => {
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockRejectedValueOnce(new OutboxWorkspaceLoadingError());

    await expect(distribute()).resolves.toBeUndefined();

    expect(alert.mock.calls).toEqual([
      [
        'Could not save offline',
        `Couldn't reach the server, and the distribution could not be saved on this phone: ${LOADING}`,
      ],
    ]);
    expect(setBusy.mock.calls.at(-1)).toEqual([false]);
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('trying the same distribution again sends the same key, so the server makes it once', async () => {
    api.mockRejectedValueOnce(new Error('The request timed out'));
    enqueue.mockRejectedValueOnce(new OutboxWorkspaceLoadingError());
    await distribute();

    // A moment later: still no answer, and now the queue takes it.
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockResolvedValueOnce({ id: 1, idempotencyKey: 'key-1' });
    await distribute();

    expect(sentKeys()).toEqual(['key-1', 'key-1']);
    expect(queuedKeys()).toEqual(['key-1', 'key-1']);
    expect(alert.mock.calls.at(-1)?.[0]).toBe('Queued');
    // Queued: the next tap is a new distribution.
    expect(keptKey.current).toBeNull();
  });

  it('queued: a plain sentence, with none of the library\'s own words in it (B170 row 3)', async () => {
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockResolvedValueOnce({ id: 1, idempotencyKey: 'key-1' });
    await distribute();
    expect(alert.mock.calls.at(-1)?.slice(0, 2)).toEqual([
      'Queued',
      "Couldn't reach the server. The distribution is saved locally and will sync when you're back online.",
    ]);
  });

  it('a different quantity is a different distribution: a new key', async () => {
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockRejectedValueOnce(new OutboxWorkspaceLoadingError());
    await distribute();

    qty = '3';
    api.mockResolvedValueOnce({ ok: true });
    await distribute();

    expect(sentKeys()).toEqual(['key-1', 'key-2']);
  });

  it('sent, or refused by the server: the next tap mints a new key and nothing is queued for a refusal', async () => {
    api.mockResolvedValueOnce({ ok: true });
    await distribute();
    expect(keptKey.current).toBeNull();

    api.mockRejectedValueOnce(new ApiError(409, 'Not enough stock'));
    await distribute();
    expect(keptKey.current).toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
    expect(alert.mock.calls.at(-1)).toEqual(['Could not distribute', 'Not enough stock']);

    expect(sentKeys()).toEqual(['key-1', 'key-2']);
  });

  it("a store failure while queueing is reported to the team; the outbox's refusal is not", async () => {
    const disk = new Error('SQLITE_FULL: database or disk is full');
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockRejectedValueOnce(disk);
    await distribute();
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).toHaveBeenCalledWith(disk, {
      tags: { area: 'bundle.distribute.queue' },
    });
    expect(alert.mock.calls.at(-1)?.[1]).toMatch(/This phone could not save it\. Try again\.$/);

    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockRejectedValueOnce(new OutboxWorkspaceLoadingError());
    await distribute();
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });
});

describe('the Distribute screen and the event question (B162)', () => {
  const SCREEN = 'app/bundles/[id].tsx';
  const SENTENCE =
    'An open event names this kit from this warehouse. Pick the event, or choose Not for an event. Nothing was distributed.';

  class ApiError extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  }

  const api = vi.fn();
  const enqueue = vi.fn();
  const alert = vi.fn();
  const askAboutEvent = vi.fn();
  const setEventChoice = vi.fn();
  const loadKitEvents = vi.fn();
  let keptKey: { current: DistributeKey | null };
  let minted: number;

  beforeEach(() => {
    keptKey = { current: null };
    minted = 0;
    for (const fn of [api, enqueue, alert, askAboutEvent, setEventChoice, loadKitEvents]) fn.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function distribute(handOut: { missing: boolean; fields: Record<string, unknown> }) {
    return screenFunction<() => Promise<void>>(SCREEN, 'distribute', {
      bundle: { id: 'bundle-1' },
      preview: { hasShortage: false, totalShortageUnits: 0 },
      warehouseId: 'wh-1',
      qty: '2',
      Alert: { alert },
      distributeSignature,
      distributeKeyFor,
      distributeNotSavedAlert,
      distributeQueuedAlert,
      keptKey,
      newIdempotencyKey: () => `key-${++minted}`,
      setBusy: vi.fn(),
      api,
      ApiError,
      router: { back: vi.fn() },
      enqueue,
      syncNow: vi.fn(),
      reportPhoneSaveFailure,
      shownForRef: { current: 'user-a:org-a' },
      handOut,
      HAND_OUT_EVENT_CHOICE_REQUIRED: SENTENCE,
      eventFollowUpAfterRefusal: (m: string) => (m === SENTENCE ? 'ask' : eventFollowUpAfterRefusal(m)),
      askAboutEvent,
      setEventChoice,
      loadKitEvents,
    })();
  }

  const body = () => (api.mock.calls[0]?.[1] as { body: Record<string, unknown> }).body;

  it('asked and nothing chosen: says the sentence and sends nothing', async () => {
    await distribute({ missing: true, fields: {} });
    expect(alert.mock.calls).toEqual([['Could not distribute', SENTENCE]]);
    expect(api).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('sends the event chosen with the request', async () => {
    api.mockResolvedValueOnce({ ok: true });
    await distribute({ missing: false, fields: { scheduleEventId: 'e1', notForAnEvent: false } });
    expect(body()).toMatchObject({ scheduleEventId: 'e1', notForAnEvent: false, quantity: 2 });
  });

  it('queues the same event choice when the server cannot be reached', async () => {
    api.mockRejectedValueOnce(new Error('Network request failed'));
    enqueue.mockResolvedValueOnce({ id: 1 });
    await distribute({ missing: false, fields: { notForAnEvent: true } });
    expect(enqueue.mock.calls[0]?.[1]).toMatchObject({ notForAnEvent: true, quantity: 2 });
  });

  it('another event is another request: a new key', async () => {
    api.mockRejectedValue(new Error('Network request failed'));
    enqueue.mockRejectedValue(new OutboxWorkspaceLoadingError());
    await distribute({ missing: false, fields: { scheduleEventId: 'e1', notForAnEvent: false } });
    await distribute({ missing: false, fields: { scheduleEventId: 'e1', notForAnEvent: false } });
    await distribute({ missing: false, fields: { scheduleEventId: 'e2', notForAnEvent: false } });
    const keys = api.mock.calls.map(([, o]) => (o as { body: { idempotencyKey: string } }).body.idempotencyKey);
    expect(keys).toEqual(['key-1', 'key-1', 'key-2']);
  });

  it('the server\'s own sentence turns the question on and nothing is queued', async () => {
    api.mockRejectedValueOnce(new ApiError(400, SENTENCE));
    await distribute({ missing: false, fields: { notForAnEvent: false } });
    expect(alert.mock.calls.at(-1)).toEqual(['Could not distribute', SENTENCE]);
    expect(askAboutEvent).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('N50: "already has its hand-out" clears the choice and reads the events again', async () => {
    api.mockRejectedValueOnce(new ApiError(409, HAND_OUT_EVENT_TAKEN));
    await distribute({ missing: false, fields: { scheduleEventId: 'e1', notForAnEvent: false } });
    expect(alert.mock.calls.at(-1)).toEqual(['Could not distribute', HAND_OUT_EVENT_TAKEN]);
    expect(setEventChoice).toHaveBeenCalledWith(null);
    expect(loadKitEvents).toHaveBeenCalledTimes(1);
    expect(askAboutEvent).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('another refusal does not turn the question on', async () => {
    api.mockRejectedValueOnce(new ApiError(409, 'Not enough stock'));
    await distribute({ missing: false, fields: { notForAnEvent: false } });
    expect(askAboutEvent).not.toHaveBeenCalled();
  });
});

describe('the kit page clears the event choice when the warehouse changes (B162)', () => {
  it('a different warehouse starts with nothing chosen', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/bundles/[id].tsx', 'utf8');
    expect(src).toContain('if (next !== warehouseId) setEventChoice(null);');
    expect(src).toContain('onPress={() => chooseWarehouse(w.id)}');
    expect(src).not.toContain('onPress={() => setWarehouseId(w.id)}');
  });
});
