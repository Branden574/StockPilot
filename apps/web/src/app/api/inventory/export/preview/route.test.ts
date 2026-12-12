import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { reportError } from '@/lib/error-reporter';
import { buildInventoryExportSourceRows } from '@/lib/inventory-export';
import { countRowsWithImages } from '@/lib/exports/export-images';
import { EXPORT_FORBIDDEN_COPY, EXPORT_READ_FORBIDDEN_COPY } from '@/lib/exports/export-refusal';
import {
  inventoryExportPreviewRequestSchema,
  inventoryExportRequestSchema,
} from '@/lib/exports/export-request';
import { ServiceError } from '@/server/services/context';
import { makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilterFor: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/inventory-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/inventory-export')>();
  return { ...actual, buildInventoryExportSourceRows: vi.fn() };
});
vi.mock('@/lib/exports/export-images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/exports/export-images')>();
  return { ...actual, countRowsWithImages: vi.fn(async () => 0), attachExportImages: vi.fn() };
});

import { effectivePermissions } from '@stockpilot/core';

import { POST } from './route';

function buildCtx(role: 'admin' | 'viewer') {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    supabase: makeSupabaseStub({}).client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  };
}

function buildRequest(body: unknown): Parameters<typeof POST>[0] {
  return new Request('https://test.local/api/inventory/export/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

// DEVIATION (recorded, same convention as inventory-export-xlsx.test.ts /
// export-csv.test.ts / field-registry.test.ts / export-images.test.ts and
// route.test.tsx's own SOURCE_ROW in this task): the brief's sourceRow()
// fixture omits `legacyRawBookFields`, a NON-OPTIONAL field of
// InventoryExportSourceRow (source-row.ts). Typecheck fails without it, so it
// is added here.
function sourceRow(id: string, isbn: string) {
  return {
    id,
    itemType: 'book',
    name: `Book ${id}`,
    sku: `BK-${id}`,
    barcode: isbn,
    status: 'active',
    quantityOnHand: 1,
    reorderPoint: 0,
    reorderQuantity: 0,
    unitCost: null,
    retailPrice: null,
    category: '',
    primaryLocation: '',
    supplier: '',
    warehouse: '',
    charter: 'Generic',
    trackingType: 'none',
    author: '',
    isbn,
    grade: '',
    rackNumber: '',
    rackRow: '',
    crateColor: '',
    crateNumber: '',
    rackLabel: '',
    crateLabel: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    // A REAL signed image, not null: without this, the preview route's
    // image-nulling (`.map((r) => ({ ...r, image: null })`) has nothing to
    // strip, and 'never returns an image URL in the sample rows' below would
    // pass even if that line were deleted (Fix wave 1, tautological-guard
    // finding). The shape mirrors InventoryExportImage exactly (source-row.ts)
    // — thumbnailUrl only, no masterUrl field exists on that type.
    image: { thumbnailUrl: `https://cdn.example.com/covers/${id}.jpg?token=SECRET` },
    legacyRawBookFields: {
      grade: '',
      rackNumber: '',
      rackRow: '',
      crateColor: '',
      crateNumber: '',
    },
  };
}

beforeEach(() => {
  vi.mocked(withApiContext).mockResolvedValue(buildCtx('admin'));
  vi.mocked(countRowsWithImages).mockResolvedValue(0);
  vi.mocked(buildInventoryExportSourceRows).mockResolvedValue({
    rows: Array.from({ length: 25 }, (_, i) =>
      sourceRow(`i${i}`, i < 20 ? `978026203384${i % 10}` : ''),
    ),
    total: 25,
    truncated: false,
    slug: 'books',
  } as never);
});

describe('POST /api/inventory/export/preview', () => {
  it('401s without a context and 403s without items:export', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    expect((await POST(buildRequest({ scope: 'all' }))).status).toBe(401);
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx('viewer'));
    expect((await POST(buildRequest({ scope: 'all' }))).status).toBe(403);
  });

  // B68: a refused sample read as "Could not load a sample of this export.
  // You can still export the file.", with a Try again that failed again.
  it('says in the 403 which permission to ask an admin for', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx('viewer'));
    const res = await POST(buildRequest({ scope: 'all' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', message: EXPORT_FORBIDDEN_COPY });
  });

  it.each(['admin'] as const)(
    'a %s who holds items:export but not items:read is refused, with the words that name the permission',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValueOnce({
        ...buildCtx(role),
        permissions: effectivePermissions(role, [], [{ permission: 'items:read', granted: false }]),
      });
      const res = await POST(buildRequest({ scope: 'all' }));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden', message: EXPORT_READ_FORBIDDEN_COPY });
    },
  );

  it('returns at most 10 sample rows regardless of the result size', async () => {
    const res = await POST(buildRequest({ scope: 'all', itemType: 'book' }));
    const body = await res.json();
    expect(body.sampleRows).toHaveLength(10);
    expect(body.total).toBe(25);
  });

  it('counts ISBN readiness across the WHOLE result, not just the sample', async () => {
    const body = await (await POST(buildRequest({ scope: 'all', itemType: 'book' }))).json();
    expect(body.readiness.rows).toBe(25);
    expect(body.readiness.withIsbn).toBe(20);
    expect(body.readiness.missingIsbn).toBe(5);
  });

  it('counts cover readiness through the no-signing counter', async () => {
    vi.mocked(countRowsWithImages).mockResolvedValueOnce(18);
    const body = await (await POST(buildRequest({ scope: 'all', itemType: 'book' }))).json();
    expect(body.readiness.withImage).toBe(18);
    expect(body.readiness.missingImage).toBe(7);
  });

  it('a failed cover count is null in the response, not 0 (and the preview still answers)', async () => {
    vi.mocked(countRowsWithImages).mockResolvedValueOnce(null);
    const res = await POST(buildRequest({ scope: 'all', itemType: 'book' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.readiness.withImage).toBeNull();
    expect(body.readiness.missingImage).toBeNull();
    expect(body.readiness.withIsbn).toBe(20);
  });

  it('never returns an image URL in the sample rows', async () => {
    const body = await (await POST(buildRequest({ scope: 'all', itemType: 'book' }))).json();
    for (const row of body.sampleRows) expect(row.image).toBeNull();
    expect(JSON.stringify(body)).not.toContain('token=');
  });

  it('400s a selected preview with no ids', async () => {
    expect((await POST(buildRequest({ scope: 'selected', ids: [] }))).status).toBe(400);
  });
});

/**
 * The preview reads the selection with the export's own schema. It used to
 * carry a copy of the filters without .strict(), so it answered with a sample
 * for a request the export then refused with a 400.
 */
describe('POST /api/inventory/export/preview — the export request schema', () => {
  it('builds on the export request schema rather than a copy of it', () => {
    expect(inventoryExportPreviewRequestSchema.shape.filters).toBe(
      inventoryExportRequestSchema.shape.filters,
    );
    expect(inventoryExportPreviewRequestSchema.shape.ids).toBe(
      inventoryExportRequestSchema.shape.ids,
    );
  });

  it('refuses a filter the export refuses', async () => {
    const preview = await POST(
      buildRequest({
        scope: 'filtered',
        itemType: 'book',
        filters: { q: 'algebra', colour: 'red' },
      }),
    );
    expect(preview.status).toBe(400);
    expect(
      inventoryExportRequestSchema.safeParse({
        format: 'csv',
        scope: 'filtered',
        filters: { q: 'algebra', colour: 'red' },
      }).success,
    ).toBe(false);
    expect(buildInventoryExportSourceRows).not.toHaveBeenCalled();
  });

  it('refuses a field the request does not have', async () => {
    expect((await POST(buildRequest({ scope: 'all', itemType: 'book', limit: 5 }))).status).toBe(
      400,
    );
  });

  it('still takes every filter the dialog sends and passes them on', async () => {
    const filters = {
      q: 'algebra',
      status: 'active',
      stock: null,
      expected: true,
      sort: 'name',
      categoryIds: ['c-1'],
      locationIds: ['l-1'],
      charterIds: ['ch-1'],
    };
    const res = await POST(buildRequest({ scope: 'filtered', itemType: 'book', filters }));
    expect(res.status).toBe(200);
    const passed = vi.mocked(buildInventoryExportSourceRows).mock.calls[0]![1];
    expect(passed.scope).toBe('filtered');
    expect(passed.itemType).toBe('book');
    expect(passed.filters).toMatchObject(filters);
  });
});

// S16: the last catch used to answer the error's own text.
describe('POST /api/inventory/export/preview — an unexpected failure', () => {
  it("answers the fixed sentence, never the error's own text, and is reported", async () => {
    vi.mocked(reportError).mockClear();
    const err = new Error('column inventory_items.order_catalog_visible does not exist');
    vi.mocked(buildInventoryExportSourceRows).mockRejectedValueOnce(err);
    const res = await POST(buildRequest({ scope: 'all', itemType: 'book' }));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'internal_error',
      message: 'Something went wrong. Please try again.',
    });
    expect(text).not.toContain('order_catalog_visible');
    expect(reportError).toHaveBeenCalledWith(err, { tag: 'inventory.export.preview' });
  });
});

