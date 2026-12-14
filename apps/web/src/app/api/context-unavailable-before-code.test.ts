// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTEXT_UNAVAILABLE_COPY } from '@stockpilot/core';

import { noteApiRefusal } from '@/lib/auth/api-refusal';

/**
 * The three routes that answer before the authenticator code (AAL1_ROUTES in
 * src/test/api-step-up.guard.test.ts) answer the retryable 503
 * `context_unavailable` when withApiContext marked the request as having no
 * request context to build for a session that owes its code. Without the
 * mark their answers are what they were: the 401 of the two notes and the 204
 * of the crash beacon.
 */

const refs = vi.hoisted(() => ({ mark: false }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(async (req: Request) => {
    if (refs.mark) noteApiRefusal(req, 'auth_unavailable');
    return null;
  }),
}));

import { POST as clientError } from './client-error/route';
import { POST as signedIn } from './v1/auth/signed-in/route';
import { POST as signedOut } from './v1/auth/signed-out/route';

const routes = [
  ['signed-in', signedIn, 401],
  ['signed-out', signedOut, 401],
] as const;

function post(url: string): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer not-read' },
    body: '{}',
  });
}

beforeEach(() => {
  refs.mark = false;
});

describe('client-error', () => {
  it('always answers 204, marked or not', async () => {
    for (const mark of [true, false]) {
      refs.mark = mark;
      const res = await clientError(post('https://app.test/api/client-error'));
      expect(res.status).toBe(204);
    }
  });
});

describe.each(routes)('%s', (name, handler, before) => {
  const url = `https://app.test/api/v1/auth/${name}`;

  it('answers the retryable 503 context_unavailable when the request has no context to build', async () => {
    refs.mark = true;
    const res = await handler(post(url));
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: CONTEXT_UNAVAILABLE_COPY,
      details: { reason: 'context_unavailable', retryable: true },
    });
  });

  it('keeps its answer when no context is given and nothing is marked', async () => {
    const res = await handler(post(url));
    expect(res.status).toBe(before);
  });
});
