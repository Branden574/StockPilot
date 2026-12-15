import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  oldestSignedAt,
  PHOTO_MIN_SIGNATURE_LEFT_SEC,
  signatureHasTimeLeft,
} from './photo-signature-age';

/**
 * F11-2: a photo address is never handed out with less than one day of its
 * signature left. The lifetime is passed in by each caller from the constant
 * that signs with it; this file holds no copy of it.
 */
const LIFE = 30 * 24 * 60 * 60; // a test lifetime, as the callers' constants say
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const signed = (ageMs: number) => new Date(NOW - ageMs).toISOString();

describe('signatureHasTimeLeft', () => {
  it('one day is the margin', () => {
    expect(PHOTO_MIN_SIGNATURE_LEFT_SEC).toBe(24 * 60 * 60);
  });

  it('serves a value signed just now, an hour ago and 29 days ago', () => {
    expect(signatureHasTimeLeft(signed(0), LIFE, NOW)).toBe(true);
    expect(signatureHasTimeLeft(signed(60 * 60 * 1000), LIFE, NOW)).toBe(true);
    expect(signatureHasTimeLeft(signed(29 * DAY), LIFE, NOW)).toBe(true);
  });

  it('serves at exactly one day left, rebuilds one millisecond under it', () => {
    expect(signatureHasTimeLeft(signed(29 * DAY), LIFE, NOW)).toBe(true);
    expect(signatureHasTimeLeft(signed(29 * DAY + 1), LIFE, NOW)).toBe(false);
  });

  it('rebuilds a value 29 days and 23 hours old (one hour left) and one past its signature', () => {
    expect(signatureHasTimeLeft(signed(29 * DAY + 23 * 60 * 60 * 1000), LIFE, NOW)).toBe(false);
    expect(signatureHasTimeLeft(signed(31 * DAY), LIFE, NOW)).toBe(false);
  });

  it('rebuilds a value with no readable signed time', () => {
    expect(signatureHasTimeLeft('', LIFE, NOW)).toBe(false);
    expect(signatureHasTimeLeft('not a date', LIFE, NOW)).toBe(false);
    expect(signatureHasTimeLeft(undefined, LIFE, NOW)).toBe(false);
  });
});

describe('oldestSignedAt', () => {
  it('is the earliest time of the list', () => {
    const a = signed(3 * DAY);
    const b = signed(1 * DAY);
    const c = signed(5 * DAY);
    expect(oldestSignedAt([a, b, c])).toBe(c);
  });
});
