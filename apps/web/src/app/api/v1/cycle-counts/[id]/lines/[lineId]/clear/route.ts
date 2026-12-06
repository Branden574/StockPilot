import { NextResponse, type NextRequest } from 'next/server';

import { isUuid } from '@stockpilot/core';

import { checkRateLimit } from '@/lib/rate-limit';
import { apiContextGate } from '@/server/lib/api-context-gate';
import { forbiddenOrInternalResponse } from '@/server/lib/api-error-response';
import { refusalReasonDetails } from '@/server/lib/refusal-reason';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { ServiceError, serviceErrorStatus } from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Phone count screen: clear a line's saved count, so the line is uncounted
 * again and a post skips it. The phone's twin of the web count screen's
 * emptied box (clearCycleCountLineAction): the same CycleCountsService
 * clearCount, so the same module, permission, warehouse and assignee checks
 * and the same database rules (0339 puts the expected quantity back to the
 * one at the start of the count, 0369 forgets the capture time).
 *
 * Before this route the phone could not clear a count at all: an emptied box
 * kept the count saved before, and Post applied that number while the box
 * showed nothing. The phone queues a clear in its count outbox like a count
 * (one live edit per line, the newest wins) and sends it here, online or when
 * it is back online. No body: a repeat is harmless, since clearing a line
 * with no count leaves it with none.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; lineId: string }> },
) {
  // First, before anything else: a context that could not be built because
  // the caller's access could not be checked answers the 503 the phone may
  // send again (server/lib/api-context-gate.ts).
  const gate = await apiContextGate(req);
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  const { id, lineId } = await params;
  if (!isUuid(id) || !isUuid(lineId)) {
    return NextResponse.json({ error: 'invalid_id' }, { status: 400 });
  }

  // The record route's own budget, shared: a clear is a line write like a
  // count, so sending both never doubles what one person can send a minute.
  const rl = await checkRateLimit(`cycle-count-record:${ctx.userId}`, 120, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAt: rl.resetAt },
      {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
      },
    );
  }

  try {
    const svc = new CycleCountsService(ctx);
    await svc.clearCount({ cycleCountId: id, lineId });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ServiceError) {
      // The shared mapping: a refusal (the module off, no permission, a count
      // that is closed or held by someone else, a line that is gone) is a 4xx
      // with its code, which the phone's drain treats as final; anything else
      // is a 5xx it sends again. An internal error's message is generic (S13).
      return NextResponse.json(
        {
          error: e.code,
          message: e.message,
          // Only a string `details.reason`, and never for an internal_error
          // (server/lib/refusal-reason.ts).
          ...refusalReasonDetails(e),
        },
        { status: serviceErrorStatus(e.code) },
      );
    }
    // A warehouse refusal (assertSessionAccess's ForbiddenError) is a 403,
    // which the phone's outbox parks once it has made sure the refusal is
    // not the authenticator answer (drain-failure.ts; until then it keeps the
    // row), or a 503 when the access could not be read; anything else is the
    // fixed sentence, and reported (S16).
    return forbiddenOrInternalResponse(e, 'api.v1.cycle_counts.clear', {
      organizationId: ctx.organizationId,
    });
  }
}
