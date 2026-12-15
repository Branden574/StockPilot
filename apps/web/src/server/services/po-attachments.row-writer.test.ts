import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: a purchase order's attachment row is written only by the server, with the
 * service-role client, after the server's own checks of the caller and of the
 * stored file. The member's own client reads, and never writes, this table.
 *
 * With the service role the database's insert rule no longer runs, so each term
 * of "po_attachments manage insert" (0211, restated by 0491) and of the session
 * rule (aal2_gate, 0599) is asked by the service before the row is written:
 *   1. purchase_orders:manage (the rule's manager-or-permission term), and the
 *      authenticator answer first, asked again of the database right before the
 *      write for the caller's own account (accepted, not disabled, seat not
 *      ended);
 *   2. the purchase order is the caller's organization's and is one the caller
 *      may read, asked before the file is verified and again right before the
 *      write;
 *   3. the path is exactly {organization}/{purchase order}/{file};
 *   4. the stored file is verified (it exists, its bytes are what it says).
 */

const { verifyStoredDocumentOrDelete, adminHandle } = vi.hoisted(() => ({
  verifyStoredDocumentOrDelete: vi.fn(),
  adminHandle: { client: null as unknown },
}));
vi.mock('./upload-verification', () => ({ verifyStoredDocumentOrDelete }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHandle.client }));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import type { ServiceContext } from './context';
import { PoAttachmentsService } from './po-attachments';

const ORG = '0a000000-0000-4000-8000-0000000000aa';
const USER = '0f000000-0000-4000-8000-0000000000f1';
const PO = '0b000000-0000-4000-8000-0000000000bb';
const OTHER_PO = '0c000000-0000-4000-8000-0000000000cc';
const PATH = `${ORG}/${PO}/a1b2c3d4e5f6.pdf`;

const ADD = {
  purchaseOrderId: PO,
  storagePath: PATH,
  fileName: 'slip.pdf',
  contentType: 'application/pdf',
  sizeBytes: 1234,
};

type Results = Parameters<typeof makeSupabaseStub>[0];

function setup(
  ctx: Parameters<typeof makeServiceContext>[1] = {},
  member: Results = {},
  admin: Results = {},
) {
  const memberStub = makeSupabaseStub({
    'purchase_orders.select': { data: { id: PO }, error: null },
    'rpc:has_permission': { data: true, error: null },
    ...member,
  });
  const adminStub = makeSupabaseStub({
    'po_attachments.insert': { data: { id: 'att-new' }, error: null },
    ...admin,
  });
  adminHandle.client = adminStub.client;
  const svc = new PoAttachmentsService(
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
  verifyStoredDocumentOrDelete.mockReset();
  verifyStoredDocumentOrDelete.mockResolvedValue({ mime: 'application/pdf' });
  adminHandle.client = null;
});

