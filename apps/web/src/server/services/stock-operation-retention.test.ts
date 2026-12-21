import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The stock operation retention (F11-4, copied in shape from the retry key
 * retention): OFF unless STOCK_OPERATION_RETENTION_FLAG
 * is "on"; then purge_stock_operations() in a loop until a call removes fewer than
 * 5,000 rows, at most 20 calls and 20 s a run. A busy call (55P03) is tried
 * again 500 ms later; three in a row end the run. The function missing, or
 * its grant taken away, ends the run at once, reported as a warning. It never
 * throws.
 */

const h = vi.hoisted(() => ({
  env: { STOCK_OPERATION_RETENTION_FLAG: 'on' as string | undefined },
  rpc: vi.fn(),
  report: vi.fn(async () => undefined),
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: (fn: string, ...rest: unknown[]) => h.rpc(fn, ...rest) }),
}));

import { runStockOperationRetention } from './stock-operation-retention';

const answer = (deleted: number, by_type: Record<string, number> = {}) => ({
  data: { deleted, by_type },
  error: null,
});
const busy = { data: null, error: { code: '55P03', message: 'lock timeout' } };
const failure = (code: string) => ({ data: null, error: { code, message: 'text that is never reported' } });

beforeEach(() => {
  h.env.STOCK_OPERATION_RETENTION_FLAG = 'on';
  h.rpc.mockReset();
  h.report.mockClear();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function run() {
  const pending = runStockOperationRetention();
  await vi.runAllTimersAsync();
  return pending;
}

describe('the flag (default off)', () => {
  it.each([undefined, '', 'off', 'OFF', 'true', '1', 'yes', 'onn', 'no'])(
    '"%s" never calls the database',
    async (flag) => {
      h.env.STOCK_OPERATION_RETENTION_FLAG = flag;
      const r = await run();
      expect(r).toMatchObject({ enabled: false, ok: true, deleted: 0, calls: 0, stop: null });
      expect(h.rpc).not.toHaveBeenCalled();
      expect(h.report).not.toHaveBeenCalled();
    },
  );
  it.each(['on', 'ON', ' On '])('"%s" turns it on', async (flag) => {
    h.env.STOCK_OPERATION_RETENTION_FLAG = flag;
    h.rpc.mockResolvedValueOnce(answer(0));
    expect((await run()).enabled).toBe(true);
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });
});

describe('the loop', () => {
  it('one call when under 5,000, with counts by scope', async () => {
    h.rpc.mockResolvedValueOnce(answer(12, { quick_adjust: 10, other_type: 2 }));
    expect(await run()).toEqual({
      enabled: true,
      ok: true,
      deleted: 12,
      byType: { quick_adjust: 10, other_type: 2 },
      calls: 1,
      stoppedEarly: false,
      stop: null,
      failed: false,
    });
    expect(h.rpc).toHaveBeenCalledWith('purge_stock_operations');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('calls again while a call removes 5,000, stops at the first under', async () => {
    h.rpc
      .mockResolvedValueOnce(answer(5000, { quick_adjust: 5000 }))
      .mockResolvedValueOnce(answer(5000, { quick_adjust: 4000, other_type: 1000 }))
      .mockResolvedValueOnce(answer(7, { other_type: 7 }));
    expect(await run()).toMatchObject({
      deleted: 10007,
      byType: { quick_adjust: 9000, other_type: 1007 },
      calls: 3,
      stoppedEarly: false,
    });
  });

  it('stops after 20 calls (100,000 rows), reported once as a warning', async () => {
    h.rpc.mockResolvedValue(answer(5000));
    const r = await run();
    expect(h.rpc).toHaveBeenCalledTimes(20);
    expect(r).toMatchObject({ deleted: 100000, calls: 20, stoppedEarly: true, stop: 'call_limit' });
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith(expect.any(Error), {
      tag: 'cron.stock-operation-retention',
      level: 'warning',
      extra: { calls: 20, deleted: 100000, stop: 'call_limit' },
    });
  });

  it('starts no call after 20 s into the run', async () => {
    h.rpc.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 7_000));
      return answer(5000);
    });
    const r = await run();
    expect(h.rpc).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ deleted: 15000, calls: 3, stop: 'time_limit' });
  });
});

