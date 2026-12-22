import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '@/lib/env';

/**
 * The pass a pressed portal invite leaves for the portal (docket S84).
 *
 * WHAT. A portal invitation's link names the customer it is for, inside its
 * signed recipient value (lib/auth/confirm-recipient.ts, version 2). When the
 * person presses it, /auth/confirm hands the browser a pass for that account
 * and customer in a short-lived HttpOnly cookie. The portal page reads the
 * cookie and offers it to the resolver (server/services/portal.ts), which
 * stores an acceptance for that one mapping and only then. A pending mapping
 * nobody pressed is never stored as accepted.
 *
 * THE VALUE: `p1.<user id>.<issued>.<customer id>.<tag>`. The tag is base64url
 * (43 characters) of HMAC-SHA256 under a key derived from the service key with
 * a label of its own, over `portal-invite:pass:v1:<user id>:<issued>:<customer
 * id>`. The label and the text differ from the recipient value's, so a pass is
 * never a recipient value and the reverse. No new setting: the key is derived
 * from the service key exactly as the recipient key is.
 *
 * LIFE: PORTAL_INVITE_PASS_MAX_AGE_S from the press. A pass of another account,
 * another customer, an edited tag, or a stale one is ignored by the resolver
 * (a visit with no pass), never an error. Fail closed: with no key nothing is
 * signed and nothing verifies; nothing here throws.
 */

export const PORTAL_INVITE_PASS_COOKIE = 'sp_portal_invite';
/** Where the browser sends the cookie: the portal's own page and its actions, nothing else. */
export const PORTAL_INVITE_PASS_PATH = '/portal';
export const PORTAL_INVITE_PASS_MAX_AGE_S = 900;
/** How far ahead of this clock an issue time may be. */
const FUTURE_SKEW_S = 60;

const KEY_LABEL = 'stockpilot:portal-invite-pass-key:v1';
const SIGNED_PREFIX = 'portal-invite:pass:v1';
const VERSION = 'p1';
const MAX_LENGTH = 160;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISSUED_RE = /^[0-9]{1,12}$/;
const TAG_RE = /^[A-Za-z0-9_-]{43}$/;

export type PortalInvitePassVerdict =
  | { status: 'valid'; userId: string; customerId: string; issued: number }
  | { status: 'stale' }
  | { status: 'invalid' };

function passKey(serviceRoleKey: unknown): Buffer | null {
  const key = typeof serviceRoleKey === 'string' ? serviceRoleKey.trim() : '';
  if (!key) return null;
  return createHmac('sha256', key).update(KEY_LABEL).digest();
}

function tagFor(key: Buffer, userId: string, issued: string, customerId: string): Buffer {
  return createHmac('sha256', key)
    .update(`${SIGNED_PREFIX}:${userId}:${issued}:${customerId}`)
    .digest();
}

/** The pass for one account and customer, pressed at `issued` (whole UTC seconds), or null. */
export function signPortalInvitePass(
  serviceRoleKey: string,
  claim: { userId: string; customerId: string; issued: number },
): string | null {
  try {
    const key = passKey(serviceRoleKey);
    if (!key || !claim || typeof claim !== 'object') return null;
    const userId = typeof claim.userId === 'string' ? claim.userId.toLowerCase() : '';
    const customerId = typeof claim.customerId === 'string' ? claim.customerId.toLowerCase() : '';
    const { issued } = claim;
    if (
      !UUID_RE.test(userId) ||
      !UUID_RE.test(customerId) ||
      typeof issued !== 'number' ||
      !Number.isSafeInteger(issued) ||
      issued <= 0 ||
      !ISSUED_RE.test(String(issued))
    ) {
      return null;
    }
    const tag = tagFor(key, userId, String(issued), customerId).toString('base64url');
    return `${VERSION}.${userId}.${issued}.${customerId}.${tag}`;
  } catch {
    return null;
  }
}

/** Checks a pass at `now`: the shape, the tag in constant time, then the age. Never throws. */
export function checkPortalInvitePass(
  serviceRoleKey: string,
  args: { pass: unknown; now: Date },
): PortalInvitePassVerdict {
  const invalid: PortalInvitePassVerdict = { status: 'invalid' };
  try {
    const pass = args?.pass;
    if (typeof pass !== 'string' || pass.length === 0 || pass.length > MAX_LENGTH) return invalid;
    const parts = pass.split('.');
    if (parts.length !== 5 || parts[0] !== VERSION) return invalid;
    const [, userId, issued, customerId, tag] = parts as [string, string, string, string, string];
    if (
      !UUID_RE.test(userId) ||
      !UUID_RE.test(customerId) ||
      !ISSUED_RE.test(issued) ||
      !TAG_RE.test(tag)
    ) {
      return invalid;
    }
    const key = passKey(serviceRoleKey);
    if (!key) return invalid;
    const expected = tagFor(key, userId, issued, customerId);
    const provided = Buffer.from(tag, 'base64url');
    if (
      provided.length !== expected.length ||
      !timingSafeEqual(expected, provided) ||
      expected.toString('base64url') !== tag
    ) {
      return invalid;
    }
    const nowMs = args.now instanceof Date ? args.now.getTime() : Number.NaN;
    if (!Number.isFinite(nowMs)) return invalid;
    const issuedAt = Number(issued);
    const nowSeconds = Math.floor(nowMs / 1000);
    if (
      issuedAt - nowSeconds > FUTURE_SKEW_S ||
      nowSeconds - issuedAt > PORTAL_INVITE_PASS_MAX_AGE_S
    ) {
      return { status: 'stale' };
    }
    return { status: 'valid', userId, customerId, issued: issuedAt };
  } catch {
    return invalid;
  }
}

/** The pass for the press just made, signed with this deployment's key. */
export function mintPortalInvitePass(args: {
  userId: string;
  customerId: string;
  now?: Date;
}): string | null {
  return signPortalInvitePass(env.SUPABASE_SERVICE_ROLE_KEY, {
    userId: args.userId,
    customerId: args.customerId,
    issued: Math.floor((args.now ?? new Date()).getTime() / 1000),
  });
}

/** Checks a pass cookie's value with this deployment's key. */
export function verifyPortalInvitePass(pass: unknown, now: Date = new Date()): PortalInvitePassVerdict {
  return checkPortalInvitePass(env.SUPABASE_SERVICE_ROLE_KEY, { pass, now });
}
