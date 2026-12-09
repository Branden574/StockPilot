import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B162: a hand-out that names an event which already has its own hand-out
 * (one per event, index bundle_distributions_event_uniq) came back as an
 * internal error, a 500 the phone queues and sends again without end. It is a
 * conflict with its own sentence, which the phone shows and does not queue.
 */

vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn(async () => undefined) }));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { BundlesService } from './bundles';
import { HAND_OUT_EVENT_TAKEN } from '@/lib/bundles/hand-out-event-words';

const rpc = vi.fn();

function service() {
  const reads = makeSupabaseStub({ 'bundles.select': { data: { id: 'b-1' }, error: null } });
  return new BundlesService(
    makeServiceContext({ rpc, from: reads.client.from }, { role: 'manager' }),
  );
}

const input = { quantity: 1, warehouseId: 'wh-1', scheduleEventId: 'ev-1' };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BundlesService.distribute: an event that already has its hand-out', () => {
  it('the sentence is the recorded one', () => {
    expect(HAND_OUT_EVENT_TAKEN).toBe('That event already has its hand-out. Nothing was distributed.');
  });

  it('is a conflict with that sentence', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: '23505',
        message:
          'duplicate key value violates unique constraint "bundle_distributions_event_uniq"',
      },
    });
    await expect(service().distribute('b-1', input)).rejects.toMatchObject({
      code: 'conflict',
      message: HAND_OUT_EVENT_TAKEN,
    });
  });

  it('any other unique violation is still an internal error', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint "other_idx"' },
    });
    await expect(service().distribute('b-1', input)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });
});
