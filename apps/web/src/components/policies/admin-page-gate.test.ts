import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTHENTICATOR_SET_UP_URL } from '@/lib/auth/authenticator-set-up';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { ServiceError } from '@/server/services/context';

vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));

import { sendAwayFromPolicyAdmin } from './admin-page-gate';

const HERE = '/dashboard/settings/policies/abc';
const ELSEWHERE = '/dashboard/settings';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('sendAwayFromPolicyAdmin', () => {
  it('an authenticator that is owed goes to set-up', () => {
    const e = new ServiceError('forbidden', 'x', { reason: 'mfa_required' });
    expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(`REDIRECT ${AUTHENTICATOR_SET_UP_URL}`);
  });

  it('a session that must step up goes to the code page and comes back to this page', () => {
    const e = new ServiceError('forbidden', 'x', { reason: 'aal2_required' });
    expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(
      `REDIRECT /signin/mfa?redirect=${encodeURIComponent(HERE)}`,
    );
  });

  it('the return address is encoded, so a query on the page cannot leak into the code page address', () => {
    const e = new ServiceError('forbidden', 'x', { reason: 'aal2_required' });
    expect(() => sendAwayFromPolicyAdmin(e, '/a?b=1&c=2', ELSEWHERE)).toThrow(
      'REDIRECT /signin/mfa?redirect=%2Fa%3Fb%3D1%26c%3D2',
    );
  });

  it.each([[{ reason: 'policy_admins_only' }], [undefined], [{ reason: 'something_else' }]])(
    'any other refusal (%j) goes to the page given for it',
    (details) => {
      const e = new ServiceError('forbidden', 'x', details);
      expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(`REDIRECT ${ELSEWHERE}`);
    },
  );

  it('what is not a refusal is thrown on, not redirected', () => {
    const e = new ServiceError('internal_error', 'x');
    expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(e);
  });

  it('a not_found is not a refusal', () => {
    const e = new ServiceError('not_found', 'x', { reason: 'mfa_required' });
    expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(e);
  });

  it('a policy that could not be read reaches the "couldn\'t check your access" card (thrown on)', () => {
    const e = new OrganizationRowUnavailableError();
    expect(() => sendAwayFromPolicyAdmin(e, HERE, ELSEWHERE)).toThrow(e);
  });

  it('a value that is not an error is thrown on as it is', () => {
    expect(() => sendAwayFromPolicyAdmin('boom', HERE, ELSEWHERE)).toThrow('boom');
  });
});
