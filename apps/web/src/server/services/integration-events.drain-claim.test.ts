/**
 * Regression guard for SP-067 — the integration outbox had NO claim step.
 *
 * `dispatchEvent` inserts a pending delivery row (its `next_attempt_at` column
 * default is `now()`, migration 0169) and immediately POSTs it inside the same
 * request, with an 8s timeout. The every-10-min drain cron selects rows that
 * are still `status='pending' AND next_attempt_at <= now()` and POSTs them too.
 * With no UPDATE between the SELECT and the send, an in-flight immediate
 * attempt and a cron tick both delivered the SAME row — the org's Slack/Teams
 * channel got the message twice — and the late `finalize()` then wrote its own
 * stale `attempts` back over the winner's `success`, re-queuing a third send.
 *
 * These tests pin the fix: every send is preceded by a compare-and-set claim,
 * a lost claim means we do NOT send, and a finalize whose CAS matches nothing
 * must not rewrite the endpoint's last_status.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, type QueryResult } from '@/test/supabase-mock';

const { reportError } = vi.hoisted(() => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import {
  drainIntegrationDeliveries,
  FINALIZE_RETRY_DELAYS_MS,
  FINALIZE_WRITE_TIMEOUT_MS,
} from './integration-events';

const DUE_ROW = {
  id: 'd1',
  endpoint_id: 'e1',
  event_type: 'order.approved',
  payload: {},
  attempts: 0,
  max_attempts: 6,
};

const ENDPOINT = {
  id: 'e1',
  organization_id: 'o1',
  type: 'slack',
  url: 'https://hooks.slack.com/services/x',
  secret: null,
};

/** Ordered log of "what the service did", so we can assert claim-before-send. */
let sequence: string[] = [];

function stubWithDeliveryUpdates(updateResults: QueryResult[]) {
  let call = 0;
  return makeSupabaseStub({
    'integration_deliveries.select': { data: [DUE_ROW], error: null },
    'integration_endpoints.select': { data: [ENDPOINT], error: null },
    'integration_deliveries.update': () => {
      const idx = call++;
      sequence.push(idx === 0 ? 'claim' : 'finalize');
      return updateResults[idx] ?? { data: null, error: null };
    },
  });
}

beforeEach(() => {
  sequence = [];
  vi.restoreAllMocks();
  reportError.mockClear();
});

describe('drainIntegrationDeliveries — claim before send (SP-067)', () => {
  it('claims the row with a status/attempts CAS BEFORE it POSTs anything', async () => {
    const fetchMock = vi.fn(async () => {
      sequence.push('fetch');
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const stub = stubWithDeliveryUpdates([
      { data: [{ id: 'd1' }], error: null }, // claim wins
      { data: [{ id: 'd1' }], error: null }, // finalize matches
    ]);

    const summary = await drainIntegrationDeliveries(stub.client, new Date('2026-09-05T12:10:00Z'));

    // The claim must be the first thing that touches the row, and it must
    // happen before the outbound POST — otherwise a second worker can send
    // the same row while this one is mid-flight.
    expect(sequence[0]).toBe('claim');
    expect(sequence.indexOf('claim')).toBeLessThan(sequence.indexOf('fetch'));

    // …and the claim is a real compare-and-set, not a blind write.
    const claimChain = stub.chainsAll.get('integration_deliveries.update')?.[0] ?? [];
    const claimArgs = stub.chainArgsAll.get('integration_deliveries.update')?.[0] ?? [];
    const filters = claimChain
      .map((m, i) => [m, claimArgs[i]] as const)
      .filter(([m]) => m === 'eq')
      .map(([, a]) => (a as unknown[])[0]);
    expect(filters).toContain('status');
    expect(filters).toContain('attempts');
    // …and it reads the row back, so a 0-row claim is detectable at all —
    // a bare `.update().eq('id', …)` is fail-OPEN on 0 rows (pattern #2).
    // (`makeSupabaseStub` does not record `maybeSingle` in the chain; the
    // "does NOT send when the claim matches no row" case below is the real
    // proof that the result is inspected.)
    expect(claimChain).toContain('select');

    expect(summary).toEqual({ attempted: 1, delivered: 1 });
  });

  it('does NOT send when the claim matches no row (another worker won it)', async () => {
    const fetchMock = vi.fn(async () => {
      sequence.push('fetch');
      return new Response('ok', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 0 rows updated: the immediate attempt (or a parallel cron) already
    // claimed this delivery.
    const stub = stubWithDeliveryUpdates([{ data: [], error: null }]);

    const summary = await drainIntegrationDeliveries(stub.client, new Date('2026-09-05T12:10:00Z'));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary).toEqual({ attempted: 0, delivered: 0 });
  });

  it('does not rewrite the endpoint last_status when the finalize CAS matches nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        sequence.push('fetch');
        return new Response('ok', { status: 200 });
      }),
    );

    const stub = stubWithDeliveryUpdates([
      { data: [{ id: 'd1' }], error: null }, // claim wins
      { data: [], error: null }, // finalize lost: the row moved on
    ]);

    await drainIntegrationDeliveries(stub.client, new Date('2026-09-05T12:10:00Z'));

    // A stale finalize must not stamp integration_endpoints.last_status either —
    // that is the visible half of the clobber.
    expect(stub.chainsAll.get('integration_endpoints.update') ?? []).toHaveLength(0);
  });
});

