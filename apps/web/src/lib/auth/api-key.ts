import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

import { clientIpFromRequest } from '@/lib/client-ip';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { orgMayUseModule } from '@/lib/modules/org-may-use-module';
import { recordSecurityEvent } from '@/server/security/events';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * Public-API key auth. External systems send `Authorization: Bearer sk_live_…`.
 *
 * Keys are high-entropy (192-bit) and we persist ONLY their SHA-256 hash, so a
 * DB leak can't yield a usable key (and timing-safe compare is unnecessary at
 * this entropy). The resolver also enforces the `api_access` module being on for
 * the org and a per-key rate limit, and is fully decoupled from the cookie/JWT
 * session auth used by the dashboard + mobile app. A module state that could
 * not be read is answered 503 with a Retry-After, never as "not enabled".
 */

export const API_SCOPES = [
  'inventory:read',
  'inventory:write',
  'orders:read',
  'purchase_orders:read',
  // Subscribe/unsubscribe automation webhooks (Zapier/Make/n8n REST hooks).
  // Creates org-scoped integration_endpoints; delivery stays SSRF-guarded + HMAC-signed.
  'webhooks:manage',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export interface ApiKeyContext {
  organizationId: string;
  keyId: string;
  scopes: string[];
}

const KEY_RE = /^Bearer\s+(sk_live_[a-f0-9]{16,})$/i;
/** A single key may make this many requests per minute (closed-mode limiter). */
const PER_KEY_PER_MINUTE = 600;

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Mint a new key. The raw `key` is returned to the caller ONCE; we store hash. */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const key = `sk_live_${randomBytes(24).toString('hex')}`;
  return { key, prefix: key.slice(0, 16), hash: hashApiKey(key) };
}

export type ApiKeyResult =
  | { ok: true; ctx: ApiKeyContext }
  | { ok: false; status: 401 | 403 | 429 | 503; error: string; retryAfter?: number };

/** The module check could not be read: a retry, never "not enabled". */
export const API_ACCESS_UNCHECKED_MESSAGE = 'API access could not be checked. Please try again.';
/** Seconds a caller is asked to wait before asking again (Retry-After). */
export const MODULE_STATE_RETRY_AFTER_SECONDS = 5;

/**
 * Resolve + authorize a public-API request from its Bearer key. Returns an
 * org-scoped context (no user) or a typed failure the route maps to a status.
 */
export async function withApiKey(req: Request): Promise<ApiKeyResult> {
  const m = (req.headers.get('authorization') ?? '').match(KEY_RE);
  if (!m || !m[1]) {
    return { ok: false, status: 401, error: 'Missing or malformed API key.' };
  }

  // IP-keyed throttle BEFORE any DB work. Without this, a flood of
  // well-formed-but-invalid keys drives one indexed api_keys SELECT per request
  // with no cap (the per-key limiter below is only reached AFTER a key
  // resolves). Closed mode: a limiter outage denies rather than opening the
  // unauthenticated path wide.
  const ip = clientIpFromRequest(req);
  const ipRl = await checkRateLimit(`public-api-ip:${ip}`, 300, 60_000, 'closed');
  if (!ipRl.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'Rate limit exceeded.',
      retryAfter: Math.max(1, Math.ceil((ipRl.resetAt - Date.now()) / 1000)),
    };
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from('api_keys')
    .select('id, organization_id, scopes, revoked_at, expires_at, platform_paused_at')
    .eq('key_hash', hashApiKey(m[1]))
    .maybeSingle();
  if (error || !data) {
    // A well-formed key that matches no key is a security event (an unknown
    // key: a guess, or a revoked key's hash long gone); a read that failed is
    // not one. No organization: the key names none.
    if (!error) {
      await recordSecurityEvent(
        { category: 'password_guessing', outcome: 'blocked', reason: 'unknown_api_key', source: 'api' },
        req.headers,
      );
    }
    return { ok: false, status: 401, error: 'Invalid API key.' };
  }

  const row = data as {
    id: string;
    organization_id: string;
    scopes: string[] | null;
    revoked_at: string | null;
    expires_at: string | null;
    platform_paused_at: string | null;
  };
  if (row.revoked_at) return { ok: false, status: 401, error: 'API key revoked.' };
  // A key paused by the platform (migration 0486) is refused for as long as
  // its pause is set. There is no clock check here: a pause with an end stays
  // in force until the release job or a platform admin clears it, so a release
  // that has not run yet keeps the key refused. The answer is the same as an
  // expired key's and says nothing of who paused it or until when.
  if (row.platform_paused_at) return { ok: false, status: 401, error: 'API key expired.' };
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false, status: 401, error: 'API key expired.' };
  }

  // Org must have the api_access module (it's a premium module): an explicit
  // enabled row, or the all-modules comp. This is an ACCESS question (an admin
  // minted this key on purpose), so it follows the one rule. Without the comp
  // here, a comped organization is offered the API keys panel and every key it
  // mints is refused.
  //
  // A state the two reads could not decide is not "off" (orgMayUseModule
  // throws ModulesUnavailableError for it): the key is answered 503 with a
  // Retry-After, never the 403 a module that is off gets, and nothing is
  // served. Reported as a warning: the failed read is not the caller's fault.
  let mayUse: boolean;
  try {
    mayUse = await orgMayUseModule(admin, row.organization_id, 'api_access');
  } catch (e) {
    if (!(e instanceof ModulesUnavailableError)) throw e;
    void reportError(e, {
      tag: 'public_api.module_state',
      level: 'warning',
      organizationId: row.organization_id,
    });
    return {
      ok: false,
      status: 503,
      error: API_ACCESS_UNCHECKED_MESSAGE,
      retryAfter: MODULE_STATE_RETRY_AFTER_SECONDS,
    };
  }
  if (!mayUse) {
    return { ok: false, status: 403, error: 'API access is not enabled for this organization.' };
  }

  // Per-key throttle (closed: a limiter outage denies rather than opening the
  // public API wide).
  const rl = await checkRateLimit(`api-key:${row.id}`, PER_KEY_PER_MINUTE, 60_000, 'closed');
  if (!rl.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'Rate limit exceeded.',
      retryAfter: Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000)),
    };
  }

  // Best-effort last-used stamp (fire-and-forget). The trailing .then() is
  // REQUIRED: a supabase-js builder is lazy and never sends the request unless
  // awaited or `.then`ed (`void builder` alone is a silent no-op). Kept alive
  // past the response (lib/defer.ts keepAlive): the API route answers right
  // after this, and a bare `void` held nothing, so the stamp could be lost
  // (Promise.resolve: the builder's .then() is typed PromiseLike).
  keepAlive(
    Promise.resolve(
      admin
        .from('api_keys')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', row.id)
        .then(
          () => {},
          () => {},
        ),
    ),
  );

  return { ok: true, ctx: { organizationId: row.organization_id, keyId: row.id, scopes: row.scopes ?? [] } };
}

/** True when the key carries the required scope. */
export function hasScope(ctx: ApiKeyContext, scope: ApiScope): boolean {
  return ctx.scopes.includes(scope);
}
