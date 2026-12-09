import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APPAREL_ALPHA_SIZES, buildGroupKey, placementWarningMessage } from '@stockpilot/core';

import {
  apparelFallbackSizeOptions,
  buildCreateItemInput,
  buildQuickAddInput,
  buildSizedVariantsInput,
  buildSportsGroupPayload,
  collectSizedVariants,
  deriveRackFields,
  describeFailure,
  placementAlertFor,
  photosAfterSavedRefusal,
  saveErrorAlert,
  savedAtZeroItemId,
  sizeOptionsFromScale,
  sportsGroupFieldsFor,
  sportsProfileFor,
  sportsRequirementAlert,
  sportsRequiredInputs,
  sportsProfileLabelFor,
  sportsShowsHomeAway,
  submitCreateItem,
  submitSizedVariants,
  EMPTY_SPORTS_GROUP_FIELDS,
  type ItemFormState,
  type SportsGroupFieldValues,
} from './item-create';

const CAT = '11111111-1111-1111-1111-111111111111';
const GROUP = '33333333-3333-3333-3333-333333333333';

// ./api reaches for expo-constants, AsyncStorage and the Supabase client at
// import time, none of which exist under the node test environment.
// vi.mock/vi.hoisted are hoisted above the imports by vitest's transform, so
// declaring them here keeps import order lint-clean.
const apiMock = vi.hoisted(() => ({ api: vi.fn(async () => ({}) as unknown) }));
vi.mock('./api', () => apiMock);

const BASE_FORM: ItemFormState = {
  name: 'Wireless mouse',
  sku: '',
  barcode: '',
  modelNumber: '',
  description: '',
  categoryId: null,
  supplierId: null,
  primaryLocationId: null,
  warehouseId: '22222222-2222-2222-2222-222222222222',
  charterId: null,
  rackNumber: '',
  rackRow: '',
  unitCost: '',
  retailPrice: '',
  onHand: '0',
  reorderPoint: '',
  reorderQuantity: '',
  unitOfMeasure: '',
  itemType: 'product',
  customFields: {},
};

const form = (overrides: Partial<ItemFormState> = {}): ItemFormState => ({
  ...BASE_FORM,
  ...overrides,
});

describe('buildCreateItemInput — the shared schema, not a native re-implementation', () => {
  it('ACCEPTS an empty SKU (the web behaviour mobile used to refuse)', () => {
    const res = buildCreateItemInput(form({ sku: '' }));
    expect(res.ok).toBe(true);
    if (res.ok) {
      // Empty means "auto-generate server-side" — the schema drops it rather
      // than sending an empty string the DB would reject.
      expect(res.input.sku).toBeUndefined();
    }
  });

  it('REJECTS a 300-character name with field === "name"', () => {
    const res = buildCreateItemInput(form({ name: 'x'.repeat(300) }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.field).toBe('name');
      // A sentence, not a Postgres constraint string.
      expect(res.message).toMatch(/200/);
    }
  });

  it('REJECTS a negative unit cost', () => {
    const res = buildCreateItemInput(form({ unitCost: '-5' }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('unitCost');
  });

  it('parses a valid minimal payload', () => {
    const res = buildCreateItemInput(form());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.name).toBe('Wireless mouse');
      expect(res.input.itemType).toBe('product');
      expect(res.input.status).toBe('active');
      expect(res.input.quantityOnHand).toBe(0);
    }
  });

  it('keeps a jersey number of "07" as the string "07"', () => {
    const res = buildCreateItemInput(form({ jerseyNumber: '07' }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.jerseyNumber).toBe('07');
  });

  it('REJECTS a jersey number of "ABC" with field === "jerseyNumber"', () => {
    const res = buildCreateItemInput(form({ jerseyNumber: 'ABC' }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('jerseyNumber');
  });

  it('leaves unitOfMeasure UNDEFINED when the box is blank so the category default applies', () => {
    const res = buildCreateItemInput(form({ unitOfMeasure: '' }));
    expect(res.ok).toBe(true);
    // Substituting 'unit' here would overrule a shoe category's PAIR default on
    // every native create.
    if (res.ok) expect(res.input.unitOfMeasure).toBeUndefined();
  });

  it('sends an explicit unit of measure verbatim', () => {
    const res = buildCreateItemInput(form({ unitOfMeasure: 'pair' }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.unitOfMeasure).toBe('pair');
  });

  it('stamps bin_location from the rack — mobile never wrote it before', () => {
    const res = buildCreateItemInput(form({ rackNumber: '38', rackRow: 'a' }));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.binLocation).toBe('38-A');
      expect(res.input.customFields).toMatchObject({ rack_number: '38', rack_row: 'A' });
    }
  });

  it('DECOMPOSES a whole shelf label typed into the number box', () => {
    const res = buildCreateItemInput(form({ rackNumber: '22-B', rackRow: '' }));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.customFields).toMatchObject({ rack_number: '22', rack_row: 'B' });
      expect(res.input.binLocation).toBe('22-B');
    }
  });

  it('books route the AUTHOR input to custom_fields.author and use the book rack keys', () => {
    const res = buildCreateItemInput(
      form({
        itemType: 'book',
        name: 'A Brief History of Time',
        modelNumber: 'Stephen Hawking',
        rackNumber: '4',
        rackRow: 'c',
      }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.itemType).toBe('book');
      expect(res.input.modelNumber).toBeUndefined();
      expect(res.input.customFields).toMatchObject({
        author: 'Stephen Hawking',
        book_rack_number: '4',
        book_rack_row: 'C',
      });
      expect(res.input.customFields).not.toHaveProperty('rack_number');
    }
  });

  it('carries the scanner-prefilled barcode through', () => {
    const res = buildCreateItemInput(form({ barcode: '012345678905' }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.barcode).toBe('012345678905');
  });

  it('never lets the client name variant identity — variantKey is stripped by the schema', () => {
    const res = buildCreateItemInput(form({ variantSize: '10.5', variantSizeSystem: 'US_MENS' }));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input).not.toHaveProperty('variantKey');
      // variantSizeOriginal defaults to the printed size so the sticker text survives.
      expect(res.input.variantSizeOriginal).toBe('10.5');
    }
  });

  it('preserves per-org custom fields alongside the derived rack keys', () => {
    const res = buildCreateItemInput(
      form({ customFields: { warranty_months: 12 }, rackNumber: '9' }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.customFields).toMatchObject({ warranty_months: 12, rack_number: '9' });
    }
  });
});

describe('deriveRackFields', () => {
  it('drops the row when there is no number (a row alone is not a placement)', () => {
    const r = deriveRackFields({
      itemType: 'product',
      modelNumber: '',
      rackNumber: '',
      rackRow: 'B',
      customFields: {},
    });
    expect(r.number).toBe('');
    expect(r.row).toBe('');
    expect(r.binLocation).toBeNull();
    expect(r.customFields).toEqual({});
  });

  it('composes a number-only bin label', () => {
    const r = deriveRackFields({
      itemType: 'product',
      modelNumber: '',
      rackNumber: '38',
      rackRow: '',
      customFields: {},
    });
    expect(r.binLocation).toBe('38');
  });
});

