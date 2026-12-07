import { createHash, createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  deriveShareToken,
  digestShareToken,
  rebuildShareToken,
  shareLinkKey,
} from './maintenance-share-link-token';

// A dull value under a neutral name (secret-shaped-fixtures guard).
const SIGNING_VALUE = 'share-link-test-value';
const ORG = '22222222-2222-4222-8222-222222222222';
const REQ = '11111111-1111-4111-8111-111111111111';
const LINK = '33333333-3333-4333-8333-333333333333';
const CLAIM = { organizationId: ORG, maintenanceRequestId: REQ, linkId: LINK };

describe('shareLinkKey', () => {
  it('is HMAC-SHA256 of the fixed label under the trimmed service key, never the key itself', () => {
    const expected = createHmac('sha256', SIGNING_VALUE)
      .update('stockpilot:maintenance-share-link-key:v1')
      .digest();
    expect(shareLinkKey(`  ${SIGNING_VALUE}\n`)).toEqual(expected);
    expect(shareLinkKey(SIGNING_VALUE)!.toString('utf8')).not.toContain(SIGNING_VALUE);
  });

  it('fails closed: no key for an empty, blank or non-string value', () => {
    expect(shareLinkKey('')).toBeNull();
    expect(shareLinkKey('   ')).toBeNull();
    expect(shareLinkKey(undefined)).toBeNull();
    expect(shareLinkKey(42)).toBeNull();
  });
});

describe('deriveShareToken', () => {
  const key = shareLinkKey(SIGNING_VALUE);

  it('is 64 lowercase hex: the shape the public page and photo route accept', () => {
    expect(deriveShareToken(key, CLAIM)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the HMAC of v1:<org>:<request>:<link row> under the link key (independently computed)', () => {
    const expected = createHmac('sha256', key!).update(`v1:${ORG}:${REQ}:${LINK}`).digest('hex');
    expect(deriveShareToken(key, CLAIM)).toBe(expected);
  });

  it('is the same every time for the same row (the URL can be made again), and reads UUIDs in any case', () => {
    expect(deriveShareToken(key, CLAIM)).toBe(deriveShareToken(key, CLAIM));
    expect(deriveShareToken(key, { ...CLAIM, linkId: LINK.toUpperCase() })).toBe(deriveShareToken(key, CLAIM));
  });

  it('differs for another link row, another request, another organization, and another key', () => {
    const base = deriveShareToken(key, CLAIM);
    expect(deriveShareToken(key, { ...CLAIM, linkId: '44444444-4444-4444-8444-444444444444' })).not.toBe(base);
    expect(deriveShareToken(key, { ...CLAIM, maintenanceRequestId: LINK })).not.toBe(base);
    expect(deriveShareToken(key, { ...CLAIM, organizationId: LINK })).not.toBe(base);
    expect(deriveShareToken(shareLinkKey('another-test-value'), CLAIM)).not.toBe(base);
  });

  it('fails closed: null without a key, or for a value that is not a UUID', () => {
    expect(deriveShareToken(null, CLAIM)).toBeNull();
    expect(deriveShareToken(key, { ...CLAIM, organizationId: 'org-test' })).toBeNull();
    expect(deriveShareToken(key, { ...CLAIM, linkId: `${LINK}:x` })).toBeNull();
    expect(deriveShareToken(key, null as never)).toBeNull();
  });
});

describe('rebuildShareToken', () => {
  const key = shareLinkKey(SIGNING_VALUE);
  const token = deriveShareToken(key, CLAIM)!;
  const stored = createHash('sha256').update(token).digest('hex');

  it('gives the token back when its digest is the stored digest', () => {
    expect(digestShareToken(token)).toBe(stored);
    expect(rebuildShareToken(key, CLAIM, stored)).toBe(token);
  });

  it('null for a row made with random bytes (its digest is of another value)', () => {
    const randomStored = createHash('sha256').update('c'.repeat(64)).digest('hex');
    expect(rebuildShareToken(key, CLAIM, randomStored)).toBeNull();
  });

  it('null under another service key (a rotated key cannot make old links again)', () => {
    expect(rebuildShareToken(shareLinkKey('another-test-value'), CLAIM, stored)).toBeNull();
  });

  it('null for a malformed stored value, or without a key', () => {
    expect(rebuildShareToken(key, CLAIM, 'not-hex')).toBeNull();
    expect(rebuildShareToken(key, CLAIM, stored.toUpperCase())).toBeNull();
    expect(rebuildShareToken(key, CLAIM, null)).toBeNull();
    expect(rebuildShareToken(null, CLAIM, stored)).toBeNull();
  });
});
