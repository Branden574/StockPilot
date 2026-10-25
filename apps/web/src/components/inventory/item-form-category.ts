import type { TrackingMode } from '@stockpilot/core';

/**
 * A category as the item form reads it. A plain module (no 'use client'), so
 * the server pages and their loader can name the type without importing the
 * client form.
 */
export interface ItemFormCategory {
  id: string;
  name: string;
  supports_sizes?: boolean;
  /** Sports Task 11: resolve the tracking profile without a round trip. */
  parent_id?: string | null;
  tracking_mode?: TrackingMode | null;
  sports_subcategory_key?: string | null;
  default_unit_of_measure?: string | null;
  size_scale_id?: string | null;
  /**
   * `categories.tracking_profile` (0294): a CUSTOM subcategory's own profile.
   * Read through core `resolveSubcategoryProfile` — the server's own rule —
   * so the form labels and checks what the server enforces.
   */
  tracking_profile?: unknown;
}
