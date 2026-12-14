import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { ACCOUNT_DELETE_CODE_RE } from '@stockpilot/core';

/**
 * The emailed code that confirms an invite sign-up, and the signed challenge
 * that goes with it. Pure: node:crypto and the six-digit pattern from
 * @stockpilot/core only, no env and no `server-only`, so the tests run this
 * very code. The server signs and checks through
 * server/lib/invite-signup-credential.ts, which supplies the key.
 *
 * THE RULE. An account is made by invite sign-up only after the person enters
 * a six-digit code that was emailed to the invited address.
 *
 * HOW IT WORKS (the account-delete code's shape, lib/auth/account-delete-code.ts).
 * The server picks a six-digit code, emails it to the invite's address, and
 * hands the caller a challenge: `v1.<invite id>.<expires>.<nonce>.<tag>`. The
 * tag is HMAC-SHA256, under a key derived from the service key, over the
 * invite, a hash of the address the code was sent to, the expiry, the nonce
 * AND the code. The challenge carries no code: without the key, nobody can
 * tell from it which code it holds, so the person must read the email. The
 * server keeps nothing: it checks a code by signing it again with the
 * challenge's own parts.
 *
 *  - invite id: the invite the code was sent for, lowercase. A challenge of
 *    another invite never checks out for this one.
 *  - the address: a SHA-256 of the lowercased address, so a challenge sent to
 *    another address never checks out.
 *  - expires: whole UTC seconds, ten minutes after it was sent.
 *  - nonce: 16 random bytes, so two challenges for the same code differ.
 *
 * THE KEY: HMAC-SHA256 keyed with the trimmed service key over the fixed label
 * `stockpilot:invite-signup-code-key:v1`. Derived, as the emailed links'
 * recipient key is (lib/auth/confirm-recipient.ts), so there is no new
 * setting; the derived key is never the service key itself and differs from
 * every other key derived from it (the account-delete code's included).
 *
 * Fail closed: with no key nothing is signed and nothing checks out. Nothing
 * here throws, whatever it is handed.
 */

/** How long a code works: ten minutes. */
export const INVITE_SIGNUP_CODE_TTL_S = 10 * 60;
/** How far ahead of this clock an expiry may be (another server's clock). */
const FUTURE_SKEW_S = 5 * 60;

const KEY_LABEL = 'stockpilot:invite-signup-code-key:v1';
const SIGNED_PREFIX = 'invite-signup:code:v1';
const VERSION = 'v1';

const MAX_LENGTH = 160;
/** An invite id: a lowercase UUID in practice; never a `.` or a `:`, which separate the parts. */
const INVITE_ID_RE = /^[0-9a-z][0-9a-z-]{0,63}$/;
const SECONDS_RE = /^[0-9]{1,12}$/;
/** 16 bytes in base64url without padding. */
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
/** 32 bytes of HMAC-SHA256 in base64url without padding. */
const TAG_RE = /^[A-Za-z0-9_-]{43}$/;
/** Exactly six digits (@stockpilot/core, the same pattern the account-delete code uses). */
export const INVITE_SIGNUP_CODE_RE = ACCOUNT_DELETE_CODE_RE;

/**
 * What a code is, with its challenge, for one invite and address at a time:
 *   valid    the code this challenge was signed for, within its time;
 *   expired  the code this challenge was signed for, past its time;
 *   invalid  anything else: another code, another invite, another address,
 *            a challenge we did not sign.
 */
export type InviteSignupCodeVerdict = 'valid' | 'expired' | 'invalid';

function codeKey(serviceRoleKey: unknown): Buffer | null {
  const key = typeof serviceRoleKey === 'string' ? serviceRoleKey.trim() : '';
  if (!key) return null;
  return createHmac('sha256', key).update(KEY_LABEL).digest();
}

function addressHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function tagFor(
  key: Buffer,
  inviteId: string,
  email: string,
  expires: string,
  nonce: string,
  code: string,
): Buffer {
  return createHmac('sha256', key)
    .update(`${SIGNED_PREFIX}:${inviteId}:${addressHash(email)}:${expires}:${nonce}:${code}`)
    .digest();
}

