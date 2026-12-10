import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * N88 (leftover of N73): the report PDFs print their dates, the "as of" line
 * under the title and the row dates, in the organization's time zone, not in
 * Pacific time. Checked at 06:30Z on Dec 10, 2026, when it is already Dec 10 in
 * New York and still Dec 9 in Los Angeles. All names are made up.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn(async () => null) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn() }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return { ...actual, renderToStream: vi.fn(actual.renderToStream) };
});
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

import { renderToStream } from '@react-pdf/renderer';

import { withApiContext } from '@/lib/auth/api-context';
import { ItemImagesService } from '@/server/services/item-images';
import { ReportsService } from '@/server/services/reports';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

const AFTER_EASTERN_MIDNIGHT = '2026-12-10T06:30:00Z';

function signIn(timezone: string) {
  const s = makeSupabaseStub({
    'organizations.select': { data: { name: 'Example Org', logo_url: null, timezone }, error: null },
  });
  vi.mocked(withApiContext).mockResolvedValue(
    makeServiceContext(s.client, { role: 'manager' }) as never,
  );
  vi.spyOn(ItemImagesService.prototype, 'primaryImagesForServerDecoding').mockResolvedValue(
    new Map(),
  );
}

async function render(slug: string, qs = '') {
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest(`https://test.local/api/reports/${slug}/pdf${qs}`), {
    params: Promise.resolve({ slug }),
  });
  expect(res.status).toBe(200);
  await res.arrayBuffer();
  const element = vi.mocked(renderToStream).mock.calls.at(-1)?.[0] as unknown as {
    props: { subtitle?: string; sections: { rows: { cells: Record<string, unknown> }[] }[] };
  };
  return element.props;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(AFTER_EASTERN_MIDNIGHT));
});
afterEach(() => vi.useRealTimers());

describe('report PDF dates are in the organization time zone (N88)', () => {
  it.each([
    ['America/New_York', 'Dec 10, 2026'],
    ['America/Los_Angeles', 'Dec 09, 2026'],
  ])('reorder forecast "as of" line, %s', async (tz, day) => {
    signIn(tz);
    vi.spyOn(ReportsService.prototype, 'reorderForecast').mockResolvedValue({ rows: [] } as never);
    expect((await render('reorder-forecast')).subtitle).toBe(`as of ${day}`);
  });

  it.each([
    ['America/New_York', 'Dec 10, 2026'],
    ['America/Los_Angeles', 'Dec 09, 2026'],
  ])('inventory valuation "as of" line, %s', async (tz, day) => {
    signIn(tz);
    vi.spyOn(ReportsService.prototype, 'inventoryValuation').mockResolvedValue({
      rows: [],
      totals: {},
    } as never);
    expect((await render('inventory-valuation')).subtitle).toContain(`as of ${day}`);
  });

  it.each([
    ['America/New_York', 'Dec 10, 2026'],
    ['America/Los_Angeles', 'Dec 09, 2026'],
  ])('a shrinkage row date, %s', async (tz, day) => {
    signIn(tz);
    vi.spyOn(ReportsService.prototype, 'shrinkage').mockResolvedValue({
      totalUnits: 1,
      totalCost: 1,
      rows: [
        {
          itemId: 'i-1',
          sku: 'EX-1',
          itemName: 'Example item',
          quantityChange: -1,
          createdAt: AFTER_EASTERN_MIDNIGHT,
        },
      ],
    } as never);
    const props = await render('shrinkage', '?days=30');
    expect(props.sections[0]!.rows[0]!.cells.when).toBe(day);
  });
});
