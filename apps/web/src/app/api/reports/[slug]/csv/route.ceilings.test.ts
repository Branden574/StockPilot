import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const box = vi.hoisted(() => ({ scorecard: null as unknown, costHistory: null as unknown }));

vi.mock('@/server/lib/api-read-context', () => ({
  apiReadContext: vi.fn(async () => ({
    ctx: {
      organizationId: 'org-1',
      userId: 'u-1',
      role: 'owner',
      permissions: new Set(['reports:export', 'reports:read']),
      mfaRequired: false,
      mfaSatisfied: true,
    },
  })),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  assertPermission: vi.fn(),
}));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn().mockResolvedValue(null) }));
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

const askScorecard = () =>
  GET(new Request('https://test.local/api/reports/supplier-scorecard/csv?days=365'), {
    params: Promise.resolve({ slug: 'supplier-scorecard' }),
  });
const askCost = () =>
  GET(new Request(`https://test.local/api/reports/item-cost-history/csv?itemId=${ITEM}`), {
    params: Promise.resolve({ slug: 'item-cost-history' }),
  });

beforeEach(() => {
  box.scorecard = null;
  box.costHistory = null;
});

describe('GET /api/reports/supplier-scorecard/csv', () => {
  const base = { rangeDays: 365, rows: [SUPPLIER_ROW], totalPos: 4, totalSpend: 100, totalOpenValue: 40 };

  it('has no notice line when every purchase order was counted', async () => {
    box.scorecard = { ...base, readCut: null };
    const text = await (await askScorecard()).text();
    expect(text).toContain('Acme');
    expect(text).not.toContain('#');
  });

  it('ends with a notice line saying how many of how many when the read was cut', async () => {
    box.scorecard = { ...base, readCut: { counted: 50000, total: 61200 } };
    const lines = (await (await askScorecard()).text()).trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(
      '# Only the most recent 50,000 of 61,200 purchase orders in this period are counted, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
  });
});

describe('GET /api/reports/item-cost-history/csv', () => {
  it('has no notice line when every line was counted', async () => {
    box.costHistory = { ...COST, readCut: null };
    const text = await (await askCost()).text();
    expect(text).toContain('Acme');
    expect(text).not.toContain('#');
  });

  it('ends with a notice line saying how many of how many when a source was cut', async () => {
    box.costHistory = {
      ...COST,
      readCut: { orderLines: { counted: 10000, total: 12345 }, receiptLines: null },
    };
    const lines = (await (await askCost()).text()).trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(
      '# Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
  });
});
