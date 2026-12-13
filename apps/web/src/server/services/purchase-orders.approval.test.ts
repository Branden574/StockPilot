import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

// Full warehouse access — these tests cover the approval-threshold gate in
// updateStatus, not warehouse scoping.
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    userId: 'user-test',
    organizationId: 'org-test',
    role: 'admin',
  })),
}));

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

// Export events are recorded through the service client
// (server/lib/outbox-events.ts): every createAdminClient() in a test is this
// stub, so the event the helper writes is read from it.
const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));
const reportErrorMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportErrorMock }));

vi.mock('./item-images', () => ({
  ItemImagesService: class {
    async primaryImagesForItems() {
      return new Map<string, string>();
    }
    async primaryImagesWithThumbsForItems() {
      return new Map();
    }
  },
}));

import { ServiceError } from './context';
import { PurchaseOrdersService } from './purchase-orders';

let admin: SupabaseStub;

beforeEach(() => {
  vi.clearAllMocks();
  admin = makeSupabaseStub({ 'rpc:publish_outbox': { data: 'evt-1', error: null } });
  adminHolder.client = admin.client;
});

/** The purchase_order.ordered event exactly as it has always been sent. */
const ORDERED_EVENT = {
  p_org_id: 'org-test',
  p_topic: 'purchase_order.ordered',
  p_aggregate_type: 'purchase_order',
  p_aggregate_id: 'po-1',
  p_payload: { poId: 'po-1' },
  p_dedupe_key: 'purchase_order.ordered:po-1',
};

function outboxCalls(stub: SupabaseStub) {
  return stub.rpcCalls.filter((c) => c.name === 'publish_outbox');
}

/** Stub: one visible PO (no destination → no warehouse gate) + module settings. */
function stubFor(opts: {
  total: number;
  settings: Record<string, unknown> | null;
  settingsError?: string;
}) {
  return makeSupabaseStub({
    'purchase_orders.select': {
      data: { id: 'po-1', po_number: 'PO-1', status: 'draft', total: opts.total, destination: null },
      error: null,
    },
    'purchase_order_items.select': { data: [], error: null },
    'organization_modules.select': opts.settingsError
      ? { data: null, error: { message: opts.settingsError } }
      : { data: opts.settings === null ? null : { settings: opts.settings }, error: null },
    // updateStatus now appends .select('id').maybeSingle() and fails closed on a
    // 0-row update — return a row so the happy-path transitions still succeed.
    'purchase_orders.update': { data: { id: 'po-1' }, error: null },
  });
}

describe('PurchaseOrdersService.updateStatus — approval threshold', () => {
  it('blocks a manager from placing a PO at/above the threshold', async () => {
    const stub = stubFor({ total: 750, settings: { approvalThresholdAmount: 500 } });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'manager' }) as never);
    const err = await svc.updateStatus('po-1', 'ordered').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toMatch(/approval threshold/i);
    // The status write must never have happened.
    expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
    expect(outboxCalls(admin)).toHaveLength(0);
  });

  it('blocks exactly AT the threshold (>= semantics)', async () => {
    const stub = stubFor({ total: 500, settings: { approvalThresholdAmount: 500 } });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'manager' }) as never);
    const err = await svc.updateStatus('po-1', 'ordered').catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('forbidden');
  });

  it('lets a manager place a PO below the threshold', async () => {
    const stub = stubFor({ total: 100, settings: { approvalThresholdAmount: 500 } });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'manager' }) as never);
    await svc.updateStatus('po-1', 'ordered');
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
    // Recorded once, through the service client, after the status change.
    expect(outboxCalls(admin)).toEqual([{ name: 'publish_outbox', args: ORDERED_EVENT }]);
    expect(JSON.stringify(outboxCalls(admin)[0]!.args)).toBe(JSON.stringify(ORDERED_EVENT));
    expect(outboxCalls(stub)).toHaveLength(0);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('lets an admin place a PO above the threshold (no settings read needed)', async () => {
    const stub = stubFor({ total: 9999, settings: { approvalThresholdAmount: 500 } });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'admin' }) as never);
    await svc.updateStatus('po-1', 'ordered');
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
    // Admin path short-circuits before touching organization_modules.
    expect(stub.fromCalls.filter((t) => t === 'organization_modules')).toHaveLength(0);
  });

  it('no threshold configured (absent / 0) → manager can place any size', async () => {
    for (const settings of [null, {}, { approvalThresholdAmount: 0 }]) {
      const stub = stubFor({ total: 50_000, settings: settings as Record<string, unknown> | null });
      const svc = new PurchaseOrdersService(
        makeServiceContext(stub.client, { role: 'manager' }) as never,
      );
      await svc.updateStatus('po-1', 'ordered');
      expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
    }
  });

  it('FAILS CLOSED: a settings read error blocks the transition', async () => {
    const stub = stubFor({ total: 750, settings: null, settingsError: 'transient' });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'manager' }) as never);
    const err = await svc.updateStatus('po-1', 'ordered').catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('internal_error');
    expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
  });

  it('only gates the ordered transition — cancelling an above-threshold PO is fine', async () => {
    const stub = stubFor({ total: 750, settings: { approvalThresholdAmount: 500 } });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client, { role: 'manager' }) as never);
    await svc.updateStatus('po-1', 'cancelled');
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
  });

  // HI-1 (path 1, part b): the spend control must gate EVERY receivable
  // transition, not just the canonical 'ordered'. The action's TS union is
  // compile-time only, so a forged payload can carry 'expected_inbound' /
  // 'partially_received' / 'received' — each writes a receivable PO ('received'
  // fabricates a fully-received one with no receipts). Casting past the TS union
  // reproduces exactly that forged wire shape.
  for (const forged of ['expected_inbound', 'partially_received', 'received'] as const) {
    it(`blocks a manager committing an above-threshold PO via a forged '${forged}' transition`, async () => {
      const stub = stubFor({ total: 750, settings: { approvalThresholdAmount: 500 } });
      const svc = new PurchaseOrdersService(
        makeServiceContext(stub.client, { role: 'manager' }) as never,
      );
      const err = await svc.updateStatus('po-1', forged as never).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).code).toBe('forbidden');
      expect((err as ServiceError).message).toMatch(/approval threshold/i);
      // The receivable PO write must never have landed.
      expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
    });
  }
});

