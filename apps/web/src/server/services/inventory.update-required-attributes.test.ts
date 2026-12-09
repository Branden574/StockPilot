// InventoryService.update() and a Sports category's required attributes (B27).
//
// create() refuses a Jersey without a size and a Shoe without a size system
// (core requiredAttributeProblems). update() never asked, so an edit could
// clear a Jersey's size, or move a sizeless item into Jerseys, and save a row
// create() would have refused. It also dropped two fields its schema accepts:
// a size system was written only alongside a changed size, a jersey number
// never, so a missing one could not be put right by an edit at all.
//
// The rule update() now applies refuses only what THE EDIT introduces. A row
// saved before a rule existed keeps saving an unrelated edit; the first block
// below is that proof, run with the payload the web edit form really sends.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildVariantKey, type ModuleId } from '@stockpilot/core';

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: true, readableIds: [] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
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

  const supabase = {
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
        const resolve = () =>
          isUpdate
            ? { data: { ...ITEM, ...itemUpdates[itemUpdates.length - 1] }, error: null }
            : { data: ITEM, error: null };
        p.single = async () => resolve();
        p.maybeSingle = async () => resolve();
        (p as { then: unknown }).then = (res: (v: unknown) => unknown) => res(resolve());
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

  return { svc: new InventoryService(ctx), itemUpdates, adminUpdates, categoryReads };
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

  it('judges a move out of a category that no longer resolves by the landing category alone', async () => {
    const { svc, itemUpdates } = harness({ item: { category_id: 'cat-broken' } });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-jerseys' }));
    expect(err?.details).toMatchObject({ code: 'SHOE_SIZE_REQUIRED' });
    expect(itemUpdates).toHaveLength(0);
  });

  it('judges a move strictly when the old category cannot be read', async () => {
    const { svc, itemUpdates } = harness({
      item: { category_id: 'cat-shoes' },
      categoryReadError: 'connection reset',
    });
    const err = await refusal(svc.update('itm-1', { categoryId: 'cat-jerseys' }));
    expect(err?.details).toMatchObject({ code: 'SHOE_SIZE_REQUIRED' });
    expect(itemUpdates).toHaveLength(0);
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
