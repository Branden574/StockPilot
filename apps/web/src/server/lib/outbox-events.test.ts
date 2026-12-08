import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

/**
 * Security invariant (listed in scripts/security-test.sh).
 *
 * The one place the app records a connector export event (outbox_events). It
 * writes through the service client, in the organization of the checked
 * context (or the one the server resolved for a requester's return or a
 * public request), with the topic, payload and dedupe key the callers have
 * always sent, and reports a failed write instead of dropping it.
 */

const holder = vi.hoisted(() => ({
  client: null as unknown,
  throwOnCreate: null as Error | null,
  creates: 0,
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    holder.creates += 1;
    if (holder.throwOnCreate) throw holder.throwOnCreate;
    return holder.client;
  },
}));

const reportErrorMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportErrorMock }));

import {
  publishOutboxEvent,
  publishOutboxEventForResolvedOrganization,
  queueMissedExportEvent,
  type MemberOutboxTopic,
} from './outbox-events';

const ID = 'a0a0a0a0-0000-4000-8000-000000000001';

let admin: SupabaseStub;
let member: SupabaseStub;

function useAdmin(
  results: Parameters<typeof makeSupabaseStub>[0] = {
    'rpc:publish_outbox': { data: 'evt-1', error: null },
  },
) {
  admin = makeSupabaseStub(results);
  holder.client = admin.client;
}

beforeEach(() => {
  holder.throwOnCreate = null;
  holder.creates = 0;
  useAdmin();
  member = makeSupabaseStub({
    'rpc:publish_outbox': { data: 'evt-member', error: null },
    'rpc:note_missed_export_event': { data: 'noted', error: null },
  });
});

function ctx(overrides: Parameters<typeof makeServiceContext>[1] = {}) {
  return makeServiceContext(member.client, {
    organizationId: 'org-checked',
    role: 'manager',
    ...overrides,
  }) as never;
}

describe('publishOutboxEvent: a signed-in member action', () => {
  it.each<[MemberOutboxTopic, string]>([
    ['purchase_order.ordered', 'purchase_order'],
    ['receipt.posted', 'receipt'],
    ['return.created', 'return'],
    ['return.closed', 'return'],
    ['order.problem', 'order_request'],
  ])(
    'records %s on the service client with the topic, payload and key <topic>:<id>',
    async (topic, aggregateType) => {
      const payload = { a: 1, b: 'two', c: null, d: { e: [3] } };
      await publishOutboxEvent(ctx(), { topic, aggregateId: ID, payload });
      expect(holder.creates).toBe(1);
      expect(admin.rpcCalls).toEqual([
        {
          name: 'publish_outbox',
          args: {
            p_org_id: 'org-checked',
            p_topic: topic,
            p_aggregate_type: aggregateType,
            p_aggregate_id: ID,
            p_payload: payload,
            p_dedupe_key: `${topic}:${ID}`,
          },
        },
      ]);
      // The payload goes as given, not copied or reshaped.
      expect((admin.rpcCalls[0]!.args as { p_payload: unknown }).p_payload).toBe(payload);
      // The member's own client records nothing.
      expect(member.rpcCalls).toEqual([]);
      expect(reportErrorMock).not.toHaveBeenCalled();
    },
  );

  it('takes the organization from the checked context, whatever the payload names', async () => {
    await publishOutboxEvent(ctx({ organizationId: 'org-active' }), {
      topic: 'order.problem',
      aggregateId: ID,
      payload: { organizationId: 'org-other', p_org_id: 'org-other' },
    });
    expect((admin.rpcCalls[0]!.args as { p_org_id: string }).p_org_id).toBe('org-active');
  });

  it("records nothing, and reports it, when the context does not hold the topic's permission", async () => {
    // Staff hold none of purchase_orders:manage, returns:manage, orders:approve.
    for (const topic of [
      'purchase_order.ordered',
      'return.created',
      'return.closed',
      'order.problem',
    ] as const) {
      await publishOutboxEvent(ctx({ role: 'staff' }), { topic, aggregateId: ID, payload: {} });
    }
    // A manager whose stock:adjust was taken away.
    await publishOutboxEvent(ctx({ permissions: new Set(['purchase_orders:manage']) }), {
      topic: 'receipt.posted',
      aggregateId: ID,
      payload: {},
    });
    expect(holder.creates).toBe(0);
    expect(admin.rpcCalls).toEqual([]);
    expect(member.rpcCalls).toEqual([]);
    expect(reportErrorMock).toHaveBeenCalledTimes(5);
    expect(reportErrorMock.mock.calls[0]![1]).toMatchObject({
      tag: 'outbox.publish',
      organizationId: 'org-checked',
      extra: { topic: 'purchase_order.ordered', aggregateId: ID, reason: 'permission' },
    });
  });

  it('a topic recorded only without a member is refused for a member context', async () => {
    await publishOutboxEvent(ctx({ role: 'owner' }), {
      topic: 'public_request.created' as never,
      aggregateId: ID,
      payload: {},
    });
    expect(admin.rpcCalls).toEqual([]);
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
  });
});

