import { Readable } from 'node:stream';

import { unzipSync } from 'fflate';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { withApiContext } from '@/lib/auth/api-context';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { reportError } from '@/lib/error-reporter';
import { audit } from '@/server/services/audit';
import { InventoryService } from '@/server/services/inventory';
import { LocationsService } from '@/server/services/locations';
import { PoAttachmentsService } from '@/server/services/po-attachments';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { ReceivingService } from '@/server/services/receiving';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehousesService } from '@/server/services/warehouses';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn(async () => null) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/server/services/po-attachments', () => ({ PoAttachmentsService: vi.fn() }));
vi.mock('@/server/services/purchase-orders', () => ({ PurchaseOrdersService: vi.fn() }));
vi.mock('@/server/services/inventory', () => ({ InventoryService: vi.fn() }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: vi.fn() }));
vi.mock('@/server/services/locations', () => ({ LocationsService: vi.fn() }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: vi.fn() }));
vi.mock('@/server/services/receiving', () => ({ ReceivingService: vi.fn() }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return { ...actual, renderToStream: vi.fn() };
});
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

// Imported AFTER the mocks above so the route picks them up.
import { renderToStream } from '@react-pdf/renderer';
import { GET } from './route';

/**
 * The context read runs inside the route's try. Its fallback throws one of two
 * errors with a fixed sentence when it cannot check the caller's permissions
 * or account status; since S16 the route answered both with "Something went
 * wrong" (S31, LS1). They answer their own sentence again, reported as a
 * warning.
 */
describe('GET /api/purchase-orders/[id]/attachments.zip — a check that could not run', () => {
  const PO_ID = '0a000000-0000-4000-8000-0000000000f1';

  function get() {
    return GET(new NextRequest(`http://localhost/api/purchase-orders/${PO_ID}/attachments.zip`), {
      params: Promise.resolve({ id: PO_ID }),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers the permission check's own sentence, reported as a warning", async () => {
    const e = new PermissionsUnavailableError();
    vi.mocked(withApiContext).mockRejectedValueOnce(e);
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Your permissions could not be checked. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'po.attachments_zip', level: 'warning' });
  });

  it("answers the account status check's own sentence, reported as a warning", async () => {
    const e = new AccountStatusUnavailableError();
    vi.mocked(withApiContext).mockRejectedValueOnce(e);
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'internal_error',
      message: 'Account status could not be verified. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'po.attachments_zip', level: 'warning' });
  });

  it("answers anything else with the fixed sentence, never the error's text, reported as an error", async () => {
    const e = new Error('connect ECONNREFUSED 10.0.0.1:5432');
    vi.mocked(withApiContext).mockRejectedValueOnce(e);
    const res = await get();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'internal_error',
      message: 'Something went wrong. Please try again.',
    });
    expect(text).not.toContain('ECONNREFUSED');
    expect(reportError).toHaveBeenCalledWith(e, { tag: 'po.attachments_zip' });
  });
});

/**
 * The purchase order's own PDF in the zip is built in this request, from the
 * same builder the PDF route uses and with the caller's own context: the zip
 * makes no HTTP request of its own.
 */
describe('GET /api/purchase-orders/[id]/attachments.zip — the purchase order PDF', () => {
  const PO_ID = '0a000000-0000-4000-8000-0000000000f2';
  const PDF_BYTES = new TextEncoder().encode('%PDF-1.4 made-up purchase order');
  const SLIP_BYTES = new TextEncoder().encode('made-up packing slip');
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    const stub = makeSupabaseStub({
      'purchase_order_charges.select': { data: [], error: null },
      'organizations.select': { data: { name: 'Acme', logo_url: null, po_terms: null }, error: null },
    });
    vi.mocked(withApiContext).mockResolvedValue(
      makeServiceContext(stub.client, { organizationId: 'org-1', role: 'admin' }) as never,
    );
    vi.mocked(PurchaseOrdersService).mockImplementation(function () {
      return {
        get: async () => ({
          po: {
            id: PO_ID,
            po_number: 'PO-0042',
            status: 'sent',
            notes: null,
            expected_at: null,
            created_at: '2026-10-01T00:00:00.000Z',
            subtotal: 0,
            total: 0,
            supplier_id: null,
            destination_location_id: null,
            charter_id: null,
          },
          lines: [],
        }),
      } as never;
    });
    vi.mocked(PoAttachmentsService).mockImplementation(function () {
      return {
        listRaw: async () => [
          { storage_path: 'org-1/po/slip.txt', file_name: 'Slip.txt', content_type: 'text/plain' },
        ],
        download: async () => SLIP_BYTES,
      } as never;
    });
    vi.mocked(InventoryService).mockImplementation(function () {
      return { byIds: async () => [] } as never;
    });
    vi.mocked(SuppliersService).mockImplementation(function () {
      return { listForLookups: async () => [] } as never;
    });
    vi.mocked(LocationsService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
    vi.mocked(ReceivingService).mockImplementation(function () {
      return { listForPurchaseOrder: async () => ({ receipts: [], lines: [] }) } as never;
    });
    vi.mocked(renderToStream).mockImplementation(
      async () => Readable.from([Buffer.from(PDF_BYTES)]) as never,
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  async function getZip() {
    return GET(new NextRequest(`https://test.local/api/purchase-orders/${PO_ID}/attachments.zip`), {
      params: Promise.resolve({ id: PO_ID }),
    });
  }

  it('holds the rendered PDF bytes and the attachments, with no HTTP request', async () => {
    const res = await getZip();
    expect(res.status).toBe(200);
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual(['PO-0042.pdf', 'Slip.txt']);
    expect(Array.from(entries['PO-0042.pdf']!)).toEqual(Array.from(PDF_BYTES));
    expect(Array.from(entries['Slip.txt']!)).toEqual(Array.from(SLIP_BYTES));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('renders the PDF from the purchase order the zip read', async () => {
    await getZip();
    expect(renderToStream).toHaveBeenCalledTimes(1);
    const element = vi.mocked(renderToStream).mock.calls[0]?.[0] as unknown as {
      props: { po: { poNumber: string }; org: { name: string } };
    };
    expect(element.props.po.poNumber).toBe('PO-0042');
    expect(element.props.org.name).toBe('Acme');
  });

  it('records the PDF export in the audit trail, as the PDF route does', async () => {
    await getZip();
    expect(audit).toHaveBeenCalledWith(
      { event: 'pdf.exported', entityType: 'purchase_order', entityId: PO_ID, extra: { format: 'pdf' } },
      expect.anything(),
    );
  });

  it('still ships the attachments when the PDF cannot be built', async () => {
    vi.mocked(renderToStream).mockRejectedValueOnce(new Error('render failed'));
    const res = await getZip();
    expect(res.status).toBe(200);
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(['Slip.txt']);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), { tag: 'po.attachments_zip.pdf' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still ships the attachments when the PDF takes longer than 20 seconds', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(renderToStream).mockImplementationOnce(() => new Promise(() => {}) as never);
      const pending = getZip();
      await vi.advanceTimersByTimeAsync(20_001);
      const res = await pending;
      expect(res.status).toBe(200);
      const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
      expect(Object.keys(entries)).toEqual(['Slip.txt']);
      expect(reportError).toHaveBeenCalledWith(expect.any(Error), { tag: 'po.attachments_zip.pdf' });
    } finally {
      vi.useRealTimers();
    }
  });
});
