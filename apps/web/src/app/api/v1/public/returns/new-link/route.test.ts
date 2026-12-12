import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/v1/public/returns/new-link (docket S24): "Email me a new link".
 * POST only, the code in the body, no-store on every answer, ONE answer for
 * every code, nothing but the code read from the body, the limits fail closed,
 * everything that depends on the code runs after the answer.
 */

const newLinkRequestAllowed = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]): Promise<{ allowed: boolean; retryAfterSeconds?: number }> => ({ allowed: true })),
);
const processNewLinkRequest = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock('@/server/services/return-link-renewal', () => ({ newLinkRequestAllowed, processNewLinkRequest }));
const deferred = vi.hoisted(() => [] as Array<() => Promise<unknown>>);
vi.mock('@/server/services/lib/defer', () => ({ defer: (fn: () => Promise<unknown>) => deferred.push(fn) }));
const createAdminClient = vi.hoisted(() => vi.fn(() => ({ admin: true })));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient }));
vi.mock('server-only', () => ({}));

import * as routeModule from './route';
import { POST } from './route';

const TOKEN = 'AAAAAAAA-1111-4111-8111-111111111111';

function req(body: unknown, raw = false) {
  return new Request('https://test.local/api/v1/public/returns/new-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7' },
    body: raw ? (body as string) : JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  deferred.length = 0;
  newLinkRequestAllowed.mockImplementation(async () => ({ allowed: true }));
});

describe('POST /api/v1/public/returns/new-link', () => {
  it('is POST only: the code never rides in a URL', () => {
    expect(Object.keys(routeModule)).not.toContain('GET');
  });

  it('answers 202, no-store, with one body, and starts the work after the answer', async () => {
    const res = await POST(req({ token: TOKEN }));
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(processNewLinkRequest).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);
    await deferred[0]!();
    expect(processNewLinkRequest).toHaveBeenCalledWith({ admin: true }, TOKEN, { appUrl: expect.any(String) });
  });

  it('answers a malformed code exactly as it answers a real one, and asks nothing', async () => {
    const real = await (await POST(req({ token: TOKEN }))).json();
    deferred.length = 0;
    for (const bad of [{ token: 'not-a-uuid' }, {}, { token: 12 }, { token: null }]) {
      const res = await POST(req(bad));
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual(real);
    }
    expect(deferred).toHaveLength(0);
    expect(newLinkRequestAllowed).toHaveBeenCalledTimes(1);
  });

  it('reads nothing from the body but the code: an address, order id or name in it changes nothing', async () => {
    await POST(req({ token: TOKEN, email: 'someone@example.com', orderId: 'x', name: 'n', organizationId: 'o' }));
    await deferred[0]!();
    expect(processNewLinkRequest.mock.calls[0]).toEqual([{ admin: true }, TOKEN, { appUrl: expect.any(String) }]);
    expect(JSON.stringify(newLinkRequestAllowed.mock.calls)).not.toContain('someone@example.com');
  });

  it('a refusal for rate is 429 with Retry-After and starts nothing', async () => {
    newLinkRequestAllowed.mockImplementation(async () => ({ allowed: false, retryAfterSeconds: 90 }));
    const res = await POST(req({ token: TOKEN }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('90');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(deferred).toHaveLength(0);
  });

  it('counts by the address the request came from and by the code', async () => {
    await POST(req({ token: TOKEN }));
    expect(newLinkRequestAllowed).toHaveBeenCalledWith(TOKEN, '203.0.113.7');
  });

  it('a body that is not JSON is 400 and one that is too large is 413, both no-store', async () => {
    const bad = await POST(req('{nope', true));
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toBe('no-store');
    const big = await POST(req(JSON.stringify({ token: TOKEN, pad: 'x'.repeat(300_000) }), true));
    expect(big.status).toBe(413);
  });

  it('without a service key it still answers the same and sends nothing', async () => {
    createAdminClient.mockImplementationOnce(() => {
      throw new Error('no key');
    });
    const res = await POST(req({ token: TOKEN }));
    expect(res.status).toBe(202);
    expect(deferred).toHaveLength(0);
  });
});