// A ServiceError keeps its code's status (serviceErrorStatus). A refusal or a
// bad request is the caller's answer and is not reported; an internal_error
// answers the fixed sentence and is reported once, with the route's tag only.
describe('POST /api/inventory/export/preview — a ServiceError answers by its code', () => {
  it.each([
    ['forbidden', 403],
    ['module_disabled', 403],
    ['validation_error', 400],
    ['not_found', 404],
    ['conflict', 409],
    ['plan_limit_exceeded', 409],
    ['unauthenticated', 401],
  ] as const)('%s answers %i with its own words and is not reported', async (code, status) => {
    vi.mocked(reportError).mockClear();
    vi.mocked(buildInventoryExportSourceRows).mockRejectedValueOnce(
      new ServiceError(code, 'Made-up refusal sentence.'),
    );
    const res = await POST(buildRequest({ scope: 'all' }));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, message: 'Made-up refusal sentence.' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('internal_error answers the fixed sentence and is reported once with the route tag only', async () => {
    vi.mocked(reportError).mockClear();
    const err = new ServiceError(
      'internal_error',
      'function inventory_list_value(uuid) does not exist',
    );
    vi.mocked(buildInventoryExportSourceRows).mockRejectedValueOnce(err);
    const res = await POST(buildRequest({ scope: 'all' }));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'internal_error',
      message: 'Something went wrong. Please try again.',
    });
    expect(text).not.toContain('inventory_list_value');
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(err, { tag: 'inventory.export.preview' });
  });
});
