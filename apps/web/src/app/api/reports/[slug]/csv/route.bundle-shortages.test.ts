import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from './route';

const box = vi.hoisted(() => ({
  report: null as unknown,
}));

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
    async bundleShortages() {
      return box.report;
    }
  },
}));

const ROW = {
  itemId: 'i1',
  itemName: 'Pencil',
  itemSku: 'PEN-1',
  events: 4,
  unitsShort: 9,
  lastShortAt: '2026-12-01T10:00:00.000Z',
};

function ask() {
  return GET(new Request('https://test.local/api/reports/bundle-shortages/csv?days=365'), {
    params: Promise.resolve({ slug: 'bundle-shortages' }),
  });
}

beforeEach(() => {
  box.report = null;
});

describe('GET /api/reports/bundle-shortages/csv', () => {
  it('has no notice line when every event was counted', async () => {
    box.report = { rangeDays: 365, rows: [ROW], totalEvents: 4, totalUnitsShort: 9, readCut: null };
    const text = await (await ask()).text();
    expect(text).toContain('PEN-1');
    expect(text).not.toContain('#');
  });

  it('ends with a notice line saying how many of how many when the read was cut', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: 61200 },
    };
    const lines = (await (await ask()).text()).trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(
      '# Only the most recent 50,000 of 61,200 shortage events in this period are counted, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });

  it('ends with a notice line that says there are more when the total is unknown', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: null },
    };
    const lines = (await (await ask()).text()).trimEnd().split('\n');
    expect(lines[lines.length - 1]).toBe(
      '# Only the most recent 50,000 shortage events in this period are counted, and there are more, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });
});
