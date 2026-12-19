import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The cadence helpers of the load tests (load-tests/k6/lib/cadence.js): pure
 * arithmetic with no k6 import, so it runs here. They decide how many
 * accounts each persona has, which account acts at which iteration, and how
 * many of the actions are stock writes. Made-up numbers only.
 */

const REPO_ROOT = path.resolve(__dirname, '../../../..');

type Cadence = {
  PERSONAS: readonly string[];
  HEADCOUNT_500: Record<string, number>;
  headcounts: (total: number, shares?: Record<string, number>) => Record<string, number>;
  parseHeadcounts: (text: string) => Record<string, number>;
  ratePerMinute: (accounts: number, cadenceS: number) => number;
  shuffledOrder: (n: number, seed: number, round: number) => number[];
  accountForIteration: (
    n: number,
    accounts: number,
    seed: number,
    roundBase: number,
  ) => { round: number; account: number };
  actionWeights: (
    base: Record<string, Record<string, number>>,
    persona: Record<string, number>,
    writeActions: string[],
    target: number,
  ) => { multiplier: number; weights: Record<string, Record<string, number>>; share: number };
  chooseAction: (weights: Record<string, number>, u: number) => string;
  uniform: (seed: number, a: number, b: number) => number;
  warehouseFor: (u: number, warehouses: number, hotShare: number | null) => number;
  restrictedWarehouse: (ordinal: number, warehouses: number) => number;
  roundsNeeded: (steps: Array<{ cadenceS: number; durationS: number }>, warmupS: number) => number;
};