describe('publishOutboxEventForResolvedOrganization: a requester return or a public request', () => {
  it.each([
    ['return.created', 'return', 'requester_return'],
    ['public_request.created', 'order_request', 'public_request_confirmation'],
  ] as const)(
    'records %s on the service client in the resolved organization',
    async (topic, aggregateType, resolvedBy) => {
      const payload = { orderRequestId: ID };
      await publishOutboxEventForResolvedOrganization(
        { organizationId: 'org-resolved', resolvedBy },
        { topic, aggregateId: ID, payload },
      );
      expect(admin.rpcCalls).toEqual([
        {
          name: 'publish_outbox',
          args: {
            p_org_id: 'org-resolved',
            p_topic: topic,
            p_aggregate_type: aggregateType,
            p_aggregate_id: ID,
            p_payload: payload,
            p_dedupe_key: `${topic}:${ID}`,
          },
        },
      ]);
      expect(reportErrorMock).not.toHaveBeenCalled();
    },
  );

  it.each(['purchase_order.ordered', 'receipt.posted', 'return.closed', 'order.problem'])(
    'refuses %s, which only a member action records, and reports it',
    async (topic) => {
      await publishOutboxEventForResolvedOrganization(
        { organizationId: 'org-resolved', resolvedBy: 'public_request_confirmation' },
        { topic: topic as never, aggregateId: ID, payload: {} },
      );
      expect(holder.creates).toBe(0);
      expect(admin.rpcCalls).toEqual([]);
      expect(reportErrorMock).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tag: 'outbox.publish',
          extra: expect.objectContaining({ reason: 'topic' }),
        }),
      );
    },
  );
});

describe('the dedupe key names the document in lower case', () => {
  const UPPER = ID.toUpperCase();

  it('a member event for an upper-case id has the same key as for the lower-case id', async () => {
    await publishOutboxEvent(ctx(), {
      topic: 'purchase_order.ordered',
      aggregateId: UPPER,
      payload: {},
    });
    await publishOutboxEvent(ctx(), {
      topic: 'purchase_order.ordered',
      aggregateId: ID,
      payload: {},
    });
    const keys = admin.rpcCalls.map((c) => (c.args as { p_dedupe_key: string }).p_dedupe_key);
    expect(keys).toEqual([`purchase_order.ordered:${ID}`, `purchase_order.ordered:${ID}`]);
  });

  it('a member-free event for an upper-case id has the same key as for the lower-case id', async () => {
    const resolved = {
      organizationId: 'org-resolved',
      resolvedBy: 'public_request_confirmation',
    } as const;
    await publishOutboxEventForResolvedOrganization(resolved, {
      topic: 'public_request.created',
      aggregateId: UPPER,
      payload: {},
    });
    await publishOutboxEventForResolvedOrganization(resolved, {
      topic: 'public_request.created',
      aggregateId: ID,
      payload: {},
    });
    const keys = admin.rpcCalls.map((c) => (c.args as { p_dedupe_key: string }).p_dedupe_key);
    expect(keys).toEqual([`public_request.created:${ID}`, `public_request.created:${ID}`]);
  });
});

