import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * B96 site 2: why the phone may send a queued stock adjustment again when it
 * meets the "warehouse access could not be read" answer
 * (core isAdjustAccessUnreadable, used by apps/mobile adjust-outbox.ts).
 *
 * The phone reads that 409 as "nothing was written", so two facts must stay
 * true of InventoryService.adjustStock, and this guard pins both at source
 * level: the answer is thrown before the adjust_stock RPC, and nothing else in
 * the method throws a retryable conflict.
 */
const src = readFileSync(path.resolve(__dirname, 'inventory.ts'), 'utf8');
const start = src.indexOf('  async adjustStock(input: AdjustStockInput');
const end = src.indexOf('  async adjustStockByHand(');
const body = src.slice(start, end);

describe('adjustStock: the retryable access answer is thrown before any write', () => {
  it('finds the method', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
  });

  it('throws it exactly once, and before the adjust_stock RPC', () => {
    const answers = [...body.matchAll(/retryable: true/g)];
    expect(answers).toHaveLength(1);
    const rpc = body.indexOf("rpc('adjust_stock'");
    expect(rpc).toBeGreaterThan(0);
    expect(answers[0]?.index ?? Number.POSITIVE_INFINITY).toBeLessThan(rpc);
    expect(body.indexOf("reason: 'failed'")).toBeLessThan(rpc);
  });

  it('is the only conflict the method throws', () => {
    expect([...body.matchAll(/new ServiceError\('conflict'/g)]).toHaveLength(1);
  });
});
