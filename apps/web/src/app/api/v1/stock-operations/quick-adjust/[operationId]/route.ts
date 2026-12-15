import { NextResponse, type NextRequest } from 'next/server';

import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { apiReadContext } from '@/server/lib/api-read-context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import {
  readStockOperationStatus,
  StockOperationUnavailableError,
} from '@/server/services/stock-operations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

/**
 * Whether the caller's own quick stock adjustment with this operation id was
 * applied (F11-4; stock_operation_status, migration 0630). A read with no
 * lock, run on its own by the phone before it gives up on a queued adjustment
 * whose answers were lost:
 *
 * 200 { organizationId, outcome: 'none' }
 *   or { organizationId, outcome: 'applied', appliedAt }
 *
 * Nothing else is answered: no item, no quantity. `none` means ONLY that
 * nothing has committed under the id for this account in this organization
 * yet (the same words for an id never used, another member's id, another
 * organization's and a removed member's). Membership only: no module,
 * permission or warehouse gate, so a person whose permission was removed
 * after the first send can still find out that it applied. The organization is
 * the X-Organization-Id the call is sent with. Rate limit
 * stock-operation-status:<user>, 60 a minute. Every answer is
 * `Cache-Control: private, no-store`.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ operationId: string }> }) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' }, NO_STORE);

  const rl = await checkRateLimit(`stock-operation-status:${ctx.userId}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { organizationId: ctx.organizationId, error: 'rate_limited', message: 'Too many requests — slow down.' },
      {
        status: 429,
        headers: {
          ...NO_STORE,
          'retry-after': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))),
        },
      },
    );
  }

  const { operationId } = await params;
  if (!ID_RE.test(operationId)) {
    return NextResponse.json(
      {
        organizationId: ctx.organizationId,
        error: 'validation_error',
        message: 'Invalid operation id.',
      },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const status = await readStockOperationStatus(ctx, operationId);
    return NextResponse.json({ organizationId: ctx.organizationId, ...status }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof StockOperationUnavailableError) {
      // The database has no status function yet (a web build ahead of 0630):
      // the answer is unknown, not "none".
      return NextResponse.json(
        {
          organizationId: ctx.organizationId,
          error: 'unavailable',
          message: 'The record of this adjustment could not be checked yet.',
          details: { reason: 'unavailable', retryable: true },
        },
        { status: 503, headers: { ...NO_STORE, 'Retry-After': '5' } },
      );
    }
    void reportError(e, { tag: 'api.v1.stock_operations.status', organizationId: ctx.organizationId });
    return NextResponse.json(
      { organizationId: ctx.organizationId, error: 'internal_error' },
      { status: 500, headers: NO_STORE },
    );
  }
}
