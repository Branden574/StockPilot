import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_MODULE_IDS,
  type ModuleId,
} from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ForbiddenError } from '@/lib/auth/warehouse';
import {
  countSheetPartAlreadyPaid,
  exportRateLimited,
  noteCountSheetPrinted,
} from '@/lib/export-rate-limit';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { ProductGroupsService } from '@/server/services/product-groups';
import { WarehousesService } from '@/server/services/warehouses';
import { makeSupabaseStub } from '@/test/supabase-mock';

import type { CycleCountPdfLine } from '@/lib/pdf/cycle-count';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/export-rate-limit', () => ({
  exportRateLimited: vi.fn(),
  // N72: nothing already paid unless a test says so.
  countSheetPartAlreadyPaid: vi.fn(async () => false),
  noteCountSheetPrinted: vi.fn(async () => undefined),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({ CycleCountsService: vi.fn() }));
vi.mock('@/server/services/product-groups', () => ({ ProductGroupsService: vi.fn() }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: vi.fn() }));
vi.mock('@/server/services/rack-holdings', () => ({
  fetchRackHoldingsByItem: vi.fn(async () => new Map()),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn() }));
vi.mock('@react-pdf/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-pdf/renderer')>();
  return { ...actual, renderToBuffer: vi.fn(async (el: unknown) => {
      // A stand-in PDF with as many pages as the rows need, so the route's
      // own page-count check (N84) passes; a test of that check overrides it.
      const rows = (el as { props?: { lines?: unknown[] } }).props?.lines?.length ?? 0;
      const { countSheetMinPages } = await import('@/lib/pdf/count-sheet-pages');
      return Buffer.from(
        '%PDF-1.3\n/Type /Pages\n' + '/Type /Page\n'.repeat(countSheetMinPages(rows)),
        'latin1',
      ) as never;
    }) };
});
// The header logo: the sheet must get only what this answers.
vi.mock('@/lib/pdf/image-prefetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/pdf/image-prefetch')>()),
  prefetchPdfLogo: vi.fn(async () => null),
}));

// Imported AFTER the mocks above so the route picks them up.
import { renderToBuffer } from '@react-pdf/renderer';
import { prefetchPdfLogo } from '@/lib/pdf/image-prefetch';
import { GET } from './route';

/**
 * Task 17 review fix (MINOR 3): `groupId` used to be set unconditionally on
 * each printed line while `groupName` was gated on the sports module. An item
 * can carry a non-null `group_id` even in a module-off org (the column isn't
 * cleared when sports is disabled), and `groupCountSheetLines()` (the PDF's
 * own grouping logic) only checks `groupId` to decide whether to print group
 * blocks — so a module-off org's count sheet printed a "Product group" header
 * (falling back on that literal string since groupName was null) instead of
 * the flat sheet it's supposed to render. Both fields must gate on the same
 * module check.
 *
 * These tests capture the props the route hands to <CycleCountSheetPdf/> by
 * mocking `renderToBuffer` — react-pdf never actually renders, so the real
 * PDF byte stream is never built; the element's `.props` are inspected
 * directly instead.
 */
/** The count's id: the route answers 400 for an id that is not a uuid (B63). */
const CC_ID = 'cc000001-0000-4000-8000-000000000001';

function groupedLine(): {
  id: string;
  cycle_count_id: string;
  item_id: string;
  warehouse_id: string | null;
  expected_quantity: number;
  counted_quantity: number | null;
  reason: string | null;
  notes: string | null;
  counted_by: string | null;
  counted_at: string | null;
  item: {
    id: string;
    name: string;
    sku: string;
    unit_of_measure: string;
    barcode: string | null;
    group_id: string | null;
    variant_size: string | null;
    jersey_number: string | null;
  };
} {
  return {
    id: 'line-1',
    cycle_count_id: CC_ID,
    item_id: 'item-1',
    warehouse_id: 'wh-a',
    expected_quantity: 6,
    counted_quantity: null,
    reason: null,
    notes: null,
    counted_by: null,
    counted_at: null,
    item: {
      id: 'item-1',
      name: 'Pegasus 41',
      sku: 'PEG-9',
      unit_of_measure: 'pair',
      barcode: null,
      group_id: 'grp-1',
      variant_size: '9',
      jersey_number: null,
    },
  };
}

