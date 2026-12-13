import { describe, expect, it, vi } from 'vitest';

/**
 * Security invariant (docket S84): a portal invitation's link carries the
 * customer it is for inside `r`, and no other link may. confirmLinkUrl writes
 * no link at all (a builder then sends nothing) for a customer on a recovery
 * link, or on any landing other than /portal.
 */

const envState = vi.hoisted(() => ({
  NEXT_PUBLIC_APP_URL: 'https://app.example.com',
  SUPABASE_SERVICE_ROLE_KEY: 'test-only-signing-input',
}));
vi.mock('@/lib/env', () => ({ env: envState }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { confirmLinkUrl, verifyConfirmRecipient } from './confirm-link';

const USER_A = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_A = '44444444-4444-4444-8444-444444444444';
const LINK_HASH = 'ab'.repeat(28);
const NOW = new Date('2026-10-31T12:00:00Z');

describe('confirmLinkUrl and a portal customer', () => {
  it('a portal invite link carries the customer in r', () => {
    const url = confirmLinkUrl({
      tokenHash: LINK_HASH,
      type: 'invite',
      next: '/portal',
      userId: USER_A,
      portalCustomerId: CUSTOMER_A,
      now: NOW,
    })!;
    const params = new URL(url).searchParams;
    expect(params.get('next')).toBe('/portal');
    expect(params.get('r')).toMatch(/^v2\./);
    expect(
      verifyConfirmRecipient({ type: 'invite', tokenHash: LINK_HASH, r: params.get('r')!, now: NOW }),
    ).toMatchObject({ status: 'valid', userId: USER_A, customerId: CUSTOMER_A });
  });

  it('an existing account\'s magic link carries it too', () => {
    const url = confirmLinkUrl({
      tokenHash: LINK_HASH,
      type: 'magiclink',
      next: '/portal',
      userId: USER_A,
      portalCustomerId: CUSTOMER_A,
      now: NOW,
    });
    expect(url).toContain('type=magiclink');
    expect(url).toMatch(/r=v2\./);
  });

  it('a customer with any landing but /portal writes no link', () => {
    for (const next of ['/dashboard', '/reset/complete', '/portal/x', '']) {
      expect(
        confirmLinkUrl({
          tokenHash: LINK_HASH,
          type: 'magiclink',
          next,
          userId: USER_A,
          portalCustomerId: CUSTOMER_A,
          now: NOW,
        }),
        next,
      ).toBeNull();
    }
  });

  it('a customer on a recovery link, or one that is not a UUID, writes no link', () => {
    expect(
      confirmLinkUrl({
        tokenHash: LINK_HASH,
        type: 'recovery',
        next: '/portal',
        userId: USER_A,
        portalCustomerId: CUSTOMER_A,
        now: NOW,
      }),
    ).toBeNull();
    expect(
      confirmLinkUrl({
        tokenHash: LINK_HASH,
        type: 'invite',
        next: '/portal',
        userId: USER_A,
        portalCustomerId: 'cust-1',
        now: NOW,
      }),
    ).toBeNull();
  });

  it('a link without a customer is still version 1', () => {
    const url = confirmLinkUrl({
      tokenHash: LINK_HASH,
      type: 'invite',
      next: '/portal',
      userId: USER_A,
      now: NOW,
    })!;
    expect(new URL(url).searchParams.get('r')).toMatch(/^v1\./);
  });
});