describe('a failed write is reported and never thrown', () => {
  const event = {
    topic: 'purchase_order.ordered' as const,
    aggregateId: ID,
    payload: { poId: ID },
  };

  it('an error answer is reported under outbox.publish', async () => {
    const error = { message: 'permission denied for function publish_outbox', code: '42501' };
    useAdmin({ 'rpc:publish_outbox': { data: null, error } });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBeUndefined();
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock).toHaveBeenCalledWith(error, {
      tag: 'outbox.publish',
      organizationId: 'org-checked',
      extra: { topic: 'purchase_order.ordered', aggregateId: ID, reason: 'write_failed' },
    });
  });

  it('a missing service key (createAdminClient throws) is reported', async () => {
    holder.throwOnCreate = new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBeUndefined();
    expect(reportErrorMock).toHaveBeenCalledWith(
      holder.throwOnCreate,
      expect.objectContaining({
        tag: 'outbox.publish',
        extra: expect.objectContaining({ reason: 'threw' }),
      }),
    );
    // Docket B85 (migration 0528): the member's own session never records the
    // event, as before; it is asked one thing, to note which event was missed
    // (the checked context's organization, the topic and the record's id; no payload).
    expect(member.rpcCalls).toEqual([
      {
        name: 'note_missed_export_event',
        args: { p_org_id: 'org-checked', p_topic: 'purchase_order.ordered', p_aggregate_id: ID },
      },
    ]);
  });

  it('a call that rejects (network) is reported', async () => {
    useAdmin({
      'rpc:publish_outbox': () => {
        throw new Error('fetch failed');
      },
    });
    await expect(
      publishOutboxEventForResolvedOrganization(
        { organizationId: 'org-resolved', resolvedBy: 'public_request_confirmation' },
        { topic: 'public_request.created', aggregateId: ID, payload: {} },
      ),
    ).resolves.toBeUndefined();
    expect(reportErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'fetch failed' }),
      expect.objectContaining({ tag: 'outbox.publish', organizationId: 'org-resolved' }),
    );
  });

  it('a repeated key (no id back, no error) is not a failure', async () => {
    useAdmin({ 'rpc:publish_outbox': { data: null, error: null } });
    await publishOutboxEvent(ctx(), event);
    expect(admin.rpcCalls).toHaveLength(1);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });
});

describe('publishOutboxEvent answers whether this call recorded the event', () => {
  const event = {
    topic: 'receipt.posted' as const,
    aggregateId: ID,
    payload: { receiptNumber: 'RCV-000001' },
  };

  it('true when publish_outbox returns the new id', async () => {
    useAdmin({ 'rpc:publish_outbox': { data: 'evt-1', error: null } });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBe(true);
  });

  it('false when the key was already held (no id back, no error)', async () => {
    useAdmin({ 'rpc:publish_outbox': { data: null, error: null } });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBe(false);
  });

  it('not known (undefined) on an error answer, a thrown call, an odd answer or a refused context', async () => {
    useAdmin({ 'rpc:publish_outbox': { data: null, error: { message: 'publish failed' } } });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBeUndefined();
    useAdmin({
      'rpc:publish_outbox': () => {
        throw new Error('fetch failed');
      },
    });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBeUndefined();
    useAdmin({ 'rpc:publish_outbox': { data: undefined, error: null } });
    await expect(publishOutboxEvent(ctx(), event)).resolves.toBeUndefined();
    useAdmin();
    await expect(
      publishOutboxEvent(ctx({ permissions: new Set() }), event),
    ).resolves.toBeUndefined();
  });
});

