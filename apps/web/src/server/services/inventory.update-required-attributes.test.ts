// InventoryService.update() and a Sports category's required attributes (B27).
//
// create() refuses a Jersey without a size and a Shoe without a size system
// (core requiredAttributeProblems). update() never asked, so an edit could
// clear a Jersey's size, or move a sizeless item into Jerseys, and save a row
// create() would have refused. It also dropped two fields its schema accepts:
// a size system was written only alongside a changed size, a jersey number
// never, so a missing one could not be put right by an edit at all.
//
// The rule update() now applies (integrator decision 2026-10-25): each Sports
// value is checked when it CHANGED or the row MOVES to another category. A row
// that stays where it is keeps a value saved before a rule existed, so it keeps
// saving an unrelated edit (the first block below is that proof, run with the
// payload the web edit form really sends); a move is judged as a new item in
// the landing category would be. Bulk Set category and Duplicate follow the
// same rule.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildVariantKey, type ModuleId } from '@stockpilot/core';

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: true, readableIds: [] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  auditMany: vi.fn(async () => undefined),
}));
vi.mock('@/lib/ai/embeddings', () => ({ embedInventoryItem: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from '@/lib/supabase/admin';

import { InventoryService } from './inventory';

const SPORTS_ON = new Set<ModuleId>(['inventory', 'sports']);
const SPORTS_OFF = new Set<ModuleId>(['inventory']);

function categoryRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    parent_id: null,
    tracking_mode: null,
    size_scale_id: null,
    default_unit_of_measure: null,
    sports_subcategory_key: null,
    tracking_profile: null,
    deleted_at: null,
    ...over,
  };
}

const CATEGORIES: Record<string, Record<string, unknown>> = {
  // Built-in Jerseys: size required, numbers supported. Letter scale, no system.
  'cat-jerseys': categoryRow('cat-jerseys', {
    sports_subcategory_key: 'jerseys',
    size_scale_id: 'scale-apparel',
  }),
  // Built-in Shoes: size AND size system required, numbers not supported.
  'cat-shoes': categoryRow('cat-shoes', {
    sports_subcategory_key: 'shoes',
    size_scale_id: 'scale-shoe-nosys',
  }),
  'cat-shoes-us': categoryRow('cat-shoes-us', {
    sports_subcategory_key: 'shoes',
    size_scale_id: 'scale-shoe-us',
  }),
  // A second size-requiring category, and a second Shoes on a system-less scale.
  'cat-uniforms': categoryRow('cat-uniforms', {
    sports_subcategory_key: 'uniforms',
    size_scale_id: 'scale-apparel',
  }),
  'cat-shoes-2': categoryRow('cat-shoes-2', {
    sports_subcategory_key: 'shoes',
    size_scale_id: 'scale-shoe-nosys',
  }),
  'cat-plain': categoryRow('cat-plain'),
  // A custom subcategory key with no profile: resolveTrackingProfile refuses it.
  'cat-broken': categoryRow('cat-broken', { sports_subcategory_key: 'no_such_key' }),
};

const SCALES: Record<string, { size_system: string | null; values: string[] }> = {
  'scale-apparel': { size_system: null, values: ['S', 'M', 'L', 'XL'] },
  'scale-shoe-nosys': { size_system: null, values: ['9', '9.5', '10', '10.5'] },
  'scale-shoe-us': { size_system: 'US_MENS', values: ['9', '9.5', '10', '10.5'] },
};

interface HarnessOpts {
  item?: Record<string, unknown>;
  /** The rows a bulk read (`.range()`) answers with; the item alone when unset. */
  rows?: Array<Record<string, unknown>>;
  modules?: Set<ModuleId>;
  categoryReadError?: string | null;
}

function harness(opts: HarnessOpts = {}) {
  const ITEM = {
    id: 'itm-1',
    organization_id: 'org-1',
    sku: 'JSY-7',
    name: 'Home Jersey',
    barcode: null,
    warehouse_id: 'wh-1',
    bin_location: null,
    charter_id: null,
    category_id: 'cat-jerseys',
    custom_fields: {},
    status: 'active',
    item_type: 'product',
    tracking_type: 'none',
    quantity_on_hand: 3,
    variant_size: null,
    variant_size_original: null,
    variant_size_system: null,
    variant_width: null,
    variant_fit: null,
    variant_color: null,
    jersey_number: null,
    player_name: null,
    group_id: null,
    variant_key: null,
    ...(opts.item ?? {}),
  };

  const itemUpdates: Array<Record<string, unknown>> = [];
  const adminUpdates: Array<Record<string, unknown>> = [];
  const categoryReads: string[] = [];

  const rpcCalls: string[] = [];
  const supabase = {
    rpc: async (fn: string) => {
      rpcCalls.push(fn);
      return { data: 'itm-copy', error: null };
    },
    from: (table: string) => {
      const p: Record<string, unknown> = {};
      const filters: Record<string, unknown> = {};
      for (const m of ['select', 'is', 'in', 'neq', 'gt', 'order', 'limit']) {
        p[m] = () => p;
      }
      p.eq = (col: string, val: unknown) => {
        filters[col] = val;
        return p;
      };

      if (table === 'inventory_items') {
        let isUpdate = false;
        p.update = (payload: Record<string, unknown>) => {
          itemUpdates.push(payload);
          isUpdate = true;
          return p;
        };
        // A paged read (bulkUpdate's chunked reads): every row, one page.
        p.range = async () => ({ data: opts.rows ?? [ITEM], error: null });
        const resolve = () =>
          isUpdate
            ? { data: { ...ITEM, ...itemUpdates[itemUpdates.length - 1] }, error: null }
            : { data: ITEM, error: null };
        p.single = async () => resolve();
        p.maybeSingle = async () => resolve();
        // Awaited whole, an UPDATE answers with its rows (bulkUpdate's batches).
        (p as { then: unknown }).then = (res: (v: unknown) => unknown) =>
          res(isUpdate ? { data: [], error: null } : resolve());
        return p;
      }

      if (table === 'categories') {
        const resolve = () => {
          const id = String(filters.id ?? '');
          categoryReads.push(id);
          if (opts.categoryReadError && id === ITEM.category_id) {
            return { data: null, error: { message: opts.categoryReadError } };
          }
          return { data: CATEGORIES[id] ?? null, error: null };
        };
        p.maybeSingle = async () => resolve();
        p.single = async () => resolve();
        return p;
      }

      if (table === 'size_scales') {
        const resolve = () => {
          const s = SCALES[String(filters.id ?? '')];
          return { data: s ? { id: filters.id, size_system: s.size_system } : null, error: null };
        };
        p.maybeSingle = async () => resolve();
        return p;
      }

      if (table === 'size_scale_values') {
        (p as { then: unknown }).then = (res: (v: unknown) => unknown) => {
          const s = SCALES[String(filters.size_scale_id ?? '')];
          return res({
            data: (s?.values ?? []).map((v) => ({ value: v, normalized: v })),
            error: null,
          });
        };
        return p;
      }

      p.update = () => p;
      p.single = async () => ({ data: null, error: null });
      p.maybeSingle = async () => ({ data: null, error: null });
      (p as { then: unknown }).then = (res: (v: unknown) => unknown) =>
        res({ data: [], error: null });
      return p;
    },
  };

  // The Model B fan-out of a shared field (variant_size_system, jersey_number
  // and variant_key are all shared) runs on the service-role client.
  const adminChain: Record<string, unknown> = {};
  for (const m of ['eq', 'is', 'neq', 'select']) adminChain[m] = () => adminChain;
  adminChain.update = (payload: Record<string, unknown>) => {
    adminUpdates.push(payload);
    return adminChain;
  };
  (adminChain as { then: unknown }).then = (res: (v: unknown) => unknown) =>
    res({ data: [], error: null });
  vi.mocked(createAdminClient).mockReturnValue({ from: () => adminChain } as never);

  const ctx = {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'admin',
    mfaRequired: false,
    mfaSatisfied: true,
    supabase,
    enabledModules: opts.modules ?? SPORTS_ON,
  } as never;

  return { svc: new InventoryService(ctx), itemUpdates, adminUpdates, categoryReads, rpcCalls };
}

/**
 * What the web edit form sends for a row it shows no sports inputs for: every
 * form value, with the empty boxes as the zod schema leaves them (an empty
 * size and number are dropped, the size system arrives as null).
 */
const EDIT_FORM_PAYLOAD = {
  name: 'Home Jersey (renamed)',
  categoryId: 'cat-jerseys',
  variantSizeSystem: null,
  reorderPoint: 2,
} as const;

async function refusal(p: Promise<unknown>) {
  return p.then(
    () => null,
    (e: unknown) => e as { code: string; message: string; details?: Record<string, unknown> },
  );
}

describe('InventoryService.update: rows saved before a required attribute existed', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves an unrelated edit of a Jersey that has no size', async () => {
    const { svc, itemUpdates } = harness();
    await svc.update('itm-1', { ...EDIT_FORM_PAYLOAD });
    expect(itemUpdates[0]?.name).toBe('Home Jersey (renamed)');
  });

  it('saves an unrelated edit of a Shoe with a size and no size system', async () => {
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-shoes', variant_size: '10', variant_size_original: '10' },
    });
    await svc.update('itm-1', {
      name: 'Court Shoe',
      categoryId: 'cat-shoes',
      variantSize: '10',
      variantSizeSystem: null,
    });
    expect(itemUpdates[0]?.name).toBe('Court Shoe');
    // Nothing about the variant moved, so its identity is not rewritten.
    expect('variant_size_system' in (itemUpdates[0] ?? {})).toBe(false);
    expect('variant_key' in (itemUpdates[0] ?? {})).toBe(false);
  });

  it('keeps a number a no-numbers row already carries on an unrelated edit', async () => {
    const { svc, itemUpdates } = harness({
      item: {
        category_id: 'cat-shoes-us',
        variant_size: '10',
        variant_size_system: 'US_MENS',
        jersey_number: '7',
      },
    });
    await svc.update('itm-1', { name: 'Shoe', categoryId: 'cat-shoes-us', jerseyNumber: '7' });
    expect(itemUpdates[0]?.name).toBe('Shoe');
  });
});

