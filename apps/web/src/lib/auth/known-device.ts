import 'server-only';

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { env } from '@/lib/env';

/**
 * A device that has signed in before has its own sign-in attempt allowance.
 *
 * After a web sign-in's password check succeeds, the server gives the browser
 * a cookie that names the device. At the next sign-in for the same address, a
 * cookie that checks out puts the attempt on that device's own allowance (see
 * signInAction) instead of the allowance every visitor shares for the address.
 *
 * THE COOKIE holds a version tag, a random 128-bit device id, the time it was
 * issued, and a keyed hash (HMAC-SHA256) over those and a SHA-256 of the
 * lower-cased address. It holds no address, no account id and nothing
 * readable. A cookie that is altered, cut short, of another version, older
 * than its lifetime, issued in the future, or issued for another address
 * checks out as nothing: it is ignored, with no error and no different
 * wording for the person.
 *
 * THE KEY is derived from an existing server secret, the way
 * lib/client-ip.ts derives its hashing key: HMAC-SHA256(CRON_SECRET, label),
 * under a label of its own, so the key serves nothing else and the secret
 * itself is never used directly. With no secret there is no key: no cookie
 * is issued and none checks out.
 */

export const KNOWN_DEVICE_COOKIE = 'device-ref';
/** About 90 days. */
export const KNOWN_DEVICE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
/** Names this key's purpose and version, so the key serves nothing else. */
const KEY_LABEL = 'known-device/cookie/v1';
const VERSION = 'v1';
/** An issue time this far ahead of now is not one this server wrote. */
const FUTURE_SKEW_SECONDS = 300;

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const MAC_RE = /^[A-Za-z0-9_-]{43}$/;

export interface KnownDevice {
  /** 22 characters of base64url: 128 random bits. */
  deviceId: string;
  /** Seconds since the epoch. */
  issuedAt: number;
}

/** The key derived from the secret, or null when there is no secret. */
function keyFrom(secret: string | undefined): Buffer | null {
  const text = (secret ?? '').trim();
  if (!text) return null;
  return createHmac('sha256', text).update(KEY_LABEL).digest();
}

function secretNow(): string | undefined {
  try {
    return env.CRON_SECRET;
  } catch {
    return undefined;
  }
}

/** SHA-256 of the lower-cased address, in hex. */
export function addressDigest(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

function macOf(key: Buffer, deviceId: string, issuedAt: number, email: string): string {
  return createHmac('sha256', key)
    .update(`${VERSION}\n${deviceId}\n${issuedAt}\n${addressDigest(email)}`)
    .digest('base64url');
}

/**
 * The cookie value for a device at this address: a new device, or the given
 * one with a new issue time. Null when there is no secret to derive a key from.
 */
export function issueKnownDeviceValue(
  email: string,
  options: { deviceId?: string; now?: Date; secret?: string } = {},
): string | null {
  const key = keyFrom(options.secret ?? secretNow());
  if (!key) return null;
  const deviceId =
    options.deviceId && DEVICE_ID_RE.test(options.deviceId)
      ? options.deviceId
      : randomBytes(16).toString('base64url');
  const issuedAt = Math.floor((options.now ?? new Date()).getTime() / 1000);
  return `${VERSION}.${deviceId}.${issuedAt}.${macOf(key, deviceId, issuedAt, email)}`;
}

/**
 * The device a cookie value names for this address, or null for anything that
 * does not check out. The comparison of the hash is constant-time.
 */
export function readKnownDeviceValue(
  value: string | undefined | null,
  email: string,
  options: { now?: Date; secret?: string } = {},
): KnownDevice | null {
  if (typeof value !== 'string' || value.length > 200) return null;
  const key = keyFrom(options.secret ?? secretNow());
  if (!key) return null;
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const [version, deviceId, issued, mac] = parts as [string, string, string, string];
  if (version !== VERSION || !DEVICE_ID_RE.test(deviceId) || !MAC_RE.test(mac)) return null;
  if (!/^[0-9]{1,12}$/.test(issued)) return null;
  const issuedAt = Number(issued);
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (issuedAt > nowSeconds + FUTURE_SKEW_SECONDS) return null;
  if (nowSeconds - issuedAt > KNOWN_DEVICE_MAX_AGE_SECONDS) return null;
  const expected = Buffer.from(macOf(key, deviceId, issuedAt, email));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { deviceId, issuedAt };
}

/** The attributes the cookie is set with. */
export function knownDeviceCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: KNOWN_DEVICE_MAX_AGE_SECONDS,
  };
}