async function load(): Promise<Cadence> {
  const file = path.join(REPO_ROOT, 'load-tests', 'k6', 'lib', 'cadence.js');
  return (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Cadence;
}

describe('load tests: cadence arithmetic', () => {
  it('has seven personas and the 500 head-count the plan names', async () => {
    const c = await load();
    expect(c.PERSONAS).toEqual([
      'owner',
      'admin',
      'manager',
      'staff',
      'staff_one_warehouse',
      'viewer',
      'viewer_one_warehouse',
    ]);
    expect(Object.values(c.HEADCOUNT_500).reduce((a, b) => a + b, 0)).toBe(500);
    expect(c.headcounts(500)).toEqual({
      owner: 5,
      admin: 25,
      manager: 60,
      staff: 120,
      staff_one_warehouse: 160,
      viewer: 80,
      viewer_one_warehouse: 50,
    });
  });

  it('scales the head-count to any total and keeps every persona', async () => {
    const c = await load();
    for (const total of [7, 10, 50, 150, 333, 1000]) {
      const h = c.headcounts(total);
      expect(Object.values(h).reduce((a, b) => a + b, 0), String(total)).toBe(total);
      for (const p of c.PERSONAS) expect(h[p]!, `${total} ${p}`).toBeGreaterThanOrEqual(1);
    }
    expect(() => c.headcounts(6)).toThrow(/at least 7/);
    expect(c.parseHeadcounts('1,2,3,4,5,6,7')).toEqual({
      owner: 1,
      admin: 2,
      manager: 3,
      staff: 4,
      staff_one_warehouse: 5,
      viewer: 6,
      viewer_one_warehouse: 7,
    });
    expect(() => c.parseHeadcounts('1,2,3')).toThrow(/seven/);
  });

  it('rate = accounts x 60 / cadence', async () => {
    const c = await load();
    expect(c.ratePerMinute(500, 30)).toBe(1000);
    expect(c.ratePerMinute(500, 10)).toBe(3000);
    expect(c.ratePerMinute(50, 30)).toBe(100);
  });

  it('every account acts exactly once per round, in a seeded shuffled order', async () => {
    const c = await load();
    const A = 50;
    const seen = new Map<number, number>();
    const firstRound: number[] = [];
    for (let n = 0; n < A * 5; n++) {
      const { round, account } = c.accountForIteration(n, A, 7, 0);
      expect(round).toBe(Math.floor(n / A));
      seen.set(account, (seen.get(account) ?? 0) + 1);
      if (round === 0) firstRound.push(account);
    }
    expect(seen.size).toBe(A);
    for (const [, n] of seen) expect(n).toBe(5);
    // A permutation, and not the identity; the next round differs.
    expect([...firstRound].sort((a, b) => a - b)).toEqual(Array.from({ length: A }, (_v, i) => i));
    expect(firstRound).not.toEqual(Array.from({ length: A }, (_v, i) => i));
    expect(c.shuffledOrder(A, 7, 1)).not.toEqual(c.shuffledOrder(A, 7, 0));
    // The same seed gives the same order; the round base moves the round.
    expect(c.shuffledOrder(A, 7, 0)).toEqual(c.shuffledOrder(A, 7, 0));
    expect(c.accountForIteration(3, A, 7, 4).round).toBe(4);
    expect(c.accountForIteration(A, A, 7, 4).round).toBe(5);
  });

  it('solves the weight multiplier so stock writes are the asked share of ACTIONS', async () => {
    const c = await load();
    const base = {
      staff: { items_list: 50, phone_lookup: 40, adjust_one: 5, pick_line: 3 },
      viewer: { items_list: 60, phone_lookup: 40 },
    };
    const persona = { staff: 0.6, viewer: 0.4 };
    for (const target of [0.1, 0.4]) {
      const r = c.actionWeights(base, persona, ['adjust_one', 'pick_line', 'receive_line'], target);
      expect(Math.abs(r.share - target)).toBeLessThan(0.0005);
      // A viewer has no stock write: its weights are left alone.
      expect(r.weights.viewer).toEqual(base.viewer);
    }
    // An impossible share is refused, not approximated.
    expect(() => c.actionWeights(base, { viewer: 1 }, ['adjust_one'], 0.1)).toThrow(/No persona/);
    expect(() => c.actionWeights(base, persona, ['adjust_one'], 0.7)).toThrow(/cannot reach/);
  });

  it('chooses an action by weight and a warehouse by hot share', async () => {
    const c = await load();
    const w = { a: 1, b: 3 };
    expect(c.chooseAction(w, 0)).toBe('a');
    expect(c.chooseAction(w, 0.24)).toBe('a');
    expect(c.chooseAction(w, 0.26)).toBe('b');
    expect(c.chooseAction(w, 0.999999)).toBe('b');
    // No hot share: even over the warehouses.
    const even = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) even[c.warehouseFor(c.uniform(1, i, 0), 4, null)]!++;
    for (const n of even) expect(Math.abs(n - 1000)).toBeLessThan(120);
    // A hot share of 0.7: the first warehouse gets about 70%, the others share the rest.
    const hot = [0, 0, 0, 0];
    for (let i = 0; i < 4000; i++) hot[c.warehouseFor(c.uniform(1, i, 0), 4, 0.7)]!++;
    expect(Math.abs(hot[0]! / 4000 - 0.7)).toBeLessThan(0.03);
    for (const n of hot.slice(1)) expect(Math.abs(n / 4000 - 0.1)).toBeLessThan(0.03);
  });

  it('spreads restricted accounts one per warehouse, evenly', async () => {
    const c = await load();
    const per = [0, 0, 0, 0];
    for (let k = 0; k < 160; k++) per[c.restrictedWarehouse(k, 4)]!++;
    expect(per).toEqual([40, 40, 40, 40]);
  });

  it('counts the rounds a run needs, warm-up and every step', async () => {
    const c = await load();
    // 30 s warm-up at the first cadence (30 s): 1 round, +1 for the ragged end.
    const n = c.roundsNeeded(
      [
        { cadenceS: 30, durationS: 300 },
        { cadenceS: 10, durationS: 120 },
      ],
      30,
    );
    // ceil(30/30)+1 + ceil(300/30)+1 + ceil(120/10)+1 = 2 + 11 + 13
    expect(n).toBe(26);
  });
});