describe('InventoryService.update: what an edit may not introduce', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses clearing the size of a Jersey that has one, before any write', async () => {
    const { svc, itemUpdates } = harness({
      item: { variant_size: 'M', variant_size_original: 'M', variant_key: 'size=m' },
    });
    const err = await refusal(svc.update('itm-1', { variantSize: null }));
    expect(err?.code).toBe('validation_error');
    // An edit has no size chips, so the sentence does not offer them.
    expect(err?.message).toBe('Size is required for Jerseys: enter a size.');
    expect(err?.details).toEqual({
      code: 'SHOE_SIZE_REQUIRED',
      field: 'variantSize',
      reason: 'required_attribute',
    });
    expect(itemUpdates).toHaveLength(0);
  });

  it('refuses moving a sizeless item into Jerseys, and accepts the move with a size', async () => {
    const plain = { category_id: 'cat-plain' };
    const refused = harness({ item: plain });
    const err = await refusal(refused.svc.update('itm-1', { categoryId: 'cat-jerseys' }));
    expect(err?.details).toMatchObject({ code: 'SHOE_SIZE_REQUIRED', field: 'variantSize' });
    expect(refused.itemUpdates).toHaveLength(0);

    const accepted = harness({ item: plain });
    await accepted.svc.update('itm-1', { categoryId: 'cat-jerseys', variantSize: 'm' });
    expect(accepted.itemUpdates[0]).toMatchObject({
      category_id: 'cat-jerseys',
      variant_size: 'M',
    });
  });

  it('refuses moving a sized item into Shoes whose scale sets no system, until a system is given', async () => {
    const sized = {
      category_id: 'cat-plain',
      variant_size: '10',
      variant_size_original: '10',
    };
    const refused = harness({ item: sized });
    const err = await refusal(refused.svc.update('itm-1', { categoryId: 'cat-shoes' }));
    expect(err?.details).toMatchObject({
      code: 'SHOE_SIZE_SYSTEM_REQUIRED',
      field: 'variantSizeSystem',
    });

    const accepted = harness({ item: sized });
    await accepted.svc.update('itm-1', { categoryId: 'cat-shoes', variantSizeSystem: 'EU' });
    expect(accepted.itemUpdates[0]).toMatchObject({
      category_id: 'cat-shoes',
      variant_size_system: 'EU',
    });
  });

  it("accepts the size system the landing category's scale supplies", async () => {
    // create() fills an omitted system from the scale once a size is given;
    // the rule reads the same scale, so the move is not refused for it.
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-plain', variant_size: '10', variant_size_original: '10' },
    });
    await svc.update('itm-1', { categoryId: 'cat-shoes-us' });
    expect(itemUpdates[0]?.category_id).toBe('cat-shoes-us');
  });

  it('judges a move by the landing category alone: the old one is never read', async () => {
    // Out of a category that no longer resolves, or cannot be read: neither
    // matters, because a move is judged as a new item in the landing category.
    for (const opts of [
      { item: { category_id: 'cat-broken' } },
      { item: { category_id: 'cat-shoes' }, categoryReadError: 'connection reset' },
    ]) {
      const { svc, itemUpdates, categoryReads } = harness(opts);
      const err = await refusal(svc.update('itm-1', { categoryId: 'cat-jerseys' }));
      expect(err?.details).toMatchObject({ code: 'SHOE_SIZE_REQUIRED' });
      expect(itemUpdates).toHaveLength(0);
      expect(categoryReads).not.toContain(opts.item.category_id);
    }
  });

  it('refuses a NEW jersey number on a product type that does not use numbers', async () => {
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-shoes-us', variant_size: '10', variant_size_system: 'US_MENS' },
    });
    const err = await refusal(svc.update('itm-1', { jerseyNumber: '12' }));
    expect(err?.message).toBe('This product type does not use numbers.');
    expect(err?.details).toMatchObject({ code: 'JERSEY_NUMBER_INVALID', field: 'jerseyNumber' });
    expect(itemUpdates).toHaveLength(0);
  });

  it('leaves the rule off while the Sports module is off, as the item form does', async () => {
    const { svc, itemUpdates } = harness({
      item: { variant_size: 'M', variant_size_original: 'M' },
      modules: SPORTS_OFF,
    });
    await svc.update('itm-1', { variantSize: null });
    expect(itemUpdates[0]?.variant_size).toBeNull();
  });
});

