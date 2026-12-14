import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { emailChangeExpired } from './email-change-expired';

const NOW = Date.parse('2030-01-01T12:00:00Z');
const live = { pendingEmail: 'new@example.com', expiresAt: '2030-01-01T12:30:00Z', expired: false };

describe('emailChangeExpired (Settings -> Email pending change)', () => {
  it('a change the server calls expired is expired, even with no expiry time (request time cleared)', () => {
    expect(emailChangeExpired({ pendingEmail: 'new@example.com', expiresAt: null, expired: true }, NOW)).toBe(true);
  });

  it('a change the server calls expired stays expired while its expiry time is still ahead', () => {
    expect(emailChangeExpired({ ...live, expired: true }, NOW)).toBe(true);
  });

  it('a live change is not expired', () => {
    expect(emailChangeExpired(live, NOW)).toBe(false);
  });

  it('a live change turns expired when its expiry time passes, without a new read', () => {
    expect(emailChangeExpired(live, Date.parse('2030-01-01T12:30:01Z'))).toBe(true);
  });

  it('nothing pending, or no status yet, is never expired', () => {
    expect(emailChangeExpired({ pendingEmail: null, expiresAt: null, expired: false }, NOW)).toBe(false);
    expect(emailChangeExpired({ pendingEmail: null, expiresAt: null, expired: true }, NOW)).toBe(false);
    expect(emailChangeExpired(null, NOW)).toBe(false);
  });

  it('an expiry time that cannot be read does not turn a live change expired', () => {
    expect(emailChangeExpired({ ...live, expiresAt: 'not a time' }, NOW)).toBe(false);
  });
});

describe('the Email screen reads the rule from one place', () => {
  const src = readFileSync(path.resolve(__dirname, '../../app/(drawer)/settings/change-email.tsx'), 'utf8').replace(/\s+/g, ' ');
  it('uses emailChangeExpired and no longer computes expired from expiresAt alone', () => {
    expect(src).toContain("from '@/lib/email-change-expired'");
    expect(src).toContain('const expired = emailChangeExpired(status, now);');
    expect(src).not.toMatch(/const expired = status\?\.expiresAt/);
  });
});
