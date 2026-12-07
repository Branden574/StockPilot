import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTEXT_UNAVAILABLE_COPY, contextUnavailableBody } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { noteApiRefusal, type ApiRefusalCause } from '@/lib/auth/api-refusal';

import { POST as adjust } from '../../items/[id]/adjust/route';
import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

/**
 * Two routes the phone uses, end to end over a null context: the permission
 * read (the phone's account check asks it) and the stock adjustment, a write
 * behind the API context gate. withApiContext is mocked to leave the mark it
 * leaves for real (lib/auth/api-context.refusal-reason.test.ts).
 */

function nullContext(cause: ApiRefusalCause | null) {
  vi.mocked(withApiContext).mockImplementationOnce(async (req) => {
    if (cause) noteApiRefusal(req, cause);
    return null;
  });
}

const read = () =>
  new Request('https://app.test/api/v1/me/permissions', {
    headers: { authorization: 'Bearer t' },
  });
const write = () =>
  new Request('https://app.test/api/v1/items/x/adjust', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify({ delta: 1 }),
  });
const params = { params: Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('GET /api/v1/me/permissions with no context', () => {
  it('no mark: the 401 it has always answered', async () => {
    nullContext(null);
    const res = await GET(read());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('a disabled account: the same 401 plus reason', async () => {
    nullContext('account_disabled');
    const res = await GET(read());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized', reason: 'account_disabled' });
  });

  it('the auth server gave no verdict: the retryable 503', async () => {
    nullContext('auth_unavailable');
    const res = await GET(read());
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: CONTEXT_UNAVAILABLE_COPY,
      details: { reason: 'context_unavailable', retryable: true },
    });
  });
});

describe('POST /api/v1/items/:id/adjust with no context (behind the gate)', () => {
  it('no mark: the 401 it has always answered', async () => {
    nullContext(null);
    const res = await adjust(write() as never, params);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('a disabled account: the same 401 plus reason', async () => {
    nullContext('account_disabled');
    const res = await adjust(write() as never, params);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated', reason: 'account_disabled' });
  });

  it('the auth server gave no verdict: the gate marker, so a queued adjustment stays queued', async () => {
    nullContext('auth_unavailable');
    const res = await adjust(write() as never, params);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(contextUnavailableBody());
  });
});