describe('InventoryService.update: the size system and the jersey number are saved', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves a size system given on its own, re-keys the row and fans both out', async () => {
    const { svc, itemUpdates, adminUpdates } = harness({
      item: {
        category_id: 'cat-shoes',
        variant_size: '10',
        variant_size_original: '10',
        variant_key: 'size=10',
      },
    });
    await svc.update('itm-1', { variantSize: '10', variantSizeSystem: 'US_MENS' });

    const expectedKey = buildVariantKey({ size: '10', sizeSystem: 'US_MENS' });
    expect(itemUpdates[0]).toMatchObject({
      variant_size_system: 'US_MENS',
      variant_key: expectedKey,
    });
    // The size did not move, so its verbatim original is left alone.
    expect('variant_size_original' in (itemUpdates[0] ?? {})).toBe(false);
    // Shared fields: the other records holding this SKU learn the same identity.
    expect(adminUpdates[0]).toMatchObject({
      variant_size_system: 'US_MENS',
      variant_key: expectedKey,
    });
  });

  it('never clears a size system from a null in the patch', async () => {
    const { svc, itemUpdates } = harness({
      item: {
        category_id: 'cat-shoes-us',
        variant_size: '10',
        variant_size_system: 'US_MENS',
      },
    });
    await svc.update('itm-1', { name: 'Renamed', variantSizeSystem: null });
    expect('variant_size_system' in (itemUpdates[0] ?? {})).toBe(false);
  });

  it('saves a jersey number, normalized, and re-keys the row with it', async () => {
    const { svc, itemUpdates } = harness({
      item: { variant_size: 'M', variant_size_original: 'M', variant_key: 'size=m' },
    });
    await svc.update('itm-1', { jerseyNumber: ' #07 ' });
    expect(itemUpdates[0]).toMatchObject({
      jersey_number: '07',
      variant_key: buildVariantKey({ size: 'M', jerseyNumber: '07' }),
    });
  });

  it('clears a jersey number from a null in the patch', async () => {
    const { svc, itemUpdates } = harness({
      item: { variant_size: 'M', jersey_number: '7', variant_key: 'number=7|size=m' },
    });
    await svc.update('itm-1', { jerseyNumber: null });
    expect(itemUpdates[0]).toMatchObject({
      jersey_number: null,
      variant_key: buildVariantKey({ size: 'M' }),
    });
  });

  it('points a size the scale does not hold at the Size field', async () => {
    const { svc } = harness({ item: { variant_size: 'M' } });
    const err = await refusal(svc.update('itm-1', { variantSize: 'XXXL' }));
    // A size that was given and refused, not a missing one: the phone titles it
    // "Check the size" and keeps the server's sentence, which names the value.
    expect(err?.details).toEqual({
      code: 'SHOE_SIZE_REQUIRED',
      field: 'variantSize',
      reason: 'invalid_attribute_value',
    });
  });
});

