import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ReportsService } from '@/server/services/reports';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn(async () => null) }));
vi.mock('@/server/services/reports', () => ({ ReportsService: vi.fn() }));

const ITEM = '11111111-2222-4333-8444-555555555555';
const COST = {
  series: [
    {
      supplierName: 'Acme',
      points: [{ date: '2026-08-01T00:00:00.000Z', source: 'receipt', unitCost: 12 }],
    },
  ],
  timeZone: 'UTC',
};

async function workbook(readCut: unknown) {
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'admin' as const,
    supabase: makeSupabaseStub({}).client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>([]),
  } as never);
  vi.mocked(ReportsService).mockImplementation(function () {
    return { gate: () => {}, itemCostHistoryReport: async () => ({ ...COST, readCut }) } as never;
  });
  const res = await GET(
    new Request(`https://test.local/api/reports/item-cost-history/xlsx?itemId=${ITEM}`, { method: 'GET' }),
  );
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return wb;
}

beforeEach(() => vi.clearAllMocks());

describe('GET /api/reports/item-cost-history/xlsx: a read that was cut says so', () => {
  it('has one sheet and no note when every line was counted', async () => {
    const wb = await workbook(null);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Cost history']);
  });

  it('adds a "Read note" sheet with the sentence, and leaves the data sheet as it was', async () => {
    const wb = await workbook({ orderLines: { counted: 10000, total: 12345 }, receiptLines: null });
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Cost history', 'Read note']);
    expect(wb.getWorksheet('Cost history')!.rowCount).toBe(2);
    expect(String(wb.getWorksheet('Read note')!.getCell('A1').value)).toBe(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
  });
});
