import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { clientIpFromRequest } from '@/lib/client-ip';
import {
  PAYLOAD_TOO_LARGE,
  PUBLIC_FORM_BODY_LIMIT,
  readJsonLimited,
} from '@/lib/http/read-json-limited';
import { createAdminClient } from '@/lib/supabase/admin';
import { newLinkRequestAllowed, processNewLinkRequest } from '@/server/services/return-link-renewal';
import { defer } from '@/server/services/lib/defer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * "Email me a new link" (docket S24): PUBLIC, called from the page that says a
 * return link is not active.
 *
 *   POST { token }  ->  202 { ok: true, message }
 *
 * ONE ANSWER for every code: a code that is unknown, one that is no longer
 * live, one that is live, an order with no address, an order whose requests
 * are used up for the day. Everything that depends on the code (the lookup,
 * the per-order count, the email) runs after the answer is sent, so neither
 * the body nor the time of the answer tells them apart.
 *
 *   - POST only, the code in the body, `Cache-Control: no-store`.
 *   - NO INPUT BUT THE CODE: no address, no order id and no name is read from
 *     the body; the email goes to the address the order already holds.
 *   - Limits, fail-closed: 5 an hour per address, 3 an hour per code (keyed by
 *     sha256), and 3 a day per order (inside the deferred part, so it never
 *     shows). A refusal says only "too many", whatever the code.
 *   - The code never reaches a log, a report, an audit row or a limiter key.
 */

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const ANSWER = {
  ok: true,
  message:
    'If this link belongs to a return request, we sent a new link to the email address on the order.',
} as const;

const bodySchema = z.object({ token: z.string().uuid() });

export async function POST(req: NextRequest) {
  // A body over PUBLIC_FORM_BODY_LIMIT is refused before it is parsed.
  const read = await readJsonLimited(req, PUBLIC_FORM_BODY_LIMIT);
  if (!read.ok) {
    return read.reason === 'too_large'
      ? NextResponse.json(PAYLOAD_TOO_LARGE, { status: 413, headers: NO_STORE })
      : NextResponse.json(
          { error: 'invalid_json', message: 'Check the form and try again.' },
          { status: 400, headers: NO_STORE },
        );
  }
  const parsed = bodySchema.safeParse(read.value);
  // A malformed code is an unknown code: the same answer, nothing asked.
  if (!parsed.success) return NextResponse.json(ANSWER, { status: 202, headers: NO_STORE });
  const token = parsed.data.token;

  const allowance = await newLinkRequestAllowed(token, clientIpFromRequest(req));
  if (!allowance.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many requests. Wait a while and try again.' },
      { status: 429, headers: { ...NO_STORE, 'retry-after': String(allowance.retryAfterSeconds) } },
    );
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch {
    // Not configured: the same answer; nothing can be sent.
    return NextResponse.json(ANSWER, { status: 202, headers: NO_STORE });
  }
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com';
  defer(() => processNewLinkRequest(admin, token, { appUrl }));
  return NextResponse.json(ANSWER, { status: 202, headers: NO_STORE });
}