// ---------------------------------------------------------------------------
// Integrator decision (2026-10-25, security review of the first update() rule,
// MEDIUM): a jersey number was checked only when it changed, so moving a
// numbered Jersey into Shoes kept a number Shoes do not use. Every Sports value
// is now checked when it changed OR the row moves to another category.
// ---------------------------------------------------------------------------
describe('InventoryService.update: a move is judged as a new item in the landing category', () => {
  beforeEach(() => vi.clearAllMocks());

  const NUMBERED_SHOE_SIZED = {
    category_id: 'cat-jerseys',
    variant_size: '10',
    variant_size_original: '10',
    variant_size_system: 'US_MENS',
    jersey_number: '07',
  };

  it('refuses a move with a number into a category that does not use numbers, and writes nothing', async () => {
    const { svc, itemUpdates, adminUpdates } = harness({ item: NUMBERED_SHOE_SIZED });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-shoes-us' }));
    expect(err?.message).toBe('This product type does not use numbers.');
    expect(err?.details).toMatchObject({ code: 'JERSEY_NUMBER_INVALID', field: 'jerseyNumber' });
    expect(itemUpdates).toHaveLength(0);
    expect(adminUpdates).toHaveLength(0);
  });

  it('saves the same move when the edit clears the number', async () => {
    const { svc, itemUpdates } = harness({ item: NUMBERED_SHOE_SIZED });
    await svc.update('itm-1', { categoryId: 'cat-shoes-us', jerseyNumber: null });
    expect(itemUpdates[0]).toMatchObject({ category_id: 'cat-shoes-us', jersey_number: null });
  });

  it('refuses a move without a size between two categories that both require one', async () => {
    // The old category's rule forgave nothing on a move: the row is judged
    // where it lands.
    const { svc, itemUpdates } = harness({ item: { category_id: 'cat-jerseys' } });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-uniforms' }));
    expect(err?.message).toBe('Size is required for Uniforms: enter a size.');
    expect(itemUpdates).toHaveLength(0);
  });

  it('refuses a move without a size system between two Shoes categories whose scales set none', async () => {
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-shoes', variant_size: '10', variant_size_original: '10' },
    });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-shoes-2' }));
    expect(err?.details).toMatchObject({
      code: 'SHOE_SIZE_SYSTEM_REQUIRED',
      field: 'variantSizeSystem',
    });
    expect(itemUpdates).toHaveLength(0);
  });

  it("refuses a move whose size the landing category's scale does not hold, without the size in the patch", async () => {
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-plain', variant_size: 'M', variant_size_original: 'M' },
    });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-shoes-us' }));
    expect(err?.message).toBe('"M" is not a size in this category\'s size scale.');
    expect(err?.details).toEqual({
      code: 'SHOE_SIZE_REQUIRED',
      field: 'variantSize',
      reason: 'invalid_attribute_value',
    });
    expect(itemUpdates).toHaveLength(0);
  });

  it("keeps saving a size that predates its category's scale when the edit re-sends it unchanged", async () => {
    // The web edit form re-sends the row's own size on every save.
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-jerseys', variant_size: 'XXL', variant_size_original: 'XXL' },
    });
    await svc.update('itm-1', {
      name: 'Away Jersey',
      categoryId: 'cat-jerseys',
      variantSize: 'XXL',
    });
    expect(itemUpdates[0]?.name).toBe('Away Jersey');
    // A CHANGED size is still asked of the scale ('points a size the scale does
    // not hold at the Size field' above), and so is the same size on a move.
    const moved = harness({
      item: { category_id: 'cat-jerseys', variant_size: 'XXL', variant_size_original: 'XXL' },
    });
    const err = await refusal(
      moved.svc.update('itm-1', { categoryId: 'cat-uniforms', variantSize: 'XXL' }),
    );
    expect(err?.details).toMatchObject({ field: 'variantSize', reason: 'invalid_attribute_value' });
  });

  it('refuses a move into a Sports category while the Sports module is off, and lets an item already there keep editing', async () => {
    const moved = harness({ item: { category_id: 'cat-plain' }, modules: SPORTS_OFF });
    const err = await refusal(moved.svc.update('itm-1', { categoryId: 'cat-jerseys' }));
    expect(err?.code).toBe('module_disabled');
    expect(moved.itemUpdates).toHaveLength(0);

    const stays = harness({ item: { category_id: 'cat-jerseys' }, modules: SPORTS_OFF });
    await stays.svc.update('itm-1', { name: 'Renamed', categoryId: 'cat-jerseys' });
    expect(stays.itemUpdates[0]?.name).toBe('Renamed');
  });
});