describe('a missed event is noted with the member session (docket B85, migration 0528)', () => {
  const failing = { 'rpc:publish_outbox': { data: null, error: { message: 'Invalid API key' } } };
  const noteCall = (topic: string) => ({
    name: 'note_missed_export_event',
    args: { p_org_id: 'org-checked', p_topic: topic, p_aggregate_id: ID },
  });

  it.each<[MemberOutboxTopic]>([
    ['purchase_order.ordered'],
    ['receipt.posted'],
    ['return.created'],
    ['return.closed'],
  ])(
    'a failed write of %s asks the member client to note the organization, the topic and the id, nothing else',
    async (topic) => {
      useAdmin(failing);
      await publishOutboxEvent(ctx(), { topic, aggregateId: ID, payload: { secret: 'never sent' } });
      expect(member.rpcCalls).toEqual([noteCall(topic)]);
      // No payload and no key: the database works those out, and holds the
      // record to the organization named.
      expect(Object.keys(member.rpcCalls[0]!.args as object).sort()).toEqual([
        'p_aggregate_id',
        'p_org_id',
        'p_topic',
      ]);
      // Only the failed write is reported; a noted event adds no report.
      expect(reportErrorMock).toHaveBeenCalledTimes(1);
    },
  );

  it('a write that throws (no service key, a cut request) is noted too', async () => {
    useAdmin({
      'rpc:publish_outbox': () => {
        throw new Error('fetch failed');
      },
    });
    await publishOutboxEvent(ctx(), { topic: 'receipt.posted', aggregateId: ID, payload: {} });
    expect(member.rpcCalls).toEqual([noteCall('receipt.posted')]);
  });

  it('the organization is the checked context\'s, whatever the payload names', async () => {
    useAdmin(failing);
    await publishOutboxEvent(ctx({ organizationId: 'org-active' }), {
      topic: 'return.closed',
      aggregateId: ID,
      payload: { organizationId: 'org-other', p_org_id: 'org-other' },
    });
    expect((member.rpcCalls[0]!.args as { p_org_id: string }).p_org_id).toBe('org-active');
  });

  it.each([
    ['recorded', 'evt-1'],
    ['already recorded', null],
    ['an odd answer', undefined],
  ])('nothing is noted when the write did not fail: %s', async (_label, data) => {
    useAdmin({ 'rpc:publish_outbox': { data, error: null } });
    await publishOutboxEvent(ctx(), {
      topic: 'purchase_order.ordered',
      aggregateId: ID,
      payload: {},
    });
    expect(member.rpcCalls).toEqual([]);
  });

  it('nothing is noted for a context that does not hold the permission (no write was tried)', async () => {
    useAdmin(failing);
    await publishOutboxEvent(ctx({ role: 'staff' }), {
      topic: 'purchase_order.ordered',
      aggregateId: ID,
      payload: {},
    });
    expect(admin.rpcCalls).toEqual([]);
    expect(member.rpcCalls).toEqual([]);
  });

  it('order.problem is not noted: its failed write is reported, as before', async () => {
    useAdmin(failing);
    await publishOutboxEvent(ctx(), { topic: 'order.problem', aggregateId: ID, payload: {} });
    expect(member.rpcCalls).toEqual([]);
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
  });

  it('a path with no signed-in member notes nothing: its failed write is reported, as before', async () => {
    useAdmin(failing);
    for (const [topic, resolvedBy] of [
      ['return.created', 'requester_return'],
      ['public_request.created', 'public_request_confirmation'],
    ] as const) {
      await publishOutboxEventForResolvedOrganization(
        { organizationId: 'org-resolved', resolvedBy },
        { topic, aggregateId: ID, payload: {} },
      );
    }
    expect(member.rpcCalls).toEqual([]);
    expect(admin.rpcCalls.map((c) => c.name)).toEqual(['publish_outbox', 'publish_outbox']);
    expect(reportErrorMock).toHaveBeenCalledTimes(2);
  });

  it('a database without the function (the web deployed first) is as today: one report, nothing thrown', async () => {
    useAdmin(failing);
    member = makeSupabaseStub({
      'rpc:note_missed_export_event': {
        data: null,
        error: {
          code: 'PGRST202',
          message: 'Could not find the function public.note_missed_export_event in the schema cache',
        },
      },
    });
    await expect(
      publishOutboxEvent(ctx(), { topic: 'receipt.posted', aggregateId: ID, payload: {} }),
    ).resolves.toBeUndefined();
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock.mock.calls[0]![1]).toMatchObject({ extra: { reason: 'write_failed' } });
  });

  it.each([
    [
      'refused by the database',
      { data: null, error: { code: '42501', message: 'forbidden' } },
      'note_failed',
    ],
    ['not accepted', { data: 'not_accepted', error: null }, 'note_not_accepted'],
    ['an empty answer', { data: null, error: null }, 'note_not_accepted'],
    [
      'a call that throws',
      () => {
        throw new Error('fetch failed');
      },
      'note_threw',
    ],
  ])('a note that is %s is reported under outbox.publish and never thrown', async (_l, answer, reason) => {
    useAdmin(failing);
    member = makeSupabaseStub({ 'rpc:note_missed_export_event': answer as never });
    await expect(
      publishOutboxEvent(ctx(), { topic: 'return.closed', aggregateId: ID, payload: {} }),
    ).resolves.toBeUndefined();
    expect(reportErrorMock).toHaveBeenCalledTimes(2);
    expect(reportErrorMock.mock.calls[1]![1]).toEqual({
      tag: 'outbox.publish',
      organizationId: 'org-checked',
      extra: { topic: 'return.closed', aggregateId: ID, reason },
    });
  });

  it('already noted is not a failure', async () => {
    useAdmin(failing);
    member = makeSupabaseStub({
      'rpc:note_missed_export_event': { data: 'already_noted', error: null },
    });
    await publishOutboxEvent(ctx(), { topic: 'return.created', aggregateId: ID, payload: {} });
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
  });
});

