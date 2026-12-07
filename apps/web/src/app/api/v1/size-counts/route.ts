import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { refusalReasonDetails } from '@/server/lib/refusal-reason';
import { SizeCountsService } from '@/server/services/size-counts';
import { ServiceError } from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  mode: z.enum(['rapid_pass', 'box_overview']).optional(),
  warehouseId: z.string().uuid().nullable().optional(),
  purchaseOrderId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  // styleKey is the pre-0302 display-only key, kept for orgs with no sports
  // module. productGroupId is the durable identity that replaces it — a rename
  // cannot detach the count from the product it counted.
  styleKey: z.string().max(200).nullable().optional(),
  productGroupId: z.string().uuid().nullable().optional(),
  boxId: z.string().max(200).nullable().optional(),
  expectedQuantity: z.coerce.number().int().min(0).max(1_000_000).nullable().optional(),
  deviceId: z.string().max(200).nullable().optional(),
  modelVersion: z.string().max(100).nullable().optional(),
  createdOffline: z.boolean().optional(),
});

/** Start an Instant Size Count session (mobile). */
export async function POST(req: NextRequest) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const rl = await checkRateLimit(`size-count-create:${ctx.userId}`, 60, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAt: rl.resetAt },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'validation_error' },
      { status: 400 },
    );
  }

  try {
    const svc = new SizeCountsService(ctx);
    const session = await svc.createSession(parsed.data);
    return NextResponse.json({ ok: true, session });
  } catch (e) {
    return sizeCountError(e);
  }
}

/**
 * The public sentence for any 500 out of the size-count routes. Byte-identical
 * to the one ServiceError's constructor substitutes for an `internal_error`
 * (context.ts, S13) so a caller cannot tell the two paths apart — and kept as a
 * real sentence rather than dropping `message` entirely because the mobile
 * client falls back to the `error` slug when `message` is absent, and would
 * then show a person the literal words "internal_error" (api.ts `m ?? e`).
 */
const GENERIC_500_MESSAGE = 'An internal error occurred. Please try again.';

/**
 * Shared error mapper for the nine handlers in the eight size-count route
 * files.
 *
 * S13: the non-ServiceError branch used to return `e.message` verbatim. Every
 * raw Postgres/PostgREST failure that escaped the service — an RLS refusal
 * ("new row violates row-level security policy for table …"), a
 * deploy-before-migrate ("column … does not exist") — was therefore shipped to
 * the phone, stored in the mobile outbox's last_error and forwarded by the
 * crash reporter, handing table/column/policy names to anyone reading a crash
 * report (the same leak mobile/snapshot's dbError() was written to stop).
 * Now the caller gets a stable slug plus a generic sentence and the raw text
 * goes to the error reporter instead. 4xx ServiceError messages stay verbatim:
 * those are app-authored strings a screen is meant to render.
 *
 * B73: start, append and scan check warehouse access through
 * assertWarehouseAccess, whose refusal is a ForbiddenError, not a
 * ServiceError, so it used to fall through to the generic 500 and was
 * reported as an error on every request. It now answers as S16's routes do
 * (forbiddenOrInternalResponse): a 403 with the refusal's own words, not
 * reported; a 503 with Retry-After, reported as a warning, when the caller's
 * own access could not be read. Everything else keeps the S13 500, with the
 * same body, tag and level.
 *
 * `forwardDetails` (the outbox's append route): a refusal also carries
 * `details: { reason }` when the ServiceError's details hold a string reason,
 * and nothing else from them (server/lib/refusal-reason.ts). The authenticator
 * gate's reason is what tells the phone that answer apart from a missing
 * permission. The other size-count handlers do not pass it.
 */
export function sizeCountError(
  e: unknown,
  opts: { forwardDetails?: boolean } = {},
): NextResponse {
  if (e instanceof ServiceError) {
    // `internal_error` already arrives sanitized (the constructor swapped the
    // public message and stashed the raw text in internalDetail) — report that
    // detail so silencing it does not also make it invisible to us.
    if (e.code === 'internal_error') {
      void reportError(e, {
        tag: 'size-counts.api',
        extra: { detail: e.internalDetail ?? null },
      });
      return NextResponse.json(
        { error: 'internal_error', message: GENERIC_500_MESSAGE },
        { status: 500 },
      );
    }
    const status =
      e.code === 'forbidden'
        ? 403
        : e.code === 'not_found'
          ? 404
          : e.code === 'conflict'
            ? 409
            : e.code === 'validation_error'
              ? 400
              : e.code === 'module_disabled'
                ? 403
                : 500;
    return NextResponse.json(
      {
        error: e.code,
        message: e.message,
        ...(opts.forwardDetails ? refusalReasonDetails(e) : {}),
      },
      { status },
    );
  }
  return forbiddenOrInternalResponse(e, 'size-counts.api', { message: GENERIC_500_MESSAGE });
}
