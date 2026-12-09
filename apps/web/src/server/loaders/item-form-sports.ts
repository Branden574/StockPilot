import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import type { ItemFormCategory } from '@/components/inventory/item-form-category';
import { fetchAllRows } from '@/server/services/lib/paginate';

import { sizeSystemEnum, type SizeSystem, type TrackingMode } from '@stockpilot/core';

/**
 * The sports facts the item form needs on every page that renders it (New and
 * Edit item, New and Edit book, New rental item): each category's sports
 * columns, and each size scale's values and size system.
 *
 * ONE loader for all of them (B27). Only the New item and New rental item
 * pages used to read these, so on Edit item and both Books pages a Sports
 * category showed no size, size system or number box at all, and a save the
 * server refused for a missing one ("Size is required for Jerseys") left the
 * person nothing to type into.
 */
export interface ItemFormSizeScales {
  /** Ordered size values per scale id. */
  sizeScales: Record<string, Array<{ value: string; isHalf: boolean }>>;
  /**
   * Each scale's size system. A scale MISSING from the map is unknown (the
   * read failed): the form then leaves the size-system question to the
   * server rather than asking more than it would.
   */
  sizeScaleSystems: Record<string, string | null>;
}

/**
 * Every size scale this person can read (the system scales and the
 * organization's own, per RLS), with their values.
 *
 * Paginated: PostgREST answers at most 1000 rows per request, and an
 * organization's own scales add to the system ones, so a single read could
 * silently drop the last scales' sizes. FAILS CLOSED: a read error leaves both
 * maps empty, which the form reads as "unknown" (the sizes fall back to the
 * apparel letters and the size-system check is left to the server), never as
 * an error page.
 *
 * A soft-deleted scale is what the server's own read (`loadSizeScale`) treats
 * as NO scale: it sets no size system and limits no sizes. So it maps to a
 * null system and contributes no values, and the form agrees with the save.
 */
export async function loadItemFormSizeScales(
  supabase: SupabaseClient,
): Promise<ItemFormSizeScales> {
  const [valueRows, scaleRows] = await Promise.all([
    fetchAllRows<{ size_scale_id: string; value: string; is_half: boolean | null }>((from, to) =>
      supabase
        .from('size_scale_values')
        .select('size_scale_id, value, is_half')
        .order('size_scale_id', { ascending: true })
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    ).catch(() => null),
    fetchAllRows<{ id: string; size_system: string | null; deleted_at: string | null }>(
      (from, to) =>
        supabase
          .from('size_scales')
          .select('id, size_system, deleted_at')
          .order('id', { ascending: true })
          .range(from, to),
    ).catch(() => null),
  ]);

  const sizeScaleSystems: Record<string, string | null> = {};
  const deleted = new Set<string>();
  for (const row of scaleRows ?? []) {
    if (row.deleted_at) deleted.add(row.id);
    sizeScaleSystems[row.id] = row.deleted_at ? null : (row.size_system ?? null);
  }
  const sizeScales: Record<string, Array<{ value: string; isHalf: boolean }>> = {};
  // Values are kept only when the scales read too: without it a deleted
  // scale's sizes could not be told apart from a live one's.
  if (scaleRows) {
    for (const row of valueRows ?? []) {
      if (deleted.has(row.size_scale_id)) continue;
      (sizeScales[row.size_scale_id] ??= []).push({
        value: row.value,
        isHalf: Boolean(row.is_half),
      });
    }
  }
  return { sizeScales, sizeScaleSystems };
}

/**
 * A row's stored size system as the edit form may carry it: one of the
 * vocabulary's own values, else null. The column is free text (an import keeps
 * the document's spelling), and the form's schema accepts the vocabulary only,
 * so any other value would make every save of the row fail validation.
 * Exact values only, never a respelling: canonicalizing "us mens" here would
 * rewrite the row's size system, and re-key it, on an unrelated save. Null
 * sends nothing, and the server keeps what the row has.
 */
export function storedSizeSystem(value: unknown): SizeSystem | null {
  const parsed = sizeSystemEnum.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A category row as `CategoriesService.list()` returns it. */
type CategoryRow = Record<string, unknown>;

/**
 * A category as the item form reads it: the sports columns with it, so the
 * form resolves the same tracking profile and size scale the server does.
 */
export function toItemFormCategory(c: CategoryRow): ItemFormCategory {
  return {
    id: c.id as string,
    name: c.name as string,
    supports_sizes: Boolean(c.supports_sizes),
    parent_id: (c.parent_id as string | null) ?? null,
    tracking_mode: (c.tracking_mode as TrackingMode | null) ?? null,
    sports_subcategory_key: (c.sports_subcategory_key as string | null) ?? null,
    default_unit_of_measure: (c.default_unit_of_measure as string | null) ?? null,
    size_scale_id: (c.size_scale_id as string | null) ?? null,
    // A custom subcategory's own profile; the form reads it through the
    // server's rule (core resolveSubcategoryProfile).
    tracking_profile: c.tracking_profile ?? null,
  };
}
