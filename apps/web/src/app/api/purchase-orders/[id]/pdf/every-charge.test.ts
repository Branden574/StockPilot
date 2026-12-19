import { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { InventoryService } from '@/server/services/inventory';
import { LocationsService } from '@/server/services/locations';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { ReceivingService } from '@/server/services/receiving';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehousesService } from '@/server/services/warehouses';
import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
  type QueryResult,
} from '@/test/supabase-mock';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn() }));
vi.mock('@/server/services/purchase-orders', () => ({ PurchaseOrdersService: vi.fn() }));
vi.mock('@/server/services/inventory', () => ({ InventoryService: vi.fn() }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: vi.fn() }));
vi.mock('@/server/services/locations', () => ({ LocationsService: vi.fn() }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: vi.fn() }));
vi.mock('@/server/services/receiving', () => ({ ReceivingService: vi.fn() }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return { ...actual, renderToStream: vi.fn(async () => Readable.from([]) as never) };
});
// The header logo: the purchase order must get only what this answers.
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

// Imported AFTER the mocks above so the route picks them up.
import { renderToStream } from '@react-pdf/renderer';
import { GET } from './route';

/**
 * The PDF prints EVERY charge of the purchase order. The data API cuts one
 * read at 1,000 rows, and this read used to ask once and fall back to "no
 * charges" on any error, so a long or failed read printed a total its lines
 * did not add up to. The stub answers like the data API (1,000 rows a read).
 */
describe('GET /api/purchase-orders/[id]/pdf: every charge', () => {
  const PO_ID = '0a000000-0000-4000-8000-0000000000f1';
  const charges = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      organization_id: 'org-1',
      purchase_order_id: PO_ID,
      label: `Charge ${i + 1}`,
      charge_type: 'fee',
      quantity: null,
      unit_cost: null,
      amount: 2,
      sort_order: i,
    }));

  function signIn(answer: QueryResult | ((call: MockCall) => QueryResult)) {
    const stub = makeSupabaseStub({
      'purchase_order_charges.select': answer,
      'organizations.select': { data: { name: 'Acme', logo_url: null, po_terms: null }, error: null },
    });
    vi.mocked(withApiContext).mockResolvedValue(
      makeServiceContext(stub.client, { organizationId: 'org-1', role: 'admin' }) as never,
    );
  }
  const getPdf = () =>
    GET(new NextRequest(`https://test.local/api/purchase-orders/${PO_ID}/pdf`), {
      params: Promise.resolve({ id: PO_ID }),
    });
  const printedCharges = () =>
    (vi.mocked(renderToStream).mock.calls[0]?.[0] as unknown as { props: { charges: unknown[] } }).props.charges;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(PurchaseOrdersService).mockImplementation(function () {
      return {
        get: async () => ({
          po: { id: PO_ID, po_number: 'PO-0001', status: 'sent', notes: null, expected_at: null,
            created_at: '2026-10-01T00:00:00.000Z', subtotal: 0, total: 0, supplier_id: null,
            destination_location_id: null, charter_id: null },
          lines: [],
        }),
      } as never;
    });
    vi.mocked(InventoryService).mockImplementation(function () { return { byIds: async () => [] } as never; });
    vi.mocked(SuppliersService).mockImplementation(function () { return { listForLookups: async () => [] } as never; });
    vi.mocked(LocationsService).mockImplementation(function () { return { list: async () => [] } as never; });
    vi.mocked(WarehousesService).mockImplementation(function () { return { list: async () => [] } as never; });
    vi.mocked(ReceivingService).mockImplementation(function () {
      return { listForPurchaseOrder: async () => ({ receipts: [], lines: [] }) } as never;
    });
  });

  for (const n of [0, 999, 1000, 1001, 2001]) {
    it(`prints all ${n} charges`, async () => {
      signIn(servedLikePostgrest(charges(n).reverse()));
      const res = await getPdf();
      expect(res.status).toBe(200);
      expect(printedCharges()).toHaveLength(n);
    });
  }

  it('does not print a PDF when the charges cannot be read', async () => {
    signIn({ data: null, error: { message: 'canceling statement due to statement timeout' } });
    const res = await getPdf();
    expect(res.status).toBe(500);
    expect(renderToStream).not.toHaveBeenCalled();
  });
});