/**
 * docket B85: the finalize write's own error was never read. A failed write
 * left the row pending under its claim lease, so the first drain after the
 * lease sent it again, with no report. The write is now tried again inside
 * the lease, and a write that fails every try is reported with what happens
 * to the delivery next.
 */
describe('drainIntegrationDeliveries: a finalize write that fails (B85)', () => {
  const FAILED = {
    data: null,
    error: { message: 'canceling statement due to statement timeout', code: '57014' },
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        sequence.push('fetch');
        return new Response('ok', { status: 200 });
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function drain(stub: ReturnType<typeof stubWithDeliveryUpdates>) {
    const run = drainIntegrationDeliveries(stub.client, new Date('2026-09-05T12:10:00Z'));
    await vi.runAllTimersAsync();
    return run;
  }

  it('is tried again, the same compare-and-set, and a later try settles the row with no report', async () => {
    const stub = stubWithDeliveryUpdates([
      { data: [{ id: 'd1' }], error: null }, // claim wins
      FAILED, // finalize, first try
      { data: [{ id: 'd1' }], error: null }, // second try settles it
    ]);

    const summary = await drain(stub);

    expect(sequence).toEqual(['claim', 'fetch', 'finalize', 'finalize']);
    // The same write each time (its own timeout signal aside).
    const chains = stub.chainsAll.get('integration_deliveries.update') ?? [];
    const argsAll = stub.chainArgsAll.get('integration_deliveries.update') ?? [];
    const write = (i: number) =>
      chains[i]!.map((m, n) => [m, m === 'abortSignal' ? 'signal' : argsAll[i]![n]]);
    expect(write(2)).toEqual(write(1));
    expect(chains[1]).toContain('abortSignal');
    expect(stub.chainsAll.get('integration_endpoints.update') ?? []).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
    expect(summary).toEqual({ attempted: 1, delivered: 1 });
  });

  it('failing every try, it is reported with what happens next, and the endpoint status is left alone', async () => {
    expect(FINALIZE_RETRY_DELAYS_MS).toEqual([250, 750]);
    const stub = stubWithDeliveryUpdates([
      { data: [{ id: 'd1' }], error: null }, // claim wins
      FAILED,
      FAILED,
      FAILED,
    ]);

    const summary = await drain(stub);

    // Three tries, then nothing more: the row keeps what the claim wrote.
    expect(sequence).toEqual(['claim', 'fetch', 'finalize', 'finalize', 'finalize']);
    expect(stub.chainsAll.get('integration_endpoints.update') ?? []).toHaveLength(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [error, context] = reportError.mock.calls[0] as unknown as [
      Error,
      Record<string, unknown>,
    ];
    expect(error.message).toContain('canceling statement due to statement timeout');
    expect(error.message).toContain(
      'Attempt 1 was accepted by the endpoint but was not recorded in 3 tries: unless a try was written without its answer, the row stays pending, and the first drain after its claim lease sends it again (a second send).',
    );
    expect(context).toEqual({
      tag: 'integration-events.finalize',
      organizationId: 'o1',
      extra: {
        deliveryId: 'd1',
        endpointId: 'e1',
        attempt: 1,
        sent: true,
        outcome: 'success',
        tries: 3,
        outOfTime: false,
      },
    });
    // The endpoint did take it: the summary still counts it delivered.
    expect(summary).toEqual({ attempted: 1, delivered: 1 });
  });

  it('a failed send whose outcome cannot be written says it will be tried again', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('busy', { status: 503 })),
    );
    const stub = stubWithDeliveryUpdates([
      { data: [{ id: 'd1' }], error: null },
      FAILED,
      FAILED,
      FAILED,
    ]);

    await drain(stub);

    const [error, context] = reportError.mock.calls[0] as unknown as [
      Error,
      { extra: Record<string, unknown> },
    ];
    expect(error.message).toContain(
      'Attempt 1 failed and was not recorded in 3 tries: unless a try was written without its answer, the row stays pending, and the first drain after its claim lease tries it again.',
    );
    expect(context.extra).toMatchObject({ sent: false, outcome: 'failed' });
  });

  it('an endpoint status write that fails is reported; the delivery itself is settled', async () => {
    const stub = makeSupabaseStub({
      'integration_deliveries.select': { data: [DUE_ROW], error: null },
      'integration_endpoints.select': { data: [ENDPOINT], error: null },
      'integration_deliveries.update': { data: [{ id: 'd1' }], error: null },
      'integration_endpoints.update': FAILED,
    });

    const summary = await drain(stub as ReturnType<typeof stubWithDeliveryUpdates>);

    expect(summary).toEqual({ attempted: 1, delivered: 1 });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('integration_endpoints last status update'),
      }),
      { tag: 'integration-events.finalize', organizationId: 'o1' },
    );
  });
});

