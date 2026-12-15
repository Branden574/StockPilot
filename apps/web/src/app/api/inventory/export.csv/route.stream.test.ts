import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toCsv } from '@/lib/csv';
import { withApiContext } from '@/lib/auth/api-context';
import { INVENTORY_EXPORT_HEADERS, openLegacyInventoryCsvRead } from '@/lib/inventory-export';
import { ServiceError } from '@/server/services/context';
import { audit } from '@/server/services/audit';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// The legacy flat CSV link (the assistant's download link) is read and sent
// page by page by the same writer as the export dialog's CSV.
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilterFor: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/inventory-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inventory-export')>();
  return { ...actual, openLegacyInventoryCsvRead: vi.fn() };
});

import { GET } from './route';

const record = (n: number): Record<string, string | number> => ({
  ...Object.fromEntries(INVENTORY_EXPORT_HEADERS.map((h) => [h, ''])),
  name: `Made-up item ${n}`,
  sku: `SKU-${n}`,
  quantity_on_hand: n,
});

const request = () => new Request('https://test.local/api/inventory/export.csv', { method: 'GET' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(withApiContext).mockResolvedValue(makeServiceContext(makeSupabaseStub().client, { role: 'admin' }));
});

describe('GET /api/inventory/export.csv - streamed', () => {
  it('a view over two pages is the same bytes the buffered writer gives', async () => {
    const p1 = [record(1), record(2)];
    const p2 = [record(3)];
    vi.mocked(openLegacyInventoryCsvRead).mockResolvedValue({
      headers: [...INVENTORY_EXPORT_HEADERS],
      slug: 'inventory',
      total: 3,
      firstPage: { rows: p1, next: 'c1' },
      readPage: async () => ({ rows: p2, next: null }),
    } as never);
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(await res.text()).toBe(toCsv([...INVENTORY_EXPORT_HEADERS], [...p1, ...p2]));
  });

  it('writes one audit row with counts and no row values', async () => {
    vi.mocked(openLegacyInventoryCsvRead).mockResolvedValue({
      headers: [...INVENTORY_EXPORT_HEADERS],
      slug: 'inventory',
      total: 1,
      firstPage: { rows: [record(1)], next: null },
      readPage: async () => ({ rows: [], next: null }),
    } as never);
    await (await GET(request())).text();
    expect(audit).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(audit).mock.calls[0]![0] as { event: string; extra: Record<string, unknown> };
    expect(arg.event).toBe('inventory.exported');
    expect(arg.extra).toMatchObject({ format: 'csv', matched: 1, limitApplies: false, fieldCount: 25 });
    expect(JSON.stringify(arg)).not.toContain('Made-up item');
  });

  it('a later page that fails ends the line and then the read rejects', async () => {
    vi.mocked(openLegacyInventoryCsvRead).mockResolvedValue({
      headers: [...INVENTORY_EXPORT_HEADERS],
      slug: 'inventory',
      total: 2000,
      firstPage: { rows: [record(1)], next: 'c1' },
      readPage: async () => {
        throw new Error('page down');
      },
    } as never);
    const res = await GET(request());
    const reader = res.body!.getReader();
    const seen: string[] = [];
    let failed = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        seen.push(new TextDecoder().decode(value));
      }
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(seen.join('')).toContain('# INCOMPLETE: this file stops after 1 of 2,000 rows');
  });

  it('a failure on the first page is an ordinary answer with a status and no audit row', async () => {
    vi.mocked(openLegacyInventoryCsvRead).mockRejectedValue(new ServiceError('not_found', 'Nothing here.'));
    const res = await GET(request());
    expect(res.status).toBe(404);
    expect(audit).not.toHaveBeenCalled();
  });
});
