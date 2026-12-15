// apps/web/src/app/api/items/search/route.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  withApiContextMock,
  inventoryListMock,
  lineLabelsMock,
  primaryImagesMock,
  searchForPickerMock,
  readGroupsMock,
  placementBreakdownMock,
} = vi.hoisted(() => ({
  withApiContextMock: vi.fn(),
  inventoryListMock: vi.fn(),
  lineLabelsMock: vi.fn(),
  primaryImagesMock: vi.fn(),
  searchForPickerMock: vi.fn(),
  readGroupsMock: vi.fn(async () => new Map()),
  placementBreakdownMock: vi.fn(async () => new Map()),
}));

vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: withApiContextMock,
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: class {
    // The context the route built the service with: the caller's own client
    // (and so its RLS) and organization.
    ctx: unknown;
    constructor(ctx?: unknown) {
      this.ctx = ctx;
    }
    placementBreakdown = placementBreakdownMock;
    list = inventoryListMock;
    lineLabelsByIds = lineLabelsMock;
    searchForPicker = searchForPickerMock;
  },
}));
vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: class {
    constructor() {}
    primaryImagesForItems = primaryImagesMock;
  },
}));
// Group selected (0400): the membership read, as the caller.
vi.mock('@/server/services/lib/display-groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/display-groups')>()),
  readDisplayGroupsByItemIds: readGroupsMock,
}));

import { GET } from './route';

function makeReq(qs: string): Request {
  return new Request(`https://example.com/api/items/search?${qs}`);
}