describe('queueMissedExportEvent: the cron records a noted event through the service client', () => {
  const missed = {
    id: 'note-1',
    organizationId: 'org-noted',
    topic: 'receipt.posted',
    aggregateId: ID,
  };
  const payload = { receiptNumber: 'RCV-000001' };

  it.each([
    'queued',
    'already_recorded',
    'not_publishable',
    'payload_required',
    'settled',
    'not_found',
  ] as const)('answers %s as the database did, and reports nothing', async (outcome) => {
    useAdmin({ 'rpc:queue_missed_export_event': { data: outcome, error: null } });
    await expect(queueMissedExportEvent(missed, payload)).resolves.toBe(outcome);
    expect(admin.rpcCalls).toEqual([
      { name: 'queue_missed_export_event', args: { p_id: 'note-1', p_payload: payload } },
    ]);
    expect(member.rpcCalls).toEqual([]);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('an expired event is reported under outbox.publish, the report a failed write makes', async () => {
    useAdmin({ 'rpc:queue_missed_export_event': { data: 'expired', error: null } });
    await expect(queueMissedExportEvent(missed, payload)).resolves.toBe('expired');
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock.mock.calls[0]![1]).toEqual({
      tag: 'outbox.publish',
      organizationId: 'org-noted',
      extra: { topic: 'receipt.posted', aggregateId: ID, reason: 'missed_expired' },
    });
  });

  it('sends no payload when the record was not found', async () => {
    useAdmin({ 'rpc:queue_missed_export_event': { data: 'not_publishable', error: null } });
    await queueMissedExportEvent(missed, null);
    expect((admin.rpcCalls[0]!.args as { p_payload: unknown }).p_payload).toBeNull();
  });

  it('an error answer, an odd answer or a thrown call is not known (undefined), reported and never thrown', async () => {
    useAdmin({ 'rpc:queue_missed_export_event': { data: null, error: { message: 'refused' } } });
    await expect(queueMissedExportEvent(missed, payload)).resolves.toBeUndefined();
    useAdmin({ 'rpc:queue_missed_export_event': { data: 'something else', error: null } });
    await expect(queueMissedExportEvent(missed, payload)).resolves.toBeUndefined();
    holder.throwOnCreate = new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    await expect(queueMissedExportEvent(missed, payload)).resolves.toBeUndefined();
    expect(reportErrorMock.mock.calls.map((c) => (c[1] as { extra: { reason: string } }).extra.reason)).toEqual([
      'missed_write_failed',
      'missed_threw',
    ]);
  });
});
