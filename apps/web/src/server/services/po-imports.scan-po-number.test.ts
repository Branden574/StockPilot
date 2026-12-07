import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/** The PO number typed before a scan is stored beside the one the scan read. */

const { mockAudit, mockParsePoFile, mockExtract, mockAdmin } = vi.hoisted(() => ({
  mockAudit: vi.fn(async () => {}),
  mockParsePoFile: vi.fn(),
  mockExtract: vi.fn(),
  mockAdmin: vi.fn(),
}));

vi.mock('./audit', () => ({ audit: mockAudit }));
vi.mock('@/lib/po-parser', () => ({ parsePoFile: mockParsePoFile }));
vi.mock('@/lib/po-scan/extract', () => ({
  extractPoFromMedia: mockExtract,
  SCAN_MODEL_NAME: 'mock-model',
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mockAdmin }));

import { ServiceError } from './context';
import { PoImportsService } from './po-imports';

const REAL_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x05, 0x00, 0x04, 0x01, 0x00, 0xff, 0xd9]);
const SCAN_FILES = [{ bytes: REAL_JPEG, mimeType: 'image/jpeg', fileName: 'image.jpg' }];

function svc(stub: ReturnType<typeof makeSupabaseStub>) {
  return new (PoImportsService as unknown as new (ctx: unknown) => PoImportsService)(
    makeServiceContext(stub.client, {
      role: 'admin',
      organizationId: 'org-1',
      enabledModules: new Set<ModuleId>(['po_imports']),
    }),
  );
}

function stubFor() {
  return makeSupabaseStub({
    'po_imports.select': { data: [], error: null },
    'po_imports.insert': { data: { id: 'new-import' }, error: null },
    'purchase_orders.select': { data: [], error: null },
    'vendor_item_mappings.select': { data: [], error: null },
    'po_import_lines.insert': { data: null, error: null },
  });
}

const insertedRow = (stub: ReturnType<typeof makeSupabaseStub>) =>
  (stub.chainArgs.get('po_imports.insert')?.[0]?.[0] ?? {}) as { parsed_json: Record<string, unknown> };

beforeEach(() => {
  vi.clearAllMocks();
  mockExtract.mockResolvedValue({
    poNumber: 'ABC-000123',
    vendorName: 'Acme',
    vendorAddress: '',
    orderDate: '',
    expectedDate: '',
    subtotal: 0,
    tax: 0,
    freight: 0,
    grandTotal: 0,
    overallConfidence: 0.95,
    lines: [],
  });
  mockAdmin.mockReturnValue({
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ data: { path: 'p' }, error: null })),
        remove: vi.fn(async () => ({ data: null, error: null })),
      }),
    },
  });
});

describe('createFromScan: the typed PO number', () => {
  it('keeps what the scan read and stores what was typed beside it', async () => {
    const stub = stubFor();
    await svc(stub).createFromScan({ files: SCAN_FILES, poNumber: '  XYZ-777 ' });
    expect(insertedRow(stub).parsed_json.poNumber).toBe('ABC-000123');
    expect(insertedRow(stub).parsed_json.enteredPoNumber).toBe('XYZ-777');
  });

  it('stores no typed number when none was given or it is blank', async () => {
    for (const poNumber of [undefined, null, '   ']) {
      const stub = stubFor();
      await svc(stub).createFromScan({ files: SCAN_FILES, poNumber });
      expect(insertedRow(stub).parsed_json.poNumber).toBe('ABC-000123');
      expect('enteredPoNumber' in insertedRow(stub).parsed_json).toBe(false);
    }
  });

  it('refuses a typed number over 64 characters before any work is done', async () => {
    const stub = stubFor();
    const err = await svc(stub)
      .createFromScan({ files: SCAN_FILES, poNumber: 'N'.repeat(65) })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).message).toMatch(/at most 64/);
    expect((err as ServiceError).code).toBe('validation_error');
    expect(stub.chainArgs.get('po_imports.insert')).toBeUndefined();
    expect(mockExtract).not.toHaveBeenCalled();
  });
});

describe('createFromScan: the model never sets our key', () => {
  it('drops an enteredPoNumber the model output carries when nothing was typed', async () => {
    mockExtract.mockResolvedValueOnce({
      poNumber: 'ABC-000123',
      enteredPoNumber: 'FORGED-1',
      vendorName: 'Acme',
      vendorAddress: '',
      orderDate: '',
      expectedDate: '',
      subtotal: 0,
      tax: 0,
      freight: 0,
      grandTotal: 0,
      overallConfidence: 0.95,
      lines: [],
    });
    const stub = stubFor();
    await svc(stub).createFromScan({ files: SCAN_FILES });
    expect('enteredPoNumber' in insertedRow(stub).parsed_json).toBe(false);
    expect(insertedRow(stub).parsed_json.poNumber).toBe('ABC-000123');
  });

  it('the typed value wins over a key the model carried', async () => {
    mockExtract.mockResolvedValueOnce({ poNumber: 'ABC-000123', enteredPoNumber: 'FORGED-1', lines: [], overallConfidence: 0.9 });
    const stub = stubFor();
    await svc(stub).createFromScan({ files: SCAN_FILES, poNumber: 'XYZ-777' });
    expect(insertedRow(stub).parsed_json.enteredPoNumber).toBe('XYZ-777');
  });

  it('refuses a typed number with a hidden character, in plain words', async () => {
    const stub = stubFor();
    const err = await svc(stub)
      .createFromScan({ files: SCAN_FILES, poNumber: 'AB\u200BC' })
      .catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('validation_error');
    expect((err as ServiceError).message).toMatch(/hidden/);
    expect(mockExtract).not.toHaveBeenCalled();
  });
});
