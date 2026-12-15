import { Readable } from 'node:stream';

import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { toInventoryCsv } from '@/lib/exports/export-csv';
import { getExportField } from '@/lib/exports/field-registry';
import type { InventoryExportSourceRow } from '@/lib/exports/source-row';
import {
  buildInventoryExportSourceRows,
  openInventoryExportCsvRead,
} from '@/lib/inventory-export';
import { audit } from '@/server/services/audit';
import { ServiceError } from '@/server/services/context';
import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * The streamed CSV and the buffered formats of POST /api/inventory/export:
 * what is checked before the first byte, what the audit row holds, how a
 * read that does not finish ends the file, and the words inside an Excel or
 * PDF file that holds only its first rows.
 */
let capturedElement: { props: Record<string, unknown> } | null = null;
vi.mock('@react-pdf/renderer', () => ({
  renderToStream: vi.fn(async (element: { props: Record<string, unknown> }) => {
    capturedElement = element;
    return Readable.from([Buffer.from('%PDF-1.7\n')]);
  }),
  StyleSheet: { create: <T,>(styles: T) => styles },
  Document: 'Document',
  Page: 'Page',
  Text: 'Text',
  View: 'View',
  Image: 'Image',
  Font: { register: () => {} },
}));
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilterFor: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/inventory-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inventory-export')>();
  return { ...actual, buildInventoryExportSourceRows: vi.fn(), openInventoryExportCsvRead: vi.fn() };
});
vi.mock('@/lib/exports/export-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/exports/export-images')>();
  return {
    ...actual,
    attachExportImages: vi.fn(async () => {}),
    fetchExportImageBytes: vi.fn(async () => ({
      images: new Map(),
      skipped: 0,
      truncated: false,
      skippedReasons: { rateLimited: 0, timeout: 0, unsupported: 0, oversized: 0, other: 0, deadline: 0 },
    })),
  };
});
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

import { POST } from './route';

function ctx(role: 'admin' | 'viewer' = 'admin') {
  const stub = makeSupabaseStub({
    'organizations.select': { data: { name: 'Demo Co', logo_url: null }, error: null },
  });
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    supabase: stub.client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  };
}

