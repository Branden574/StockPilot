import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: an order's attachment row is written only by the server, with the
 * service-role client, after the server's own checks of the caller and of the
 * stored file. The member's own client reads, and never writes, this table.
 *
 * With the service role the database's insert rule no longer runs, so each term
 * of "order_request_attachments manager insert" (0576) and of the session rule
 * (aal2_gate, 0599) is asked by the service before the row is written:
 *   1. orders:approve, and the authenticator answer first;
 *   2. the Orders module is on;
 *   3. the order is the organization's, one the caller may read, in a status
 *      that takes files, in a warehouse the caller may write in;
 *   4. the path is exactly {organization}/{order}/{file}, the file part of the
 *      rule's pattern;
 *   5. the stored file exists and is verified (it is the rule's file term);
 *   6. the row's uploader is the caller;
 *   7. the caller's account, and the order's status and warehouse, are asked
 *      again of the database right before the write.
 */

const { verifyStoredDocumentOrDelete, adminHandle } = vi.hoisted(() => ({
  verifyStoredDocumentOrDelete: vi.fn(),
  adminHandle: { client: null as unknown },
}));
vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('./upload-verification', () => ({ verifyStoredDocumentOrDelete }));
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
const USER = '0f000000-0000-4000-8000-0000000000f1';
const ORDER = '0b000000-0000-4000-8000-0000000000bb';
const OTHER_ORDER = '0c000000-0000-4000-8000-0000000000cc';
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

const ORDER_ROW = { id: ORDER, status: 'completed', warehouse_id: WAREHOUSE };

type Results = Parameters<typeof makeSupabaseStub>[0];

function setup(
  ctx: Parameters<typeof makeServiceContext>[1] = {},
  member: Results = {},
  admin: Results = {},
) {
  const memberStub = makeSupabaseStub({
    'order_requests.select': { data: ORDER_ROW, error: null },
    'rpc:has_permission': { data: true, error: null },
    'rpc:user_can_access_warehouse': { data: true, error: null },
    ...member,
  });
  const adminStub = makeSupabaseStub({
    'order_request_attachments.insert': { data: { id: 'att-new' }, error: null },
    ...admin,
  });
  adminHandle.client = adminStub.client;
  const svc = new OrderAttachmentsService(
    makeServiceContext(memberStub.client, {
      organizationId: ORG,
      userId: USER,
      role: 'manager',
      ...ctx,
    }) as unknown as ServiceContext,
  );
  return { memberStub, adminStub, svc };
}

beforeEach(() => {
  vi.mocked(assertWarehouseAccess).mockReset();
  vi.mocked(assertWarehouseAccess).mockResolvedValue(undefined);
  verifyStoredDocumentOrDelete.mockReset();
  verifyStoredDocumentOrDelete.mockResolvedValue({ mime: 'image/jpeg' });
  adminHandle.client = null;
});

const noWrite = (adminStub: ReturnType<typeof setup>['adminStub']) =>
  expect(adminStub.chains.has('order_request_attachments.insert')).toBe(false);

describe('OrderAttachmentsService.add writes the row with the service role', () => {
  it('the row goes through the service-role client and never through the member\'s', async () => {
    const { memberStub, adminStub, svc } = setup();
    await expect(svc.add(ADD)).resolves.toEqual({ id: 'att-new' });
    expect(adminStub.chains.has('order_request_attachments.insert')).toBe(true);
    expect(memberStub.chains.has('order_request_attachments.insert')).toBe(false);
    expect(memberStub.fromCalls).not.toContain('order_request_attachments');
  });

  it('the stored row is the one the member\'s own insert wrote: same columns, the caller as uploader, the sniffed type, the kind', async () => {
    verifyStoredDocumentOrDelete.mockResolvedValue({ mime: 'image/png' });
    const { adminStub, svc } = setup();
    await svc.add({ ...ADD, kind: 'signature', contentType: 'image/jpeg' });
    const row = adminStub.chainArgs.get('order_request_attachments.insert')?.[0]?.[0];
    expect(row).toEqual({
      organization_id: ORG,
      order_request_id: ORDER,
      storage_path: PATH,
      file_name: 'proof.jpg',
      content_type: 'image/png',
      size_bytes: 100,
      kind: 'signature',
      uploaded_by: USER,
    });
  });

  it('asks for the new row\'s id and returns it', async () => {
    const { adminStub, svc } = setup();
    await svc.add(ADD);
    expect(adminStub.chains.get('order_request_attachments.insert')).toEqual(['insert', 'select']);
  });

  it('a failed write is an internal error', async () => {
    const { svc } = setup({}, {}, {
      'order_request_attachments.insert': { data: null, error: { message: 'x', code: '23505' } },
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('OrderAttachmentsService.add asks every term of the insert rule before the write', () => {
  it('a caller without orders:approve is refused before anything is read', async () => {
    const { memberStub, adminStub, svc } = setup({ role: 'staff', permissions: new Set(['items:update']) });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(memberStub.fromCalls).toEqual([]);
    noWrite(adminStub);
  });

  it('a session that owes the authenticator code gets that answer first: nothing read, verified or written', async () => {
    const { memberStub, adminStub, svc } = setup({ mfaRequired: true, mfaSatisfied: false });
    await expect(svc.add(ADD)).rejects.toMatchObject({
      code: 'forbidden',
      details: { reason: 'mfa_required' },
    });
    expect(memberStub.fromCalls).toEqual([]);
    expect(memberStub.rpcCalls).toEqual([]);
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('the Orders module off: refused before anything is read', async () => {
    const { memberStub, adminStub, svc } = setup({ enabledModules: new Set(['inventory']) });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'module_disabled' });
    expect(memberStub.fromCalls).toEqual([]);
    noWrite(adminStub);
  });

  it('an order the caller cannot read in the organization is not found: not verified, no row', async () => {
    const { memberStub, adminStub, svc } = setup({}, { 'order_requests.select': { data: null, error: null } });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'not_found' });
    const eqs = memberStub.chainArgs.get('order_requests.select')?.map((a) => a.join(':')) ?? [];
    expect(eqs).toContain(`organization_id:${ORG}`);
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('no write access to the order\'s warehouse: refused before the file is verified', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValue(new ForbiddenError('no write here'));
    const { adminStub, svc } = setup();
    await expect(svc.add(ADD)).rejects.toBeInstanceOf(ForbiddenError);
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WAREHOUSE, 'write', expect.anything());
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it.each(['draft', 'pending', 'approved', 'picking_in_progress', 'cancelled', 'rejected'])(
    'an order in status %s takes no file: refused before the file is verified',
    async (status) => {
      const { adminStub, svc } = setup({}, {
        'order_requests.select': { data: { ...ORDER_ROW, status }, error: null },
      });
      await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'validation_error' });
      expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
      noWrite(adminStub);
    },
  );

  it.each(['staged_for_pickup', 'staged_for_delivery', 'in_transit', 'signature_requested', 'completed'])(
    'an order in status %s takes a file',
    async (status) => {
      const { svc } = setup({}, { 'order_requests.select': { data: { ...ORDER_ROW, status }, error: null } });
      await expect(svc.add(ADD)).resolves.toEqual({ id: 'att-new' });
    },
  );

  it.each([
    ['another order of the organization', `${ORG}/${OTHER_ORDER}/a1b2c3.jpg`],
    ['another organization', `0d000000-0000-4000-8000-0000000000dd/${ORDER}/a1b2c3.jpg`],
    ['a fourth part', `${ORG}/${ORDER}/sub/a1b2c3.jpg`],
    ['no file part', `${ORG}/${ORDER}/`],
    ['a file name without an extension', `${ORG}/${ORDER}/a1b2c3`],
    ['a file name with a character outside the pattern', `${ORG}/${ORDER}/a b.jpg`],
    ['a file name over 120 characters', `${ORG}/${ORDER}/${'a'.repeat(121)}.jpg`],
    ['a path that climbs out', `${ORG}/${ORDER}/../${OTHER_ORDER}/a1b2c3.jpg`],
  ])('a path with %s is refused: not verified, no row', async (_label, storagePath) => {
    const { adminStub, svc } = setup();
    await expect(svc.add({ ...ADD, storagePath })).rejects.toMatchObject({ code: 'validation_error' });
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('a file the check refuses (missing, not what it says) writes no row', async () => {
    verifyStoredDocumentOrDelete.mockRejectedValue(
      Object.assign(new Error('refused'), { code: 'validation_error' }),
    );
    const { adminStub, svc } = setup();
    await expect(svc.add(ADD)).rejects.toThrow('refused');
    noWrite(adminStub);
  });

  it('the account is asked again right before the write: the permission, and write access to the warehouse', async () => {
    const { memberStub, svc } = setup();
    await svc.add(ADD);
    expect(memberStub.rpcCalls).toEqual([
      { name: 'has_permission', args: { org_id: ORG, perm: 'orders:approve' } },
      {
        name: 'user_can_access_warehouse',
        args: { p_user_id: USER, p_warehouse_id: WAREHOUSE, p_op: 'write' },
      },
    ]);
  });

  it.each([
    ['the account was disabled, the membership ended or the seat expired', 'rpc:has_permission'],
    ['write access to the warehouse ended', 'rpc:user_can_access_warehouse'],
  ])('%s while the file was checked: refused, no row', async (_label, key) => {
    const { adminStub, svc } = setup({}, { [key]: { data: false, error: null } });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(verifyStoredDocumentOrDelete).toHaveBeenCalled();
    noWrite(adminStub);
  });

  it.each(['rpc:has_permission', 'rpc:user_can_access_warehouse'])(
    '%s failing is an internal error and writes no row',
    async (key) => {
      const { adminStub, svc } = setup({}, { [key]: { data: null, error: { message: 'x', code: '57014' } } });
      await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'internal_error' });
      noWrite(adminStub);
    },
  );

  it('an order that left the statuses that take files while the file was checked: refused, no row', async () => {
    let reads = 0;
    const { adminStub, svc } = setup({}, {
      'order_requests.select': () => ({
        data: { ...ORDER_ROW, status: ++reads === 1 ? 'completed' : 'cancelled' },
        error: null,
      }),
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'validation_error' });
    expect(reads).toBe(2);
    noWrite(adminStub);
  });

  it('an order the caller can no longer read right before the write is not found: no row', async () => {
    let reads = 0;
    const { adminStub, svc } = setup({}, {
      'order_requests.select': () => ({ data: ++reads === 1 ? ORDER_ROW : null, error: null }),
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'not_found' });
    noWrite(adminStub);
  });
});
