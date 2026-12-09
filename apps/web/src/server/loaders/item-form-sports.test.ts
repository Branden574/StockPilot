import { describe, expect, it } from 'vitest';

import { loadItemFormSizeScales, storedSizeSystem, toItemFormCategory } from './item-form-sports';

// B27: the one read of the size scales every page that renders the item form
// uses (New and Edit item, New and Edit book, New rental item). Only the New
// pages read them before, unpaginated and with soft-deleted scales included.

type Row = Record<string, unknown>;

/**
 * A PostgREST stand-in answering `.from(table).select().order()...range(from,
 * to)` with that window of the table's rows, or with an error for a table
 * listed in `failing`. Records every range asked for, per table.
 */
function client(tables: Record<string, Row[]>, failing: string[] = []) {
  const ranges: Record<string, Array<[number, number]>> = {};
  return {
    ranges,
    supabase: {
      from(table: string) {
        const builder = {
          select: () => builder,
          order: () => builder,
          range: async (from: number, to: number) => {
            (ranges[table] ??= []).push([from, to]);
            if (failing.includes(table)) {
              return { data: null, error: { message: 'permission denied' }, status: 403 };
            }
            return { data: (tables[table] ?? []).slice(from, to + 1), error: null, status: 200 };
          },
        };
        return builder;
      },
    },
  };
}

const APPAREL = 'scale-apparel';
const SHOES = 'scale-shoes';
const RETIRED = 'scale-retired';

const SCALES: Row[] = [
  { id: APPAREL, size_system: null, deleted_at: null },
  { id: SHOES, size_system: 'US_MENS', deleted_at: null },
  { id: RETIRED, size_system: 'UK', deleted_at: '2026-10-01T00:00:00Z' },
];

const VALUES: Row[] = [
  { size_scale_id: APPAREL, value: 'S', is_half: false },
  { size_scale_id: APPAREL, value: 'M', is_half: null },
  { size_scale_id: RETIRED, value: '7', is_half: false },
  { size_scale_id: SHOES, value: '9', is_half: false },
  { size_scale_id: SHOES, value: '9.5', is_half: true },
];

describe('loadItemFormSizeScales', () => {
  it("groups each scale's values in order and maps each scale's size system", async () => {
    const { supabase } = client({ size_scales: SCALES, size_scale_values: VALUES });
    const out = await loadItemFormSizeScales(supabase as never);
    expect(out.sizeScales).toEqual({
      [APPAREL]: [
        { value: 'S', isHalf: false },
        { value: 'M', isHalf: false },
      ],
      [SHOES]: [
        { value: '9', isHalf: false },
        { value: '9.5', isHalf: true },
      ],
    });
    expect(out.sizeScaleSystems[APPAREL]).toBeNull();
    expect(out.sizeScaleSystems[SHOES]).toBe('US_MENS');
  });

  it('reads a soft-deleted scale as no scale, as the server does: no size system and no sizes', async () => {
    const { supabase } = client({ size_scales: SCALES, size_scale_values: VALUES });
    const out = await loadItemFormSizeScales(supabase as never);
    // Known (so the form does not treat it as an unread scale), but setting
    // nothing, exactly as InventoryService.loadSizeScale reads it.
    expect(Object.prototype.hasOwnProperty.call(out.sizeScaleSystems, RETIRED)).toBe(true);
    expect(out.sizeScaleSystems[RETIRED]).toBeNull();
    expect(out.sizeScales[RETIRED]).toBeUndefined();
  });

  it('reads every page: values past the first 1000 rows are not dropped', async () => {
    const many: Row[] = Array.from({ length: 1003 }, (_, i) => ({
      size_scale_id: SHOES,
      value: String(i),
      is_half: false,
    }));
    const { supabase, ranges } = client({ size_scales: SCALES, size_scale_values: many });
    const out = await loadItemFormSizeScales(supabase as never);
    expect(out.sizeScales[SHOES]).toHaveLength(1003);
    expect(out.sizeScales[SHOES]!.at(-1)).toEqual({ value: '1002', isHalf: false });
    expect(ranges.size_scale_values).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it('fails closed on a failed values read: no sizes, the systems still known', async () => {
    const { supabase } = client({ size_scales: SCALES, size_scale_values: VALUES }, [
      'size_scale_values',
    ]);
    const out = await loadItemFormSizeScales(supabase as never);
    expect(out.sizeScales).toEqual({});
    expect(out.sizeScaleSystems[SHOES]).toBe('US_MENS');
  });

  it('fails closed on a failed scales read: nothing known, so the form leaves the check to the server', async () => {
    const { supabase } = client({ size_scales: SCALES, size_scale_values: VALUES }, [
      'size_scales',
    ]);
    const out = await loadItemFormSizeScales(supabase as never);
    // Without the scales a deleted scale's sizes could not be told apart.
    expect(out.sizeScales).toEqual({});
    expect(out.sizeScaleSystems).toEqual({});
  });

  it('never throws on a client that cannot build the query (the page renders either way)', async () => {
    const broken = { from: () => ({ select: () => ({}) }) };
    await expect(loadItemFormSizeScales(broken as never)).resolves.toEqual({
      sizeScales: {},
      sizeScaleSystems: {},
    });
  });
});

describe('storedSizeSystem', () => {
  it('carries a stored system that is one of the vocabulary values', () => {
    expect(storedSizeSystem('US_MENS')).toBe('US_MENS');
    expect(storedSizeSystem('ALPHA')).toBe('ALPHA');
  });

  it('never respells a free-text system (that would re-key the row on an unrelated save)', () => {
    expect(storedSizeSystem('us mens')).toBeNull();
    expect(storedSizeSystem('US Mens')).toBeNull();
    expect(storedSizeSystem('')).toBeNull();
    expect(storedSizeSystem(null)).toBeNull();
    expect(storedSizeSystem(undefined)).toBeNull();
    expect(storedSizeSystem(42)).toBeNull();
  });
});

describe('toItemFormCategory', () => {
  it('passes the sports columns the form resolves the profile and the scale from', () => {
    const profile = { key: 'custom_singlets', label: 'Singlets' };
    expect(
      toItemFormCategory({
        id: 'cat-1',
        name: 'Singlets',
        supports_sizes: true,
        parent_id: 'cat-0',
        tracking_mode: 'SIZED_VARIANT',
        sports_subcategory_key: 'custom_singlets',
        default_unit_of_measure: 'each',
        size_scale_id: APPAREL,
        tracking_profile: profile,
        description: 'not passed',
      }),
    ).toEqual({
      id: 'cat-1',
      name: 'Singlets',
      supports_sizes: true,
      parent_id: 'cat-0',
      tracking_mode: 'SIZED_VARIANT',
      sports_subcategory_key: 'custom_singlets',
      default_unit_of_measure: 'each',
      size_scale_id: APPAREL,
      tracking_profile: profile,
    });
  });

  it('reads a plain category as no sports columns at all', () => {
    expect(toItemFormCategory({ id: 'cat-2', name: 'Paper' })).toEqual({
      id: 'cat-2',
      name: 'Paper',
      supports_sizes: false,
      parent_id: null,
      tracking_mode: null,
      sports_subcategory_key: null,
      default_unit_of_measure: null,
      size_scale_id: null,
      tracking_profile: null,
    });
  });
});
