import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The token of a maintenance photo share link (`/m/<token>`), made so the
 * server can make the same URL again later. Pure: node:crypto only, no env.
 * The service supplies the key (maintenance-share-links.ts).
 *
 * WHY. Since migration 0330 the table stores only sha256(token). A token of
 * random bytes can therefore be handed out once and never again, and the
 * table allows one live link per request (0314's partial unique index), so
 * every new URL used to end the one before it, including the one already in
 * a sent email. A token the server can rebuild lets every email draft carry
 * the SAME live link, and nothing a draft does ends an earlier one.
 *
 * THE VALUES:
 *   - the token: 64 lowercase hex characters of HMAC-SHA256 under the link
 *     key, over `v1:<organization id>:<request id>:<link row id>`. The row id
 *     is a fresh UUID chosen when the row is written, so a revoked link (its
 *     row is no longer live) is never rebuilt: the next link has a new row id
 *     and so a new token. No part can hold `:` (UUIDs), so no two inputs share
 *     a signed text. Same shape as a random token, so the public page, the
 *     photo route and their rate limits treat both alike.
 *   - the link key: HMAC-SHA256 keyed with the trimmed service key, over the
 *     fixed label `stockpilot:maintenance-share-link-key:v1`. Derived rather
 *     than a new setting, as lib/auth/sign-in-alert-link.ts and
 *     lib/auth/confirm-recipient.ts do: the service key exists wherever a link
 *     row can be written (the admin client needs it), and the derived key is
 *     never the service key itself.
 *
 * Only sha256(token) is ever stored; the token exists in the URL alone.
 *
 * Fail closed: with no key nothing is made and nothing is rebuilt. Nothing
 * here throws, whatever it is handed.
 */

const KEY_LABEL = 'stockpilot:maintenance-share-link-key:v1';
const VERSION = 'v1';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export interface ShareLinkClaim {
  organizationId: string;
  maintenanceRequestId: string;
  linkId: string;
}

/** The link key from the service key, or null when there is none. */
export function shareLinkKey(serviceRoleKey: unknown): Buffer | null {
  const key = typeof serviceRoleKey === 'string' ? serviceRoleKey.trim() : '';
  if (!key) return null;
  return createHmac('sha256', key).update(KEY_LABEL).digest();
}

function canonical(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const lower = value.toLowerCase();
  return UUID_RE.test(lower) ? lower : null;
}

/** The token for one link row, or null when it cannot be made (no key, or a
 *  value that is not a UUID). */
export function deriveShareToken(key: Buffer | null, claim: ShareLinkClaim): string | null {
  try {
    if (!key || !claim || typeof claim !== 'object') return null;
    const org = canonical(claim.organizationId);
    const req = canonical(claim.maintenanceRequestId);
    const link = canonical(claim.linkId);
    if (!org || !req || !link) return null;
    return createHmac('sha256', key).update(`${VERSION}:${org}:${req}:${link}`).digest('hex');
  } catch {
    return null;
  }
}

/** sha256 hex of a token: the stored form (the same digest as
 *  hashShareToken in maintenance-share-links.ts). */
export function digestShareToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The token of a stored row when this server can make it again: the rebuilt
 * token's digest equals the row's stored digest. Null for a row whose token
 * was random (made before rebuildable links existed) or made under another
 * service key, and for anything malformed.
 */
export function rebuildShareToken(
  key: Buffer | null,
  claim: ShareLinkClaim,
  storedTokenHash: unknown,
): string | null {
  if (typeof storedTokenHash !== 'string' || !HEX64_RE.test(storedTokenHash)) return null;
  const token = deriveShareToken(key, claim);
  if (!token) return null;
  const a = Buffer.from(digestShareToken(token), 'hex');
  const b = Buffer.from(storedTokenHash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return token;
}
