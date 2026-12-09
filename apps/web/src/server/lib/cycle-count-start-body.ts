import { z } from 'zod';

import {
  COUNT_FILTER_THRESHOLD_COPY,
  COUNT_FILTER_THRESHOLD_MAX,
  COUNT_FILTER_THRESHOLD_MIN,
  COUNT_FILTER_TYPES,
} from '@stockpilot/core';

/**
 * The body of a FILTERED count start (F14), shared by the web action and
 * POST /api/v1/cycle-counts. One warehouse, a type choice, and "fewer than N
 * on hand" (a whole number 1 to 1,000,000) or null for any quantity. The retry
 * key is required: the client makes it when the form opens and sends the same
 * key again on a retry, so a double tap or a lost answer never makes two
 * counts.
 */
export const filterStartSchema = z.object({
  scope: z.literal('filter'),
  filter: z.object({
    warehouseId: z.string().uuid('Choose a warehouse.'),
    types: z.enum(COUNT_FILTER_TYPES),
    below: z
      .number({ invalid_type_error: COUNT_FILTER_THRESHOLD_COPY })
      .int(COUNT_FILTER_THRESHOLD_COPY)
      .min(COUNT_FILTER_THRESHOLD_MIN, COUNT_FILTER_THRESHOLD_COPY)
      .max(COUNT_FILTER_THRESHOLD_MAX, COUNT_FILTER_THRESHOLD_COPY)
      .nullable(),
  }),
  notes: z.string().max(2000).nullable().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  idempotencyKey: z.string().uuid(),
});

export type FilterStartBody = z.infer<typeof filterStartSchema>;

/**
 * Parses a start body: a `scope: 'filter'` body against the filter schema,
 * anything else against the caller's existing schema, unchanged.
 *
 * Chosen by the scope rather than with z.union, so an old body that fails is
 * answered with its own schema's sentence ("Pick at least one item to
 * count."), never a union's generic "Invalid input". Old bodies parse exactly
 * as before; an unknown key such as `filter` on an old body is dropped by the
 * old schema, as it always was.
 */
export function parseStartBody<T extends z.ZodTypeAny>(
  input: unknown,
  existing: T,
):
  | { success: true; data: FilterStartBody | z.infer<T> }
  | { success: false; message: string } {
  const isFilter =
    typeof input === 'object' && input !== null && (input as { scope?: unknown }).scope === 'filter';
  const parsed = isFilter ? filterStartSchema.safeParse(input) : existing.safeParse(input);
  if (!parsed.success) {
    return { success: false, message: parsed.error.issues[0]?.message ?? 'Invalid input' };
  }
  return { success: true, data: parsed.data };
}
