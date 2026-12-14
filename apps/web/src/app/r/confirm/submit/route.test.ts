import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

/**
 * POST /r/confirm/submit is the ONLY place the public order-request
 * confirmation token may be consumed (the GET page renders a
 * click-through form; see page.test.tsx). This suite pins:
 *   - the happy path calls the 0108 RPC with the sha256 of the token
 *     (plaintext never leaves the process) and lands on ?done=,
 *   - a re-POST of a consumed token (RPC → null) lands on the
 *     already-used panel via ?e=1, never a 5xx,
 *   - malformed input short-circuits before any admin client work,
 *   - the route exports no GET — a scanner following the form URL gets
 *     a 405, not a consumption path,
 *   - the request's support-ticket event (public_request.created) is
 *     recorded by the confirm that moves it, once, in the organization the
 *     confirm function answered (S70).
 */

const adminHolder = { client: null as unknown };
const createAdminClientMock = vi.fn(() => adminHolder.client);
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => createAdminClientMock(),
}));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

const { checkRateLimit } = vi.hoisted(() => ({
  checkRateLimit: vi.fn(async (..._args: unknown[]) => ({
    allowed: true,
    count: 1,
    resetAt: Date.now() + 60_000,
  })),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit }));

import * as route from './route';

const ID = '11111111-2222-3333-4444-555555555555';
const TOKEN = 'ab'.repeat(32);

function buildPost(fields: Record<string, string>, ip: string | null = '203.0.113.7') {
  return new Request('https://test.local/r/confirm/submit', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(ip ? { 'x-real-ip': ip } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  }) as unknown as Parameters<typeof route.POST>[0];
}

const REQUESTER = { requester_email: 'jane@school.example', requester_name: 'Jane Teacher' };

function wireRpc(result: string | null): SupabaseStub {
  const stub = makeSupabaseStub({
    'rpc:confirm_public_order_request': { data: result, error: null },
    'order_requests.select': { data: REQUESTER, error: null },
    'rpc:publish_outbox': { data: 'event-1', error: null },
  });
  adminHolder.client = stub.client;
  return stub;
}

/** The publish_outbox calls the stub saw (the export-event helper's one write). */
function events(stub: SupabaseStub) {
  return stub.rpcCalls.filter((c) => c.name === 'publish_outbox');
}

describe('POST /r/confirm/submit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminHolder.client = null;
  });

  it('consumes the token via the RPC (hashed, never plaintext) and redirects to the success state', async () => {
    const stub = wireRpc('org-1');

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
    expect(stub.rpcCalls.filter((c) => c.name === 'confirm_public_order_request')).toEqual([
      {
        name: 'confirm_public_order_request',
        args: {
          p_id: ID,
          p_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
        },
      },
    ]);
  });

  it('redirects a consumed/expired token to the already-used panel, not an error', async () => {
    const stub = wireRpc(null); // second POST: RPC finds no pending row

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://test.local/r/confirm?e=1');
    expect(events(stub)).toEqual([]);
    expect(stub.fromCalls).toEqual([]);
  });

  it('rejects malformed params before touching the admin client', async () => {
    const res = await route.POST(buildPost({ id: 'nope', t: 'short' }));

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://test.local/r/confirm?e=1');
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it('exports no GET handler — the token cannot be consumed by a link fetch', () => {
    expect('GET' in route).toBe(false);
  });
});