function header() {
  return {
    id: CC_ID,
    organization_id: 'org-1',
    warehouse_id: null,
    status: 'in_progress' as const,
    notes: null,
    started_by: 'user-1',
    started_at: '2026-07-01T00:00:00.000Z',
    completed_by: null,
    completed_at: null,
    canceled_by: null,
  };
}

function ctxWith(enabledModules: Set<ModuleId>) {
  return {
    organizationId: 'org-1',
    userId: 'user-1',
    role: 'admin' as const,
    supabase: makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'organizations.select': { data: { name: 'Acme', logo_url: null }, error: null },
    }).client,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules,
  };
}

function req() {
  return new NextRequest(`https://test.local/api/cycle-counts/${CC_ID}/pdf`);
}

async function paramsFor(id: string) {
  return { params: Promise.resolve({ id }) };
}

function capturedLines(): CycleCountPdfLine[] {
  const call = vi.mocked(renderToBuffer).mock.calls[0];
  const element = call?.[0] as unknown as { props: { lines: CycleCountPdfLine[] } };
  return element.props.lines;
}

describe('GET /api/cycle-counts/[id]/pdf — group fields gated on the sports module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: header(), lines: [groupedLine()] }) } as never;
    });
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
  });

  it('a module-off org never sees groupId — the sheet renders flat, not "Product group"', async () => {
    vi.mocked(withApiContext).mockResolvedValue(
      ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])) as never,
    );

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(200);
    expect(ProductGroupsService).not.toHaveBeenCalled();
    const [line] = capturedLines();
    expect(line!.groupId).toBeNull();
    expect(line!.groupName).toBeNull();
  });

  it('a sports-enabled org resolves the real group name and id', async () => {
    const withSports = new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'sports']);
    vi.mocked(withApiContext).mockResolvedValue(ctxWith(withSports) as never);
    vi.mocked(ProductGroupsService).mockImplementation(function () {
      return {
        displayByIds: async () =>
          new Map([['grp-1', { name: 'Pegasus 41', countingUnit: 'pair', sizeOrder: {} }]]),
      } as never;
    });

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(200);
    const [line] = capturedLines();
    expect(line!.groupId).toBe('grp-1');
    expect(line!.groupName).toBe('Pegasus 41');
  });
});

/**
 * The walk-to location lookup covers EVERY line of the count. One `.in('id')`
 * over a big count overflowed the URL (the local gateway refuses past ~215
 * uuids; production fails past ~395 after ~7 s of retries), and the old
 * chunks all went out at once. Now: 100 ids per request, at most 6 in flight,
 * and any failed batch is the route's 500, reported with its cause.
 */