describe('PurchaseOrdersService.updateStatus — cancelled is terminal', () => {
  /** A visible CANCELLED PO. */
  function cancelledStub() {
    return makeSupabaseStub({
      'purchase_orders.select': {
        data: { id: 'po-1', po_number: 'TRN-001071', status: 'cancelled', total: 0, destination: null },
        error: null,
      },
      'purchase_order_items.select': { data: [], error: null },
      'purchase_orders.update': { data: { id: 'po-1' }, error: null },
    });
  }

  for (const target of ['draft', 'ordered'] as const) {
    it(`refuses to reopen a cancelled PO (→ ${target}) — its number may be reissued`, async () => {
      const stub = cancelledStub();
      const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);
      const err = await svc.updateStatus('po-1', target).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).code).toBe('conflict');
      expect((err as ServiceError).message).toMatch(/cancelled.*cannot be reopened/i);
      // The terminal guard fires BEFORE any write.
      expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
    });
  }

  it('treats re-cancelling an already-cancelled PO as a no-op (no write)', async () => {
    const stub = cancelledStub();
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);
    await expect(svc.updateStatus('po-1', 'cancelled')).resolves.toBeUndefined();
    expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
  });

  // A second tab or a stale page still showing "Mark as ordered". Writing
  // ordered_at again is refused by the database for a PO that is not leaving
  // draft (0360), which surfaced as a 500; the request is already satisfied.
  it('treats marking an already-ordered PO as ordered as a no-op (no write, no error)', async () => {
    const stub = makeSupabaseStub({
      'purchase_orders.select': {
        data: { id: 'po-1', po_number: 'X', status: 'ordered', total: 0, destination: null },
        error: null,
      },
      'purchase_order_items.select': { data: [], error: null },
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);
    await expect(svc.updateStatus('po-1', 'ordered')).resolves.toBeUndefined();
    expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
    expect(outboxCalls(stub)).toHaveLength(0);
    expect(outboxCalls(admin)).toHaveLength(0);
  });

  it('maps a residual partial-index 23505 to a clean conflict (not internal_error)', async () => {
    const stub = makeSupabaseStub({
      'purchase_orders.select': {
        data: { id: 'po-1', po_number: 'X', status: 'ordered', total: 0, destination: null },
        error: null,
      },
      'purchase_order_items.select': { data: [], error: null },
      'purchase_orders.update': {
        data: null,
        error: { code: '23505', message: 'duplicate key value violates unique constraint "purchase_orders_org_ponumber_active_key"' },
      },
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);
    const err = await svc.updateStatus('po-1', 'draft').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('conflict');
    expect((err as ServiceError).message).not.toMatch(/duplicate key/i);
  });
});

