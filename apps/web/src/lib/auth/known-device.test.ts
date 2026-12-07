import { describe, expect, it } from 'vitest';

import {
  addressDigest,
  issueKnownDeviceValue,
  KNOWN_DEVICE_COOKIE,
  KNOWN_DEVICE_MAX_AGE_SECONDS,
  knownDeviceCookieOptions,
  readKnownDeviceValue,
} from './known-device';

const SECRET = 'a-long-random-test-secret-0123456789';
const NOW = new Date('2026-11-28T12:00:00Z');
const EMAIL = 'member@example.com';

function issue(email = EMAIL, now = NOW, secret = SECRET) {
  const value = issueKnownDeviceValue(email, { now, secret });
  if (!value) throw new Error('no value');
  return value;
}

/**
 * Security invariant: the known-device cookie is checked, never trusted: an
 * altered, truncated, expired, other-version, other-address or other-key value
 * is ignored.
 */
describe('the cookie of a device that has signed in before', () => {
  it('reads back for the address it was issued for, in any letter case', () => {
    const value = issue();
    const device = readKnownDeviceValue(value, 'Member@Example.COM', { now: NOW, secret: SECRET });
    expect(device?.deviceId).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('holds no address and nothing readable', () => {
    const value = issue();
    expect(value).not.toContain('member');
    expect(value).not.toContain('example');
    expect(value.split('.')).toHaveLength(4);
  });

  it('a new device gets a new id; a kept id stays', () => {
    const a = readKnownDeviceValue(issue(), EMAIL, { now: NOW, secret: SECRET });
    const b = readKnownDeviceValue(issue(), EMAIL, { now: NOW, secret: SECRET });
    expect(a?.deviceId).not.toBe(b?.deviceId);
    const again = issueKnownDeviceValue(EMAIL, { deviceId: a!.deviceId, now: NOW, secret: SECRET });
    expect(readKnownDeviceValue(again, EMAIL, { now: NOW, secret: SECRET })?.deviceId).toBe(a!.deviceId);
  });

  it('an altered value is ignored (every part)', () => {
    const [v, id, at, mac] = issue().split('.') as [string, string, string, string];
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    for (const value of [
      [v, flip(id), at, mac],
      [v, id, String(Number(at) + 1), mac],
      [v, id, at, flip(mac)],
    ].map((p) => p.join('.'))) {
      expect(readKnownDeviceValue(value, EMAIL, { now: NOW, secret: SECRET })).toBeNull();
    }
  });

  it('a truncated or empty value is ignored', () => {
    const value = issue();
    for (const cut of [value.slice(0, -1), value.slice(0, 30), value.split('.').slice(0, 3).join('.'), '', '.', '...']) {
      expect(readKnownDeviceValue(cut, EMAIL, { now: NOW, secret: SECRET })).toBeNull();
    }
    expect(readKnownDeviceValue(undefined, EMAIL, { now: NOW, secret: SECRET })).toBeNull();
    expect(readKnownDeviceValue('x'.repeat(500), EMAIL, { now: NOW, secret: SECRET })).toBeNull();
  });

  it('a value issued for another address is ignored', () => {
    expect(readKnownDeviceValue(issue('other@example.com'), EMAIL, { now: NOW, secret: SECRET })).toBeNull();
  });

  it('a value older than its lifetime is ignored; one just inside is read', () => {
    const value = issue();
    const edge = new Date(NOW.getTime() + KNOWN_DEVICE_MAX_AGE_SECONDS * 1000);
    expect(readKnownDeviceValue(value, EMAIL, { now: edge, secret: SECRET })).not.toBeNull();
    const past = new Date(edge.getTime() + 2000);
    expect(readKnownDeviceValue(value, EMAIL, { now: past, secret: SECRET })).toBeNull();
  });

  it('a value issued in the future is ignored', () => {
    const future = issue(EMAIL, new Date(NOW.getTime() + 3_600_000));
    expect(readKnownDeviceValue(future, EMAIL, { now: NOW, secret: SECRET })).toBeNull();
  });

  it('another version is ignored even with a matching shape', () => {
    const [, id, at, mac] = issue().split('.');
    expect(readKnownDeviceValue(['v2', id, at, mac].join('.'), EMAIL, { now: NOW, secret: SECRET })).toBeNull();
  });

  it('a changed key does not read the value', () => {
    expect(readKnownDeviceValue(issue(), EMAIL, { now: NOW, secret: `${SECRET}-rotated` })).toBeNull();
  });

  it('with no secret nothing is issued and nothing is read', () => {
    expect(issueKnownDeviceValue(EMAIL, { now: NOW, secret: '' })).toBeNull();
    expect(readKnownDeviceValue(issue(), EMAIL, { now: NOW, secret: '  ' })).toBeNull();
  });

  it('is set HttpOnly, Secure, SameSite=Lax, Path=/ for about 90 days, under a neutral name', () => {
    expect(knownDeviceCookieOptions()).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60,
    });
    expect(KNOWN_DEVICE_COOKIE).not.toMatch(/stock|pilot|@/i);
  });

  it('the address digest is of the lower-cased address', () => {
    expect(addressDigest('A@B.com')).toBe(addressDigest('a@b.com'));
    expect(addressDigest('a@b.com')).toMatch(/^[0-9a-f]{64}$/);
  });
});
