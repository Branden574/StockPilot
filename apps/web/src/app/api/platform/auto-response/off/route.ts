import { NextResponse } from 'next/server';

import { cookieSessionOwesStepUp } from '@/lib/auth/api-context';
import { isSameOriginBrowserRequest } from '@/lib/auth/cross-site-request';
import { createClient } from '@/lib/supabase/server';
import { withinAutoResponseLimit } from '@/server/security/auto-response/calls';
import {
  AUTO_RESPONSE_OFF_FAILED,
  AUTO_RESPONSE_OFF_REFUSED,
  AUTO_RESPONSE_OFF_STEP_MS,
  turnAllAutoResponseOff,
} from '@/server/services/platform/auto-response-off';

import {
  AUTO_RESPONSE_OFF_DEADLINE_MS,
  AUTO_RESPONSE_OFF_HEADER,
  type AutoResponseOffAnswer,
} from '@stockpilot/core';

/**
 * POST /api/platform/auto-response/off: "Turn all automatic response off" on
 * the console's Security page (part 5, stage 5; review M1). One tap, no
 * input, no code.
 *
 * A ROUTE HANDLER, NOT A SERVER ACTION. The browser's router runs Server
 * Actions one at a time: a press made while a read of the record (a filter,
 * Show more, the read after another press) or any other console action is
 * still running would wait behind it. A plain request waits behind nothing.
 *
 * THE WHOLE PRESS IS BOUNDED by AUTO_RESPONSE_OFF_DEADLINE_MS (core: 8 s), the
 * gate included: every step here and in the press itself has its own limit
 * (withinAutoResponseLimit, callAutoResponse), and the whole is raced against
 * the deadline. Past it the answer is the runbook's words ("turn it off from
 * the database"). The console waits AUTO_RESPONSE_OFF_CLIENT_WAIT_MS for an
 * answer and then says the same.
 *
 * WHO IT ANSWERS, in this order, before anything is read:
 *   1. a page of this origin only: the header AUTO_RESPONSE_OFF_HEADER: 1,
 *      which a plain form, link or image cannot send, and the browser's own
 *      same-origin headers (lib/auth/cross-site-request.ts). Anything else
 *      is 403 with no body;
 *   2. the cookie session's own account (getUser), and a session that owes
 *      no authenticator code (cookieSessionOwesStepUp, docket S43a);
 *   3. the console's one-tap rule for a route handler
 *      (checkPlatformAdminInRouteHandler: the verified admin on the allowlist,
 *      AAL2 outright, not disabled, no bridge), whose verified id must be the
 *      one getUser read here (server/services/platform/auto-response-off.ts).
 * Every identity here comes from the cookie session, verified. The proxy does
 * not run on /api, so no identity header is set for this route, and one the
 * client sends is never read; nor is an id or an email in the request.
 * Then the setter's safe direction only: it can turn automatic response off,
 * never on. Every answer is `Cache-Control: no-store`.
 */

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

function refuse(): NextResponse {
  return new NextResponse(null, { status: 403, headers: NO_STORE });
}

function answer(body: AutoResponseOffAnswer): NextResponse {
  return NextResponse.json(body, { headers: NO_STORE });
}

export async function POST(request: Request) {
  if (request.headers.get(AUTO_RESPONSE_OFF_HEADER) !== '1') return refuse();
  if (!isSameOriginBrowserRequest(request)) return refuse();

  const deadline = Date.now() + AUTO_RESPONSE_OFF_DEADLINE_MS;
  const pressed = await withinAutoResponseLimit(AUTO_RESPONSE_OFF_DEADLINE_MS, press(deadline));
  return answer(pressed.ok ? pressed.value : AUTO_RESPONSE_OFF_FAILED);
}

/** The session's checks, each within its limit, then the press. Never throws. */
async function press(deadline: number): Promise<AutoResponseOffAnswer> {
  const left = () => Math.max(0, Math.min(AUTO_RESPONSE_OFF_STEP_MS, deadline - Date.now()));

  const client = await withinAutoResponseLimit(left(), createClient());
  if (!client.ok) return AUTO_RESPONSE_OFF_FAILED;
  const supabase = client.value;
  const got = await withinAutoResponseLimit(left(), supabase.auth.getUser());
  if (!got.ok) return AUTO_RESPONSE_OFF_FAILED;
  const user = got.value.data.user;
  if (!user) return AUTO_RESPONSE_OFF_REFUSED;

  // THE AUTHENTICATOR CODE (docket S43a): asked the way withApiContext asks
  // it, right after the identity check and before anything else is read.
  const owesStepUp = cookieSessionOwesStepUp(supabase, user);
  const owes = await withinAutoResponseLimit(left(), owesStepUp);
  if (!owes.ok) return AUTO_RESPONSE_OFF_FAILED;
  if (owes.value) return AUTO_RESPONSE_OFF_REFUSED;

  return turnAllAutoResponseOff({ sessionUserId: user.id, deadline });
}
