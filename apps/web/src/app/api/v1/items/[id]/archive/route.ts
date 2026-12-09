import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { assertPermission } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The phone's "Archive": the sibling of /restore, and the REST way to the SAME
 * archive the web performs.
 *
 * The web archives through bulk-actions.tsx -> bulkUpdateInventoryAction ->
 * InventoryService.bulkUpdate({ op: { kind: 'archive' } }) (a single selected
 * item included). That is the one archive path: it asserts 'items:update',
 * checks write access to each item's warehouse, runs the stock guard
 * (assertBulkArchivableOrThrow: an item that still holds stock is refused with
 * a sentence naming where it sits, unless the caller acknowledges), and writes
 * the `inventory.item.archived` audit event. This route calls that method and
 * nothing else. See the note in server/actions/inventory.ts ("REMOVED (SP-120)")
 * for why a second archive implementation is never added.
 *
 * Body (optional): { acknowledgeStock?: true }. The web's "Archive anyway"
 * button on the stock-guard dialog. Without it a refused archive answers 400
 * validation_error with the service's own sentence, which the phone shows and
 * offers the same "Archive anyway" on. Nothing else in the body is read; the id
 * is the path's.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  // Per-user throttle, as /restore and transfer: far above a person tapping.
  const rl = await checkRateLimit(`items-archive:${ctx.userId}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many requests — slow down.' },
      {
        status: 429,
        headers: {
          'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: 'validation_error', message: 'Invalid item id.' },
      { status: 400 },
    );
  }

  // An empty or non-JSON body means "no acknowledgement".
  let acknowledgeStock = false;
  try {
    const body = (await req.json()) as { acknowledgeStock?: unknown } | null;
    acknowledgeStock = body?.acknowledgeStock === true;
  } catch {
    acknowledgeStock = false;
  }

  try {
    // Fail fast on authorization, as /restore does; bulkUpdate asserts it again.
    assertPermission(ctx, 'items:update');

    const svc = new InventoryService(ctx);
    const res = await svc.bulkUpdate({
      ids: [id],
      op: { kind: 'archive' },
      ...(acknowledgeStock ? { acknowledgeStock: true } : {}),
    });

    // ok 0: not found in this organization, or in a warehouse this member
    // cannot write to. A 404, never a success the phone would show as archived.
    if (res.ok === 0) {
      return NextResponse.json(
        { error: 'not_found', message: 'Item not found, or you cannot write to its warehouse.' },
        { status: 404 },
      );
    }

    // Archiving moves the item between the Items list and the Archived view.
    revalidateInventoryList(ctx.organizationId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.items.archive');
  }
}
