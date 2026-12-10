import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import {
  COUNT_FILTER_PREVIEW_MAX_OFFSET,
  COUNT_FILTER_THRESHOLD_COPY,
  COUNT_FILTER_TYPES,
  parseCountFilterThreshold,
} from '@stockpilot/core';

import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { checkRateLimit } from '@/lib/rate-limit';
import { apiReadContext } from '@/server/lib/api-read-context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { ServiceError } from '@/server/services/context';
import {
  COUNT_FILTER_PREVIEW_BUSY_COPY,
  COUNT_FILTER_PREVIEW_BUSY_REASON,
  CycleCountsService,
} from '@/server/services/cycle-counts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/cycle-counts/filter-preview: what a filtered count (F14) would
 * hold, for the web form and the phone. One page of 25 records by name, and
 * the totals of the whole matching set.
 *
 *   ?warehouseId=<uuid>                 required
 *   ?types=both|items|books             required
 *   ?below=<whole number 1..1,000,000>  fewer than this many on hand; absent = any quantity
 *   ?offset=<0..100000>                 default 0
 *
 * Order: the read wrapper (session, set-up owed), the query's form (400,
 * spends nothing), the caller's checks (the count start floors including the
 * step-up, the Books module, warehouse write access: a refused caller spends
 * nothing), then the rate limit (120 a minute per account), then the read.
 *
 * Answers:
 *   200 `{ organizationId, total, books, items, offset, pageSize, maxOffset, rows }`,
 *       never cached; organizationId lets the phone drop a late answer from a
 *       workspace it has left;
 *   400 `validation_error` with a sentence;
 *   401 `unauthenticated`;
 *   403 `forbidden` (with `details.reason: 'mfa_required'` when a step-up is
 *       owed), or `module_disabled`;
 *   429 `rate_limited`, with Retry-After;
 *   503 when the caller's own warehouse access could not be read, or
 *       `preview_busy` (retryable, Retry-After 5) when the read ran out of
 *       time; nothing was started either way.
 */
const querySchema = z.object({
  warehouseId: z.string({ required_error: 'Choose a warehouse.' }).uuid('Choose a warehouse.'),
  types: z.enum(COUNT_FILTER_TYPES, { errorMap: () => ({ message: 'Choose what to count.' }) }),
  below: z.string().max(20).optional(),
  offset: z
    .string()
    .regex(/^\d{1,6}$/, 'That page of the preview does not exist.')
    .optional(),
});

const RATE_LIMITED_MESSAGE = 'Too many previews in a short time. Wait a moment, then try again.';

export async function GET(req: NextRequest) {
  try {
    const read = await apiReadContext(req);
    if ('response' in read) return read.response;
    const ctx = read.ctx;
    if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

    const params = new URL(req.url).searchParams;
    const raw: Record<string, string> = {};
    for (const key of ['warehouseId', 'types', 'below', 'offset'] as const) {
      const v = params.get(key);
      if (v !== null) raw[key] = v;
    }
    const parsed = querySchema.safeParse(raw);
    if (!parsed.success) {
      return invalid(parsed.error.issues[0]?.message ?? 'Invalid query');
    }
    let below: number | null = null;
    if (parsed.data.below !== undefined) {
      below = parseCountFilterThreshold(parsed.data.below);
      if (below === null) return invalid(COUNT_FILTER_THRESHOLD_COPY);
    }
    const offset = parsed.data.offset === undefined ? 0 : Number(parsed.data.offset);
    if (offset > COUNT_FILTER_PREVIEW_MAX_OFFSET) {
      return invalid('That page of the preview does not exist.');
    }
    const { warehouseId, types } = parsed.data;

    const svc = new CycleCountsService(ctx);
    // The caller's checks first: a refused caller spends no rate limit.
    await svc.assertMayPreviewFilter({ warehouseId, types });

    const rl = await checkRateLimit(`cycle-count-filter-preview:${ctx.userId}`, 120, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'rate_limited', message: RATE_LIMITED_MESSAGE },
        {
          status: 429,
          headers: { 'Retry-After': String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))) },
        },
      );
    }

    const page = await svc.previewFilter({ warehouseId, types, below, offset });
    return NextResponse.json(
      { organizationId: ctx.organizationId, ...page },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    // The read ran out of time (a lock or the statement timeout): retryable,
    // and nothing was started.
    if (e instanceof ServiceError && e.details?.reason === COUNT_FILTER_PREVIEW_BUSY_REASON) {
      return NextResponse.json(
        { error: 'preview_busy', message: COUNT_FILTER_PREVIEW_BUSY_COPY, details: { retryable: true } },
        { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'private, no-store' } },
      );
    }
    return serviceErrorResponse(e, 'api.v1.cycle_counts.filter_preview', {
      accessUnreadableMessage: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
    });
  }
}

function invalid(message: string) {
  return NextResponse.json({ error: 'validation_error', message }, { status: 400 });
}
