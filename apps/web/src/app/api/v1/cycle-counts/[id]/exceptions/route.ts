import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { exceptionsErrorResponse } from '@/app/api/v1/exceptions/error-response';
import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { apiReadContext } from '@/server/lib/api-read-context';
import { ExceptionOccurrencesService } from '@/server/services/exception-occurrences';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/cycle-counts/[id]/exceptions — the exceptions linked to this
 * count as its recount (F1-2), for the count screen's "Linked exceptions"
 * block and each linked line's "where the difference lands". Cookie or
 * Bearer; `items:read`.
 *
 * Every exception a recount_linked event names for this count, as the caller
 * may see it (occurrence RLS), each with its item's line in the count
 * (counted, the book at count time, the counted location), what the count
 * came to for it (`outcome`, core recountOutcome), and where the line's
 * difference lands when posted (`destination` / `reviewLine`, core
 * varianceDestination). `active` is true while this count is the exception's
 * current recount.
 *
 * 404 when the count does not exist or is not one the caller reads (the one
 * count read rule, lib/auth/count-read-scope.ts: the same answer for both).
 * A failed read is a 500, never an empty list: the screen must say
 * "unavailable", not "none". When the member's own warehouse access could not
 * be read, the count rule cannot be asked: 503 `check_failed` with
 * Retry-After, as the other count routes answer it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json(
      { error: 'validation_error', message: 'That cycle count id is not valid.' },
      { status: 400 },
    );
  }

  try {
    const result = await new ExceptionOccurrencesService(ctx).listForCount(id);
    return NextResponse.json(
      { organizationId: ctx.organizationId, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    // The count read rule could not read the member's own warehouse access:
    // the retryable 503 the other count routes answer.
    if (e instanceof ForbiddenError && e.accessUnreadable) {
      return forbiddenOrInternalResponse(e, 'api.v1.cycle_counts.exceptions', {
        organizationId: ctx.organizationId,
        accessUnreadableMessage: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
      });
    }
    return exceptionsErrorResponse(e, 'api.v1.cycle_counts.exceptions', ctx);
  }
}
