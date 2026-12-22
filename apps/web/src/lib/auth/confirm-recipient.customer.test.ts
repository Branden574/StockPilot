import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { checkConfirmRecipient, signConfirmRecipient } from './confirm-recipient';

/**
 * Security invariant (docket S84): a portal invitation's link names the
 * customer it is for, inside the signed recipient value (version 2). The
 * customer is bound to the same link, type, account and time by the same tag:
 * a value cannot have its customer cut off, swapped or added, and only a
 * portal invite (an `invite` or `magiclink` link) may carry one. Version 1
 * (every other link) is unchanged: confirm-recipient.test.ts holds its
 * known-answer vector.
 */

const SIGNING_INPUT = 'test-only-signing-input';
const USER_A = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_A = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_B = '55555555-5555-4555-8555-555555555555';
const LINK_HASH = 'ab'.repeat(28);
const ISSUED = 1_793_448_000;
const AT_ISSUE = new Date(ISSUED * 1000);

function sign(over: Partial<{ type: string; customerId: string }> = {}) {
  return signConfirmRecipient(SIGNING_INPUT, {
    type: over.type ?? 'invite',
    tokenHash: LINK_HASH,
    userId: USER_A,
    issued: ISSUED,
    customerId: over.customerId ?? CUSTOMER_A,
  });
}

function check(r: string, type = 'invite') {
  return checkConfirmRecipient(SIGNING_INPUT, { type, tokenHash: LINK_HASH, r, now: AT_ISSUE });
}

/** The tag a version 2 value carries, computed here the way the header writes it down. */
function tagFor(type: string, userId: string, issued: string, customerId: string): string {
  const derived = createHmac('sha256', SIGNING_INPUT)
    .update('stockpilot:auth-confirm-recipient-key:v1')
    .digest();
  return createHmac('sha256', derived)
    .update(`auth-confirm:recipient:v2:${type}:${LINK_HASH}:${userId}:${issued}:${customerId}`)
    .digest('base64url');
}

describe('a portal invite value names its customer', () => {
  it('checks out with the account and the customer it was signed for', () => {
    const r = sign()!;
    expect(r).toMatch(/^v2\.[0-9a-f-]{36}\.[0-9]+\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(r.length).toBeLessThanOrEqual(160);
    expect(check(r)).toEqual({ status: 'valid', userId: USER_A, issued: ISSUED, customerId: CUSTOMER_A });
  });

  it('is built as written down, and a magic link for an existing account carries one too', () => {
    expect(sign()).toBe(
      `v2.${USER_A}.${ISSUED}.${CUSTOMER_A}.${tagFor('invite', USER_A, String(ISSUED), CUSTOMER_A)}`,
    );
    expect(check(sign({ type: 'magiclink' })!, 'magiclink')).toMatchObject({
      status: 'valid',
      customerId: CUSTOMER_A,
    });
  });

  it('a value signed for one customer does not check out for another', () => {
    const r = sign()!;
    expect(check(r.replace(CUSTOMER_A, CUSTOMER_B))).toEqual({ status: 'invalid' });
    expect(sign({ customerId: CUSTOMER_B })).not.toBe(r);
  });

  it('a value cannot have its customer cut off, or be given one, and its version is part of what is signed', () => {
    const v2 = sign()!;
    const [, user, issued, , tag] = v2.split('.') as [string, string, string, string, string];
    // v2's tag under the v1 shape, and v1's shape with a customer inserted.
    expect(check(`v1.${user}.${issued}.${tag}`)).toEqual({ status: 'invalid' });
    const v1 = signConfirmRecipient(SIGNING_INPUT, {
      type: 'invite',
      tokenHash: LINK_HASH,
      userId: USER_A,
      issued: ISSUED,
    })!;
    const v1tag = v1.split('.')[3]!;
    expect(check(`v2.${user}.${issued}.${CUSTOMER_A}.${v1tag}`)).toEqual({ status: 'invalid' });
    expect(check(`v1.${user}.${issued}.${CUSTOMER_A}.${v1tag}`)).toEqual({ status: 'invalid' });
    expect(check(`v2.${user}.${issued}.${tag}`)).toEqual({ status: 'invalid' });
  });

  it('is signed to its link: another type or another token hash does not check out', () => {
    const r = sign()!;
    expect(check(r, 'magiclink')).toEqual({ status: 'invalid' });
    expect(
      checkConfirmRecipient(SIGNING_INPUT, {
        type: 'invite',
        tokenHash: 'cd'.repeat(28),
        r,
        now: AT_ISSUE,
      }),
    ).toEqual({ status: 'invalid' });
  });

  it('a customer is refused on a recovery or email-change value, and on anything that is not a UUID', () => {
    expect(sign({ type: 'recovery' })).toBeNull();
    expect(sign({ type: 'email_change' })).toBeNull();
    expect(sign({ customerId: 'cust-1' })).toBeNull();
    expect(sign({ customerId: '' })).toBeNull();
    // A hand-written v2 for a recovery link, with a correct tag, is still refused by the checker.
    const forged = `v2.${USER_A}.${ISSUED}.${CUSTOMER_A}.${tagFor('recovery', USER_A, String(ISSUED), CUSTOMER_A)}`;
    expect(check(forged, 'recovery')).toEqual({ status: 'invalid' });
  });

  it('is stale past the link hour, as a value without a customer is', () => {
    const r = sign()!;
    expect(
      checkConfirmRecipient(SIGNING_INPUT, {
        type: 'invite',
        tokenHash: LINK_HASH,
        r,
        now: new Date((ISSUED + 3901) * 1000),
      }),
    ).toEqual({ status: 'stale' });
  });

  it('a value without a customer still has no customer field (version 1 is unchanged)', () => {
    const v1 = signConfirmRecipient(SIGNING_INPUT, {
      type: 'invite',
      tokenHash: LINK_HASH,
      userId: USER_A,
      issued: ISSUED,
    })!;
    expect(check(v1)).toEqual({ status: 'valid', userId: USER_A, issued: ISSUED });
  });
});