describe('GET /api/items/search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
       
      supabase: {} as any,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it('returns 401 when unauthenticated', async () => {
    withApiContextMock.mockResolvedValueOnce(null);
    const res = await GET(makeReq('q=shir'));
    expect(res.status).toBe(401);
  });

  it('returns empty when q < 2 chars', async () => {
    const res = await GET(makeReq('q=a'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ items: [], total: 0 });
    expect(inventoryListMock).not.toHaveBeenCalled();
  });

  it('forwards filters to InventoryService.list', async () => {
    inventoryListMock.mockResolvedValueOnce({
      items: [
        {
          id: 'i1',
          sku: 'SP-1',
          barcode: null,
          name: 'Black T-Shirt',
          quantity_on_hand: 5,
          reorder_point: 0,
          unit_cost: 4,
          retail_price: 12,
          status: 'active',
          category_id: 'c1',
          primary_location_id: null,
          warehouse_id: 'w1',
          item_type: 'product',
          custom_fields: null,
          updated_at: '2026-05-14T00:00:00Z',
        },
      ],
      total: 1,
    });

    const res = await GET(
      makeReq(
        'q=shir&type=product&status=active&stock=low&sort=name_asc' +
          '&cat=c1&cat=c2&loc=l1&rack=20-A&limit=10&offset=20',
      ),
    );
    expect(res.status).toBe(200);
    expect(inventoryListMock).toHaveBeenCalledWith({
      q: 'shir',
      itemType: 'product',
      status: 'active',
      lowStock: true,
      outOfStock: false,
      // Expected-items visibility (mig 0277): absent ?expected=1 the
      // endpoint mirrors the list pages and excludes flagged rows.
      expected: false,
      sort: 'name_asc',
      categoryIds: ['c1', 'c2'],
      locationIds: ['l1'],
      rack: '20-A',
      limit: 10,
      offset: 20,
      // Bundles stay visible unless a caller opts out (?bundles=exclude).
      excludeBundles: false,
    });
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].id).toBe('i1');
    expect(body.total).toBe(1);
  });

  it('?expected=1 forwards expected:true (in-view search inside the Expected chip view, mig 0277)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });

    const res = await GET(makeReq('q=lanyard&expected=1'));

    expect(res.status).toBe(200);
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'lanyard', expected: true }),
    );
  });

  it('turns a REPEATED type into an itemTypes set, not a single-type filter', async () => {
    // The order add-items picker's Inventory tab has to span every non-book
    // type the order-creation catalog allows. Narrowing server-side (rather
    // than splitting client-side) is what keeps `total` — and therefore the
    // picker's Load more — describing the rows actually rendered.
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });

    await GET(makeReq('browse=1&type=product&type=asset&type=consumable'));

    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({
        itemType: undefined,
        itemTypes: ['product', 'asset', 'consumable'],
      }),
    );
  });

  it('keeps the single-value type contract, including type=all', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=shir&type=all'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ itemType: 'all', itemTypes: undefined }),
    );
  });

  it('?bundles=exclude forwards excludeBundles so a kit SKU cannot reach an order', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('browse=1&type=product&bundles=exclude'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ excludeBundles: true }),
    );
  });

  it('?orderable=1 forwards orderCatalogVisibleOnly so an item hidden from ordering is not offered (0413)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('browse=1&type=product&bundles=exclude&orderable=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ excludeBundles: true, orderCatalogVisibleOnly: true }),
    );
  });

  it('without ?orderable=1 the listing never narrows to shown records (Items, Books, POs keep hidden ones)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('browse=1&type=product&orderable=yes'));
    expect(inventoryListMock.mock.calls.at(-1)?.[0]).not.toHaveProperty('orderCatalogVisibleOnly');
  });

  it('attaches signed image URLs', async () => {
    inventoryListMock.mockResolvedValueOnce({
      items: [
        {
          id: 'i1',
          sku: 'SP-1',
          barcode: null,
          name: 'X',
          quantity_on_hand: 0,
          reorder_point: 0,
          unit_cost: 0,
          retail_price: 0,
          status: 'active',
          category_id: null,
          primary_location_id: null,
          warehouse_id: null,
          item_type: 'product',
          custom_fields: null,
          updated_at: '2026-05-14T00:00:00Z',
        },
      ],
      total: 1,
    });
    primaryImagesMock.mockResolvedValueOnce(
      new Map([['i1', 'https://signed.example/i1.jpg']]),
    );

    const res = await GET(makeReq('q=shir'));
    const body = await res.json();
    expect(body.items[0].image_url).toBe('https://signed.example/i1.jpg');
  });

  it('falls back to custom_fields.thumbnail_url when no item_images row', async () => {
    inventoryListMock.mockResolvedValueOnce({
      items: [
        {
          id: 'i1',
          sku: 'SP-1',
          barcode: null,
          name: 'X',
          quantity_on_hand: 0,
          reorder_point: 0,
          unit_cost: 0,
          retail_price: 0,
          status: 'active',
          category_id: null,
          primary_location_id: null,
          warehouse_id: null,
          item_type: 'product',
          custom_fields: { thumbnail_url: 'https://cf.example/i1.jpg' },
          updated_at: '2026-05-14T00:00:00Z',
        },
      ],
      total: 1,
    });
    primaryImagesMock.mockResolvedValueOnce(new Map());

    const res = await GET(makeReq('q=shir'));
    const body = await res.json();
    expect(body.items[0].image_url).toBe('https://cf.example/i1.jpg');
  });

  it('caps limit at 200 and offset at 10000', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=shir&limit=9999&offset=99999'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 200, offset: 10000 }),
    );
  });

  it('defaults itemType when not supplied', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=shir'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ itemType: undefined }),
    );
  });

  // browse=1 backs the cycle-count embedded picker: it needs a default
  // (empty-query) listing to render a checkable list on open. Only that
  // flag relaxes the 2-char floor.
  it('?browse=1 allows an empty q and forwards type (cycle-count picker browse mode)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    const res = await GET(makeReq('browse=1&type=book&sort=name_asc&limit=50'));
    expect(res.status).toBe(200);
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({
        q: '',
        itemType: 'book',
        sort: 'name_asc',
        limit: 50,
        // Default visibility still applies in browse mode: no status
        // param → InventoryService.list serves active-only, and
        // expected:false keeps awaiting-first-receipt phantoms out.
        status: undefined,
        expected: false,
      }),
    );
  });

  it('without browse=1 an empty q still short-circuits (instant-search guard intact)', async () => {
    const res = await GET(makeReq('type=book'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], total: 0 });
    expect(inventoryListMock).not.toHaveBeenCalled();
  });

  it('?wh forwards warehouseId to InventoryService.list', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=shir&wh=w-42'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'shir', warehouseId: 'w-42' }),
    );
  });

  it('omits warehouseId when ?wh is absent', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=shir'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: undefined }),
    );
  });
});

// ── PO line-item picker flags ─────────────────────────────────────────────
// All four are opt-in. The "forwards filters to InventoryService.list" test
// above asserts the WHOLE filter object for a request that passes none of
// them, so it is also the proof that an absent flag changes nothing.

