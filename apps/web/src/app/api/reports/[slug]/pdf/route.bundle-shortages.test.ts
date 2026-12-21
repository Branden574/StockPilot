// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { name: 'Demo Co', logo_url: null, timezone: 'UTC' },
                error: null,
              }),
            }),
          }),
        }),
      },
    },
  })),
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
    async bundleShortages() {
      return box.report;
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

const ROW = {
  itemId: 'i1',
  itemName: 'Pencil',
  itemSku: 'PEN-1',
  events: 4,
  unitsShort: 9,
  lastShortAt: '2026-12-01T10:00:00.000Z',
};

async function ask() {
  const res = await GET(
    new Request('https://test.local/api/reports/bundle-shortages/pdf?days=365') as never,
    { params: Promise.resolve({ slug: 'bundle-shortages' }) },
  );
  expect(res.status).toBe(200);
}

beforeEach(() => {
  rendered.props = null;
});

describe('GET /api/reports/bundle-shortages/pdf', () => {
  it('has no notice when every event was counted', async () => {
    box.report = { rangeDays: 365, rows: [ROW], totalEvents: 4, totalUnitsShort: 9, readCut: null };
    await ask();
    expect(rendered.props?.footerNote).toBeUndefined();
    expect(rendered.props?.subtitle).toBe('Last 365 days');
  });

  it('prints the notice in the subtitle and the footer when the read was cut', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: 61200 },
    };
    await ask();
    expect(rendered.props?.subtitle).toBe(
      'Last 365 days · Incomplete: 50,000 of 61,200 shortage events counted',
    );
    expect(rendered.props?.footerNote).toBe(
      'Only the most recent 50,000 of 61,200 shortage events in this period are counted, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });

  it('prints the notice without a total when the total is unknown', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: null },
    };
    await ask();
    expect(rendered.props?.subtitle).toBe(
      'Last 365 days · Incomplete: 50,000 shortage events counted, and there are more',
    );
  });
});