describe('a busy table (55P03)', () => {
  it('is tried again 500 ms later, not sooner', async () => {
    h.rpc.mockResolvedValueOnce(busy).mockResolvedValueOnce(answer(3));
    const pending = runStockOperationRetention();
    await vi.advanceTimersByTimeAsync(499);
    expect(h.rpc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.rpc).toHaveBeenCalledTimes(2);
    expect(await pending).toMatchObject({ deleted: 3, calls: 2, stoppedEarly: false });
  });
  it('three in a row end the run, reported', async () => {
    h.rpc.mockResolvedValueOnce(answer(5000)).mockResolvedValue(busy);
    const r = await run();
    expect(h.rpc).toHaveBeenCalledTimes(4);
    expect(r).toMatchObject({ deleted: 5000, stop: 'busy', ok: true });
    expect(h.report).toHaveBeenCalledTimes(1);
  });
  it('a success between busy calls starts the count again', async () => {
    h.rpc
      .mockResolvedValueOnce(busy).mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(answer(5000))
      .mockResolvedValueOnce(busy).mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(answer(1));
    expect(await run()).toMatchObject({ deleted: 5001, calls: 6, stop: null });
  });
});

describe('the function missing, or its grant taken away', () => {
  it.each(['42883', 'PGRST202'])('%s ends the run at once, reported', async (code) => {
    h.rpc.mockResolvedValue(failure(code));
    const r = await run();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, stop: 'missing', failed: false });
    expect(h.report).toHaveBeenCalledWith(expect.any(Error), {
      tag: 'cron.stock-operation-retention',
      level: 'warning',
      extra: { calls: 1, deleted: 0, stop: 'missing', code },
    });
  });
  it('42501 ends the run at once, reported', async () => {
    h.rpc.mockResolvedValue(failure('42501'));
    const r = await run();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, stop: 'not_allowed' });
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});

describe('errors never throw', () => {
  it('reports the code only', async () => {
    h.rpc.mockResolvedValue(failure('XX000'));
    const r = await run();
    expect(r).toMatchObject({ ok: false, failed: true });
    const [err] = h.report.mock.calls[0] as unknown as [Error];
    expect(err.message).toBe('purge_stock_operations failed (XX000)');
    expect(JSON.stringify(h.report.mock.calls)).not.toContain('never reported');
  });
  it.each([{}, { deleted: -1 }, { deleted: '5' }])('an answer without its count (%j) is an error', async (data) => {
    h.rpc.mockResolvedValue({ data, error: null });
    expect((await run()).failed).toBe(true);
  });
  it('a thrown call is reported, not thrown', async () => {
    h.rpc.mockRejectedValue(new Error('network'));
    expect((await run()).failed).toBe(true);
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});

describe('the limits are the ones written down', () => {
  const src = readFileSync(path.join(__dirname, 'stock-operation-retention.ts'), 'utf8');
  it('pins the numbers in the source', () => {
    expect(src).toContain('const PURGE_BATCH = 5000;');
    expect(src).toContain('const MAX_CALLS = 20;');
    expect(src).toContain('const RUN_BUDGET_MS = 20_000;');
    expect(src).toContain('const BUSY_RETRY_MS = 500;');
    expect(src).toContain('const BUSY_STOP_AFTER = 3;');
  });
  it('calls only purge_stock_operations and reads no table', () => {
    expect([...src.matchAll(/\.rpc\('([a-z_]+)'/g)].map((m) => m[1])).toEqual(['purge_stock_operations']);
    expect(src).not.toMatch(/\.from\(/);
  });
  it('takes no cron entry of its own: vercel.json is unchanged by it', () => {
    const cfg = readFileSync(path.resolve(__dirname, '../../../vercel.json'), 'utf8');
    expect(cfg).not.toContain('stock-operation-retention');
  });
});
