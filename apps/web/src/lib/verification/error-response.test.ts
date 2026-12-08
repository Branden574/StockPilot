// The verification routes' one error answer. A read of the caller that did
// not answer (the three "could not be checked" classes withApiContext throws)
// is reported as a warning, as the other v1 routes report it; any other
// failure stays an error. Next.js control flow is thrown again, never
// answered. The answer itself is the same for every failure.
import { notFound } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reportError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { ServiceError } from '@/server/services/context';

import { verificationErrorResponse } from './error-response';

const TAG = 'api.v1.items.verification';

async function answerOf(res: Response) {
  return {
    status: res.status,
    cache: res.headers.get('cache-control'),
    body: await res.json(),
  };
}

const UNAVAILABLE = {
  status: 500,
  cache: 'private, no-store',
  body: { error: 'internal_error', message: "Couldn't load verification" },
};

function reportContext(): Record<string, unknown> {
  expect(reportError).toHaveBeenCalledTimes(1);
  return (reportError.mock.calls[0] as unknown as [unknown, Record<string, unknown>])[1];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('verificationErrorResponse', () => {
  it.each([
    ['the membership read', new MembershipUnavailableError()],
    ['the permission read', new PermissionsUnavailableError()],
    ['the account status read', new AccountStatusUnavailableError()],
  ])('%s did not answer: the same 500, reported as a warning', async (_name, error) => {
    const res = verificationErrorResponse(error, TAG, {});
    expect(await answerOf(res)).toEqual(UNAVAILABLE);
    expect(reportError.mock.calls[0]?.[0 as never]).toBe(error);
    expect(reportContext()).toMatchObject({ tag: TAG, level: 'warning' });
  });

  it('any other failure: the same 500, reported as an error with its organization', async () => {
    const error = new Error('connect ETIMEDOUT 10.0.0.1');
    const res = verificationErrorResponse(error, TAG, { organizationId: 'org-1' });
    expect(await answerOf(res)).toEqual(UNAVAILABLE);
    const context = reportContext();
    expect(context).toMatchObject({ tag: TAG, organizationId: 'org-1' });
    expect(context.level).toBeUndefined();
  });

  it('an internal error from the service: the same 500, reported as an error', async () => {
    const res = verificationErrorResponse(new ServiceError('internal_error', 'read failed'), TAG, {
      organizationId: 'org-1',
    });
    expect(await answerOf(res)).toEqual(UNAVAILABLE);
    expect(reportContext().level).toBeUndefined();
  });

  it('a refusal the service wrote keeps its status, words and details, and is not reported', async () => {
    const res = verificationErrorResponse(
      new ServiceError('forbidden', 'Enter your authenticator code to continue.', {
        reason: 'aal2_required',
      }),
      TAG,
      { organizationId: 'org-1' },
    );
    expect(await answerOf(res)).toEqual({
      status: 403,
      cache: 'private, no-store',
      body: {
        error: 'forbidden',
        message: 'Enter your authenticator code to continue.',
        details: { reason: 'aal2_required' },
      },
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('Next.js control flow is thrown again, neither answered nor reported', () => {
    let signal: unknown;
    try {
      notFound();
    } catch (e) {
      signal = e;
    }
    expect(signal).toBeDefined();
    expect(() => verificationErrorResponse(signal, TAG, {})).toThrow();
    expect(reportError).not.toHaveBeenCalled();
  });
});