describe('PoAttachmentsService.add writes the row with the service role', () => {
  it('the row goes through the service-role client and never through the member\'s', async () => {
    const { memberStub, adminStub, svc } = setup();
    await expect(svc.add(ADD)).resolves.toEqual({ id: 'att-new' });
    expect(adminStub.chains.has('po_attachments.insert')).toBe(true);
    expect(memberStub.chains.has('po_attachments.insert')).toBe(false);
    expect(memberStub.fromCalls).not.toContain('po_attachments');
  });

  it('the stored row is the one the member\'s own insert wrote: same columns, the caller as uploader, the sniffed type', async () => {
    verifyStoredDocumentOrDelete.mockResolvedValue({ mime: 'image/png' });
    const { adminStub, svc } = setup();
    await svc.add({ ...ADD, contentType: 'application/pdf' });
    const row = adminStub.chainArgs.get('po_attachments.insert')?.[0]?.[0];
    expect(row).toEqual({
      organization_id: ORG,
      purchase_order_id: PO,
      storage_path: PATH,
      file_name: 'slip.pdf',
      content_type: 'image/png',
      size_bytes: 1234,
      uploaded_by: USER,
    });
  });

  it('asks for the new row\'s id and returns it', async () => {
    const { adminStub, svc } = setup();
    await svc.add(ADD);
    expect(adminStub.chains.get('po_attachments.insert')).toEqual(['insert', 'select']);
  });

  it('a failed write is an internal error and names no table or rule to the person', async () => {
    const { svc } = setup({}, {}, {
      'po_attachments.insert': { data: null, error: { message: 'x', code: '23505' } },
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('PoAttachmentsService.add asks every term of the insert rule before the write', () => {
  const noWrite = (adminStub: ReturnType<typeof setup>['adminStub']) =>
    expect(adminStub.chains.has('po_attachments.insert')).toBe(false);

  it('a caller without purchase_orders:manage is refused before anything is read', async () => {
    const { memberStub, adminStub, svc } = setup({
      role: 'staff',
      permissions: new Set(['purchase_orders:read']),
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(memberStub.fromCalls).toEqual([]);
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('a caller who may not read purchase orders is refused before anything is read', async () => {
    const { memberStub, adminStub, svc } = setup({
      role: 'staff',
      permissions: new Set(['purchase_orders:manage']),
    });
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

  it('a purchase order the caller cannot read in the organization is not found: the file is not verified, no row', async () => {
    const { memberStub, adminStub, svc } = setup({}, { 'purchase_orders.select': { data: null, error: null } });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'not_found' });
    const eqs = memberStub.chainArgs.get('purchase_orders.select')?.map((a) => a.join(':')) ?? [];
    expect(eqs).toContain(`organization_id:${ORG}`);
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it.each([
    ['another purchase order of the organization', `${ORG}/${OTHER_PO}/a1b2c3.pdf`],
    ['another organization', `0d000000-0000-4000-8000-0000000000dd/${PO}/a1b2c3.pdf`],
    ['a fourth part', `${ORG}/${PO}/sub/a1b2c3.pdf`],
    ['no file part', `${ORG}/${PO}/`],
    ['a file name without an extension', `${ORG}/${PO}/a1b2c3`],
    ['a path that climbs out', `${ORG}/${PO}/../${OTHER_PO}/a1b2c3.pdf`],
  ])('a path with %s is refused: not verified, no row', async (_label, storagePath) => {
    const { adminStub, svc } = setup();
    await expect(svc.add({ ...ADD, storagePath })).rejects.toMatchObject({ code: 'validation_error' });
    expect(verifyStoredDocumentOrDelete).not.toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('a file the check refuses writes no row', async () => {
    verifyStoredDocumentOrDelete.mockRejectedValue(
      Object.assign(new Error('refused'), { code: 'validation_error' }),
    );
    const { adminStub, svc } = setup();
    await expect(svc.add(ADD)).rejects.toThrow('refused');
    noWrite(adminStub);
  });

  it('the account is asked again right before the write, for the same permission and organization', async () => {
    const { memberStub, svc } = setup();
    await svc.add(ADD);
    expect(memberStub.rpcCalls).toEqual([
      { name: 'has_permission', args: { org_id: ORG, perm: 'purchase_orders:manage' } },
    ]);
  });

  it.each([
    ['the account was disabled, the membership ended or the seat expired', { data: false, error: null }],
    ['the answer is empty', { data: null, error: null }],
  ])('%s while the file was checked: refused, no row', async (_label, answer) => {
    const { adminStub, svc } = setup({}, { 'rpc:has_permission': answer });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(verifyStoredDocumentOrDelete).toHaveBeenCalled();
    noWrite(adminStub);
  });

  it('the account question failing is an internal error and writes no row', async () => {
    const { adminStub, svc } = setup({}, { 'rpc:has_permission': { data: null, error: { message: 'x', code: '57014' } } });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'internal_error' });
    noWrite(adminStub);
  });

  it('a purchase order the caller can no longer read right before the write is not found: no row', async () => {
    let reads = 0;
    const { adminStub, svc } = setup({}, {
      'purchase_orders.select': () => ({ data: ++reads === 1 ? { id: PO } : null, error: null }),
    });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'not_found' });
    expect(reads).toBe(2);
    noWrite(adminStub);
  });

  it('the service-role client is only made once the caller has passed the first checks', async () => {
    const made = vi.fn();
    const { svc } = setup({ role: 'staff', permissions: new Set(['purchase_orders:read']) });
    adminHandle.client = new Proxy({}, { get: () => { made(); return () => undefined; } });
    await expect(svc.add(ADD)).rejects.toMatchObject({ code: 'forbidden' });
    expect(made).not.toHaveBeenCalled();
  });
});
