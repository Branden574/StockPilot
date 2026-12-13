import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const envState = vi.hoisted(() => ({ SUPABASE_SERVICE_ROLE_KEY: 'test-only-signing-input' }));
vi.mock('@/lib/env', () => ({ env: envState }));

import { checkConfirmRecipient, signConfirmRecipient } from './confirm-recipient';
import {
  checkPortalInvitePass,
  mintPortalInvitePass,
  PORTAL_INVITE_PASS_MAX_AGE_S,
  signPortalInvitePass,
  verifyPortalInvitePass,
} from './portal-invite-pass';

/**
 * Security invariant (docket S84): the pass a pressed portal invite leaves for
 * the portal names one account and one customer, is good for 900 seconds, and
 * is not a recipient value (nor is a recipient value a pass).
 */

const KEY = 'test-only-signing-input';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_A = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_B = '55555555-5555-4555-8555-555555555555';
const ISSUED = 1_793_448_000;
const AT = new Date(ISSUED * 1000);

const sign = (over: Partial<{ userId: string; customerId: string; issued: number }> = {}) =>
  signPortalInvitePass(KEY, { userId: USER_A, customerId: CUSTOMER_A, issued: ISSUED, ...over });
const check = (pass: unknown, now = AT, key = KEY) => checkPortalInvitePass(key, { pass, now });

describe('the portal invite pass', () => {
  it('signs and checks: the account, the customer and the press time', () => {
    const pass = sign()!;
    expect(pass).toMatch(/^p1\.[0-9a-f-]{36}\.[0-9]+\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(check(pass)).toEqual({ status: 'valid', userId: USER_A, customerId: CUSTOMER_A, issued: ISSUED });
  });

  it('another account, another customer or an edited tag is not valid', () => {
    const pass = sign()!;
    expect(check(pass.replace(USER_A, USER_B))).toEqual({ status: 'invalid' });
    expect(check(pass.replace(CUSTOMER_A, CUSTOMER_B))).toEqual({ status: 'invalid' });
    expect(check(pass.replace(/.$/, pass.endsWith('A') ? 'B' : 'A'))).toEqual({ status: 'invalid' });
    expect(check(pass, AT, 'test-only-other-input')).toEqual({ status: 'invalid' });
  });

  it('a recipient value is not a pass, and a pass is not a recipient value', () => {
    const r = signConfirmRecipient(KEY, {
      type: 'invite',
      tokenHash: 'ab'.repeat(28),
      userId: USER_A,
      issued: ISSUED,
      customerId: CUSTOMER_A,
    })!;
    expect(check(r)).toEqual({ status: 'invalid' });
    expect(check(r.replace(/^v2/, 'p1'))).toEqual({ status: 'invalid' });
    const pass = sign()!;
    const asR = `v2${pass.slice(2)}`;
    expect(
      checkConfirmRecipient(KEY, { type: 'invite', tokenHash: 'ab'.repeat(28), r: asR, now: AT }).status,
    ).toBe('invalid');
  });

  it('is good for 900 seconds from the press, stale after, and not from the future', () => {
    const pass = sign()!;
    expect(PORTAL_INVITE_PASS_MAX_AGE_S).toBe(900);
    expect(check(pass, new Date((ISSUED + 900) * 1000)).status).toBe('valid');
    expect(check(pass, new Date((ISSUED + 901) * 1000))).toEqual({ status: 'stale' });
    expect(check(pass, new Date((ISSUED - 61) * 1000))).toEqual({ status: 'stale' });
  });

  it('signs nothing for ids that are not UUIDs or a time that is not whole seconds, nor with no key', () => {
    expect(sign({ userId: 'user-1' })).toBeNull();
    expect(sign({ customerId: 'cust-1' })).toBeNull();
    expect(sign({ issued: 1.5 })).toBeNull();
    expect(sign({ issued: 0 })).toBeNull();
    expect(signPortalInvitePass('', { userId: USER_A, customerId: CUSTOMER_A, issued: ISSUED })).toBeNull();
    expect(check(sign()!, AT, '')).toEqual({ status: 'invalid' });
  });

  it('never throws, whatever it is handed', () => {
    for (const v of [undefined, null, 5, {}, [], '', 'p1', 'p1....', 'x'.repeat(500), 'p1.a.b.c.d']) {
      expect(check(v)).toEqual({ status: 'invalid' });
    }
    expect(checkPortalInvitePass(KEY, { pass: sign(), now: 'x' as unknown as Date })).toEqual({ status: 'invalid' });
  });

  it("the deployment's own key signs and checks through mint and verify", () => {
    const pass = mintPortalInvitePass({ userId: USER_A, customerId: CUSTOMER_A, now: AT })!;
    expect(verifyPortalInvitePass(pass, AT)).toMatchObject({ status: 'valid', userId: USER_A });
    envState.SUPABASE_SERVICE_ROLE_KEY = '';
    expect(verifyPortalInvitePass(pass, AT)).toEqual({ status: 'invalid' });
    expect(mintPortalInvitePass({ userId: USER_A, customerId: CUSTOMER_A })).toBeNull();
    envState.SUPABASE_SERVICE_ROLE_KEY = KEY;
  });
});
