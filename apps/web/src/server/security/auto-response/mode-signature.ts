import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '@/lib/env';

import {
  AUTO_RESPONSE_MODE_KEY_LABEL,
  AUTO_RESPONSE_SIGNATURE,
  parseAutoResponseSignedPayload,
} from '@stockpilot/core';

/**
 * THE SERVER'S SIGNATURE OF AN "ON" (design 2.6 lock 2; CONTRACT 4,
 * requirement 1). The database stores the signature and does not check it;
 * the web checks it at every decision and every in-force read of a
 * restriction, so an on written any other way (past the guards, by the
 * tables' owner) cannot make anything act.
 *
 * The key is HMAC-SHA256(CRON_SECRET, 'auto-response/mode-key/v1'): derived
 * from an existing server secret the way lib/client-ip.ts derives its day key,
 * under a label of its own so it serves nothing else. No new secret to keep.
 * Rotating CRON_SECRET makes every on fail to verify: every kind then acts as
 * record only until it is set on again (the safe direction, design 7.1 Q9).
 *
 * The signed text is core's version 2 (autoResponseSignedPayload): the kind,
 * the time it was signed, the actor, the change id and the database's epoch
 * read in the same request. Its last field is the epoch NOW when the database
 * writes the text back, so after a restore into another cluster or a
 * point-in-time recovery an old signature no longer verifies (CONTRACT 5).
 *
 * Only the console's action module signs (signAutoResponseModeOn); only the
 * decision module and the in-force read verify
 * (autoResponseModeSignatureOk). auto-response.guard.test.ts holds both.
 */

/** The signing key, or null when CRON_SECRET is not set (then nothing signs and nothing verifies). */
function modeKey(): Buffer | null {
  let secret: string;
  try {
    secret = env.CRON_SECRET ?? '';
  } catch {
    return null;
  }
  if (!secret) return null;
  return createHmac('sha256', secret).update(AUTO_RESPONSE_MODE_KEY_LABEL).digest();
}

/**
 * The signature of an on's text (64 lowercase hex digits), or null when the
 * text is not core's version 2 of its exact shape or there is no key.
 */
export function signAutoResponseModeOn(payload: string): string | null {
  if (parseAutoResponseSignedPayload(payload) === null) return null;
  const key = modeKey();
  if (key === null) return null;
  return createHmac('sha256', key).update(payload).digest('hex');
}

/**
 * Whether `signature` is this server's signature of `payload`, and the text
 * is an on of `kind` (with `changeId` when given). False for anything not of
 * its shape and when there is no key; the compare is constant-time.
 */
export function autoResponseModeSignatureOk(check: {
  kind: string;
  payload: unknown;
  signature: unknown;
  changeId?: string | null;
}): boolean {
  const fields = parseAutoResponseSignedPayload(check.payload);
  if (fields === null || fields.kind !== check.kind) return false;
  if (check.changeId !== undefined && fields.changeId !== check.changeId) return false;
  if (typeof check.signature !== 'string' || !AUTO_RESPONSE_SIGNATURE.test(check.signature)) {
    return false;
  }
  const key = modeKey();
  if (key === null) return false;
  const expected = createHmac('sha256', key)
    .update(check.payload as string)
    .digest();
  const given = Buffer.from(check.signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
