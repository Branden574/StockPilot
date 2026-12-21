import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The daily purge answers as before, and carries the retry key retention (S105) after it without ever being failed by it. */
const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret-for-tests' as string | undefined },
  rpc: vi.fn(),
  retention: vi.fn(),
  stockRetention: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: h.rpc }) }));
vi.mock('@/server/services/retry-key-retention', () => ({ runRetryKeyRetention: () => h.retention() }));
vi.mock('@/server/services/stock-operation-retention', () => ({
  runStockOperationRetention: () => h.stockRetention(),
}));
vi.mock('@/server/lib/api-error-response', () => ({
  internalErrorResponse: () => new Response(JSON.stringify({ error: 'internal_error' }), { status: 500 }),
}));

import * as route from './route';

const req = (auth = 'Bearer cron-secret-for-tests') =>
  new Request('https://app.example.com/api/cron/purge-ai-chat-history', { headers: { authorization: auth } });
const OFF = { enabled: false, ok: true, deleted: 0, calls: 0, stop: null };

beforeEach(() => {
  h.rpc.mockReset();
  h.retention.mockReset();
  h.retention.mockResolvedValue(OFF);
  h.stockRetention.mockReset();
  h.stockRetention.mockResolvedValue(OFF);
  h.env.CRON_SECRET = 'cron-secret-for-tests';
});

describe('purge-ai-chat-history with the retry key retention', () => {
  it('refuses without the secret, before any call', async () => {
    expect((await route.GET(req('Bearer nope'))).status).toBe(401);
    h.env.CRON_SECRET = undefined;
    expect((await route.GET(req())).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.retention).not.toHaveBeenCalled();
    expect(h.stockRetention).not.toHaveBeenCalled();
  });
  it('has a 60 s limit', () => expect(route.maxDuration).toBe(60));
  it('answers its own count and the retention counts only', async () => {
    h.rpc.mockResolvedValue({ data: 4, error: null });
    h.retention.mockResolvedValue({ ...OFF, enabled: true, deleted: 9, calls: 1, byScope: { receipt: 9 } });
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      deleted: 4,
      retryKeys: { enabled: true, ok: true, deleted: 9, calls: 1, stop: null },
      stockOperations: { enabled: false, ok: true, deleted: 0, calls: 0, stop: null },
    });
  });
  it('carries the stock operation retention counts after the retry key retention, never failing the job', async () => {
    h.rpc.mockResolvedValue({ data: 1, error: null });
    h.stockRetention.mockResolvedValue({ ...OFF, enabled: true, ok: false, deleted: 3, calls: 2, stop: 'busy' });
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).stockOperations).toEqual({ enabled: true, ok: false, deleted: 3, calls: 2, stop: 'busy' });
  });
  it('runs the retention only after its own purge succeeded', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect((await route.GET(req())).status).toBe(500);
    expect(h.retention).not.toHaveBeenCalled();
    expect(h.stockRetention).not.toHaveBeenCalled();
  });
});
