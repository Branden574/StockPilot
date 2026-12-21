import { Readable } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A PDF the shared report builder cannot make inside the route's 60 s and
 * memory budget is refused with a sentence, before any photo is fetched, any
 * byte is rendered or the audit row is written. The limit is
 * REPORT_PDF_MAX_ROWS (src/lib/pdf/report-row-limit.ts).
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn(async () => null) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn() }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return { ...actual, renderToStream: vi.fn(async () => Readable.from([Buffer.from('%PDF')])) };
});
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

import { renderToStream } from '@react-pdf/renderer';

import { withApiContext } from '@/lib/auth/api-context';
import { audit } from '@/server/services/audit';
import { ItemImagesService } from '@/server/services/item-images';
import { ReportsService } from '@/server/services/reports';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

function signIn() {
  const s = makeSupabaseStub({
    'organizations.select': { data: { name: 'Acme', logo_url: null }, error: null },
  });
  vi.mocked(withApiContext).mockResolvedValue(
    makeServiceContext(s.client, { role: 'manager' }) as never,
  );
}

async function get(slug: string, qs = '') {
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest(`https://test.local/api/reports/${slug}/pdf${qs}`), {
    params: Promise.resolve({ slug }),
  });
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

const shrinkageRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    movementId: `m-${i}`,
    createdAt: '2026-12-01T10:00:00Z',
    itemId: `item-${i}`,
    sku: `SKU-${i}`,
    itemName: `Made up item ${i}`,
    quantityChange: -1,
    unitCost: 1,
    costImpact: 1,
    reason: null,
    notes: null,
  }));

const velocityRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    itemId: `item-${i}`,
    sku: `SKU-${i}`,
    name: `Made up item ${i}`,
    warehouseName: 'Main',
    categoryName: null,
    quantityOnHand: 1,
    unitCost: 1,
    unitsOut: 1,
    valueOut: 1,
    lastOutAt: null,
    velocityClass: 'A',
  }));

let photos: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  signIn();
  photos = vi
    .spyOn(ItemImagesService.prototype, 'primaryImagesForServerDecoding')
    .mockResolvedValue(new Map());
});

describe('GET /api/reports/[slug]/pdf: the row limit', () => {
  it('shrinkage past the limit: 400 with the sentence (shorter period offered), nothing fetched, rendered or audited', async () => {
    vi.spyOn(ReportsService.prototype, 'shrinkage').mockResolvedValue({
      rows: shrinkageRows(4_001),
      totalUnits: 4_001,
      totalCost: 4_001,
    } as never);
    const r = await get('shrinkage', '?days=90');
    expect(r.status).toBe(400);
    expect(r.body?.error).toBe('validation_error');
    expect(r.body?.message).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Choose a shorter period, or download the CSV instead.',
    );
    expect(photos).not.toHaveBeenCalled();
    expect(renderToStream).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('shrinkage at exactly the limit still renders', async () => {
    vi.spyOn(ReportsService.prototype, 'shrinkage').mockResolvedValue({
      rows: shrinkageRows(4_000),
      totalUnits: 4_000,
      totalCost: 4_000,
    } as never);
    const r = await get('shrinkage', '?days=90');
    expect(r.status).toBe(200);
    expect(renderToStream).toHaveBeenCalledTimes(1);
  });

  it('velocity class past the limit: 400 with the sentence without a period (its rows are every item)', async () => {
    vi.spyOn(ReportsService.prototype, 'velocityClass').mockResolvedValue({
      summary: { A: 4_500, B: 0, C: 0, D: 0 },
      rows: velocityRows(4_500),
    } as never);
    const r = await get('velocity-class', '?days=90');
    expect(r.status).toBe(400);
    expect(r.body?.message).toBe(
      'Too many rows for one PDF (4,500; the limit is 4,000). Download the CSV instead.',
    );
    expect(photos).not.toHaveBeenCalled();
    expect(renderToStream).not.toHaveBeenCalled();
  });

  it('a short report (a few hundred rows) is not touched', async () => {
    vi.spyOn(ReportsService.prototype, 'velocityClass').mockResolvedValue({
      summary: { A: 300, B: 0, C: 0, D: 0 },
      rows: velocityRows(300),
    } as never);
    const r = await get('velocity-class', '?days=90');
    expect(r.status).toBe(200);
  });

  it('bundle shortages: a cut read keeps its footer and subtitle when the file fits, and the limit still refuses a long one', async () => {
    const row = (i: number) => ({
      itemId: `item-${i}`,
      itemName: `Made up item ${i}`,
      itemSku: `SKU-${i}`,
      events: 1,
      unitsShort: 1,
      lastShortAt: null,
    });
    const spy = vi.spyOn(ReportsService.prototype, 'bundleShortages').mockResolvedValue({
      rangeDays: 90,
      rows: [row(1)],
      totalEvents: 1,
      totalUnitsShort: 1,
      readCut: { counted: 50000, total: 61200 },
    } as never);
    const ok = await get('bundle-shortages', '?days=90');
    expect(ok.status).toBe(200);
    const props = (vi.mocked(renderToStream).mock.calls.at(-1)?.[0] as unknown as {
      props: { footerNote?: string };
    }).props;
    expect(props.footerNote).toContain('Only the most recent 50,000 of 61,200 shortage events');

    spy.mockResolvedValue({
      rangeDays: 90,
      rows: Array.from({ length: 4_001 }, (_, i) => row(i)),
      totalEvents: 4_001,
      totalUnitsShort: 4_001,
      readCut: { counted: 50000, total: 61200 },
    } as never);
    const refused = await get('bundle-shortages', '?days=90');
    expect(refused.status).toBe(400);
    expect(refused.body?.message).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Choose a shorter period, or download the CSV instead.',
    );
  });
});
