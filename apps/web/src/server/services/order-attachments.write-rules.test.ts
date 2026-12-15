import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * An order's attachment is added or removed by a member who holds
 * orders:approve while the Orders module is on and who may write in the
 * order's warehouse (the database's insert and delete rules, 0576). The
 * refusals come before the order's status is read, the file is verified, a row
 * is written or a stored file is removed, and a removal answers only a row that
 * was really deleted.
 */

const { verifyStoredDocumentOrDelete, adminHandle } = vi.hoisted(() => ({
  verifyStoredDocumentOrDelete: vi.fn(),
  adminHandle: { client: null as unknown },
}));
vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('./upload-verification', () => ({ verifyStoredDocumentOrDelete }));
// Re-pinned by fix/attachment-rows-are-written-by-the-server: the row is written with the service-role client after the caller is asked again, so the stub answers both.
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHandle.client }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(),
}));

import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import type { ServiceContext } from './context';
import { OrderAttachmentsService } from './order-attachments';

const ORG = '0a000000-0000-4000-8000-0000000000aa';
const ORDER = '0b000000-0000-4000-8000-0000000000bb';
const WAREHOUSE = '0e000000-0000-4000-8000-0000000000ee';
const PATH = `${ORG}/${ORDER}/a1b2c3d4e5f6.jpg`;

const ADD = {
  orderRequestId: ORDER,
  storagePath: PATH,
  fileName: 'proof.jpg',
  contentType: 'image/jpeg',
  sizeBytes: 100,
  kind: 'dropoff_photo' as const,
};

function service(
  ctxOverrides: Parameters<typeof makeServiceContext>[1] = {},
  rows: { removed?: unknown } = {},
) {
  const stub = makeSupabaseStub({
    'order_requests.select': {
      data: { id: ORDER, status: 'completed', warehouse_id: WAREHOUSE },
      error: null,
    },
    'order_request_attachments.insert': { data: { id: 'att-new' }, error: null },
    'rpc:has_permission': { data: true, error: null },
    'rpc:user_can_access_warehouse': { data: true, error: null },
    'order_request_attachments.select': {
      data: { id: 'att-1', storage_path: PATH, order_request_id: ORDER },
      error: null,
    },
    'order_request_attachments.delete': {
      data: 'removed' in rows ? rows.removed : { id: 'att-1' },
      error: null,
    },
  });
  adminHandle.client = stub.client;
  const svc = new OrderAttachmentsService(
    makeServiceContext(stub.client, {
      organizationId: ORG,
      role: 'manager',
      ...ctxOverrides,
    }) as unknown as ServiceContext,
  );
  return { stub, svc };
}

beforeEach(() => {
  vi.mocked(assertWarehouseAccess).mockReset();
  vi.mocked(assertWarehouseAccess).mockResolvedValue(undefined);
  verifyStoredDocumentOrDelete.mockReset();
  verifyStoredDocumentOrDelete.mockResolvedValue({ mime: 'image/jpeg' });
});

const refused: Array<[string, Parameters<typeof makeServiceContext>[1]]> = [
  ['a manager whose orders:approve is off', { role: 'manager', permissions: new Set(['items:update']) }],
  ['staff without orders:approve', { role: 'staff', permissions: new Set(['items:update']) }],
  ['a viewer without orders:approve', { role: 'viewer', permissions: new Set() }],
];

describe('OrderAttachmentsService add asks orders:approve and the Orders module', () => {
  it.each(refused)('%s: forbidden, nothing read or written', async (_who, ctx) => {
    const { stub, svc } = service(ctx);
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(stub.fromCalls).toEqual([]);
    expect(assertWarehouseAccess).not.toHaveBeenCalled();
  });

  it('the Orders module off: module_disabled, nothing read or written', async () => {
    const { stub, svc } = service({ enabledModules: new Set(['inventory']) });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'module_disabled' });
    expect(stub.fromCalls).toEqual([]);
  });

  it('an approver who may not write in the order\'s warehouse: refused before the file is verified or a row written', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValue(new ForbiddenError('no write here'));
    const { stub, svc } = service({ role: 'staff', permissions: new Set(['orders:approve']) });
    await expect(svc.add(ADD)).rejects.toBeInstanceOf(ForbiddenError);
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WAREHOUSE, 'write', expect.anything());
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    expect(stub.chains.has('order_request_attachments.insert')).toBe(false);
  });

  it('staff granted orders:approve and assigned to the warehouse add the row', async () => {
    const { stub, svc } = service({ role: 'staff', permissions: new Set(['orders:approve']) });
    await expect(svc.add(ADD)).resolves.toEqual({ id: 'att-new' });
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WAREHOUSE, 'write', expect.anything());
    expect(stub.chains.has('order_request_attachments.insert')).toBe(true);
  });
});

describe('OrderAttachmentsService remove asks the same, and answers only a row that was deleted', () => {
  it.each(refused)('%s: forbidden, nothing read or removed', async (_who, ctx) => {
    const { stub, svc } = service(ctx);
    await expect(svc.remove('att-1')).rejects.toMatchObject({ code: 'forbidden' });
    expect(stub.fromCalls).toEqual([]);
    expect(stub.client.storage.from).not.toHaveBeenCalled();
  });

  it('the Orders module off: module_disabled, nothing read or removed', async () => {
    const { stub, svc } = service({ enabledModules: new Set(['inventory']) });
    await expect(svc.remove('att-1')).rejects.toMatchObject({ code: 'module_disabled' });
    expect(stub.fromCalls).toEqual([]);
  });

  it('an approver who may not write in the order\'s warehouse: refused before the stored file or the row is removed', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValue(new ForbiddenError('no write here'));
    const { stub, svc } = service({ role: 'staff', permissions: new Set(['orders:approve']) });
    await expect(svc.remove('att-1')).rejects.toBeInstanceOf(ForbiddenError);
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WAREHOUSE, 'write', expect.anything());
    expect(stub.client.storage.from).not.toHaveBeenCalled();
    expect(stub.chains.has('order_request_attachments.delete')).toBe(false);
  });

  it('a delete that returns no row is not_found, not success', async () => {
    const { svc } = service({}, { removed: null });
    await expect(svc.remove('att-1')).rejects.toMatchObject({
      code: 'not_found',
      message: 'Attachment not found.',
    });
  });

  it('a delete that returns its row succeeds', async () => {
    const { stub, svc } = service();
    await expect(svc.remove('att-1')).resolves.toBeUndefined();
    expect(stub.chains.has('order_request_attachments.delete')).toBe(true);
  });
});