describe('buildSizedVariantsInput — one request, the server fans out', () => {
  const SIZED = form({
    name: 'Team hoodie',
    categoryId: '11111111-1111-1111-1111-111111111111',
  });

  it('parses a size run and never names the rows itself', () => {
    const res = buildSizedVariantsInput(SIZED, [
      { size: 'M', quantity: 3 },
      { size: 'XL', quantity: 2 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.baseName).toBe('Team hoodie');
      expect(res.input.variants).toEqual([
        { size: 'M', quantity: 3 },
        { size: 'XL', quantity: 2 },
      ]);
      // The per-variant name and SKU are the server's to build.
      expect(res.input).not.toHaveProperty('name');
      expect(res.input).not.toHaveProperty('sku');
    }
  });

  it('accepts a numeric shoe size with a half — impossible under the old nine-letter list', () => {
    const res = buildSizedVariantsInput(SIZED, [{ size: '10.5', quantity: 1 }]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.variants[0]?.size).toBe('10.5');
  });

  it('REJECTS an empty run with field === "variants"', () => {
    const res = buildSizedVariantsInput(SIZED, []);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('variants');
  });

  it('REJECTS more than 60 sizes — the cap the native fan-out never had', () => {
    const variants = Array.from({ length: 61 }, (_, i) => ({
      size: String(i + 1),
      quantity: 1,
    }));
    const res = buildSizedVariantsInput(SIZED, variants);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('variants');
  });

  it('REJECTS a run with no category (the fan-out needs one to resolve the size scale)', () => {
    const res = buildSizedVariantsInput(form({ categoryId: null }), [{ size: 'M', quantity: 1 }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('categoryId');
  });

  it('passes the rack as STRUCTURED fields plus a composed bin label', () => {
    const res = buildSizedVariantsInput({ ...SIZED, rackNumber: '22-B' }, [
      { size: 'M', quantity: 1 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.rackNumber).toBe('22');
      expect(res.input.rackRow).toBe('B');
      expect(res.input.binLocation).toBe('22-B');
      // The reserved rack keys are the server's per-variant builder's job, so
      // they are NOT smuggled in through customFields.
      expect(res.input.customFields).toBeUndefined();
    }
  });
});

/**
 * Mobile sized-variant create must FORM A PRODUCT GROUP, exactly as web does.
 *
 * Live on the simulator against production (2026-07-28): a three-size shoe
 * style added on a phone saved three items with `group_id = NULL` and created
 * no `product_groups` row at all, while the same action on web created one.
 * The server only find-or-creates under
 * `profile.isSports && !groupId && input.productGroup`, and
 * `buildSizedVariantsInput` was the one builder that dropped `productGroup` —
 * so the branch never fired. The consequence was not cosmetic: those styles
 * never roll up on the Items tab, never appear in the size-count group picker,
 * and cannot be ordered as a size run.
 *
 * The pair of tests that matter most are the last two: a sports category sends
 * a group, and a plain apparel category — the whole of every non-sports org —
 * sends nothing at all, so its request is byte-identical to before.
 */
describe('buildSportsGroupPayload — the group decision, mirroring the server', () => {
  const SHOES = {
    subcategoryKey: 'shoes',
    defaultUnitOfMeasure: null,
    parentDefaultUnitOfMeasure: null,
  };
  const JERSEYS = {
    subcategoryKey: 'jerseys',
    defaultUnitOfMeasure: null,
    parentDefaultUnitOfMeasure: null,
  };

  it('names the group after the item and takes the subcategory counting unit', () => {
    const payload = buildSportsGroupPayload({
      itemName: '  Nike Pegasus 41  ',
      categoryId: CAT,
      category: SHOES,
    });
    expect(payload.productGroup).toEqual({
      name: 'Nike Pegasus 41',
      categoryId: CAT,
      // PAIR, from the shoes profile. Omitting it is NOT "let the server
      // decide": createProductGroupSchema defaults it to 'each', which would
      // beat the category on every phone-created shoe group.
      defaultCountingUnit: 'pair',
    });
    expect(payload.groupId).toBeUndefined();
  });

  it("prefers the category's own unit, then the parent's, over the profile default", () => {
    expect(
      buildSportsGroupPayload({
        itemName: 'Pegasus',
        categoryId: CAT,
        category: { ...SHOES, defaultUnitOfMeasure: 'case' },
      }).productGroup?.defaultCountingUnit,
    ).toBe('case');
    expect(
      buildSportsGroupPayload({
        itemName: 'Pegasus',
        categoryId: CAT,
        category: { ...SHOES, parentDefaultUnitOfMeasure: 'set' },
      }).productGroup?.defaultCountingUnit,
    ).toBe('set');
  });

  it('sends NOTHING for a plain (non-sports) category', () => {
    expect(
      buildSportsGroupPayload({
        itemName: 'Team hoodie',
        categoryId: CAT,
        category: { subcategoryKey: null, defaultUnitOfMeasure: null },
      }),
    ).toEqual({});
    // No category row at all (an environment without migration 0294).
    expect(
      buildSportsGroupPayload({ itemName: 'Team hoodie', categoryId: CAT, category: null }),
    ).toEqual({});
  });

  it('sends NOTHING for an unrecognised subcategory key rather than guessing', () => {
    expect(
      buildSportsGroupPayload({
        itemName: 'Mystery',
        categoryId: CAT,
        category: { subcategoryKey: 'not_a_real_key', defaultUnitOfMeasure: null },
      }),
    ).toEqual({});
  });

  it('defers to an explicitly chosen group and never sends both', () => {
    const payload = buildSportsGroupPayload({
      itemName: 'Nike Pegasus 41',
      categoryId: CAT,
      category: SHOES,
      groupId: GROUP,
    });
    expect(payload.groupId).toBe(GROUP);
    expect(payload.productGroup).toBeUndefined();
  });

  it('sends nothing for a nameless item — the group is named after the item', () => {
    expect(buildSportsGroupPayload({ itemName: '   ', categoryId: CAT, category: SHOES })).toEqual(
      {},
    );
  });

  /**
   * IDENTITY PARITY WITH WEB. `webPayload` below is literally the object
   * apps/web/src/components/inventory/item-form.tsx builds (`sportsGroupPayload`,
   * the `productGroup:` branch): the same eleven keys, the same
   * `.trim() || undefined` on every text field, the same `homeAway || undefined`.
   * If the two ever diverge, `buildGroupKey` gets two different tuples for one
   * physical style and `findOrCreate` — which is exact-key — mints a second
   * group instead of matching, splitting the stock between them.
   */
  const webPayload = (
    name: string,
    categoryId: string | null,
    g: SportsGroupFieldValues,
    countingUnit: string,
  ) => ({
    name,
    categoryId,
    brand: g.brand.trim() || undefined,
    model: g.model.trim() || undefined,
    styleNumber: g.styleNumber.trim() || undefined,
    colorway: g.colorway.trim() || undefined,
    team: g.team.trim() || undefined,
    league: g.league.trim() || undefined,
    season: g.season.trim() || undefined,
    homeAway: g.homeAway || undefined,
    color: g.color.trim() || undefined,
    defaultCountingUnit: countingUnit,
  });

  it('produces the IDENTICAL object web produces for a shoe style', () => {
    const groupFields: SportsGroupFieldValues = {
      ...EMPTY_SPORTS_GROUP_FIELDS,
      brand: ' Nike ',
      model: 'Vaporfly 3',
      styleNumber: 'DZ4494-001',
      colorway: 'Black/White',
    };
    const payload = buildSportsGroupPayload({
      itemName: 'Nike Vaporfly 3',
      categoryId: CAT,
      category: SHOES,
      groupFields,
    });
    expect(payload.productGroup).toEqual(webPayload('Nike Vaporfly 3', CAT, groupFields, 'pair'));
    // And the identity that actually results is the ATTRIBUTE key, not the
    // name fallback the phone used to force.
    expect(buildGroupKey({ ...payload.productGroup, subcategoryKey: 'shoes' })).toBe(
      'shoes|nike|vaporfly 3|dz4494-001|black/white',
    );
  });

  it('produces the IDENTICAL object web produces for a jersey', () => {
    const groupFields: SportsGroupFieldValues = {
      ...EMPTY_SPORTS_GROUP_FIELDS,
      team: 'Wildcats',
      league: 'Varsity',
      season: '2026-27',
      homeAway: 'home',
      color: 'Navy',
    };
    const payload = buildSportsGroupPayload({
      itemName: 'Wildcats home jersey',
      categoryId: CAT,
      category: JERSEYS,
      groupFields,
    });
    expect(payload.productGroup).toEqual(
      webPayload('Wildcats home jersey', CAT, groupFields, 'each'),
    );
    // team|league|season|home_away|manufacturer|brand|style_number|color —
    // manufacturer, brand and style number are the three empty slots.
    expect(buildGroupKey({ ...payload.productGroup, subcategoryKey: 'jerseys' })).toBe(
      'jerseys|wildcats|varsity|2026-27|home||||navy',
    );
  });

  it('falls back to the NAME key when every attribute is blank (behaviour before this change)', () => {
    const payload = buildSportsGroupPayload({
      itemName: 'Nike Vaporfly 3',
      categoryId: CAT,
      category: SHOES,
      groupFields: EMPTY_SPORTS_GROUP_FIELDS,
    });
    // Blank attributes collapse to undefined, so the object equals the one the
    // name-only payload produced — nothing regresses for a user who types
    // nothing into the new inputs.
    expect(payload.productGroup).toEqual(
      buildSportsGroupPayload({ itemName: 'Nike Vaporfly 3', categoryId: CAT, category: SHOES })
        .productGroup,
    );
    expect(buildGroupKey({ ...payload.productGroup, subcategoryKey: 'shoes' })).toBe(
      'shoes|name:nike vaporfly 3',
    );
  });

  it('sends nothing for a non-sports category even with attributes typed', () => {
    expect(
      buildSportsGroupPayload({
        itemName: 'Team hoodie',
        categoryId: CAT,
        category: { subcategoryKey: null, defaultUnitOfMeasure: null },
        groupFields: { ...EMPTY_SPORTS_GROUP_FIELDS, brand: 'Nike' },
      }),
    ).toEqual({});
  });
});

describe('sportsGroupFieldsFor — the inputs a subcategory shows', () => {
  const keys = (sub: string | null) => sportsGroupFieldsFor(sub).map((f) => f.key);

  it('offers the shoe identity attributes', () => {
    expect(keys('shoes')).toEqual(['brand', 'model', 'styleNumber', 'colorway']);
    expect(sportsShowsHomeAway('shoes')).toBe(false);
    expect(sportsProfileLabelFor('shoes')).toBe('Shoes');
  });

  it('offers the jersey identity attributes, home/away included', () => {
    expect(keys('jerseys')).toEqual(expect.arrayContaining(['team', 'league', 'season', 'color']));
    expect(sportsShowsHomeAway('jerseys')).toBe(true);
  });

  it('collects COLOR only where it is a group slot, never where it is a variant slot', () => {
    // groupKeyUsesColor: jerseys/uniforms only. Anywhere else the same
    // attribute names a per-ITEM variant, and putting it in the group payload
    // would key two colours of one style as two groups.
    expect(keys('jerseys')).toContain('color');
    for (const sub of ['shoes', 'balls', 'sports_apparel']) {
      expect(keys(sub)).not.toContain('color');
    }
  });

  it('shows nothing at all for a non-sports or unknown category', () => {
    expect(keys(null)).toEqual([]);
    expect(keys('not_a_real_key')).toEqual([]);
    expect(sportsShowsHomeAway(null)).toBe(false);
    expect(sportsProfileLabelFor(null)).toBe('');
  });
});

describe('buildSizedVariantsInput — the size run carries its product group', () => {
  const SIZED = form({
    name: 'Nike Pegasus 41',
    categoryId: CAT,
  });

  it('FORWARDS productGroup on a sports sized create (the defect: it was dropped)', () => {
    const { productGroup } = buildSportsGroupPayload({
      itemName: SIZED.name,
      categoryId: SIZED.categoryId,
      category: { subcategoryKey: 'shoes', defaultUnitOfMeasure: null },
    });
    const res = buildSizedVariantsInput({ ...SIZED, productGroup }, [
      { size: '9', quantity: 4 },
      { size: '10', quantity: 6 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.productGroup).toMatchObject({
        name: 'Nike Pegasus 41',
        categoryId: CAT,
        defaultCountingUnit: 'pair',
      });
      // Identity stays the SERVER's: nothing here names a key.
      expect(res.input.productGroup).not.toHaveProperty('groupKey');
      expect(res.input).not.toHaveProperty('variantKey');
    }
  });

  it('sends NO productGroup on a plain apparel sized create (non-sports unchanged)', () => {
    const { productGroup } = buildSportsGroupPayload({
      itemName: 'Team hoodie',
      categoryId: CAT,
      category: { subcategoryKey: null, defaultUnitOfMeasure: null },
    });
    const res = buildSizedVariantsInput({ ...SIZED, name: 'Team hoodie', productGroup }, [
      { size: 'M', quantity: 3 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.productGroup).toBeUndefined();
  });

  it('sends groupId alone when the caller already chose a group', () => {
    const res = buildSizedVariantsInput({ ...SIZED, groupId: GROUP }, [{ size: '9', quantity: 1 }]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.input.groupId).toBe(GROUP);
      expect(res.input.productGroup).toBeUndefined();
    }
  });
});

describe('sizeOptionsFromScale — sizes are ordered, never alphabetical', () => {
  it('sorts by the scale sort_order, not by string comparison', () => {
    expect(
      sizeOptionsFromScale([
        { value: '10', sort_order: 100 },
        { value: '9', sort_order: 90 },
        { value: '9.5', sort_order: 95 },
      ]),
    ).toEqual(['9', '9.5', '10']);
  });

  it('keeps apparel letters in wearing order', () => {
    expect(
      sizeOptionsFromScale([
        { value: 'XL', sort_order: 50 },
        { value: 'S', sort_order: 20 },
        { value: 'XS', sort_order: 10 },
        { value: 'M', sort_order: 30 },
        { value: 'L', sort_order: 40 },
      ]),
    ).toEqual(['XS', 'S', 'M', 'L', 'XL']);
  });

  it('drops blank and case-duplicate values', () => {
    expect(
      sizeOptionsFromScale([
        { value: 'M', sort_order: 10 },
        { value: 'm', sort_order: 20 },
        { value: '   ', sort_order: 30 },
      ]),
    ).toEqual(['M']);
  });

  it('returns nothing for an empty scale rather than inventing a size list', () => {
    expect(sizeOptionsFromScale([])).toEqual([]);
  });
});

/**
 * The seeded apparel_alpha scale (migration 0294), verbatim: the union of every
 * spelling the codebase emits or parses, aliases included.
 */
const SEEDED_APPAREL_ALPHA: { value: string; sort_order: number }[] = [
  { value: 'XS', sort_order: 10 },
  { value: 'S', sort_order: 20 },
  { value: 'M', sort_order: 30 },
  { value: 'L', sort_order: 40 },
  { value: 'XL', sort_order: 50 },
  { value: 'XXL', sort_order: 60 },
  { value: '2XL', sort_order: 61 },
  { value: 'XXXL', sort_order: 70 },
  { value: '3XL', sort_order: 71 },
  { value: 'XXXXL', sort_order: 80 },
  { value: '4XL', sort_order: 81 },
  { value: 'XXXXXL', sort_order: 90 },
  { value: '5XL', sort_order: 91 },
  { value: '6XL', sort_order: 100 },
];

describe('apparelFallbackSizeOptions — one chip per physical size', () => {
  it('offers the SAME nine letters the web form offers, in wearing order', () => {
    // Not "nine values" — the exact nine, from the one shared list. A category
    // with size_scale_id NULL is every category today, so this is what a real
    // native size run renders.
    expect(apparelFallbackSizeOptions(SEEDED_APPAREL_ALPHA)).toEqual([...APPAREL_ALPHA_SIZES]);
  });

  it('drops the alias spellings that would create two items for one shirt', () => {
    const options = apparelFallbackSizeOptions(SEEDED_APPAREL_ALPHA);
    // XXL survives, 2XL does not: tapping both used to create two inventory
    // items, two SKUs and two stock levels for the same physical size.
    expect(options).toContain('XXL');
    for (const alias of ['2XL', '3XL', '4XL', '5XL', '6XL']) {
      expect(options).not.toContain(alias);
    }
    expect(new Set(options).size).toBe(options.length);
  });

  it('is NOT alias resolution — it never rewrites 2XL to XXL', () => {
    // Deciding the two name one variant is Tasks 17/19. Filtering a picker is
    // not merging: an alias-only scale yields nothing rather than a guess.
    expect(apparelFallbackSizeOptions([{ value: '2XL', sort_order: 61 }])).toEqual([]);
  });

  it('leaves a category-owned scale alone — a shoe run goes through sizeOptionsFromScale', () => {
    // The filter is fallback-only. Applied to a shoe scale it would empty the
    // picker, which is exactly why the screen branches on size_scale_id.
    const shoes = [
      { value: '9', sort_order: 90 },
      { value: '9.5', sort_order: 95 },
      { value: '10', sort_order: 100 },
    ];
    expect(sizeOptionsFromScale(shoes)).toEqual(['9', '9.5', '10']);
    expect(apparelFallbackSizeOptions(shoes)).toEqual([]);
  });
});

describe('buildQuickAddInput — the Scan tab cards use the SHARED schema', () => {
  const upc = {
    itemType: 'product' as const,
    name: 'Wireless mouse',
    sku: 'ITEM-45678905',
    barcode: '012345678905',
    modelNumber: 'MX432LL/A',
    description: 'A mouse.',
    quantity: '3',
    warehouseId: '22222222-2222-2222-2222-222222222222',
    customFields: { brand: 'Logitech' } as Record<string, unknown>,
  };

  it('carries the UPC card through: model number, brand, opening quantity', () => {
    const res = buildQuickAddInput(upc);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.input.name).toBe('Wireless mouse');
    expect(res.input.modelNumber).toBe('MX432LL/A');
    expect(res.input.barcode).toBe('012345678905');
    expect(res.input.customFields).toEqual({ brand: 'Logitech' });
    expect(res.input.itemType).toBe('product');
    // Opening stock rides on the ITEM, so the server's create() writes the
    // `initial` movement into Unplaced. The book card's old adjust_stock call
    // with a null location put it in STAGING instead.
    expect(res.input.quantityOnHand).toBe(3);
  });

  it('leaves unitOfMeasure unset so the category counting unit still wins', () => {
    const res = buildQuickAddInput(upc);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.unitOfMeasure).toBeUndefined();
  });

  it('sends NULL, not "", for a photo ID with no readable code', () => {
    const res = buildQuickAddInput({ ...upc, barcode: '' });
    expect(res.ok).toBe(true);
    // A placeholder empty barcode would collide with the next codeless add.
    if (res.ok) expect(res.input.barcode ?? null).toBeNull();
  });

  it('keeps the book card on custom_fields.author and sends no model number', () => {
    const res = buildQuickAddInput({
      itemType: 'book',
      name: 'The Great Gatsby',
      sku: 'BOOK-38016 3',
      barcode: '9780553380163',
      modelNumber: '',
      description: null,
      quantity: '1',
      warehouseId: '22222222-2222-2222-2222-222222222222',
      customFields: { author: 'F. Scott Fitzgerald', publisher: 'Scribner' },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.input.itemType).toBe('book');
    expect(res.input.modelNumber).toBeUndefined();
    // Written ONCE, under the key the web book form reads.
    expect(res.input.customFields).toEqual({
      author: 'F. Scott Fitzgerald',
      publisher: 'Scribner',
    });
  });

  it('floors a negative typed quantity at zero', () => {
    const res = buildQuickAddInput({ ...upc, quantity: '-3' });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.quantityOnHand).toBe(0);
  });

  it('TRUNCATES an over-long looked-up description instead of refusing the add', () => {
    // The text came from Google Books / upcitemdb / the AI fallback — the user
    // never typed it and the card has no field to shorten it in.
    const res = buildQuickAddInput({ ...upc, description: 'x'.repeat(6000) });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.input.description).toHaveLength(5000);
  });

  it('REJECTS an over-long name with a named field, as the shared schema does', () => {
    const res = buildQuickAddInput({ ...upc, name: 'x'.repeat(300) });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.field).toBe('name');
  });
});

describe('collectSizedVariants', () => {
  it('keeps scale order and drops the sizes left at zero or blank', () => {
    expect(collectSizedVariants(['XS', 'S', 'M', 'L'], { S: '2', M: '', L: '0', XS: '1' })).toEqual(
      [
        { size: 'XS', quantity: 1 },
        { size: 'S', quantity: 2 },
      ],
    );
  });

  it('floors a fractional quantity and ignores an unknown size key', () => {
    expect(collectSizedVariants(['M'], { M: '3', XXL: '9' })).toEqual([{ size: 'M', quantity: 3 }]);
  });
});

describe('describeFailure', () => {
  it('names the field in human terms', () => {
    expect(describeFailure({ ok: false, message: 'Required', field: 'retailPrice' })).toBe(
      'Retail price: Required',
    );
  });

  it('uses the head of a dotted path', () => {
    expect(describeFailure({ ok: false, message: 'Too small', field: 'variants.0.size' })).toBe(
      'Sizes: Too small',
    );
  });

  it('says only what is true about the warehouse, never validation text (N47)', () => {
    const fail = (message: string) => ({ ok: false as const, message, field: 'warehouseId' });
    for (const message of ['Expected string, received null', 'Invalid input', 'Required']) {
      // No context (the Add Item and Add Book cards, whose own empty-list line says the same).
      expect(describeFailure(fail(message))).toBe('No warehouses cached. Refresh and try again.');
      // Warehouses are listed and none is chosen (the chip was tapped off): never "no warehouses".
      expect(describeFailure(fail(message), { listed: 2, seesEvery: false })).toBe('Pick a warehouse first.');
      expect(describeFailure(fail(message), { listed: 1, seesEvery: true })).toBe('Pick a warehouse first.');
      // A member with no assigned warehouse: the web's sentence.
      expect(describeFailure(fail(message), { listed: 0, seesEvery: false })).toBe(
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
      );
      // An empty cache for a member who sees every warehouse.
      expect(describeFailure(fail(message), { listed: 0, seesEvery: true })).toBe(
        'No warehouses cached. Refresh and try again.',
      );
    }
    const built = buildSizedVariantsInput(
      form({ name: 'Team hoodie', categoryId: '11111111-1111-1111-1111-111111111111', warehouseId: null }),
      [{ size: '10.5', quantity: 1 }],
    );
    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(describeFailure(built, { listed: 3, seesEvery: false })).toBe('Pick a warehouse first.');
    }
  });

  it('falls back to the bare message when there is no field', () => {
    expect(describeFailure({ ok: false, message: 'Nope', field: null })).toBe('Nope');
  });

  it('does not say the field name twice', () => {
    // The shared schema now names its own field where that reads better, so
    // prefixing would produce "Name: Name is required."
    expect(describeFailure({ ok: false, message: 'Name is required.', field: 'name' })).toBe(
      'Name is required.',
    );
    expect(describeFailure({ ok: false, message: 'SKU is required.', field: 'baseSku' })).toBe(
      'SKU is required.',
    );
  });

  it('surfaces a SENTENCE, never zod developer text, for an empty native form', () => {
    // The exact defect this closes: submitting an empty Add Item screen showed
    // "Name: String must contain at least 1 character(s)" on the device.
    const res = buildCreateItemInput(form({ name: '' }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(describeFailure(res)).toBe('Name is required.');
      expect(describeFailure(res)).not.toMatch(/String must contain/);
    }
    const priced = buildCreateItemInput(form({ retailPrice: '-1' }));
    expect(priced.ok).toBe(false);
    if (!priced.ok) {
      expect(describeFailure(priced)).toBe('Retail price: Enter 0 or more.');
      expect(describeFailure(priced)).not.toMatch(/Number must be greater/);
    }
  });

  it('surfaces a sentence for a bad SIZE run too', () => {
    const empty = buildSizedVariantsInput(form({ categoryId: CAT }), []);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(describeFailure(empty)).toBe('Sizes: Pick at least one size.');
  });
});

describe('submit helpers hit the shared endpoints', () => {
  beforeEach(() => apiMock.api.mockClear());

  it('submitCreateItem POSTs /api/v1/items', async () => {
    apiMock.api.mockResolvedValueOnce({ id: 'item-1' });
    const built = buildCreateItemInput(form());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    await expect(submitCreateItem(built.input)).resolves.toEqual({ id: 'item-1' });
    expect(apiMock.api).toHaveBeenCalledWith('/api/v1/items', {
      method: 'POST',
      body: built.input,
    });
  });

  it('submitSizedVariants POSTs /api/v1/items/sized-variants exactly once', async () => {
    apiMock.api.mockResolvedValueOnce({ created: 2, ids: ['a', 'b'] });
    const built = buildSizedVariantsInput(
      form({ categoryId: '11111111-1111-1111-1111-111111111111' }),
      [
        { size: 'M', quantity: 1 },
        { size: 'L', quantity: 1 },
      ],
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    await expect(submitSizedVariants(built.input)).resolves.toEqual({
      created: 2,
      ids: ['a', 'b'],
    });
    // ONE request for the whole run — not one per size, and not N raw inserts.
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(apiMock.api).toHaveBeenCalledWith('/api/v1/items/sized-variants', {
      method: 'POST',
      body: built.input,
    });
  });
});

/**
 * WIRING PINS for app/item/new.tsx. The screen imports native modules at top
 * level, so the vitest config excludes app/ from compilation; these
 * source-level assertions pin the load-bearing wiring to the pure seams above.
 * Every pin below corresponds to a rule mobile used to skip.
 */
describe('app/item/new.tsx is wired to the shared create path', () => {
  const src = readFileSync(path.resolve(__dirname, '../../app/item/new.tsx'), 'utf8');

  it('no longer inserts into inventory_items from the client', () => {
    expect(src).not.toMatch(/from\('inventory_items'\)/);
  });

  it('no longer writes stock_movements from the client', () => {
    expect(src).not.toMatch(/from\('stock_movements'\)/);
  });

  it('no longer calls the adjust_stock RPC — create() writes the initial movement', () => {
    // Calling it after a create with quantityOnHand > 0 would DOUBLE-count.
    // Matched on the CALL form so the explanatory comment in the screen (which
    // names the RPC) does not satisfy the pin.
    expect(src).not.toMatch(/\.rpc\(/);
  });

  it('carries no hardcoded apparel size list', () => {
    expect(src).not.toMatch(/ALL_SIZES/);
    expect(src).not.toMatch(/'XXXXXL'/);
  });

  it('submits through the shared builders and the Bearer routes', () => {
    for (const symbol of [
      'buildCreateItemInput',
      'submitCreateItem',
      'buildSizedVariantsInput',
      'submitSizedVariants',
      'collectSizedVariants',
      'sizeOptionsFromScale',
      'describeFailure',
    ]) {
      expect(src).toContain(symbol);
    }
    expect(src).toMatch(/from '@\/lib\/item-create'/);
  });

  it('drives the size chips from the category size scale', () => {
    expect(src).toMatch(/size_scale_values/);
    expect(src).toMatch(/size_scale_id/);
  });

  it('reads the sports columns and puts the group decision in the form payload', () => {
    // The screen has no brand/model/team inputs, so the ONLY thing that can
    // make a create sports-shaped is the category — and it has to be read.
    // Before this, `currentForm()` populated neither `groupId` nor
    // `productGroup`, so the server's find-or-create branch never fired.
    expect(src).toMatch(/sports_subcategory_key/);
    expect(src).toMatch(/default_unit_of_measure/);
    expect(src).toContain('buildSportsGroupPayload');
  });

  it('renders the group-identity inputs and threads them into the payload', () => {
    // Without these boxes the phone can only ever send a name, so its group key
    // is the `name:` fallback while web's is the attribute tuple — one style,
    // two groups, stock split. The spec asks for them on Expo as well as web.
    for (const symbol of [
      'sportsGroupFieldsFor',
      'sportsShowsHomeAway',
      'setSportsGroupFields',
      'groupFields: sportsGroupFields',
    ]) {
      expect(src).toContain(symbol);
    }
    // The vocabulary is the shared helper's, never a list in the screen.
    expect(src).not.toMatch(/'styleNumber'/);
    expect(src).not.toMatch(/=== 'shoes'/);
  });

  it('still uploads photos and still honours the scanned barcode prefill', () => {
    expect(src).toMatch(/uploadPhotosFor/);
    expect(src).toMatch(/params\.barcode/);
  });

  it('narrows the NO-SCALE fallback to the canonical letters', () => {
    // A category-owned scale must still render verbatim, so both seams have to
    // be present and the fallback branch must pick the filtered one.
    expect(src).toContain('apparelFallbackSizeOptions');
    expect(src).toContain('sizeOptionsFromScale');
    expect(src).toMatch(/isFallback\s*\?\s*apparelFallbackSizeOptions/);
  });

  it('does not render a MODEL NUMBER box the sized fan-out would discard', () => {
    // bulkCreateSizedVariantsSchema carries no model number and the service
    // never writes model_number, so the field is hidden during a size run
    // rather than silently dropped.
    expect(src).toMatch(/variantsEnabled \? null : \(/);
  });

  // Review 2026-09-29: while the size scale loaded, the required Size box was
  // hidden (the run path was not decided yet) but Save stayed enabled and took
  // the single-item path, refusing "Size required" with no box on screen.
  it('does not save while the size scale is still loading', () => {
    const save = src.slice(src.indexOf('async function save()'));
    const guard = save.indexOf('if (sizesLoading)');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(save.indexOf('if (variantsEnabled)'));
    expect(save.slice(guard, guard + 200)).toContain("'Sizes are still loading'");
  });

  // ...and switching to an unsized category mid-load left the flag stuck on:
  // the cancelled request's finally skips its reset.
  it('clears the loading flag when the new category has no sizes', () => {
    expect(src).toMatch(
      /if \(!sizesEnabled\) \{\s*setSizeOptions\(\[\]\);[^}]*?setSizesLoading\(false\);\s*return;\s*\}/,
    );
  });

  it('names what the size-system chips choose for VoiceOver, on a 44 pt target', () => {
    expect(src).toContain('accessibilityLabel={`Size system: ${SIZE_SYSTEM_LABELS[sys]}`}');
    expect(src).toMatch(/styles\.chip,\s*styles\.chipTall/);
    expect(src).toMatch(/chipTall: \{\s*minHeight: 44,/);
  });

  it("shows the size-system chips only when the category's scale does not supply one", () => {
    expect(src).toMatch(
      /sportsRequiredInputs\(sportsProfile, \{[^}]*scaleSystem: scaleSystemState/,
    );
  });
});

/**
 * WIRING PINS for the Scan tab's quick-add cards. Same reason as above: they
 * import react-native at top level, so only their SOURCE is asserted here.
 */
describe('the Scan tab quick-add cards are wired to the shared create path', () => {
  const cards: [string, string][] = [
    ['AddItemCard', '../components/AddItemCard.tsx'],
    ['AddBookCard', '../components/AddBookCard.tsx'],
  ];

  for (const [label, rel] of cards) {
    describe(label, () => {
      const src = readFileSync(path.resolve(__dirname, rel), 'utf8');

      it('no longer raw-inserts inventory_items', () => {
        expect(src).not.toMatch(/from\('inventory_items'\)/);
      });

      it('no longer writes stock_movements or calls an RPC', () => {
        expect(src).not.toMatch(/from\('stock_movements'\)/);
        expect(src).not.toMatch(/\.rpc\(/);
      });

      it('no longer guesses the org from the first organization_members row', () => {
        // `.limit(1)` on organization_members returns the FIRST membership, not
        // the workspace the user switched into — a scan in the second org
        // created the item in the first. The Bearer context owns the org now.
        // Matched on the QUERY form so the explanatory comment in each card
        // (which names the table) does not satisfy the pin.
        expect(src).not.toMatch(/from\('organization_members'\)/);
        expect(src).not.toMatch(/organization_id:/);
        // No direct Supabase client left in these cards at all.
        expect(src).not.toMatch(/from '@\/lib\/supabase'/);
      });

      it('posts through buildQuickAddInput + submitCreateItem', () => {
        expect(src).toContain('buildQuickAddInput');
        expect(src).toContain('submitCreateItem');
        expect(src).toContain('describeFailure');
        expect(src).toMatch(/from '@\/lib\/item-create'/);
      });

      it('keeps its warehouse picker and its initial-quantity box', () => {
        expect(src).toContain('listWarehouses');
        expect(src).toContain('Initial qty');
      });
    });
  }

  it('AddItemCard still carries the model number and the brand custom field', () => {
    const src = readFileSync(path.resolve(__dirname, '../components/AddItemCard.tsx'), 'utf8');
    expect(src).toMatch(/customFields\.brand = enrichment\.brand/);
    expect(src).toContain('modelNumber');
  });

  it('AddBookCard still carries author, publisher and grade', () => {
    const src = readFileSync(path.resolve(__dirname, '../components/AddBookCard.tsx'), 'utf8');
    expect(src).toMatch(/customFields\.author/);
    expect(src).toMatch(/customFields\.publisher/);
    expect(src).toMatch(/customFields\.book_grade/);
  });
});

describe('placementAlertFor — the create screens must interrupt when stock missed the rack', () => {
  it('returns null when the server reported no placement failure', () => {
    expect(placementAlertFor('Item created', undefined)).toBeNull();
  });

  it('returns a title AND body when stock did not reach the rack', () => {
    const alert = placementAlertFor('Item created', { rackName: '28-A', count: 1 });
    expect(alert).not.toBeNull();
    expect(alert?.title).toContain('check the rack');
    expect(alert?.body).toContain('28-A');
  });

  it('the title says CREATED, so nobody re-enters an item that already exists', () => {
    // The failure mode this guards is duplicate stock: an operator who reads
    // the bold line as "save failed" adds the item again.
    const single = placementAlertFor('Item created', { rackName: '28-A', count: 1 });
    const run = placementAlertFor('3 sizes added', { rackName: '28-A', count: 2 });
    expect(single?.title).toBe('Item created — check the rack');
    expect(run?.title).toBe('Variants created — check the rack');
  });

  it('the body carries the SHARED core wording, not a mobile-only rephrase', () => {
    // Parity is the point: the phone and the web must describe one physical
    // condition with one sentence, or the floor ends up with two vocabularies.
    const alert = placementAlertFor('Item created', { rackName: '9-C', count: 4 });
    expect(alert?.body).toBe(
      placementWarningMessage('Item created', { rackName: '9-C', count: 4 }),
    );
  });
});

// ---------------------------------------------------------------------------
// 2026-09-29, L4L: a Jersey create was refused "A size is required for this
// product." on web. The phone asks the SAME core rule before it sends, shows
// the inputs a single-item create needs, and names the field in its alerts.
// ---------------------------------------------------------------------------

const CUSTOM_PROFILE = {
  key: 'custom_singlets',
  label: 'Singlets',
  defaultMode: 'QUANTITY_BY_VARIANT',
  allowedModes: ['QUANTITY_BY_VARIANT'],
  supportedAttributes: ['team', 'size', 'jersey_number'],
  requiredAttributes: ['jersey_number'],
  defaultCountingUnit: 'each',
  supportsNumbers: true,
  supportsSizes: true,
  supportsColors: false,
  individualTrackingAllowed: false,
};

describe('sportsProfileFor — the server rule, on the phone', () => {
  it('reads the built-in profile, else the category jsonb profile', () => {
    expect(sportsProfileFor('jerseys', null)?.label).toBe('Jerseys');
    expect(sportsProfileFor('custom_singlets', CUSTOM_PROFILE)?.label).toBe('Singlets');
    expect(sportsProfileFor(null, null)).toBeNull();
  });

  it('drives the group inputs from a custom profile too', () => {
    expect(sportsGroupFieldsFor('custom_singlets', CUSTOM_PROFILE).map((f) => f.key)).toEqual([
      'team',
    ]);
    expect(sportsProfileLabelFor('custom_singlets', CUSTOM_PROFILE)).toBe('Singlets');
  });
});

describe('sportsRequiredInputs — which variant inputs a phone create must show', () => {
  const jerseys = sportsProfileFor('jerseys', null);
  const shoes = sportsProfileFor('shoes', null);

  it('shows Size (and Size system for shoes) on a single-item create', () => {
    expect(sportsRequiredInputs(jerseys, { sizeRun: false })).toEqual({
      size: true,
      sizeSystem: false,
      jerseyNumber: false,
    });
    expect(sportsRequiredInputs(shoes, { sizeRun: false })).toEqual({
      size: true,
      sizeSystem: true,
      jerseyNumber: false,
    });
  });

  it('shows nothing for a size run, whose rows carry the size and whose scale carries the system', () => {
    expect(sportsRequiredInputs(shoes, { sizeRun: true })).toEqual({
      size: false,
      sizeSystem: false,
      jerseyNumber: false,
    });
  });

  // Review 2026-09-29: the chips showed under "Required for Shoes." even when
  // the scale read returned US_MENS, and the save went through without a pick.
  it("asks for a size system only when the category's scale does not set one", () => {
    expect(
      sportsRequiredInputs(shoes, { sizeRun: false, scaleSizeSystem: 'US_MENS' }).sizeSystem,
    ).toBe(false);
    expect(sportsRequiredInputs(shoes, { sizeRun: false, scaleSizeSystem: null }).sizeSystem).toBe(
      true,
    );
    // Still reading: nothing flashes on screen.
    expect(
      sportsRequiredInputs(shoes, { sizeRun: false, scaleSizeSystem: null, scaleSystem: 'pending' })
        .sizeSystem,
    ).toBe(false);
    // The read failed: offer the chips, since the server may still need one.
    expect(
      sportsRequiredInputs(shoes, { sizeRun: false, scaleSizeSystem: null, scaleSystem: 'unknown' })
        .sizeSystem,
    ).toBe(true);
    expect(
      sportsRequiredInputs(jerseys, { sizeRun: false, scaleSizeSystem: null }).sizeSystem,
    ).toBe(false);
  });

  it('shows a required jersey number on either path', () => {
    const custom = sportsProfileFor('custom_singlets', CUSTOM_PROFILE);
    expect(sportsRequiredInputs(custom, { sizeRun: true }).jerseyNumber).toBe(true);
    expect(sportsRequiredInputs(null, { sizeRun: false })).toEqual({
      size: false,
      sizeSystem: false,
      jerseyNumber: false,
    });
  });
});

describe('sportsRequirementAlert — refused before the request, naming the field', () => {
  const jerseys = sportsProfileFor('jerseys', null);
  const shoes = sportsProfileFor('shoes', null);
  const known = (scaleSizeSystem: string | null) => ({ scaleSizeSystem, scaleSystemKnown: true });

  it('names a missing Jersey size on a single-item create (no size chips to offer)', () => {
    expect(
      sportsRequirementAlert(jerseys, { variantSize: '  ' }, { sizeRun: false, ...known(null) }),
    ).toEqual({
      title: 'Size required',
      body: 'Size is required for Jerseys: enter a size.',
      field: 'variantSize',
    });
  });

  it('is satisfied by a typed size, or by a size run', () => {
    expect(
      sportsRequirementAlert(jerseys, { variantSize: 'M' }, { sizeRun: false, ...known(null) }),
    ).toBeNull();
    expect(sportsRequirementAlert(jerseys, {}, { sizeRun: true, ...known(null) })).toBeNull();
  });

  it("lets the category's scale supply a shoe's size system, and asks when it sets none", () => {
    expect(
      sportsRequirementAlert(shoes, { variantSize: '10' }, { sizeRun: false, ...known('US_MENS') }),
    ).toBeNull();
    expect(
      sportsRequirementAlert(shoes, { variantSize: '10' }, { sizeRun: false, ...known(null) }),
    ).toMatchObject({ title: 'Size system required', field: 'variantSizeSystem' });
  });

  // Review 2026-09-29: "add the sizes one at a time" is not something the
  // phone can do: a sized category whose scale loads always takes the run.
  it('does not tell the phone to add sizes one at a time', () => {
    expect(sportsRequirementAlert(shoes, {}, { sizeRun: true, ...known(null) })).toEqual({
      title: 'Size system required',
      body: "Size system is required for Shoes, and this category's size scale does not set one. Ask an admin to set a size system on the size scale, or add these items on the web.",
      field: 'variantSizeSystem',
    });
  });

  it('leaves the size-system question to the server when the scale could not be read', () => {
    expect(
      sportsRequirementAlert(
        shoes,
        { variantSize: '10' },
        { sizeRun: false, scaleSizeSystem: null, scaleSystemKnown: false },
      ),
    ).toBeNull();
  });
});

describe('saveErrorAlert — a server refusal names its field', () => {
  it('titles a required-attribute refusal by the field', () => {
    const e = Object.assign(new Error('Size is required for Jerseys: enter a size.'), {
      details: { code: 'SHOE_SIZE_REQUIRED', field: 'variantSize' },
    });
    expect(saveErrorAlert(e)).toEqual({
      title: 'Size required',
      body: 'Size is required for Jerseys: enter a size.',
    });
  });

  it('keeps the generic title for anything else', () => {
    expect(saveErrorAlert(new Error('Network down'))).toEqual({
      title: 'Could not add',
      body: 'Network down',
    });
    expect(saveErrorAlert('nope')).toEqual({ title: 'Could not add', body: 'Unknown error' });
  });
});

// Added by wave4/phone-small-fixes (N38a, REVIEW-DRAFTS-945-949.md #945 note 2; same for #854): the server saved the
// item (or the sizes) with the quantities not recorded or not confirmed, and answered 409 BEFORE the photos picked on
// the form were sent. A single saved item gets them; a run cannot be attached (the 409 names only the sizes that did
// not get their quantity), so the screen says so with the existing sizes sentence.
describe('photosAfterSavedRefusal — photos picked on the form when the 409 says the item was saved', () => {
  const single = { openItemId: 'item-1' };
  const several = { openList: true as const };

  it('attaches the picked photos to the one saved item', () => {
    expect(photosAfterSavedRefusal(single, 2)).toEqual({ attachTo: 'item-1' });
  });

  it('says so for a run of sizes, as a tally the existing sizes sentence reads', () => {
    const r = photosAfterSavedRefusal(several, 3);
    expect(r).toEqual({ notAttached: { attempted: 3, failed: 3, firstError: null } });
  });

  it('does nothing when no photo was picked, or when the refusal saved nothing', () => {
    expect(photosAfterSavedRefusal(single, 0)).toBeNull();
    expect(photosAfterSavedRefusal(several, 0)).toBeNull();
    expect(photosAfterSavedRefusal({}, 2)).toBeNull();
  });

  it('is wired into the screen after the refusal, before its alert', () => {
    const screen = readFileSync(path.resolve(__dirname, '../../app/item/new.tsx'), 'utf8');
    const catchAt = screen.indexOf('const failed = saveErrorAlert(e);');
    expect(catchAt).toBeGreaterThan(-1);
    const after = screen.slice(catchAt);
    expect(after).toContain('photosAfterSavedRefusal(failed, photos.length)');
    expect(after).toContain('await uploadPhotosFor(photoPlan.attachTo, tally)');
    expect(after).toContain('newItemPhotoFailureAlert(photoPlan.notAttached, { sizeRun: true })');
    expect(after.indexOf('photosAfterSavedRefusal(')).toBeLessThan(after.indexOf('Alert.alert(failed.title'));
  });

  // Added after the review of #976: the photo alert of a single saved item says "Tap Add photo", so it has the
  // normal path's two buttons (Later opens the item; Add photo opens it with its add-photo sheet).
  it('gives the single saved item\'s photo alert the Later and Add photo buttons of the normal path', () => {
    const screen = readFileSync(path.resolve(__dirname, '../../app/item/new.tsx'), 'utf8');
    const after = screen.slice(screen.indexOf('const failed = saveErrorAlert(e);'));
    expect(after).toContain("{ text: 'Later', style: 'cancel', onPress: go }");
    expect(after).toContain("params: { id: savedId, addPhoto: '1' }");
    // A run of sizes keeps its single OK: there is no one item to add a photo to.
    expect(after).toContain("{ text: 'OK', onPress: leave(() => router.replace('/')) }");
  });
});

describe('buildSizedVariantsInput — a run carries its shared jersey number', () => {
  it('forwards the number, as the web form does', () => {
    const res = buildSizedVariantsInput(
      { ...BASE_FORM, categoryId: CAT, jerseyNumber: '07' },
      [{ size: 'M', quantity: 1 }],
    );
    expect(res.ok && res.input.jerseyNumber).toBe('07');
  });
});

describe('an item saved with zero on hand (server 409, details.reason opening_stock_not_recorded)', () => {
  const ID = '44444444-4444-4444-8444-444444444444';
  const SENTENCE =
    'This item was saved with zero on hand: you do not have permission to add stock. Someone who can adjust stock must set its quantity.';
  const refusal = (details: Record<string, unknown>) =>
    Object.assign(new Error(SENTENCE), {
      status: 409,
      code: 'conflict',
      details: {
        reason: 'opening_stock_not_recorded',
        cause: 'no_stock_permission',
        outcome: 'zero',
        itemIds: [ID],
        notOpened: 1,
        total: 1,
        ...details,
      },
    });

  it('titles it "Item saved with zero on hand" with the server sentence as body, and names the item to open', () => {
    expect(saveErrorAlert(refusal({}))).toEqual({
      title: 'Item saved with zero on hand',
      body: SENTENCE,
      openItemId: ID,
    });
    expect(savedAtZeroItemId(refusal({}))).toBe(ID);
  });

  it('says the quantity could not be confirmed when the server could not, and still opens the item', () => {
    const e = refusal({ outcome: 'unchecked', cause: 'not_confirmed' });
    expect(saveErrorAlert(e)).toEqual({
      title: 'Saved, quantity not confirmed',
      body: SENTENCE,
      openItemId: ID,
    });
  });

  it('a run of several saved items has its own title and goes back to the list, not to one item', () => {
    expect(saveErrorAlert(refusal({ total: 3, itemIds: [ID, 'b', 'c'], notOpened: 3 }))).toEqual({
      title: 'Items saved, quantity not recorded',
      body: SENTENCE,
      openList: true,
    });
    expect(saveErrorAlert(refusal({ total: 3, outcome: 'partial', notOpened: 1 })).title).toBe(
      'Items saved, quantity not recorded',
    );
    expect(
      saveErrorAlert(refusal({ total: 3, outcome: 'unchecked', cause: 'not_confirmed' })),
    ).toEqual({ title: 'Saved, quantity not confirmed', body: SENTENCE, openList: true });
  });

  it('does not open an item for a run of several, a missing id, another reason or another code', () => {
    expect(savedAtZeroItemId(refusal({ total: 3 }))).toBeNull();
    expect(savedAtZeroItemId(refusal({ itemIds: [] }))).toBeNull();
    expect(savedAtZeroItemId(refusal({ itemIds: [7] }))).toBeNull();
    expect(savedAtZeroItemId(refusal({ reason: 'sku_taken' }))).toBeNull();
    expect(
      savedAtZeroItemId(
        Object.assign(new Error('x'), {
          code: 'internal_error',
          details: { reason: 'opening_stock_not_recorded', itemIds: [ID], total: 1 },
        }),
      ),
    ).toBeNull();
    expect(saveErrorAlert(refusal({ total: 3 })).openItemId).toBeUndefined();
    // Any other refusal saved nothing and keeps the old title.
    expect(saveErrorAlert(refusal({ reason: 'sku_taken' })).title).toBe('Could not add');
    expect(saveErrorAlert(refusal({ reason: 'sku_taken' })).openList).toBeUndefined();
  });

  it('the new item screen leaves for the list after a run of several was saved', () => {
    const src = readFileSync(path.join(__dirname, '../..', 'app/item/new.tsx'), 'utf8');
    const at = src.indexOf('failed.openList');
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 400)).toContain("router.replace('/')");
  });

  it('a second tap opens the saved item instead of posting again (all three screens)', () => {
    for (const file of [
      'app/item/new.tsx',
      'src/components/AddItemCard.tsx',
      'src/components/AddBookCard.tsx',
    ]) {
      const src = readFileSync(path.join(__dirname, '../..', file), 'utf8');
      const gate = src.indexOf('if (savedAtZeroRef.current)');
      const post = src.indexOf('await submitCreateItem(');
      expect(gate, file).toBeGreaterThan(-1);
      expect(gate, file).toBeLessThan(post);
      expect(src, file).toContain('savedAtZeroRef.current = savedId;');
      expect(src, file).toContain('failed.openItemId');
    }
  });
});
