import { NextResponse, type NextRequest } from 'next/server';

import { ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { apiContextGate } from '@/server/lib/api-context-gate';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { refusalReasonDetails } from '@/server/lib/refusal-reason';
import { ServiceError } from '@/server/services/context';
import { RentalsService } from '@/server/services/rentals';

import { createRentalSchema } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The one body for every internal failure, whatever threw it. It is a fixed
 * sentence, never the error's own text (S13: raw PostgREST text names tables,
 * columns and policies). It still carries a `message` because the phone shows
 * `message ?? error` (apps/mobile/src/lib/api.ts): without one, the operator's
 * alert read the bare code "internal_error".
 */
const INTERNAL_ERROR_BODY = {
  error: 'internal_error',
  message: 'Something went wrong. Please try again.',
} as const;

/**
 * Mobile rental checkout — the Bearer twin of createRentalAction (SP-012).
 *
 * WHY THIS ROUTE EXISTS. apps/mobile/app/rentals/new.tsx used to write a
 * `rentals` header row STRAIGHT TO THE TABLE. RLS 0131 accepts it — its only
 * gate is `user_can_access_warehouse(auth.uid(), warehouse_id, 'write')` — so
 * the insert always "succeeded", while every guarantee a rental depends on was
 * silently skipped:
 *   • no `rental_lines`, so the rental carried no inventory linkage at all and
 *     there is no add-line path anywhere to attach items to it afterwards;
 *   • no `stock_reservations`. That table is service-role-only (migs
 *     0119/0263), so a direct-Supabase client CANNOT reserve, no matter what
 *     it tries — the checked-out asset stayed fully available-to-promise and
 *     could be rented again from the web to a second borrower;
 *   • no `rentals:create` assertion (RLS never checks the configurable
 *     permission), no is_rental / warehouse validation, no over-lend refusal
 *     (SP-052), no audit row, no checkout email.
 * RentalsService.create does all eight. The parity rule in this repo is that
 * mobile WRITES go through /api/v1 rather than the table, precisely so a
 * screen cannot re-implement half a service by accident.
 *
 * The service is the only authority here: this handler validates the envelope
 * and translates errors. Note in particular that a checkout can now legitimately
 * FAIL (insufficient availability, non-rental item, wrong warehouse) where the
 * direct insert always succeeded — those come back as 400 with the service's
 * own operator-readable sentence, which the app shows verbatim.
 *
 * A checkout carries no idempotency key, so the phone reads any 5xx as "may or
 * may not have been checked out", except the 503 the API context gate marks as
 * refused before any write (docket S26): the caller's access could not be
 * checked, so nothing below ran, and the phone says to try again. The same
 * marker answers a Rentals module state that could not be read (docket S81),
 * from the gate, before any of the work below.
 */
export async function POST(req: NextRequest) {
  const gate = await apiContextGate(req, { modules: ['rentals'] });
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  try {
    // `.catch(() => null)` because a truncated/garbage body from a flaky mobile
    // connection must be a 400, not an unhandled throw that reports as a 500 and
    // makes the offline outbox retry a permanently-bad payload forever.
    const json = await req.json().catch(() => null);
    const parsed = createRentalSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid input' },
        { status: 400 },
      );
    }

    const svc = new RentalsService(ctx);
    const result = await svc.create(parsed.data);
    // No revalidatePath here, unlike createRentalAction. The dashboard rentals
    // pages are per-user dynamic RSCs (requireOrgContext reads cookies), so
    // there is no shared full-route cache for a Bearer caller to invalidate —
    // and every other /api/v1 twin in this app follows the same rule. The
    // phone refreshes its own list on return.
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'internal_error') {
      // ServiceError already swaps an internal_error's public message for a
      // generic one and keeps the raw text in `internalDetail`. The body is
      // built from the constant anyway, so no future change to the service's
      // wording can reach the phone, and the raw text goes to the reporter:
      // before, an internal ServiceError was answered without being logged.
      void reportError(new Error(e.internalDetail ?? e.message), {
        tag: 'api.v1.rentals.create',
        organizationId: ctx.organizationId,
      });
      return NextResponse.json(INTERNAL_ERROR_BODY, { status: 500 });
    }
    if (e instanceof ServiceError) {
      // Map EVERY code the service can raise. A refusal that falls through to
      // 500 reads to the caller as "the server is broken, retry" — and the
      // mobile client does exactly that (SP-124, api/v1/po/[id]/receive-line).
      const status =
        e.code === 'conflict'
          ? 409
          : e.code === 'forbidden' ||
              e.code === 'module_disabled' ||
              e.code === 'plan_limit_exceeded'
            ? 403
            : e.code === 'not_found'
              ? 404
              : e.code === 'validation_error'
                ? 400
                : e.code === 'unauthenticated'
                  ? 401
                  : 500;
      // A reason that is a fixed word (aal2_required: enter the code, then
      // send again) travels with the refusal; nothing else of `details` does.
      return NextResponse.json(
        { error: e.code, message: e.message, ...refusalReasonDetails(e) },
        { status },
      );
    }
    // assertWarehouseAccess throws this, not a ServiceError — without the arm
    // a warehouse-scoped refusal would surface as an opaque 500. Answered by
    // the shared arm: a 403 with its words, or the retryable 503 for a failed
    // read of the caller's own access. RentalsService.create makes no
    // warehouse check today, so this arm is a safety net, not a path.
    if (e instanceof ForbiddenError) {
      return forbiddenOrInternalResponse(e, 'api.v1.rentals.create', {
        organizationId: ctx.organizationId,
      });
    }
    // Never the error's own text: a raw PostgREST/RLS string names tables,
    // columns and policies (S13). The detail goes to the reporter, not the
    // phone.
    void reportError(e, { tag: 'api.v1.rentals.create', organizationId: ctx.organizationId });
    return NextResponse.json(INTERNAL_ERROR_BODY, { status: 500 });
  }
}