describe('GET /api/items/search — ?expected=any (PO pickers, mig 0277)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as any,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it("forwards expected:'any' so an item awaiting its first receipt is still offerable", async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=charlotte&expected=any'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ expected: 'any' }),
    );
  });

  it("does NOT widen status to 'all' — only the ?expected=1 chip view does that", async () => {
    // 'any' is truthy; a bare truthiness check here would silently start
    // offering ARCHIVED items in the PO picker.
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=charlotte&expected=any'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: undefined }),
    );
  });

  it("?expected=1 still widens status to 'all' (unchanged)", async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=charlotte&expected=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ expected: true, status: 'all' }),
    );
  });
});

describe('GET /api/items/search — ?isbn=1 (ISBN-10 ⇄ ISBN-13 equivalence)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as any,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it('expands a typed ISBN-13 to BOTH forms', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=9780142407332&isbn=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({
        q: '9780142407332',
        isbnVariants: ['9780142407332', '014240733X'],
      }),
    );
  });

  it('expands a typed ISBN-10 to the SAME pair — the two are interchangeable', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=014240733X&isbn=1'));
    const filters = inventoryListMock.mock.calls[0]?.[0] as { isbnVariants: string[] };
    expect([...filters.isbnVariants].sort()).toEqual(['014240733X', '9780142407332']);
  });

  it('a hyphenated ISBN still expands (the barcode column stores it unhyphenated)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=978-0-14-240733-2&isbn=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ isbnVariants: ['9780142407332', '014240733X'] }),
    );
  });

  it('a word query passes NO isbnVariants key at all', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=charlotte&isbn=1'));
    const filters = inventoryListMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect('isbnVariants' in filters).toBe(false);
  });

  it('without ?isbn=1 an ISBN query passes no isbnVariants key (existing callers unchanged)', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=9780142407332'));
    const filters = inventoryListMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect('isbnVariants' in filters).toBe(false);
  });
});