describe('GET /api/cycle-counts/[id]/pdf — the location lookup batches', () => {
  const itemId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  function lineFor(i: number) {
    const l = groupedLine();
    return { ...l, id: `line-${i}`, item_id: itemId(i), item: { ...l.item, id: itemId(i), group_id: null } };
  }
  function ctxWithItems(answer: (ids: string[], n: number) => { data: unknown; error: unknown }) {
    let n = 0;
    const stub = makeSupabaseStub({
      'inventory_items.select': (call) => {
        n += 1;
        const ids = call.args[call.methods.indexOf('in')]![1] as string[];
        return answer(ids, n) as never;
      },
      'organizations.select': { data: { name: 'Acme', logo_url: null }, error: null },
    });
    return {
      stub,
      ctx: {
        organizationId: 'org-1',
        userId: 'user-1',
        role: 'admin' as const,
        supabase: stub.client,
        mfaRequired: false,
        mfaSatisfied: true,
        enabledModules: new Set<ModuleId>([...DEFAULT_MODULE_IDS]),
      },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
  });

  it('250 lines: three lookups of at most 100 ids, and the last batch still prints its location', async () => {
    const lines = Array.from({ length: 250 }, (_, i) => lineFor(i));
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: header(), lines }) } as never;
    });
    const { stub, ctx } = ctxWithItems((ids) => ({
      data: ids.map((id) => ({
        id,
        item_type: 'product',
        custom_fields: null,
        bin_location: `BIN-${id.slice(-3)}`,
        locations: null,
      })),
      error: null,
    }));
    vi.mocked(withApiContext).mockResolvedValue(ctx as never);

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(200);
    const sent = (stub.chainArgsAll.get('inventory_items.select') ?? []).map(
      (args, i) =>
        args[stub.chainsAll.get('inventory_items.select')![i]!.indexOf('in')]![1] as string[],
    );
    expect(sent.map((l) => l.length)).toEqual([100, 100, 50]);
    const printed = capturedLines();
    expect(printed).toHaveLength(250);
    expect(printed.find((l) => l.lineId === 'line-249')!.location).toContain('BIN-249');
  });

  it('a big count never has more than 6 lookups in flight', async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => lineFor(i));
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: header(), lines }) } as never;
    });
    let inFlight = 0;
    let maxInFlight = 0;
    const { ctx } = ctxWithItems(() => ({ data: [], error: null }));
    const from = ctx.supabase.from;
    ctx.supabase.from = vi.fn((table: string) => {
      const builder = from(table);
      if (table !== 'inventory_items') return builder;
      const wrap = (b: Record<string, unknown>): unknown =>
        new Proxy(b, {
          get(target, prop) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => void) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                setTimeout(() => {
                  inFlight -= 1;
                  (target.then as (r: (v: unknown) => void) => void)(resolve);
                }, 2);
              };
            }
            const fn = target[prop as string] as (...a: unknown[]) => Record<string, unknown>;
            return (...args: unknown[]) => wrap(fn(...args));
          },
        });
      return wrap(builder);
    });
    vi.mocked(withApiContext).mockResolvedValue(ctx as never);

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(200);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });

  it('a failed batch is a 500 with the cause reported, never a sheet without locations', async () => {
    const lines = Array.from({ length: 250 }, (_, i) => lineFor(i));
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: header(), lines }) } as never;
    });
    const { ctx } = ctxWithItems((_ids, n) =>
      n === 2 ? { data: null, error: { message: 'fetch failed' } } : { data: [], error: null },
    );
    vi.mocked(withApiContext).mockResolvedValue(ctx as never);
    const { reportError } = await import('@/lib/error-reporter');

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(500);
    expect(renderToBuffer).not.toHaveBeenCalled();
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tag: 'pdf.cycle_count',
        extra: { detail: expect.stringContaining('fetch failed') },
      }),
    );
  });
});

/**
 * The sheet names the count by its permanent reference (0358) and describes
 * its scope truthfully: a null-warehouse SELECTION is "Selected items", never
 * "All warehouses". Every line still reaches the PDF (the reference is a
 * label, not a page limit).
 */
describe('GET /api/cycle-counts/[id]/pdf — the reference and scope label', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
    vi.mocked(withApiContext).mockResolvedValue(
      ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])) as never,
    );
  });

  function capturedCycle(): Record<string, unknown> {
    const call = vi.mocked(renderToBuffer).mock.calls[0];
    return (call?.[0] as unknown as { props: { cycle: Record<string, unknown> } }).props.cycle;
  }

  it('passes the number, scope and timezone, and names the file by the reference', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => ({ ...groupedLine(), id: `line-${i}` }));
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return {
        get: async () => ({
          header: { ...header(), count_number: 42, scope: 'selection', warehouse_id: null },
          lines,
        }),
      } as never;
    });
    const res = await GET(req(), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('inline; filename="cycle-count-CC-000042.pdf"');
    expect(capturedCycle()).toMatchObject({ countNumber: 42, scope: 'selection', warehouseId: null });
    expect(capturedLines()).toHaveLength(60);
  });

  it('falls back to the old file name when the number is missing, without inventing one', async () => {
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: { ...header(), count_number: null }, lines: [groupedLine()] }) } as never;
    });
    const res = await GET(req(), await paramsFor(CC_ID));
    expect(res.headers.get('content-disposition')).toBe(
      'inline; filename="cycle-count-cc000001.pdf"',
    );
    expect(capturedCycle().countNumber).toBeNull();
  });
});