function req(body: unknown): Parameters<typeof POST>[0] {
  return new Request('https://test.local/api/inventory/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

const row = (i: number): InventoryExportSourceRow => ({
  id: `i-${i}`,
  itemType: 'product',
  name: `Made-up item ${i}`,
  sku: `SKU-${i}`,
  barcode: `BC${i}`,
  status: 'active',
  quantityOnHand: i,
  reorderPoint: 0,
  reorderQuantity: 0,
  unitCost: 1,
  retailPrice: 2,
  category: 'Sample',
  primaryLocation: '',
  supplier: '',
  warehouse: 'Main',
  charter: 'Generic',
  trackingType: 'none',
  author: '',
  isbn: '',
  grade: '',
  rackNumber: '',
  rackRow: '',
  crateColor: '',
  crateNumber: '',
  rackLabel: '',
  crateLabel: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  image: null,
  legacyRawBookFields: { grade: '', rackNumber: '', rackRow: '', crateColor: '', crateNumber: '' },
});

const NAME_SKU = ['name', 'sku'];
const fieldsNameSku = NAME_SKU.map((k) => getExportField(k as never)!);

/** A CSV read of `n` rows in pages of `size`, pages made on demand. */
function csvRead(n: number, size = 1000) {
  const all = Array.from({ length: n }, (_, i) => row(i));
  const page = (from: number) => ({
    rows: all.slice(from, from + size),
    next: from + size < n ? String(from + size) : null,
  });
  const readPage = vi.fn(async (c: string) => page(Number(c)));
  vi.mocked(openInventoryExportCsvRead).mockResolvedValue({
    slug: 'inventory',
    total: n,
    firstPage: page(0),
    readPage,
  } as never);
  return { all, readPage };
}

beforeEach(() => {
  vi.clearAllMocks();
  capturedElement = null;
  vi.mocked(withApiContext).mockResolvedValue(ctx());
  vi.mocked(exportRateLimited).mockResolvedValue(null);
  vi.mocked(audit).mockResolvedValue(undefined);
});

describe('POST /api/inventory/export: a streamed CSV', () => {
  it('answers 200 with a stream and the same headers, no length, and the buffered file bytes', async () => {
    const { all } = csvRead(2500);
    const res = await POST(req({ format: 'csv', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Length')).toBeNull();
    expect(res.headers.get('Content-Disposition')).toMatch(/filename="[^"]+\.csv"$/);
    expect(await res.text()).toBe(
      toInventoryCsv({ fields: fieldsNameSku, rows: all, itemTypeKind: 'other' }),
    );
  });

  it('a first read that fails is an ordinary answer with a status, and nothing was written', async () => {
    vi.mocked(openInventoryExportCsvRead).mockRejectedValue(
      new ServiceError('internal_error', 'read failed'),
    );
    const res = await POST(req({ format: 'csv', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(res.status).toBe(500);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(audit).not.toHaveBeenCalled();
  });

  it('a later page that fails ends the file with its line and then fails the read: no file is saved', async () => {
    const { readPage } = csvRead(3000);
    readPage.mockRejectedValue(new Error('page failed'));
    const res = await POST(req({ format: 'csv', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    let error: unknown = null;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += dec.decode(value);
      }
    } catch (e) {
      error = e;
    }
    expect(error).toBeTruthy();
    expect(text.split('\n').pop()).toBe(
      '"# INCOMPLETE: this file stops after 1,000 of 3,000 rows because the read did not finish. Export again."',
    );
  });

  it('writes one audit row before the first byte, with counts and never row values or the search text', async () => {
    csvRead(1200);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.mocked(audit).mockReturnValue(held);
    const order: string[] = [];
    const pending = POST(
      req({ format: 'csv', scope: 'filtered', itemType: 'all', fields: NAME_SKU, filters: { q: 'secret-search-text' } }),
    ).then((r) => {
      order.push('answered');
      return r;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(audit).toHaveBeenCalledTimes(1);
    expect(order).toEqual([]); // not answered while the audit write is awaited
    release();
    const res = await pending;
    expect(res.status).toBe(200);
    const [payload] = vi.mocked(audit).mock.calls[0]!;
    expect(payload).toMatchObject({
      event: 'inventory.exported',
      extra: {
        format: 'csv',
        scope: 'filtered',
        itemType: 'all',
        matched: 1200,
        limitApplies: false,
        fieldCount: 2,
      },
    });
    const text = JSON.stringify(payload);
    expect(text).not.toContain('secret-search-text');
    expect(text).not.toContain('Made-up item');
    await res.text();
  });

  it('counts a view past the CSV limit as limited', async () => {
    csvRead(100_001, 1000);
    const res = await POST(req({ format: 'csv', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      extra: { matched: 100_001, limitApplies: true },
    });
    await res.body!.cancel();
  });

  it('spends the export budget before any page is read', async () => {
    csvRead(10);
    await POST(req({ format: 'csv', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    const limiter = vi.mocked(exportRateLimited).mock.invocationCallOrder[0]!;
    const read = vi.mocked(openInventoryExportCsvRead).mock.invocationCallOrder[0]!;
    expect(limiter).toBeLessThan(read);
  });

  it('a refused caller reads nothing and writes no audit row', async () => {
    vi.mocked(withApiContext).mockResolvedValue(ctx('viewer'));
    const res = await POST(req({ format: 'csv', scope: 'all', itemType: 'all' }));
    expect(res.status).toBe(403);
    expect(openInventoryExportCsvRead).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('POST /api/inventory/export: Excel and PDF hold their first rows and say so', () => {
  function sourceRows(n: number, total: number) {
    vi.mocked(buildInventoryExportSourceRows).mockResolvedValue({
      rows: Array.from({ length: n }, (_, i) => row(i)),
      total,
      truncated: total > n,
      slug: 'inventory',
    } as never);
  }

  it('the Excel file says it shows the first 1,000 of the total, and is sent as a stream', async () => {
    sourceRows(1000, 41_230);
    const res = await POST(req({ format: 'xlsx', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(res.status).toBe(200);
    expect(res.body).toBeInstanceOf(ReadableStream);
    expect(res.headers.get('Content-Length')).toBeNull();
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe('PK');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as never);
    const cells: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => cells.push(String(c.value)))));
    expect(cells).toContain('Showing the first 1,000 of 41,230 items. Export as CSV to get all of them.');
    expect(cells.join('\n')).not.toContain('10000');
  });

  it('the PDF footer says it, and the subtitle no longer names a number that was not enforced', async () => {
    sourceRows(1000, 41_230);
    await POST(req({ format: 'pdf', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(capturedElement!.props.footerNote).toBe(
      'Showing the first 1,000 of 41,230 items. Export as CSV to get all of them.',
    );
    expect(String(capturedElement!.props.subtitle)).not.toContain('10000');
  });

  it('a selection of 3,000 gives 1,000 rows with the true total in the words', async () => {
    sourceRows(1000, 3000);
    await POST(
      req({
        format: 'pdf',
        scope: 'selected',
        itemType: 'all',
        ids: Array.from({ length: 3000 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`),
        fields: NAME_SKU,
      }),
    );
    expect(String(capturedElement!.props.footerNote)).toContain('1,000 of 3,000 items');
  });

  it('writes the audit row for Excel and PDF too', async () => {
    sourceRows(10, 10);
    await POST(req({ format: 'xlsx', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    await POST(req({ format: 'pdf', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(vi.mocked(audit).mock.calls.map((c) => (c[0].extra as { format: string }).format)).toEqual(['xlsx', 'pdf']);
  });

  it('a file that holds every row has no limit words', async () => {
    sourceRows(10, 10);
    await POST(req({ format: 'pdf', scope: 'all', itemType: 'all', fields: NAME_SKU }));
    expect(capturedElement!.props.footerNote).toBeUndefined();
  });
});
