import { z } from 'zod';

import { KEYSET_CURSOR_MAX_CHARS, KEYSET_SORTS } from './keyset-read';

/**
 * The request the table sends for the next page of a list past the cap (POST /api/inventory/list-page), and the
 * checks the route makes before anything is read. Strict: a key that is not named here is refused (400). Every
 * list is bounded, every id is a uuid, the sort comes from a closed list, the cursor is bounded in length, and the
 * page size is not the caller's to choose. Nothing here widens what a member can read: the scope (readable
 * warehouses, a viewer's category grants) and row level security come from the session on every call.
 */
const ID_LIST_MAX = 100;
const uuid = z.string().uuid();

export const keysetFiltersSchema = z
  .object({
    q: z.string().max(200).optional(),
    status: z.enum(['active', 'archived', 'discontinued', 'all']).optional(),
    stock: z.enum(['low', 'out']).nullable().optional(),
    autoArchived: z.boolean().optional(),
    expected: z.boolean().optional(),
    categoryIds: z.array(uuid).max(ID_LIST_MAX).optional(),
    locationIds: z.array(uuid).max(ID_LIST_MAX).optional(),
    charterIds: z.array(z.union([uuid, z.literal('generic')])).max(ID_LIST_MAX).optional(),
    rack: z.string().max(100).optional(),
  })
  .strict();

export const keysetRequestSchema = z
  .object({
    view: z.enum(['items', 'books']),
    sort: z.enum(KEYSET_SORTS),
    cursor: z.string().min(1).max(KEYSET_CURSOR_MAX_CHARS).nullable(),
    filters: keysetFiltersSchema,
  })
  .strict();

export type KeysetRequest = z.infer<typeof keysetRequestSchema>;
