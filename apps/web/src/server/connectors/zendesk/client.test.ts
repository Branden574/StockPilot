import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ZENDESK_IDEMPOTENCY_MISMATCH,
  ZENDESK_REQUEST_TIMEOUT_MS,
  ZendeskApiError,
  ZendeskClient,
} from './client';

const cfg = { subdomain: 'acme', email: 'agent@acme.com', apiToken: 'tok_123' };

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof fetch;
}

describe('ZendeskClient', () => {
  it('validateToken resolves on 200 and uses Basic auth against the right URL', async () => {
    const f = mockFetch(200, { user: { id: 1 } });
    await expect(new ZendeskClient(cfg, f).validateToken()).resolves.toBeUndefined();
    const call = (f as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as { headers: Record<string, string> };
    expect(url).toBe('https://acme.zendesk.com/api/v2/users/me.json');
    expect(init.headers.Authorization).toMatch(/^Basic /);
  });

  it('validateToken throws ZendeskApiError on 401', async () => {
    const f = mockFetch(401, { error: 'no' });
    await expect(new ZendeskClient(cfg, f).validateToken()).rejects.toBeInstanceOf(ZendeskApiError);
  });

  it('createTicket posts the ticket envelope and returns the new id', async () => {
    const f = mockFetch(201, { ticket: { id: 4242 } });
    const id = await new ZendeskClient(cfg, f).createTicket({
      subject: 'Return RMA-1', body: 'A return was created.', tags: ['stockpilot', 'return'],
      requesterName: 'Pat', requesterEmail: 'pat@x.com', priority: 'normal',
    });
    expect(id).toBe(4242);
    const call = (f as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!;
    const url = call[0] as string;
    const init = call[1] as { method: string; body: string };
    expect(url).toBe('https://acme.zendesk.com/api/v2/tickets.json');
    expect(init.method).toBe('POST');
    const sent = JSON.parse(init.body);
    expect(sent.ticket.subject).toBe('Return RMA-1');
    expect(sent.ticket.comment.body).toBe('A return was created.');
    expect(sent.ticket.requester).toEqual({ name: 'Pat', email: 'pat@x.com' });
    expect(sent.ticket.tags).toEqual(['stockpilot', 'return']);
  });

  it('createTicket sends the idempotency key as the Idempotency-Key header, and none without one', async () => {
    const f = mockFetch(201, { ticket: { id: 1 } });
    const client = new ZendeskClient(cfg, f);
    await client.createTicket({ subject: 's', body: 'b' }, 'evt-1');
    await client.createTicket({ subject: 's', body: 'b' });
    const calls = (f as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const headers = calls.map((c) => (c[1] as { headers: Record<string, string> }).headers);
    expect(headers[0]!['Idempotency-Key']).toBe('evt-1');
    expect(headers[1]).not.toHaveProperty('Idempotency-Key');
  });

  it('a repeated create Zendesk answers from its key returns the same ticket id', async () => {
    // Zendesk's documented replay: the first answer again, 201, x-idempotency-lookup: hit.
    const f = mockFetch(201, { ticket: { id: 4242 } }, { 'x-idempotency-lookup': 'hit' });
    await expect(
      new ZendeskClient(cfg, f).createTicket({ subject: 's', body: 'b' }, 'evt-1'),
    ).resolves.toBe(4242);
  });

  it('a create refused because its key was used with a different body names the Zendesk error', async () => {
    const f = mockFetch(400, {
      error: 'IdempotentRequestError',
      description: "Request parameters don't match the given idempotency key.",
    });
    const err = await new ZendeskClient(cfg, f)
      .createTicket({ subject: 's', body: 'b' }, 'evt-1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ZendeskApiError);
    expect(err).toMatchObject({ status: 400, zendeskError: ZENDESK_IDEMPOTENCY_MISMATCH });
    expect(ZENDESK_IDEMPOTENCY_MISMATCH).toBe('IdempotentRequestError');
  });

  it('any other 400 carries its own Zendesk error, or none', async () => {
    const other = await new ZendeskClient(cfg, mockFetch(400, { error: 'RecordInvalid' }))
      .createTicket({ subject: 's', body: 'b' }, 'evt-1')
      .catch((e) => e);
    expect(other).toMatchObject({ status: 400, zendeskError: 'RecordInvalid' });
    const unreadable = await new ZendeskClient(cfg, mockFetch(400, 'not json'))
      .createTicket({ subject: 's', body: 'b' }, 'evt-1')
      .catch((e) => e);
    expect(unreadable).toMatchObject({ status: 400, zendeskError: undefined });
  });

  it('createTicket throws ZendeskApiError on a 422', async () => {
    const f = mockFetch(422, { error: 'bad' });
    await expect(
      new ZendeskClient(cfg, f).createTicket({ subject: 's', body: 'b' }),
    ).rejects.toBeInstanceOf(ZendeskApiError);
  });
});

// docket B85: the Zendesk calls had no timeout, so a call that got no answer
// held the drain-outbox cron until the platform ended it. Each call now
// carries its own AbortSignal.timeout, as the QuickBooks and Intacct calls do.
describe('ZendeskClient: every call is stopped after ZENDESK_REQUEST_TIMEOUT_MS (B85)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validateToken and createTicket each pass a 15 s timeout signal', async () => {
    expect(ZENDESK_REQUEST_TIMEOUT_MS).toBe(15_000);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const f = mockFetch(201, { ticket: { id: 1 } });
    const client = new ZendeskClient(cfg, f);
    await client.validateToken();
    await client.createTicket({ subject: 's', body: 'b' });
    expect(timeout.mock.calls).toEqual([
      [ZENDESK_REQUEST_TIMEOUT_MS],
      [ZENDESK_REQUEST_TIMEOUT_MS],
    ]);
    const calls = (f as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(calls.map((c) => (c[1] as { signal?: unknown }).signal)).toEqual(
      timeout.mock.results.map((r) => r.value),
    );
  });

  it('a call stopped by its timeout rejects with the timeout, not a Zendesk answer', async () => {
    const f = vi.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    ) as unknown as typeof fetch;
    // The timeout fires (at once here) while the call is waiting for an answer.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() =>
        c.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
      );
      return c.signal;
    });
    const err = await new ZendeskClient(cfg, f)
      .createTicket({ subject: 's', body: 'b' })
      .catch((e) => e);
    expect(err).not.toBeInstanceOf(ZendeskApiError);
    expect((err as { name?: string }).name).toBe('TimeoutError');
  });
});
