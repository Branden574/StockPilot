'use server';

import { z } from 'zod';

import { withContext } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import { actionErrorResult } from '@/server/lib/action-error-result';
import { can, err, ok, type ActionResult, permissionRefusedResult } from '@stockpilot/core';

const schema = z.object({
  isbn: z
    .string()
    .min(8)
    .max(20)
    .regex(/^[0-9Xx-]+$/, 'Invalid ISBN'),
});

export async function lookupBookByIsbnAction(
  input: z.input<typeof schema>,
): Promise<ActionResult<{ matches: Array<{ id: string; name: string }> }>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return err('validation_error', 'Invalid ISBN');
  const isbn = parsed.data.isbn.replace(/[^0-9Xx]/g, '');
  try {
    const ctx = await withContext();
    // The permission the Books page asks.
    if (!can(ctx, 'items:read')) return permissionRefusedResult();
    const svc = new InventoryService(ctx);
    const result = await svc.list({
      barcode: isbn,
      itemType: 'book',
      status: 'active',
      limit: 5,
    });
    return ok({
      matches: result.items.map((i) => ({
        id: i.id as string,
        name: i.name as string,
      })),
    });
  } catch (e) {
    return actionErrorResult(e, 'actions.books_lookup.lookup_book_by_isbn');
  }
}