/**
 * The organization logo in the sheet's header. logo_url is set by an owner or
 * admin and the database does not hold it to the logo bucket, so the route
 * resolves it through prefetchPdfLogo (a guarded fetch, bytes back) and the
 * sheet gets only that answer, never the stored value.
 */
describe('GET /api/cycle-counts/[id]/pdf — the header logo', () => {
  const STORED = 'https://proj.supabase.co/storage/v1/object/public/org-logos/org-1/logo-1.png';
  const LOGO_BYTES = 'data:image/png;base64,TE9HTw==';

  function ctxWithLogo(logoUrl: string | null) {
    return {
      ...ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])),
      supabase: makeSupabaseStub({
        'inventory_items.select': { data: [], error: null },
        'organizations.select': { data: { name: 'Acme', logo_url: logoUrl }, error: null },
      }).client,
    };
  }

  function capturedOrg(): { name: string; logoUrl: string | null } {
    const call = vi.mocked(renderToBuffer).mock.calls[0];
    return (call?.[0] as unknown as { props: { org: { name: string; logoUrl: string | null } } })
      .props.org;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get: async () => ({ header: header(), lines: [groupedLine()] }) } as never;
    });
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
  });

  it('prints the stored logo from the bytes prefetchPdfLogo answers', async () => {
    vi.mocked(withApiContext).mockResolvedValue(ctxWithLogo(STORED) as never);
    vi.mocked(prefetchPdfLogo).mockResolvedValueOnce(LOGO_BYTES);
    const res = await GET(req(), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(prefetchPdfLogo).toHaveBeenCalledTimes(1);
    expect(prefetchPdfLogo).toHaveBeenCalledWith(STORED);
    expect(capturedOrg()).toEqual({ name: 'Acme', logoUrl: LOGO_BYTES });
  });

  it('prints no logo when prefetchPdfLogo answers none, whatever is stored', async () => {
    vi.mocked(withApiContext).mockResolvedValue(ctxWithLogo(STORED) as never);
    vi.mocked(prefetchPdfLogo).mockResolvedValueOnce(null);
    const res = await GET(req(), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(capturedOrg()).toEqual({ name: 'Acme', logoUrl: null });
  });
});

/**
 * The count is read by the one count read rule. When the member's warehouse
 * access could not be read, the sheet is not built: the route answers the
 * retryable 503 the other count routes answer, in JSON.
 */
describe('GET /api/cycle-counts/[id]/pdf — warehouse access that could not be read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
  });

  it('answers 503 check_failed with Retry-After, and no sheet', async () => {
    vi.mocked(withApiContext).mockResolvedValue(
      ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])) as never,
    );
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return {
        get: async () => {
          throw new ForbiddenError(
            "We couldn't check your warehouse access. Try again in a moment.",
            { accessUnreadable: true },
          );
        },
      } as never;
    });

    const res = await GET(req(), await paramsFor(CC_ID));

    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    });
    expect(renderToBuffer).not.toHaveBeenCalled();
  });
});


/**
 * F14-4: a count prints in numbered parts of 1,000 lines over one total
 * order. The FORM of ?part= is checked before the export budget (a malformed
 * part spends nothing); whether the part exists is checked after the one
 * get() read, against the same ordered lines the sheet renders, so the part
 * count and the Lines figure are always the reader's own lines.
 */