describe('PurchaseOrdersService.updateStatus — cancel cleans up auto-created items', () => {
  function cancelStub(opts: {
    candidates: Array<{ id: string; name: string }>;
    /** Rows the purchase_order_items lookup returns (item_id, quantity_received, po.status). */
    poLines?: Array<Record<string, unknown>>;
  }) {
    // The keep-check reads the organization's lines as the service role.
    admin = makeSupabaseStub({
      'rpc:publish_outbox': { data: 'evt-1', error: null },
      'purchase_order_items.select': { data: opts.poLines ?? [], error: null },
    });
    adminHolder.client = admin.client;
    return makeSupabaseStub({
      'purchase_orders.select': {
        data: { id: 'po-1', po_number: 'PO-1', status: 'ordered', total: 0, destination: null },
        error: null,
      },
      'purchase_order_items.select': { data: opts.poLines ?? [], error: null },
      'purchase_orders.update': { data: { id: 'po-1' }, error: null },
      'inventory_items.select': { data: opts.candidates, error: null },
      'inventory_items.update': { data: opts.candidates, error: null },
    });
  }

  it('archives the unused custom items the PO created when it is cancelled', async () => {
    const stub = cancelStub({ candidates: [{ id: 'item-x', name: 'Foldable Tote' }] });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    // The orphaned custom item was archived (status -> 'archived').
    const updArgs = stub.chainArgs.get('inventory_items.update');
    const payload = updArgs?.[0]?.[0] as Record<string, unknown> | undefined;
    expect(payload?.status).toBe('archived');
  });

  it('does NOT touch items when the PO auto-created none', async () => {
    const stub = cancelStub({ candidates: [] });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
    // The PO itself was still cancelled.
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
  });

  it('does NOT archive a custom item that received stock on this PO (qoh later drawn to 0)', async () => {
    // qoh=0 but quantity_received>0 means it was received then consumed — it has
    // real receipt/cost history and must stay visible, not be archived.
    const stub = cancelStub({
      candidates: [{ id: 'item-x', name: 'Foldable Tote' }],
      poLines: [{ item_id: 'item-x', quantity_received: 5, po: { status: 'cancelled' } }],
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
  });

  it('does NOT archive a custom item still referenced by another non-cancelled PO', async () => {
    const stub = cancelStub({
      candidates: [{ id: 'item-x', name: 'Foldable Tote' }],
      poLines: [{ item_id: 'item-x', quantity_received: 0, po: { status: 'ordered' } }],
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
  });
});

describe('PurchaseOrdersService.updateStatus: the purchase_order.ordered export event', () => {
  it('a member without purchase_orders:manage is refused before anything, and no event is recorded', async () => {
    const stub = stubFor({ total: 10, settings: {} });
    const svc = new PurchaseOrdersService(
      makeServiceContext(stub.client, { role: 'staff' }) as never,
    );
    await expect(svc.updateStatus('po-1', 'ordered')).rejects.toMatchObject({ code: 'forbidden' });
    expect(stub.chainsAll.get('purchase_orders.update')).toBeUndefined();
    expect(outboxCalls(admin)).toHaveLength(0);
    expect(outboxCalls(stub)).toHaveLength(0);
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it('a status change that did not land (no row came back) records no event', async () => {
    const stub = makeSupabaseStub({
      'purchase_orders.select': {
        data: { id: 'po-1', po_number: 'PO-1', status: 'draft', total: 10, destination: null },
        error: null,
      },
      'purchase_order_items.select': { data: [], error: null },
      'organization_modules.select': { data: { settings: {} }, error: null },
      'purchase_orders.update': { data: null, error: null },
    });
    const svc = new PurchaseOrdersService(
      makeServiceContext(stub.client, { role: 'admin' }) as never,
    );
    await expect(svc.updateStatus('po-1', 'ordered')).rejects.toMatchObject({ code: 'conflict' });
    expect(outboxCalls(admin)).toHaveLength(0);
  });

  it('records the event in the active organization, never another', async () => {
    const stub = stubFor({ total: 10, settings: {} });
    const svc = new PurchaseOrdersService(
      makeServiceContext(stub.client, { role: 'admin', organizationId: 'org-active' }) as never,
    );
    await svc.updateStatus('po-1', 'ordered');
    expect(outboxCalls(admin)).toEqual([
      { name: 'publish_outbox', args: { ...ORDERED_EVENT, p_org_id: 'org-active' } },
    ]);
  });

  it('a failed write is reported and the status change stands', async () => {
    admin = makeSupabaseStub({
      'rpc:publish_outbox': { data: null, error: { message: 'publish failed', code: 'XX000' } },
    });
    adminHolder.client = admin.client;
    const stub = stubFor({ total: 10, settings: {} });
    const svc = new PurchaseOrdersService(
      makeServiceContext(stub.client, { role: 'admin' }) as never,
    );
    await expect(svc.updateStatus('po-1', 'ordered')).resolves.toBeUndefined();
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
    expect(reportErrorMock).toHaveBeenCalledWith(
      { message: 'publish failed', code: 'XX000' },
      expect.objectContaining({ tag: 'outbox.publish', organizationId: 'org-test' }),
    );
  });

  it('cancelling records no export event', async () => {
    const stub = stubFor({ total: 10, settings: {} });
    const svc = new PurchaseOrdersService(
      makeServiceContext(stub.client, { role: 'admin' }) as never,
    );
    await svc.updateStatus('po-1', 'cancelled');
    expect(outboxCalls(admin)).toHaveLength(0);
  });
});
