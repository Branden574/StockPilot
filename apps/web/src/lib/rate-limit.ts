import 'server-only';

import { createAdminClient } from '@/lib/supabase/admin';
import { recordLimiterRefusal } from '@/server/security/limiter-events';

/**
 * Persistent rate-limit helper backed by the Supabase
 * `rate_limit_buckets` table + the SECURITY DEFINER
 * `increment_rate_limit()` RPC (migration 0048). Replaces the previous
 * in-memory Map which:
 *   • didn't survive Vercel cold starts (every fresh instance got a
 *     clean counter — bypassable by hitting cold instances)
 *   • wasn't shared across Vercel regions
 *   • leaked memory unbounded over a warm instance's lifetime
 *
 * The RPC handles atomic check-and-increment with row locks, so two
 * simultaneous calls with the same key serialize correctly. Returns
 * `{ allowed, count, resetAt }` matching the previous shape.
 *
 * Uses the admin client so callers (including the public, unauth POST
 * endpoint) don't need RLS access. The RPC enforces no auth on its
 * own; the gate is "you can call it" which we accept on every code
 * path.
 *
 * Failure mode: by default we fail OPEN — return allowed=true with a
 * placeholder reset. Failing closed would soft-DoS authenticated
 * surfaces during a transient DB blip; we'd rather log + allow than
 * stonewall legitimate users.
 *
 * For unauthenticated public endpoints where an open failure mode can
 * be abused (the bucket lookup throwing == infinite request budget),
 * pass `mode: 'closed'` to flip the catch path to deny.
 */

interface RateLimitResult {
  allowed: boolean;
  count: number;
  resetAt: number;
  /**
   * Set only when the limiter could not answer (the RPC failed, answered no
   * row, or threw): `allowed` is then the mode's choice, not a count. A
   * caller that must tell "over the count" from "could not count" reads it;
   * every other caller can ignore it.
   */
  failed?: true;
}

export async function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  mode: 'open' | 'closed' = 'open',
): Promise<RateLimitResult> {
  const result = await countRequest(key, limit, windowMs, mode);
  // A REFUSAL (over the count, never a limiter that could not count) of an
  // anonymous public endpoint is a security event: the one map in
  // server/security/limiter-events.ts decides which keys those are. The
  // recorder never throws and never waits on the database; the try/catch
  // here keeps "checkRateLimit never throws, and answers what it counted"
  // true on its own, whatever the recorder later becomes.
  if (!result.allowed && !result.failed) {
    try {
      await recordLimiterRefusal(key);
    } catch {
      // The limiter's answer stands; an event that could not be recorded is dropped.
    }
  }
  return result;
}

/** One count in the bucket of `key`, as checkRateLimit has always answered it. */
async function countRequest(
  key: string,
  limit: number,
  windowMs: number,
  mode: 'open' | 'closed',
): Promise<RateLimitResult> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('increment_rate_limit', {
      p_key: key,
      p_limit: limit,
      p_window_ms: windowMs,
    });
    if (error || !data) {
      // DB error path. By default we fail open (auth'd surfaces); when
      // `mode === 'closed'` (public endpoints) we deny instead so a
      // DB outage can't unlock unlimited submissions.
      if (mode === 'closed') {
        console.warn('[rate-limit] RPC failed, denying request (closed mode)', error?.message);
        return { allowed: false, count: limit, resetAt: Date.now() + windowMs, failed: true };
      }
      console.warn('[rate-limit] RPC failed, allowing request', error?.message);
      return { allowed: true, count: 0, resetAt: Date.now() + windowMs, failed: true };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      if (mode === 'closed') {
        return { allowed: false, count: limit, resetAt: Date.now() + windowMs, failed: true };
      }
      return { allowed: true, count: 0, resetAt: Date.now() + windowMs, failed: true };
    }
    return {
      allowed: Boolean(row.allowed),
      count: Number(row.count) || 0,
      resetAt: row.reset_at ? new Date(row.reset_at).getTime() : Date.now() + windowMs,
    };
  } catch (e) {
    if (mode === 'closed') {
      console.warn('[rate-limit] threw, denying request (closed mode)', e);
      return { allowed: false, count: limit, resetAt: Date.now() + windowMs, failed: true };
    }
    console.warn('[rate-limit] threw, allowing request', e);
    return { allowed: true, count: 0, resetAt: Date.now() + windowMs, failed: true };
  }
}

/**
 * Gives back a one-holder claim taken with checkRateLimit(key, 1, ...): the
 * bucket of `key` is deleted, so the next checkRateLimit of that key is
 * allowed at once. Only the request that was allowed the claim calls this,
 * and only when it wrote nothing (a finalize the picture decoder was too
 * busy to take), so a resend of the same finalize is not told "being saved"
 * for the rest of the claim's window. Never throws: a release that fails
 * leaves the claim to expire as before. Answers whether the bucket is gone.
 */
export async function releaseRateLimitClaim(key: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('rate_limit_buckets').delete().eq('key', key);
    if (error) {
      console.warn('[rate-limit] claim not released', error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[rate-limit] claim not released', e);
    return false;
  }
}

/**
 * Test-only — clears all buckets from the table. Tests should reset
 * to a known state between runs.
 */
export async function __resetRateLimitsForTests(): Promise<void> {
  const admin = createAdminClient();
  await admin.from('rate_limit_buckets').delete().gt('count', -1);
}