describe('InventoryService.bulkUpdate set_category: each item that moves meets the same rule', () => {
  beforeEach(() => vi.clearAllMocks());

  const row = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: `Item ${id}`,
    warehouse_id: 'wh-1',
    quantity_on_hand: 0,
    category_id: 'cat-plain',
    variant_size: null,
    variant_size_system: null,
    jersey_number: null,
    ...over,
  });

  it('refuses the whole batch, before any write, when one item would break a rule', async () => {
    const { svc, itemUpdates } = harness({
      rows: [
        row('a', { variant_size: '10', variant_size_system: 'US_MENS' }),
        row('b', { variant_size: '10', variant_size_system: 'US_MENS', jersey_number: '12' }),
      ],
    });
    const err = await refusal(
      svc.bulkUpdate({ ids: ['a', 'b'], op: { kind: 'set_category', categoryId: 'cat-shoes-us' } }),
    );
    expect(err?.code).toBe('validation_error');
    expect(err?.message).toBe(
      '1 of the selected items cannot move to this category. "Item b": This product type does not use numbers. Nothing was changed.',
    );
    expect(err?.details).toMatchObject({ code: 'BULK_CATEGORY_MOVE_REFUSED', refused: 1 });
    expect(itemUpdates).toHaveLength(0);
  });

  it("gives a batch of one the single edit's own sentence", async () => {
    const { svc, itemUpdates } = harness({ rows: [row('a')] });
    const err = await refusal(
      svc.bulkUpdate({ ids: ['a'], op: { kind: 'set_category', categoryId: 'cat-jerseys' } }),
    );
    expect(err?.message).toBe('Size is required for Jerseys: enter a size.');
    expect(err?.details).toMatchObject({ field: 'variantSize', reason: 'required_attribute' });
    expect(itemUpdates).toHaveLength(0);
  });

  it('moves a batch whose items all meet the landing category, and judges none already there', async () => {
    const { svc, itemUpdates } = harness({
      rows: [
        row('a', { variant_size: 'M' }),
        // Already in Jerseys with no size: not moved, so not judged.
        row('b', { category_id: 'cat-jerseys' }),
      ],
    });
    await svc.bulkUpdate({
      ids: ['a', 'b'],
      op: { kind: 'set_category', categoryId: 'cat-jerseys' },
    });
    expect(itemUpdates[0]).toMatchObject({ category_id: 'cat-jerseys' });
  });

  it('refuses a bulk move into a Sports category while the Sports module is off', async () => {
    const { svc, itemUpdates } = harness({
      rows: [row('a', { variant_size: 'M' })],
      modules: SPORTS_OFF,
    });
    const err = await refusal(
      svc.bulkUpdate({ ids: ['a'], op: { kind: 'set_category', categoryId: 'cat-jerseys' } }),
    );
    expect(err?.code).toBe('module_disabled');
    expect(itemUpdates).toHaveLength(0);
  });

  it('checks nothing for a category with no Sports profile and no size scale', async () => {
    const { svc, itemUpdates } = harness({
      rows: [row('a', { category_id: 'cat-jerseys', jersey_number: '7' })],
    });
    await svc.bulkUpdate({ ids: ['a'], op: { kind: 'set_category', categoryId: 'cat-plain' } });
    expect(itemUpdates[0]).toMatchObject({ category_id: 'cat-plain' });
  });
});