describe('POST /r/confirm/submit: the support-ticket event (S70)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminHolder.client = null;
  });

  const EVENT = {
    p_org_id: 'org-1',
    p_topic: 'public_request.created',
    p_aggregate_type: 'order_request',
    p_aggregate_id: ID,
    p_payload: {
      orderRequestId: ID,
      requesterEmail: 'jane@school.example',
      requesterName: 'Jane Teacher',
      status: 'pending_approval',
    },
    p_dedupe_key: `public_request.created:${ID}`,
  };

  it('a confirm that moves the request records the event once, after the confirm, in the organization it answered', async () => {
    const stub = wireRpc('org-1');

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
    const names = stub.rpcCalls.map((c) => c.name);
    expect(names).toEqual(['confirm_public_order_request', 'publish_outbox']);
    expect(events(stub)).toEqual([{ name: 'publish_outbox', args: EVENT }]);
    // The requester is read from the confirmed request, in its organization.
    const read = stub.chainArgs.get('order_requests.select') ?? [];
    expect(read).toContainEqual(['organization_id', 'org-1']);
    expect(read).toContainEqual(['id', ID]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a second click on the same link records nothing more', async () => {
    // The confirm function moves a request once: the first click gets its
    // organization, every later click null (the token is used).
    let confirmed = false;
    const stub = makeSupabaseStub({
      'rpc:confirm_public_order_request': () => {
        const answer = confirmed ? null : 'org-1';
        confirmed = true;
        return { data: answer, error: null };
      },
      'order_requests.select': { data: REQUESTER, error: null },
      'rpc:publish_outbox': { data: 'event-1', error: null },
    });
    adminHolder.client = stub.client;

    const first = await route.POST(buildPost({ id: ID, t: TOKEN }));
    const second = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(first.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
    expect(second.headers.get('location')).toBe('https://test.local/r/confirm?e=1');
    expect(events(stub)).toEqual([{ name: 'publish_outbox', args: EVENT }]);
  });

  it('a repeated write for the same request carries the same dedupe key, and the first event stands', async () => {
    // publish_outbox keeps the first event per (organization, dedupe key) and
    // answers null for a repeat (0341: on conflict do nothing).
    let published = false;
    const stub = makeSupabaseStub({
      'rpc:confirm_public_order_request': { data: 'org-1', error: null },
      'order_requests.select': { data: REQUESTER, error: null },
      'rpc:publish_outbox': () => {
        const answer = published ? null : 'event-1';
        published = true;
        return { data: answer, error: null };
      },
    });
    adminHolder.client = stub.client;

    await route.POST(buildPost({ id: ID, t: TOKEN }));
    await route.POST(buildPost({ id: ID.toUpperCase(), t: TOKEN }));

    const keys = events(stub).map((c) => (c.args as { p_dedupe_key: string }).p_dedupe_key);
    expect(keys).toEqual([`public_request.created:${ID}`, `public_request.created:${ID}`]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a requester read that fails is reported, and the event is recorded without the requester', async () => {
    const failed = { message: 'canceling statement due to statement timeout', code: '57014' };
    const stub = makeSupabaseStub({
      'rpc:confirm_public_order_request': { data: 'org-1', error: null },
      'order_requests.select': { data: null, error: failed },
      'rpc:publish_outbox': { data: 'event-1', error: null },
    });
    adminHolder.client = stub.client;

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
    expect(events(stub)).toEqual([
      {
        name: 'publish_outbox',
        args: { ...EVENT, p_payload: { orderRequestId: ID, status: 'pending_approval' } },
      },
    ]);
    expect(reportError).toHaveBeenCalledWith(failed, {
      tag: 'public.order-requests.confirm-event',
      organizationId: 'org-1',
      extra: { orderRequestId: ID },
    });
  });

  it('an event write that fails is reported, and the request still lands on the confirmed panel', async () => {
    const failed = { message: 'publish failed', code: 'XX000' };
    const stub = makeSupabaseStub({
      'rpc:confirm_public_order_request': { data: 'org-1', error: null },
      'order_requests.select': { data: REQUESTER, error: null },
      'rpc:publish_outbox': { data: null, error: failed },
    });
    adminHolder.client = stub.client;

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
    expect(reportError).toHaveBeenCalledWith(
      failed,
      expect.objectContaining({ tag: 'outbox.publish', organizationId: 'org-1' }),
    );
  });
});

describe('POST /r/confirm/submit: the per-address limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminHolder.client = null;
  });

  it('counts each press by address, closed, before the confirm runs', async () => {
    const stub = wireRpc('org-1');

    await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(checkRateLimit).toHaveBeenCalledWith(
      'public-order-confirm:ip:203.0.113.7',
      300,
      60 * 60 * 1000,
      'closed',
    );
    expect(stub.rpcCalls.some((c) => c.name === 'confirm_public_order_request')).toBe(true);
  });

  it('a press over the limit (or a limiter that could not count) never reaches the confirm and lands on the busy panel, not the invalid one', async () => {
    checkRateLimit.mockResolvedValueOnce({
      allowed: false,
      count: 300,
      resetAt: Date.now() + 1000,
    });
    const stub = wireRpc('org-1');

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }));

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://test.local/r/confirm?e=busy');
    expect(stub.rpcCalls).toEqual([]);
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it('a press with no resolvable address is not counted on a shared bucket', async () => {
    wireRpc('org-1');

    const res = await route.POST(buildPost({ id: ID, t: TOKEN }, null));

    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(res.headers.get('location')).toBe(`https://test.local/r/confirm?done=${ID}`);
  });
});