describe('GET /api/cycle-counts/[id]/pdf — parts, filter, assignee and the line total', () => {
  const W1 = 'f1400000-0000-4000-8000-0000000000d4';
  const W2 = 'f1400000-0000-4000-8000-0000000000d9';
  const itemId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const lineIdOf = (i: number) => `11111111-0000-4000-8000-${String(i).padStart(12, '0')}`;
  function plainLine(i: number) {
    const l = groupedLine();
    return {
      ...l,
      id: lineIdOf(i),
      item_id: itemId(i),
      item: { ...l.item, id: itemId(i), sku: `LW-${String(i).padStart(5, '0')}`, name: `Lab Widget ${i}`, group_id: null },
    };
  }
  let get: ReturnType<typeof vi.fn>;

  function serve(lines: unknown[], headerOver: Record<string, unknown> = {}) {
    get = vi.fn(async () => ({ header: { ...header(), count_number: 123, ...headerOver }, lines }));
    vi.mocked(CycleCountsService).mockImplementation(function () {
      return { get } as never;
    });
  }
  function reqWith(query: string) {
    return new NextRequest(`https://test.local/api/cycle-counts/${CC_ID}/pdf${query}`);
  }
  function captured(): {
    lines: CycleCountPdfLine[];
    cycle: Record<string, unknown>;
    part: Record<string, unknown> | null;
  } {
    const call = vi.mocked(renderToBuffer).mock.calls.at(-1);
    return (call?.[0] as unknown as { props: never }).props;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exportRateLimited).mockResolvedValue(null as never);
    vi.mocked(WarehousesService).mockImplementation(function () {
      return {
        list: async () => [
          { id: W1, name: 'F14 Warehouse A' },
          { id: W2, name: 'F14 Warehouse B' },
        ],
      } as never;
    });
    vi.mocked(withApiContext).mockResolvedValue(
      ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])) as never,
    );
  });

  for (const bad of ['abc', '0', '10000', '', '1.5', '-1', '01', ' 1']) {
    it(`?part=${JSON.stringify(bad)} is a 400 that spends nothing and reads nothing`, async () => {
      serve([plainLine(1)]);
      const res = await GET(reqWith(`?part=${encodeURIComponent(bad)}`), await paramsFor(CC_ID));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: 'validation_error',
        message: 'That part of the count sheet does not exist.',
      });
      expect(exportRateLimited).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
      expect(renderToBuffer).not.toHaveBeenCalled();
    });
  }

  it('two part values are a 400 that spends nothing', async () => {
    serve([plainLine(1)]);
    const res = await GET(reqWith('?part=1&part=2'), await paramsFor(CC_ID));
    expect(res.status).toBe(400);
    expect(exportRateLimited).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('a part past the end is a 400 after one unit and one read, naming the parts', async () => {
    serve(Array.from({ length: 1_001 }, (_, i) => plainLine(i + 1)));
    const res = await GET(reqWith('?part=3'), await paramsFor(CC_ID));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'validation_error',
      message: 'That part of the count sheet does not exist. This count prints in 2 parts.',
    });
    expect(exportRateLimited).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(renderToBuffer).not.toHaveBeenCalled();
  });

  it('a part past the end records nothing as paid', async () => {
    serve(Array.from({ length: 1_001 }, (_, i) => plainLine(i + 1)));
    await GET(reqWith('?part=3'), await paramsFor(CC_ID));
    expect(noteCountSheetPrinted).not.toHaveBeenCalled();
  });

  // N72 (REVIEW-1020 finding 1): one export unit per count per hour.
  it('a malformed part never asks whether a part was paid for', async () => {
    serve([plainLine(1)]);
    await GET(reqWith('?part=abc'), await paramsFor(CC_ID));
    expect(countSheetPartAlreadyPaid).not.toHaveBeenCalled();
  });

  it('a charged part of a 2,001-line count records the count as paid, with its 3 parts', async () => {
    serve(Array.from({ length: 2_001 }, (_, i) => plainLine(i + 1)));
    const res = await GET(reqWith('?part=2'), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(countSheetPartAlreadyPaid).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      expect.any(String),
      CC_ID,
      2,
    );
    expect(exportRateLimited).toHaveBeenCalledTimes(1);
    expect(noteCountSheetPrinted).toHaveBeenCalledTimes(1);
    expect(vi.mocked(noteCountSheetPrinted).mock.calls[0]!.slice(2)).toEqual([CC_ID, 2, 3]);
    // Recorded after the one read, never before it.
    expect(get.mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(noteCountSheetPrinted).mock.invocationCallOrder[0]!,
    );
  });

  it('a part already paid for prints without spending a unit, and records nothing again', async () => {
    serve(Array.from({ length: 2_001 }, (_, i) => plainLine(i + 1)));
    vi.mocked(countSheetPartAlreadyPaid).mockResolvedValueOnce(true);
    const res = await GET(reqWith('?part=3'), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(exportRateLimited).not.toHaveBeenCalled();
    expect(noteCountSheetPrinted).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
    expect(captured().part).toMatchObject({ part: 3, parts: 3 });
  });

  it('?part=2 of a one-part count says it prints in 1 part', async () => {
    serve([plainLine(1)]);
    const res = await GET(reqWith('?part=2'), await paramsFor(CC_ID));
    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe(
      'That part of the count sheet does not exist. This count prints in 1 part.',
    );
  });

  it('1,001 lines: parts 1 and 2 together print every line once, in one order, and name their files', async () => {
    // Shuffled SKUs, so the route's own order decides which line is last.
    const lines = Array.from({ length: 1_001 }, (_, i) => plainLine(((i * 7919) % 1_001) + 1));
    serve(lines);
    const one = await GET(reqWith('?part=1'), await paramsFor(CC_ID));
    expect(one.status).toBe(200);
    expect(one.headers.get('content-disposition')).toBe(
      'inline; filename="cycle-count-CC-000123-part-1-of-2.pdf"',
    );
    const p1 = captured();
    expect(p1.lines).toHaveLength(1_000);
    expect(p1.part).toMatchObject({ part: 1, parts: 2, firstLine: 1, lastLine: 1_000, lineTotal: 1_001 });

    const two = await GET(reqWith('?part=2'), await paramsFor(CC_ID));
    expect(two.headers.get('content-disposition')).toBe(
      'inline; filename="cycle-count-CC-000123-part-2-of-2.pdf"',
    );
    const p2 = captured();
    expect(p2.lines.map((l) => l.sku)).toEqual(['LW-01001']);
    expect(p2.part).toMatchObject({ part: 2, parts: 2, firstLine: 1_001, lastLine: 1_001 });

    const union = [...p1.lines, ...p2.lines].map((l) => l.lineId);
    expect(new Set(union).size).toBe(1_001);
    expect([...union].sort()).toEqual(lines.map((l) => l.id).sort());
    expect(union).toEqual(
      Array.from({ length: 1_001 }, (_, i) => lineIdOf(i + 1)),
    );

    // Each part's location lookup asks only for its own items.
    const { audit } = await import('@/server/services/audit');
    expect(vi.mocked(audit).mock.calls.map((c) => (c[0] as { extra: Record<string, unknown> }).extra))
      .toEqual([
        expect.objectContaining({ part: 1, parts: 2, line_count: 1_000 }),
        expect.objectContaining({ part: 2, parts: 2, line_count: 1 }),
      ]);
  });

  it('no part on a 1,001-line count prints part 1 with the parts information', async () => {
    serve(Array.from({ length: 1_001 }, (_, i) => plainLine(i + 1)));
    const res = await GET(reqWith(''), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'inline; filename="cycle-count-CC-000123-part-1-of-2.pdf"',
    );
    expect(captured().lines).toHaveLength(1_000);
    expect(captured().part).toMatchObject({ part: 1, parts: 2 });
  });

  it('exactly 1,000 lines prints in one part, file name unchanged', async () => {
    serve(Array.from({ length: 1_000 }, (_, i) => plainLine(i + 1)));
    const res = await GET(reqWith('?part=1'), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('inline; filename="cycle-count-CC-000123.pdf"');
    expect(captured().lines).toHaveLength(1_000);
    expect(captured().part).toMatchObject({ part: 1, parts: 1, lineTotal: 1_000 });
  });

  it('the Lines total and the parts come from the lines this reader read, never the header', async () => {
    // A header that (wrongly) carried a bigger total must not reach the sheet.
    serve([plainLine(1), plainLine(2), plainLine(3)], {
      warehouse_id: W1,
      scope: 'selection',
      filter_criteria: {
        v: 1,
        kind: 'filter',
        warehouseId: W1,
        warehouseName: 'F14 Warehouse A',
        types: 'both',
        below: 10,
        matched: 18,
        lineCount: 18,
      },
    });
    const res = await GET(reqWith(''), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    const props = captured();
    expect(props.lines).toHaveLength(3);
    expect(props.part).toMatchObject({ part: 1, parts: 1, lineTotal: 3 });
    expect(JSON.stringify({ ...props.cycle, generatedAt: null, startedAt: null })).not.toMatch(/\b18\b/);
  });

  it('the filter line names the warehouse by the criteria, not the header', async () => {
    serve([plainLine(1)], {
      warehouse_id: W2,
      scope: 'selection',
      filter_criteria: { v: 1, kind: 'filter', warehouseId: W1, warehouseName: 'Old Warehouse A name', types: 'books', below: 10 },
    });
    await GET(reqWith(''), await paramsFor(CC_ID));
    expect(captured().cycle.filterLabel).toBe('F14 Warehouse A · Books only · Under 10 units at start');
    expect(captured().cycle.warehouseName).toBe('F14 Warehouse B');
  });

  it('falls back to the stored warehouse name when the reader cannot see the warehouse', async () => {
    vi.mocked(WarehousesService).mockImplementation(function () {
      return { list: async () => [] } as never;
    });
    serve([plainLine(1)], {
      warehouse_id: W1,
      scope: 'selection',
      filter_criteria: { v: 1, kind: 'filter', warehouseId: W1, warehouseName: 'F14 Warehouse A', types: 'items', below: null },
    });
    await GET(reqWith(''), await paramsFor(CC_ID));
    expect(captured().cycle.filterLabel).toBe('F14 Warehouse A · Items only · Any quantity');
  });

  it('a count without a filter prints no filter line', async () => {
    serve([plainLine(1)]);
    await GET(reqWith(''), await paramsFor(CC_ID));
    expect(captured().cycle.filterLabel).toBeNull();
  });

  it('names the assignee, or says Unassigned', async () => {
    const assignee = 'a5510000-0000-4000-8000-000000000001';
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'organizations.select': { data: { name: 'Acme', logo_url: null }, error: null },
      'user_profiles.select': { data: { full_name: 'Dana Reyes', email: 'dana@example.test' }, error: null },
    });
    vi.mocked(withApiContext).mockResolvedValue({
      ...ctxWith(new Set<ModuleId>([...DEFAULT_MODULE_IDS])),
      supabase: stub.client,
    } as never);
    serve([plainLine(1)], { assigned_to: assignee });
    await GET(reqWith(''), await paramsFor(CC_ID));
    expect(captured().cycle).toMatchObject({ assigned: true, assigneeName: 'Dana Reyes' });

    vi.mocked(renderToBuffer).mockClear();
    serve([plainLine(1)], { assigned_to: null });
    await GET(reqWith(''), await paramsFor(CC_ID));
    expect(captured().cycle).toMatchObject({ assigned: false, assigneeName: null });
  });

  it('every part carries the one time it was made', async () => {
    serve([plainLine(1)]);
    const before = Date.now();
    await GET(reqWith(''), await paramsFor(CC_ID));
    const made = Date.parse(String(captured().cycle.generatedAt));
    expect(made).toBeGreaterThanOrEqual(before - 1000);
    expect(made).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('N84: a sheet with fewer pages than its rows can fit on is a 500 with a report, never a file', async () => {
    serve(Array.from({ length: 300 }, (_, i) => plainLine(i + 1)));
    const { reportError } = await import('@/lib/error-reporter');
    // 300 rows need at least 9 pages; this PDF has 2 (the collapse).
    vi.mocked(renderToBuffer).mockResolvedValueOnce(
      Buffer.from('%PDF-1.3\n/Type /Pages\n/Type /Page\n/Type /Page\n', 'latin1') as never,
    );
    const res = await GET(reqWith(''), await paramsFor(CC_ID));
    expect(res.status).toBe(500);
    expect(res.headers.get('Content-Type')).not.toBe('application/pdf');
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tag: 'pdf.cycle_count',
        extra: { detail: expect.stringContaining('2 pages for 300 rows (at least 9 needed)') },
      }),
    );
  });

  it('N84: a sheet with enough pages is sent as the PDF bytes', async () => {
    serve(Array.from({ length: 300 }, (_, i) => plainLine(i + 1)));
    const res = await GET(reqWith(''), await paramsFor(CC_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(Buffer.from(await res.arrayBuffer()).toString('latin1')).toMatch(/^%PDF-1\.3/);
  });
});