describe('InventoryService.duplicateItem: overridden variant values meet the original category', () => {
  beforeEach(() => vi.clearAllMocks());

  const copy = (over: Record<string, unknown>) =>
    ({
      originalId: '11111111-1111-4111-8111-111111111111',
      itemType: 'product',
      rackNumber: '4',
      rackRow: null,
      quantity: 0,
      ...over,
    }) as never;

  it('refuses a number on a copy of a Shoe before the copy is made', async () => {
    const { svc, rpcCalls } = harness({
      item: { category_id: 'cat-shoes-us', variant_size: '10', variant_size_system: 'US_MENS' },
    });
    const err = await refusal(svc.duplicateItem(copy({ jerseyNumber: '12' })));
    expect(err?.message).toBe('This product type does not use numbers.');
    expect(rpcCalls).toHaveLength(0);
  });

  it("refuses a size the original category's scale does not hold, and clearing a required size", async () => {
    const jersey = { category_id: 'cat-jerseys', variant_size: 'M' };
    const notInScale = harness({ item: jersey });
    const err = await refusal(notInScale.svc.duplicateItem(copy({ variantSize: '10' })));
    expect(err?.details).toMatchObject({ field: 'variantSize', reason: 'invalid_attribute_value' });
    expect(notInScale.rpcCalls).toHaveLength(0);

    const cleared = harness({ item: jersey });
    const err2 = await refusal(cleared.svc.duplicateItem(copy({ variantSize: null })));
    expect(err2?.details).toMatchObject({ field: 'variantSize', reason: 'required_attribute' });
    expect(cleared.rpcCalls).toHaveLength(0);
  });

  it('makes a copy whose overrides meet the rules, and reads no category for a plain duplicate', async () => {
    const ok = harness({ item: { category_id: 'cat-jerseys', variant_size: 'M' } });
    await ok.svc.duplicateItem(copy({ variantSize: 'L', jerseyNumber: '23' }));
    expect(ok.rpcCalls).toEqual(['duplicate_inventory_item']);

    const plain = harness({ item: { category_id: 'cat-jerseys' } });
    await plain.svc.duplicateItem(copy({}));
    expect(plain.rpcCalls).toEqual(['duplicate_inventory_item']);
    expect(plain.categoryReads).toHaveLength(0);
  });
});