describe('GET /api/items/search — ?ids= (selected-line label resolution)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as any,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it('resolves by id with no q through lineLabelsByIds, and bypasses the 2-char floor', async () => {
    lineLabelsMock.mockResolvedValueOnce([]);
    await GET(makeReq('ids=11111111-1111-4111-8111-111111111111&ids=22222222-2222-4222-8222-222222222222&type=product&type=book'));
    // A label lookup filters nothing out for what became of the item
    // (archived, awaiting receipt, rental, kit, deleted): the line must say.
    expect(lineLabelsMock).toHaveBeenCalledWith(
      ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
      { itemType: undefined, itemTypes: ['product', 'book'], warehouseId: undefined },
    );
    expect(inventoryListMock).not.toHaveBeenCalled();
  });

  it('answers each row with what became of the item: deleted, rental, kit stock', async () => {
    const row = (id: string, over: Record<string, unknown>) => ({
      id,
      sku: `SKU-${id}`,
      name: `Item ${id}`,
      barcode: null,
      item_type: 'product',
      unit_cost: 2,
      group_id: null,
      variant_size: null,
      category_id: null,
      status: 'active',
      deleted_at: null,
      is_rental: false,
      is_bundle: false,
      ...over,
    });
    lineLabelsMock.mockResolvedValueOnce([
      row('gone', { deleted_at: '2026-09-01T00:00:00Z', status: 'archived' }),
      row('rent', { is_rental: true }),
      row('kit', { is_bundle: true }),
    ]);
    const res = await GET(makeReq('ids=11111111-1111-4111-8111-111111111111&slim=1'));
    const body = (await res.json()) as { items: Array<Record<string, unknown>>; total: number };
    expect(body.total).toBe(3);
    expect(body.items.map((i) => [i.id, i.deleted, i.is_rental, i.is_bundle])).toEqual([
      ['gone', true, false, false],
      ['rent', false, true, false],
      ['kit', false, false, true],
    ]);
    expect(body.items[0]).toMatchObject({ sku: 'SKU-gone', name: 'Item gone', unit_cost: 2, item_type: 'product' });
  });

  it('caps at 100 ids per request', async () => {
    lineLabelsMock.mockResolvedValueOnce([]);
    // Real ids are uuids and the route shape-checks them, so the fixture uses
    // 130 distinct well-formed uuids rather than 'i0'..'i129' placeholders.
    const uuid = (n: number) =>
      `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
    const qs = Array.from({ length: 130 }, (_, i) => `ids=${uuid(i)}`).join('&');
    await GET(makeReq(qs));
    const ids = lineLabelsMock.mock.calls[0]?.[0] as string[];
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe(uuid(0));
    expect(ids[99]).toBe(uuid(99));
  });

  it('an empty ?ids list is not id-mode — the 2-char floor still short-circuits', async () => {
    const res = await GET(makeReq('ids='));
    expect(await res.json()).toEqual({ items: [], total: 0 });
    expect(inventoryListMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/items/search — ?slim=1 (text-row pickers)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as any,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  const bookRow = {
    id: 'b1',
    sku: 'BK-1',
    barcode: '9780142407332',
    name: "Charlotte's Web",
    quantity_on_hand: 3,
    reorder_point: 0,
    unit_cost: 6.5,
    retail_price: 9,
    status: 'active',
    category_id: 'c1',
    primary_location_id: null,
    warehouse_id: 'w1',
    item_type: 'book',
    custom_fields: { thumbnail_url: 'https://cf.example/b1.jpg', notes: 'x'.repeat(50) },
    group_id: null,
    variant_size: null,
    updated_at: '2026-08-01T00:00:00Z',
  };

  it('returns ONLY the fields a picker row needs', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [bookRow], total: 1 });
    const res = await GET(makeReq('q=charlotte&slim=1'));
    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 'b1',
          sku: 'BK-1',
          name: "Charlotte's Web",
          barcode: '9780142407332',
          item_type: 'book',
          unit_cost: 6.5,
          group_id: null,
          variant_size: null,
        },
      ],
      total: 1,
    });
  });

  it('skips the signed-image batch entirely — no storage round trip per keystroke', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [bookRow], total: 1 });
    await GET(makeReq('q=charlotte&slim=1'));
    expect(primaryImagesMock).not.toHaveBeenCalled();
  });

  it('without ?slim=1 the full row shape and the image batch are unchanged', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [bookRow], total: 1 });
    const res = await GET(makeReq('q=charlotte'));
    const body = await res.json();
    expect(primaryImagesMock).toHaveBeenCalledWith(['b1']);
    expect(body.items[0].custom_fields).toEqual(bookRow.custom_fields);
    expect(body.items[0].image_url).toBe('https://cf.example/b1.jpg');
    expect(body.items[0].retail_price).toBe(9);
  });
});

describe('?ids= is UUID-validated before it reaches the filter builder', () => {
  beforeEach(() => {
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it('drops a malformed id and keeps the well-formed one', async () => {
    lineLabelsMock.mockResolvedValue([]);
    await GET(
      makeReq('ids=not-a-uuid&ids=11111111-1111-4111-8111-111111111111'),
    );
    // Only the shape-checked id reaches the read; the junk value never
    // becomes part of a PostgREST .in() list.
    expect(lineLabelsMock).toHaveBeenCalledWith(['11111111-1111-4111-8111-111111111111'], expect.anything());
  });

  it('an all-malformed ids list does not become resolve-by-id mode', async () => {
    inventoryListMock.mockResolvedValue({ items: [], total: 0 });
    lineLabelsMock.mockResolvedValue([]);
    const res = await GET(makeReq('ids=drop%20table'));
    // No valid id and no query -> the short-query guard returns empty rather
    // than falling through to an unfiltered org-wide read.
    expect(await res.json()).toEqual({ items: [], total: 0 });
    expect(inventoryListMock).not.toHaveBeenCalled();
    expect(lineLabelsMock).not.toHaveBeenCalled();
  });
});

// ── ?rank=relevance (the bundle component picker) ─────────────────────────
// Opt-in. The "forwards filters to InventoryService.list" test at the top
// asserts the WHOLE list() filter object for a request without it, so it is
// also the proof that the default contract is unchanged; the tests below add
// that no other value of the flag changes it either.

describe('GET /api/items/search — ?rank=relevance (best match first)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'manager',
    });
    primaryImagesMock.mockResolvedValue(new Map());
    searchForPickerMock.mockResolvedValue({ items: [], total: 0 });
  });

  const COMPONENT_QS =
    'q=pen&rank=relevance&type=all&status=active&bundles=exclude&expected=any&isbn=1&limit=20';

  it('forwards the picker filters to searchForPicker and never calls list() or the image batch', async () => {
    await GET(makeReq(COMPONENT_QS));
    expect(searchForPickerMock).toHaveBeenCalledWith({
      q: 'pen',
      itemType: 'all',
      itemTypes: undefined,
      excludeBundles: true,
      status: 'active',
      expected: 'any',
      warehouseId: undefined,
      limit: 20,
    });
    expect(inventoryListMock).not.toHaveBeenCalled();
    expect(primaryImagesMock).not.toHaveBeenCalled();
  });

  it('?orderable=1 narrows the ranked search to records shown in Orders too (0413)', async () => {
    await GET(makeReq(`${COMPONENT_QS}&orderable=1`));
    expect(searchForPickerMock).toHaveBeenCalledWith(
      expect.objectContaining({ orderCatalogVisibleOnly: true }),
    );
  });

  it('answers with the ranked rows and the full match count, unchanged', async () => {
    const ranked = {
      items: [
        {
          id: 'i1',
          sku: 'PEN',
          name: 'Zebra marker',
          barcode: null,
          item_type: 'product',
          quantity_on_hand: 4,
          awaiting_first_receipt: false,
          warehouse_name: 'Warehouse A',
          match: 'exact',
        },
      ],
      total: 57,
    };
    searchForPickerMock.mockResolvedValueOnce(ranked);
    const res = await GET(makeReq(COMPONENT_QS));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ranked);
  });

  it('expands a typed ISBN and passes a warehouse narrowing through', async () => {
    await GET(makeReq('q=9780142407332&rank=relevance&isbn=1&wh=w-9'));
    expect(searchForPickerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        isbnVariants: ['9780142407332', '014240733X'],
        warehouseId: 'w-9',
      }),
    );
  });

  it('defaults to 20 rows and clamps the limit to 200', async () => {
    await GET(makeReq('q=pen&rank=relevance'));
    expect(searchForPickerMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 20 }));
    await GET(makeReq('q=pen&rank=relevance&limit=5000'));
    expect(searchForPickerMock).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 }));
  });

  it('keeps the 2-character floor', async () => {
    const res = await GET(makeReq('q=p&rank=relevance'));
    expect(await res.json()).toEqual({ items: [], total: 0 });
    expect(searchForPickerMock).not.toHaveBeenCalled();
  });

  it('id resolution still wins over it', async () => {
    lineLabelsMock.mockResolvedValueOnce([]);
    await GET(makeReq('ids=11111111-1111-4111-8111-111111111111&rank=relevance&q=pen'));
    expect(lineLabelsMock).toHaveBeenCalled();
    expect(searchForPickerMock).not.toHaveBeenCalled();
  });

  it('browse mode with no search is the ordinary list, not a ranked search', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('browse=1&rank=relevance'));
    expect(searchForPickerMock).not.toHaveBeenCalled();
    expect(inventoryListMock).toHaveBeenCalled();
  });

  it('any other value of the flag is the default path, exactly as before', async () => {
    inventoryListMock.mockResolvedValueOnce({ items: [], total: 0 });
    await GET(makeReq('q=pen&rank=name&slim=1'));
    expect(searchForPickerMock).not.toHaveBeenCalled();
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'pen', limit: 50, offset: 0 }),
    );
  });

  it('a failed search is a server error, not an empty result', async () => {
    searchForPickerMock.mockRejectedValueOnce(new Error('boom'));
    await expect(GET(makeReq(COMPONENT_QS))).rejects.toThrow('boom');
  });
});

// Recheck R2-6: each hit's display group is the Items and Books tables' own
// (?groups=1). The order Add items picker and the count picker, which use
// the same default listing, neither pay for the membership read nor receive
// the group fields.
describe('GET /api/items/search display groups (recheck R2-6)', () => {
  const ROW = {
    id: 'i1',
    sku: 'SP-1',
    barcode: null,
    name: 'Black T-Shirt',
    quantity_on_hand: 5,
    reorder_point: 0,
    unit_cost: 4,
    retail_price: 12,
    status: 'active',
    category_id: null,
    primary_location_id: null,
    warehouse_id: 'w1',
    item_type: 'product',
    custom_fields: null,
    updated_at: '2026-05-14T00:00:00Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'admin',
    });
    primaryImagesMock.mockResolvedValue(new Map());
    inventoryListMock.mockResolvedValue({ items: [ROW], total: 1 });
    readGroupsMock.mockResolvedValue(new Map([['i1', { id: 'g1', name: 'Polos', version: 2 }]]));
  });

  it('reads no membership and carries no group fields unless the table asks', async () => {
    const body = await (await GET(makeReq('q=shir&type=product&wh=w1'))).json();
    expect(readGroupsMock).not.toHaveBeenCalled();
    expect(body.items[0]).not.toHaveProperty('display_group_id');
    expect(body.items[0]).not.toHaveProperty('display_group_name');
  });

  it("attaches each hit's group, read as the caller, when the table asks (?groups=1)", async () => {
    const body = await (await GET(makeReq('q=shir&groups=1'))).json();
    expect(readGroupsMock).toHaveBeenCalledWith(expect.anything(), 'org-1', ['i1']);
    expect(body.items[0]).toMatchObject({
      display_group_id: 'g1',
      display_group_name: 'Polos',
      display_group_version: 2,
    });
  });
});

// ── Rentals items search box (?rentalsOnly=1) ─────────────────────────────
// The Rentals items page lists rentals only, of every type
// (InventoryService.list({ rentalsOnly: true, itemType: 'all' })). Its search
// box runs through this route, which used to list non-rentals only, so a
// typed SKU or name never found a rental, even one on screen.

describe('GET /api/items/search — ?rentalsOnly=1 (Rentals items search)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'staff',
    });
    primaryImagesMock.mockResolvedValue(new Map());
    inventoryListMock.mockResolvedValue({ items: [], total: 0 });
    lineLabelsMock.mockResolvedValue([]);
    searchForPickerMock.mockResolvedValue({ items: [], total: 0 });
  });

  it('lists rentals only, of every type, exactly as the Rentals table asks', async () => {
    await GET(makeReq('q=RNT-PROJ-01&rentalsOnly=1&type=all&limit=50&groups=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'RNT-PROJ-01', rentalsOnly: true, itemType: 'all' }),
    );
  });

  it('with no type it still searches every type: a rental can be a book', async () => {
    await GET(makeReq('q=Projector&rentalsOnly=1'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ rentalsOnly: true, itemType: 'all', itemTypes: undefined }),
    );
  });

  it('keeps a type the caller names', async () => {
    await GET(makeReq('q=atlas&rentalsOnly=1&type=book'));
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ rentalsOnly: true, itemType: 'book' }),
    );
  });

  it.each(['', 'rentalsOnly=0', 'rentalsOnly=true', 'rentalsOnly=only', 'rentals=only'])(
    'without rentalsOnly=1 (%s) the listing is exactly as before: no rentals key, the default type',
    async (flag) => {
      await GET(makeReq(`q=shir${flag ? `&${flag}` : ''}`));
      const args = inventoryListMock.mock.calls[0]![0] as Record<string, unknown>;
      expect(args).not.toHaveProperty('rentalsOnly');
      expect(args.itemType).toBeUndefined();
    },
  );

  it('changes neither an ids label lookup nor the ranked picker search', async () => {
    await GET(makeReq('ids=11111111-1111-4111-8111-111111111111&rentalsOnly=1'));
    expect(lineLabelsMock).toHaveBeenCalledWith(['11111111-1111-4111-8111-111111111111'], {
      itemType: undefined,
      itemTypes: undefined,
      warehouseId: undefined,
    });
    await GET(makeReq('q=pen&rank=relevance&rentalsOnly=1'));
    const ranked = searchForPickerMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(ranked).not.toHaveProperty('rentalsOnly');
    expect(ranked.itemType).toBeUndefined();
    expect(inventoryListMock).not.toHaveBeenCalled();
  });
});

// A list table's hit carries the placement facts its page row carries (the
// Items, Books and Rentals items tables send ?groups=1). Without them a hit's
// Rack cell fell back to the stored rack label and a record in a crate on a
// rack read "-".
describe('GET /api/items/search - a list table hit carries its page row placement facts', () => {
  const CRATE_ITEM = {
    id: 'item-crate',
    sku: 'SP-CRATE-1',
    barcode: null,
    name: 'Sample Workbook',
    quantity_on_hand: 10,
    reorder_point: 2,
    unit_cost: 7,
    retail_price: 12,
    status: 'active',
    awaiting_first_receipt: false,
    category_id: null,
    primary_location_id: null,
    warehouse_id: 'wh-1',
    item_type: 'book',
    custom_fields: { book_rack_number: '30', book_rack_letter: 'A' },
    updated_at: '2026-10-01T00:00:00Z',
    staged_quantity: 0,
    unplaced_quantity: 0,
    placed_quantity: 10,
    placed_racks: ['Blue #7 on rack 30-A'],
    rackHoldingsCount: 1,
    placed_holdings: [{ name: 'Blue #7 on rack 30-A', quantity: 10, kind: 'crate' }],
    elsewhere_quantity: 0,
  };
  const CRATE_LINES = [
    { locationId: 'loc-blue-7', label: 'Blue #7 on rack 30-A', kind: 'crate', quantity: 10 },
  ];
  const PLACEMENT_FIELDS = [
    'staged_quantity',
    'unplaced_quantity',
    'placed_quantity',
    'placed_racks',
    'rackHoldingsCount',
    'elsewhere_quantity',
    'placement_lines',
  ];

  function asRole(role: string) {
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    asRole('manager');
    primaryImagesMock.mockResolvedValue(new Map());
    readGroupsMock.mockResolvedValue(new Map());
    inventoryListMock.mockResolvedValue({ items: [CRATE_ITEM], total: 1 });
    placementBreakdownMock.mockResolvedValue(new Map([['item-crate', CRATE_LINES]]));
  });

  it("answers with list()'s placement figures and the hit's holding lines", async () => {
    const body = await (await GET(makeReq('q=SP-CRATE-1&type=all&limit=30&groups=1'))).json();
    expect(body.items[0]).toMatchObject({
      staged_quantity: 0,
      unplaced_quantity: 0,
      placed_quantity: 10,
      placed_racks: ['Blue #7 on rack 30-A'],
      rackHoldingsCount: 1,
      elsewhere_quantity: 0,
      placement_lines: CRATE_LINES,
      sku: 'SP-CRATE-1',
      placed_holdings: CRATE_ITEM.placed_holdings,
    });
  });

  it("reads every hit's lines in ONE placementBreakdown call, through the caller's own service", async () => {
    const hit = (id: string) => ({ ...CRATE_ITEM, id, sku: `SKU-${id}` });
    inventoryListMock.mockResolvedValueOnce({ items: [hit('h1'), hit('h2'), hit('h3')], total: 3 });
    const h1 = [{ locationId: 'l-30c', label: '30-C', kind: 'rack', quantity: 4 }];
    placementBreakdownMock.mockResolvedValueOnce(new Map([['h1', h1]]));

    const body = await (await GET(makeReq('q=sku&groups=1'))).json();

    expect(placementBreakdownMock).toHaveBeenCalledTimes(1);
    expect(placementBreakdownMock).toHaveBeenCalledWith(['h1', 'h2', 'h3']);
    const ctx = await withApiContextMock.mock.results[0]!.value;
    expect((placementBreakdownMock.mock.contexts[0] as { ctx: unknown }).ctx).toBe(ctx);
    expect(body.items.map((i: { placement_lines: unknown }) => i.placement_lines)).toEqual([
      h1,
      [],
      [],
    ]);
  });

  it('asks list() for the stock a staff member or viewer cannot see, as the list pages do', async () => {
    asRole('staff');
    inventoryListMock.mockResolvedValueOnce({
      items: [{ ...CRATE_ITEM, elsewhere_quantity: 6 }],
      total: 1,
      elsewhereUnavailable: false,
    });
    const body = await (await GET(makeReq('q=SP-CRATE-1&groups=1'))).json();
    expect(inventoryListMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'SP-CRATE-1', withElsewhere: true }),
    );
    expect(body.items[0].elsewhere_quantity).toBe(6);
    expect(body.elsewhereUnavailable).toBe(false);
  });

  it("returns list()'s elsewhereUnavailable flag when the read of the other warehouses failed", async () => {
    asRole('staff');
    inventoryListMock.mockResolvedValueOnce({
      items: [CRATE_ITEM],
      total: 1,
      elsewhereUnavailable: true,
    });
    const body = await (await GET(makeReq('q=SP-CRATE-1&groups=1'))).json();
    expect(body.elsewhereUnavailable).toBe(true);
    expect(body.total).toBe(1);
  });

  it('without ?groups=1 (the pickers) nothing is read or sent beyond what it always was', async () => {
    const body = await (await GET(makeReq('q=SP-CRATE-1&type=all'))).json();
    expect(placementBreakdownMock).not.toHaveBeenCalled();
    expect(inventoryListMock.mock.calls[0]![0]).not.toHaveProperty('withElsewhere');
    for (const field of [...PLACEMENT_FIELDS, 'elsewhereUnavailable']) {
      expect(body.items[0]).not.toHaveProperty(field);
      expect(body).not.toHaveProperty(field);
    }
  });
});

// Item cost history lists archived items AND rentals (docket F11 piece 1).
// The Items list never includes a rental and `rentalsOnly` returns rentals
// alone, so the picker asks for both through `includeRentals=1`: the same
// listing twice, as the same member, merged by name. The parameter takes one
// value; anything else is refused before anything is read.
describe('GET /api/items/search - ?includeRentals=1 (item cost history picker)', () => {
  const row = (id: string, name: string) => ({
    id,
    sku: `SKU-${id}`,
    name,
    barcode: null,
    item_type: 'product',
    unit_cost: 1,
    group_id: null,
    variant_size: null,
  });
  const BASE = 'q=pen&slim=1&sort=name_asc&limit=3&type=all&status=all&expected=any';

  beforeEach(() => {
    vi.clearAllMocks();
    withApiContextMock.mockResolvedValue({
      supabase: {} as never,
      organizationId: 'org-1',
      userId: 'u-1',
      email: 'a@b.c',
      role: 'manager',
    });
    primaryImagesMock.mockResolvedValue(new Map());
  });

  it('reads the plain listing and the rentals listing as the same member, merges by name, and adds the totals', async () => {
    inventoryListMock.mockImplementation(async (f: { rentalsOnly?: boolean }) =>
      f.rentalsOnly
        ? { items: [row('r1', 'Pen A rental'), row('r2', 'Zed rental')], total: 2 }
        : { items: [row('p1', 'Pen B'), row('p2', 'Pen C'), row('p3', 'Pen D')], total: 40 },
    );
    const res = await GET(makeReq(`${BASE}&includeRentals=1`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['r1', 'p1', 'p2']);
    expect(body.total).toBe(42);
    expect(inventoryListMock).toHaveBeenCalledTimes(2);
    const [plain, rentals] = inventoryListMock.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(plain).not.toHaveProperty('rentalsOnly');
    expect(rentals).toMatchObject({ rentalsOnly: true });
    const { rentalsOnly: _r, ...rest } = rentals!;
    expect(rest).toEqual(plain);
    expect(plain).toMatchObject({ itemType: 'all', status: 'all', expected: 'any', limit: 3, offset: 0 });
  });

  it.each(['includeRentals=0', 'includeRentals=true', 'includeRentals=', 'includeRentals=1&includeRentals=2'])(
    'refuses %s before reading anything',
    async (flag) => {
      const res = await GET(makeReq(`${BASE}&${flag}`));
      expect(res.status).toBe(400);
      expect(inventoryListMock).not.toHaveBeenCalled();
      expect(lineLabelsMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    'rentalsOnly=1',
    'rank=relevance',
    'ids=11111111-1111-4111-8111-111111111111',
    'offset=10',
    'sort=sku_asc',
    'groups=1',
  ])('refuses it together with %s', async (other) => {
    const base = BASE.replace('&sort=name_asc', other.startsWith('sort=') ? '' : '&sort=name_asc');
    const res = await GET(makeReq(`${base}&includeRentals=1&${other}`));
    expect(res.status).toBe(400);
    expect(inventoryListMock).not.toHaveBeenCalled();
    expect(searchForPickerMock).not.toHaveBeenCalled();
    expect(lineLabelsMock).not.toHaveBeenCalled();
  });

  it('without the parameter nothing changes: one listing, no rentals key', async () => {
    inventoryListMock.mockResolvedValue({ items: [], total: 0 });
    await GET(makeReq(BASE));
    expect(inventoryListMock).toHaveBeenCalledTimes(1);
    expect(inventoryListMock.mock.calls[0]![0]).not.toHaveProperty('rentalsOnly');
  });

  it('a signed-out request is still refused, and a failed read is still a server error', async () => {
    withApiContextMock.mockResolvedValueOnce(null);
    expect((await GET(makeReq(`${BASE}&includeRentals=1`))).status).toBe(401);
    inventoryListMock.mockRejectedValue(new Error('boom'));
    await expect(GET(makeReq(`${BASE}&includeRentals=1`))).rejects.toThrow();
  });
});
