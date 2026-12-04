import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { ExceptionOccurrencesService } from '@/server/services/exception-occurrences';

import { exceptionsErrorResponse } from './error-response';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/exceptions?status=open|resolved — the stored Exception Center
 * list (F1-1), for the phone and any REST consumer. Cookie or Bearer
 * (withApiContext); `items:read` (403 without it).
 *
 * ONE READ, NO SYNC. Owner decision (F1 Q9): freshness must not slow a page
 * or the system down, so this route only reads the stored occurrences under
 * the caller's RLS and returns `syncState` ("Checked at" = lastSyncedAt; null
 * before the org's first check, which the client must show as "not checked
 * yet", never as all clear). The cron, a posted or cancelled count and
 * "Check now" are what refresh the store.
 *
 * `status` defaults to open; anything but `resolved` reads as open.
 * `itemId=<uuid>` narrows the list to one item's occurrences (the item
 * screen's open issues, and the exceptions "Count this item" passes to the
 * recount so they are linked to it); a malformed one is a 400. With
 * `status=resolved`, `confirmed=1` lists only the rows a count confirmation
 * closed (0386, "Closed without a second count"); it is ignored for the open
 * list. A failed read is a 500, never an empty list.
 */
export async function GET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const search = new URL(req.url).searchParams;
  const status = search.get('status') === 'resolved' ? 'resolved' : 'open';
  const itemId = search.get('itemId');
  const confirmedOnly = status === 'resolved' && search.get('confirmed') === '1';
  try {
    const result = await new ExceptionOccurrencesService(ctx).list({ status, itemId, confirmedOnly });
    return NextResponse.json(
      { organizationId: ctx.organizationId, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    return exceptionsErrorResponse(e, 'api.v1.exceptions.list', ctx);
  }
}
