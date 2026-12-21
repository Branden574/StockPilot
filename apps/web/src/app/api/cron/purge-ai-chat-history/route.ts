import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { runRetryKeyRetention } from '@/server/services/retry-key-retention';
import { runStockOperationRetention } from '@/server/services/stock-operation-retention';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// The retry key retention and the stock operation retention below each run
// within 20 s of their own (a call in flight waits at most 2 s more), after the
// purge above them.
export const maxDuration = 60;

/**
 * Constant-time string compare. A naive `a !== b` short-circuits at the
 * first differing byte and leaks the length of the matching prefix
 * through timing — a remote attacker can iteratively recover the secret
 * one byte at a time. timingSafeEqual compares every byte regardless
 * of mismatch position. Different-length inputs return false early
 * (length itself is not secret here — the format is `Bearer <fixed>`).
 */
function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Daily cleanup for ai_chat_sessions older than 30 days. Wired to Vercel
 * Cron via vercel.json (0 4 * * * UTC). Uses the service-role client
 * because the SQL function is granted to service_role only — no user
 * RLS context here.
 *
 * Auth: Vercel Cron sends `Authorization: Bearer ${CRON_SECRET}`. We
 * reject anything else with 401 so the route can't be hit by random
 * traffic.
 */
export async function GET(req: Request) {
  // Fail-closed: an empty/unset CRON_SECRET in the env must NOT skip
  // the auth check. The previous `if (env.CRON_SECRET) { ... }` made
  // misconfigured staging/dev deployments serve this route to any
  // unauthenticated GET, which is an admin-client surface (drops chat
  // history org-wide). Reject hard whenever the secret is absent.
  //
  // Status: 401 (not 503). A 503 leaks the fact that the secret is
  // misconfigured — an attacker scanning for cron endpoints uses 503
  // as a "come back later" signal. 401 means "authentication failed"
  // and is what an unauthenticated GET should always see, regardless
  // of whether the secret exists or just doesn't match. Operators
  // still notice via the absence of cron deletes in the daily run log.
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('purge_ai_chat_history');
    if (error) throw new Error(error.message);
    const deleted = (data as number | null) ?? 0;
    // Then the retry key retention (server/services/retry-key-retention.ts,
    // docket S105): off unless RETRY_KEY_RETENTION_FLAG is "on"; it never
    // throws and never changes this job's status. Counts only.
    const retryKeys = await runRetryKeyRetention();
    // Then the stock operation retention (F11-4, migration 0630): the same
    // shape, its own flag STOCK_OPERATION_RETENTION_FLAG, off unless "on".
    const stockOperations = await runStockOperationRetention();
    return NextResponse.json({
      ok: true,
      deleted,
      retryKeys: {
        enabled: retryKeys.enabled,
        ok: retryKeys.ok,
        deleted: retryKeys.deleted,
        calls: retryKeys.calls,
        stop: retryKeys.stop,
      },
      stockOperations: {
        enabled: stockOperations.enabled,
        ok: stockOperations.ok,
        deleted: stockOperations.deleted,
        calls: stockOperations.calls,
        stop: stockOperations.stop,
      },
    });
  } catch (err) {
    return internalErrorResponse(err, 'cron.purge-ai-chat-history');
  }
}