/**
 * docket B85 review: the finalize tries must keep to the time the drain gave
 * the delivery. A delivery is started only with CLAIM_LEASE_MS (13 s) left
 * before the drain's deadline; its writes are each stopped after
 * FINALIZE_WRITE_TIMEOUT_MS, and a try (its wait included) starts only when it
 * can end by the lease's end and the deadline. Here every finalize write is
 * slow and fails, and the delivery starts with exactly 13 s left.
 */
describe('drainIntegrationDeliveries: finalize tries keep to the drain deadline (B85)', () => {
  const LEASE_MS = 13_000;
  const ABORTED = { message: 'AbortError: This operation was aborted', code: '' };
  const FAILED = { message: 'canceling statement due to statement timeout', code: '57014' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // The write timeout, on the fake clock: it aborts the write's signal.
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException('timeout', 'TimeoutError')), ms);
      return c.signal;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /**
   * A small admin client: the reads and the claim answer at once; every
   * finalize write fails after `writeMs`, or (`'hang'`) answers only when its
   * signal stops it, as postgrest-js answers an aborted request.
   */
  function slowWritesAdmin(writeMs: number | 'hang') {
    const finalizeStarts: number[] = [];
    let deliveryUpdates = 0;
    const answerLater = (signal: AbortSignal | undefined) =>
      new Promise((resolve) => {
        if (writeMs === 'hang') {
          signal?.addEventListener('abort', () => resolve({ data: null, error: ABORTED }));
        } else {
          setTimeout(() => resolve({ data: null, error: FAILED }), writeMs);
        }
      });
    const admin = {
      from(table: string) {
        let op = 'select';
        let signal: AbortSignal | undefined;
        const answer = () => {
          if (op === 'select') {
            return Promise.resolve({
              data: table === 'integration_deliveries' ? [DUE_ROW] : [ENDPOINT],
              error: null,
            });
          }
          if (table === 'integration_deliveries' && deliveryUpdates++ === 0) {
            return Promise.resolve({ data: { id: 'd1' }, error: null }); // the claim wins
          }
          if (table === 'integration_deliveries') {
            finalizeStarts.push(Date.now());
            return answerLater(signal);
          }
          return Promise.resolve({ data: null, error: null });
        };
        const chain: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'lte', 'order', 'limit', 'in']) chain[m] = () => chain;
        chain.update = () => {
          op = 'update';
          return chain;
        };
        chain.abortSignal = (s: AbortSignal) => {
          signal = s;
          return chain;
        };
        chain.maybeSingle = () => answer();
        chain.then = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
          answer().then(ok, fail);
        return chain;
      },
    };
    return { admin: admin as never, finalizeStarts };
  }

  async function drainLate(admin: never, sendMs: number) {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve(new Response('ok', { status: 200 })), sendMs),
          ),
      ),
    );
    const startedAt = Date.now();
    const deadlineAt = startedAt + LEASE_MS; // started with exactly the lease left
    let endedAt = 0;
    const run = drainIntegrationDeliveries(admin, new Date(startedAt), 100, { deadlineAt }).then(
      (summary) => {
        endedAt = Date.now();
        return summary;
      },
    );
    await vi.runAllTimersAsync();
    const summary = await run;
    return { summary, startedAt, deadlineAt, endedAt };
  }

  it('writes that fail slowly: a try starts only when it can end by the deadline, and the delivery ends before it', async () => {
    expect(FINALIZE_WRITE_TIMEOUT_MS).toBe(3_000);
    const { admin, finalizeStarts } = slowWritesAdmin(2_000);
    const { summary, startedAt, deadlineAt, endedAt } = await drainLate(admin, 6_000);

    // Send 0-6 s; first write 6-8 s; second try after 250 ms, 8.25-10.25 s;
    // a third (after 750 ms, up to 3 s) could run to 14 s, past the 13 s deadline.
    expect(finalizeStarts.map((t) => t - startedAt)).toEqual([6_000, 8_250]);
    expect(endedAt).toBeLessThanOrEqual(deadlineAt);
    expect(summary).toEqual({ attempted: 1, delivered: 1 });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [error, context] = reportError.mock.calls[0] as unknown as [
      Error,
      { extra: Record<string, unknown> },
    ];
    expect(error.message).toContain(
      'Attempt 1 was accepted by the endpoint but was not recorded in 2 tries, with no time left in its claim lease for another',
    );
    expect(context.extra).toMatchObject({ tries: 2, outOfTime: true });
  });

  it('writes that never answer are stopped by their timeout, and the delivery still ends by the deadline', async () => {
    const { admin, finalizeStarts } = slowWritesAdmin('hang');
    const { startedAt, deadlineAt, endedAt } = await drainLate(admin, 6_000);

    // First write 6-9 s (stopped); second 9.25-12.25 s (stopped); no third.
    expect(finalizeStarts.map((t) => t - startedAt)).toEqual([6_000, 9_250]);
    expect(endedAt - startedAt).toBe(12_250);
    expect(endedAt).toBeLessThanOrEqual(deadlineAt);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('after a send that ran to its full timeout, a stopped first write gets no second try', async () => {
    const { admin, finalizeStarts } = slowWritesAdmin('hang');
    const { startedAt, deadlineAt, endedAt } = await drainLate(admin, 8_000);

    // Send 0-8 s; first write 8-11 s (stopped); a second could end at 14.25 s.
    expect(finalizeStarts.map((t) => t - startedAt)).toEqual([8_000]);
    expect(endedAt - startedAt).toBe(11_000);
    expect(endedAt).toBeLessThanOrEqual(deadlineAt);
    const [error] = reportError.mock.calls[0] as unknown as [Error];
    expect(error.message).toContain(
      'was not recorded in 1 try, with no time left in its claim lease for another',
    );
  });
});