/** A fresh six-digit code, uniformly drawn (leading zeros kept). */
export function newInviteSignupCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * The challenge for `code`, sent now to `email` for `inviteId`; null when it
 * cannot be signed (no key, a user id of another shape, no address, a code
 * that is not six digits). A caller that gets null sends nothing.
 */
export function signInviteSignupChallenge(
  serviceRoleKey: string,
  args: { inviteId: string; email: string; code: string; now: Date; nonce?: string },
): { challenge: string; expiresAt: number } | null {
  try {
    const key = codeKey(serviceRoleKey);
    if (!key || !args) return null;
    const inviteId = typeof args.inviteId === 'string' ? args.inviteId.toLowerCase() : '';
    const email = typeof args.email === 'string' ? args.email.trim() : '';
    const { code } = args;
    const nowMs = args.now instanceof Date ? args.now.getTime() : Number.NaN;
    if (
      !INVITE_ID_RE.test(inviteId) ||
      !email ||
      typeof code !== 'string' ||
      !INVITE_SIGNUP_CODE_RE.test(code) ||
      !Number.isFinite(nowMs)
    ) {
      return null;
    }
    const nonce = args.nonce ?? randomBytes(16).toString('base64url');
    if (!NONCE_RE.test(nonce)) return null;
    const expiresAt = Math.floor(nowMs / 1000) + INVITE_SIGNUP_CODE_TTL_S;
    const expires = String(expiresAt);
    const tag = tagFor(key, inviteId, email, expires, nonce, code).toString('base64url');
    return { challenge: `${VERSION}.${inviteId}.${expires}.${nonce}.${tag}`, expiresAt };
  } catch {
    return null;
  }
}

/**
 * Checks `code` against `challenge` for `inviteId` and `email` at `now`. In
 * order, all pure computation: the shapes, the invite, the key, the tag in
 * constant time, then the time. Never throws.
 */
export function checkInviteSignupCode(
  serviceRoleKey: string,
  args: { challenge: unknown; code: unknown; inviteId: string; email: string | null; now: Date },
): InviteSignupCodeVerdict {
  try {
    const { challenge, code, now } = args ?? ({} as typeof args);
    if (typeof challenge !== 'string' || challenge.length === 0 || challenge.length > MAX_LENGTH) {
      return 'invalid';
    }
    if (typeof code !== 'string' || !INVITE_SIGNUP_CODE_RE.test(code)) return 'invalid';
    const email = typeof args.email === 'string' ? args.email.trim() : '';
    if (!email) return 'invalid';
    const parts = challenge.split('.');
    if (parts.length !== 5) return 'invalid';
    const [version, inviteId, expires, nonce, tag] = parts as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (
      version !== VERSION ||
      !INVITE_ID_RE.test(inviteId) ||
      !SECONDS_RE.test(expires) ||
      !NONCE_RE.test(nonce) ||
      !TAG_RE.test(tag)
    ) {
      return 'invalid';
    }
    if (typeof args.inviteId !== 'string' || inviteId !== args.inviteId.toLowerCase()) return 'invalid';
    const key = codeKey(serviceRoleKey);
    if (!key) return 'invalid';
    const expected = tagFor(key, inviteId, email, expires, nonce, code);
    const provided = Buffer.from(tag, 'base64url');
    // TAG_RE admits 43 characters whose last one carries 2 spare bits, so
    // also compare the text: only the one spelling the signer writes passes.
    if (
      provided.length !== expected.length ||
      !timingSafeEqual(expected, provided) ||
      expected.toString('base64url') !== tag
    ) {
      return 'invalid';
    }

    const nowMs = now instanceof Date ? now.getTime() : Number.NaN;
    if (!Number.isFinite(nowMs)) return 'invalid';
    const nowSeconds = Math.floor(nowMs / 1000);
    const expiresAt = Number(expires);
    if (nowSeconds >= expiresAt) return 'expired';
    // An expiry further out than one code's life (plus another server's
    // clock) was not written by this signer's rule.
    if (expiresAt - nowSeconds > INVITE_SIGNUP_CODE_TTL_S + FUTURE_SKEW_S) return 'invalid';
    return 'valid';
  } catch {
    return 'invalid';
  }
}
