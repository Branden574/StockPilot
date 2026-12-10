import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT_CHECK_MIN_INTERVAL_MS,
  askForSetUpRead,
  askForSetUpReadOnRefusal,
  noteKeptRefusal,
  registerAccountCheck,
  registerSetUpInputsSource,
  requestAccountCheck,
  requestSetUpInputsRead,
  resetSetUpInputsForTests,
  SET_UP_ASK_MIN_INTERVAL_MS,
  SET_UP_READ_MIN_INTERVAL_MS,
  setUpInputsReadInFlight,
} from './set-up-inputs';

/**
 * N62: the "ask for a read at most once per interval" guards keep the time of
 * the last ask in memory. They must measure the interval on a clock the
 * phone's clock setting cannot move (monotonic-clock.ts), as the account
 * check already does: a clock set back must not stop every ask until the
 * clock passes the old time, and a clock set forward must not let a second
 * ask through early.
 *
 * Fake timers: advanceTimersByTime moves both clocks (time really passes);
 * setSystemTime moves only the wall clock (the phone's clock was changed).
 */

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getAllKeys: async () => [...items.keys()],
    getItem: async (k: string) => items.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      items.set(k, v);
    },
  };
}

const T0 = new Date('2026-12-01T12:00:00Z').getTime();
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  resetSetUpInputsForTests();
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  resetSetUpInputsForTests();
});

async function registered() {
  const read = vi.fn(async () => undefined);
  await registerSetUpInputsSource({ storage: memoryStorage(), read });
  return read;
}

/** Each way the queue and the routes ask, with what the phone does by default. */
const askers: [string, () => void, number][] = [
  [
    'a held row (requestSetUpInputsRead)',
    () => requestSetUpInputsRead(),
    SET_UP_READ_MIN_INTERVAL_MS,
  ],
  [
    'a kept refusal (noteKeptRefusal)',
    (() => {
      let n = 0;
      return () => noteKeptRefusal('u1', 'org', `row-${(n += 1)}`);
    })(),
    SET_UP_READ_MIN_INTERVAL_MS,
  ],
  ['a route ask (askForSetUpRead)', () => askForSetUpRead(), SET_UP_ASK_MIN_INTERVAL_MS],
  [
    "a route's 403 mfa_required (askForSetUpReadOnRefusal)",
    () => askForSetUpReadOnRefusal(403, { reason: 'mfa_required' }),
    SET_UP_ASK_MIN_INTERVAL_MS,
  ],
];

describe('the read throttles with the phone clock changed (N62)', () => {
  it.each(askers)(
    '%s: after a clock set back, the next ask goes once the interval has really passed',
    async (_name, ask, interval) => {
      const read = await registered();
      ask();
      await setUpInputsReadInFlight();
      expect(read).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(interval);
      vi.setSystemTime(T0 - DAY); // the phone's clock set back a day
      ask();
      await setUpInputsReadInFlight();
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it.each(askers)(
    '%s: a clock set back before the interval has passed lets nothing through early',
    async (_name, ask, interval) => {
      const read = await registered();
      ask();
      await setUpInputsReadInFlight();
      vi.advanceTimersByTime(interval - 1);
      vi.setSystemTime(T0 - DAY);
      ask();
      await setUpInputsReadInFlight();
      expect(read).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      ask();
      await setUpInputsReadInFlight();
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it.each(askers)(
    '%s: a clock set forward does not let a second ask through early',
    async (_name, ask) => {
      const read = await registered();
      ask();
      await setUpInputsReadInFlight();
      vi.setSystemTime(T0 + DAY); // the phone's clock set forward a day, no time passed
      ask();
      await setUpInputsReadInFlight();
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it('the account check (already monotonic) behaves the same: set back, then the interval passes', async () => {
    const check = vi.fn(async () => undefined);
    registerAccountCheck(check);
    requestAccountCheck();
    await Promise.resolve();
    await Promise.resolve();
    expect(check).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + DAY);
    requestAccountCheck();
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(ACCOUNT_CHECK_MIN_INTERVAL_MS);
    vi.setSystemTime(T0 - DAY);
    requestAccountCheck();
    expect(check).toHaveBeenCalledTimes(2);
  });
});
