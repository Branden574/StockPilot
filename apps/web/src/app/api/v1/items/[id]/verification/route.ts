import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import {
  verificationErrorResponse,
  verificationUnauthenticatedResponse,
} from '@/lib/verification/error-response';
import { VerificationService } from '@/server/services/verification';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/items/[id]/verification — "last physical count" for one item
 * (F1-3): the item's latest physical count, recorded movements since, rows
 * written outside the stock ledger, an open count holding it, its open
 * exceptions and when they were last checked, and whether the reader may
 * start a count. The phone words it with core verificationSummaryCopy, the
 * same words as the web item card.
 *
 * Cookie or Bearer (withApiContext), the same gates as the web card:
 * items:read (403 without it, or at a required MFA step-up); 404 when the item
 * does not exist or the reader cannot read it (existence is not leaked); 400
 * for a malformed id. Any other failure is a 500 whose message is "Couldn't
 * load verification", never an empty summary. Read-only; no sync.
 *
 * The caller is read inside the try: when a read behind it does not answer
 * (withApiContext throws), that is one more read that did not complete, and
 * it gets the same 500 in the route's shape instead of leaving the handler.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let organizationId: string | null = null;
  try {
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return verificationUnauthenticatedResponse(req);
    organizationId = ctx.organizationId;

    const { id } = await params;
    const result = await new VerificationService(ctx).item(id);
    return NextResponse.json(
      { organizationId: ctx.organizationId, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    return verificationErrorResponse(e, 'api.v1.items.verification', { organizationId });
  }
}
