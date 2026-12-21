// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const box = vi.hoisted(() => ({ scorecard: null as unknown, costHistory: null as unknown }));

vi.mock('@/server/lib/api-read-context', () => ({
  apiReadContext: vi.fn(async () => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({
        data: { name: 'Demo Co', logo_url: null, timezone: 'UTC', sku: 'PEN-1' },
        error: null,
      }),
    };
    return {
      ctx: {
        organizationId: 'org-1',
        userId: 'u-1',
        role: 'owner',
        permissions: new Set(['reports:export', 'reports:read']),
        mfaRequired: false,
        mfaSatisfied: true,
        supabase: { from: () => chain },
      },
    };
  }),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  assertPermission: vi.fn(),
}));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn().mockResolvedValue(null) }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: class {
    primaryImagesForServerDecoding = async () => new Map();
  },
}));
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
  prefetchImagesAsDataUris: vi.fn(async () => new Map()),
}));
vi.mock('@/server/services/reports', () => ({
  ReportsService: class {
    gate() {}
    async supplierScorecard() {
      return box.scorecard;
    }
    async itemCostHistoryReport() {
      return box.costHistory;
    }
  },
}));
const rendered = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return {
    ...actual,
    renderToStream: vi.fn(async (element: { props: Record<string, unknown> }) => {
      rendered.props = element.props;
      const { Readable } = await import('node:stream');
      return Readable.from([Buffer.from('pdf')]);
    }),
  };
});

import { GET } from './route';

const SUPPLIER_ROW = {
  supplierId: 's1',
  supplierName: 'Acme',
  totalPos: 4,
  receivedPos: 2,
  openPos: 2,
  totalSpend: 100,
  openValue: 40,
  onTimeRate: 0.5,
  avgLeadDays: 3,
  fillRate: 0.9,
  lastReceivedAt: '2026-12-01T10:00:00.000Z',
};
const ITEM = '11111111-2222-4333-8444-555555555555';
const COST = {
  itemId: ITEM,
  series: [
    {
      supplierId: 's1',
      supplierName: 'Acme',
      points: [{ date: '2026-08-01T00:00:00.000Z', unitCost: 3.5, source: 'receipt' }],
    },
  ],
  lastUnitCost: 3.5,
  avgUnitCost: 3.5,
  pointCount: 1,
  timeZone: 'UTC',
};

async function ask(slug: string, query: string) {
  const res = await GET(
    new Request(`https://test.local/api/reports/${slug}/pdf?${query}`) as never,
    { params: Promise.resolve({ slug }) },
  );
  expect(res.status).toBe(200);
}

beforeEach(() => {
  rendered.props = null;
});

describe('GET /api/reports/supplier-scorecard/pdf', () => {
  const base = { rangeDays: 365, rows: [SUPPLIER_ROW], totalPos: 4, totalSpend: 100, totalOpenValue: 40 };

  it('has no notice when every purchase order was counted', async () => {
    box.scorecard = { ...base, readCut: null };
    await ask('supplier-scorecard', 'days=365');
    expect(rendered.props?.footerNote).toBeUndefined();
    expect(rendered.props?.subtitle).toBe('Last 365 days');
  });

  it('prints the notice in the subtitle and the footer when the read was cut', async () => {
    box.scorecard = { ...base, readCut: { counted: 50000, total: 61200 } };
    await ask('supplier-scorecard', 'days=365');
    expect(rendered.props?.subtitle).toBe(
      'Last 365 days · Incomplete: 50,000 of 61,200 purchase orders counted',
    );
    expect(rendered.props?.footerNote).toBe(
      'Only the most recent 50,000 of 61,200 purchase orders in this period are counted, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
  });
});

describe('GET /api/reports/item-cost-history/pdf', () => {
  it('keeps its own footer and adds no notice when every line was counted', async () => {
    box.costHistory = { ...COST, readCut: null };
    await ask('item-cost-history', `itemId=${ITEM}`);
    expect(rendered.props?.footerNote).toBe('Last: $3.50 · Average: $3.50');
    expect(String(rendered.props?.subtitle)).not.toContain('Incomplete');
  });

  it('prints the notice in the subtitle and under its own footer when a source was cut', async () => {
    box.costHistory = {
      ...COST,
      readCut: { orderLines: { counted: 10000, total: 12345 }, receiptLines: null },
    };
    await ask('item-cost-history', `itemId=${ITEM}`);
    expect(rendered.props?.subtitle).toBe(
      '1 supplier · 1 observation · Incomplete: 10,000 of 12,345 purchase order lines counted',
    );
    expect(rendered.props?.footerNote).toBe(
      'Last: $3.50 · Average: $3.50\nOnly 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
  });
});
