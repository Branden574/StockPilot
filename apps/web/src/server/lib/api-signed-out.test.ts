import { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';

import { CONTEXT_UNAVAILABLE_COPY, SESSION_REVOKED_REASON_DISABLED } from '@stockpilot/core';

import { noteApiRefusal } from '@/lib/auth/api-refusal';

import { policyUnreadBody } from './api-read-context';
import { ACCOUNT_DISABLED_REFUSAL_REASON, signedOutAnswer } from './api-signed-out';

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
const req = () => new Request('https://app.test/api/v1/items');

async function read(res: Response) {
  const text = await res.text();
  return {
    status: res.status,
    headers: [...res.headers.entries()].sort(),
    text,
  };
}

describe('signedOutAnswer', () => {
  it.each([
    ['unauthenticated, no headers', { error: 'unauthenticated' }, undefined],
    ['unauthorized, no headers', { error: 'unauthorized' }, undefined],
    ['a message and no-store', { error: 'unauthenticated', message: 'Sign in again.' }, NO_STORE],
    [
      'details of its own',
      { error: 'unauthenticated', message: 'Sign in.', details: { reason: 'unauthenticated' } },
      NO_STORE,
    ],
  ])('no mark (%s): byte for byte the 401 the route built before', async (_l, body, headers) => {
    const r = req();
    const before = NextResponse.json(body, { status: 401, ...(headers ? { headers } : {}) });
    expect(await read(signedOutAnswer(r, body, headers))).toEqual(await read(before));
  });

  it('no mark: a text body and an empty body stay as they were', async () => {
    expect(await read(signedOutAnswer(req(), 'unauthenticated'))).toEqual(
      await read(new NextResponse('unauthenticated', { status: 401 })),
    );
    expect(await read(signedOutAnswer(req(), null))).toEqual(
      await read(new NextResponse(null, { status: 401 })),
    );
  });

  it('no request: the plain 401', async () => {
    const res = signedOutAnswer(undefined, { error: 'unauthenticated' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('account_disabled: the same 401 and headers, plus reason', async () => {
    const r = req();
    noteApiRefusal(r, 'account_disabled');
    const res = signedOutAnswer(
      r,
      { error: 'unauthenticated', message: 'Sign in.', details: { reason: 'unauthenticated' } },
      NO_STORE,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      error: 'unauthenticated',
      message: 'Sign in.',
      details: { reason: 'unauthenticated' },
      reason: 'account_disabled',
    });
  });

  it('the field is the word the session revocation broadcast uses', () => {
    expect(ACCOUNT_DISABLED_REFUSAL_REASON).toBe('account_disabled');
    expect(ACCOUNT_DISABLED_REFUSAL_REASON).toBe(SESSION_REVOKED_REASON_DISABLED);
  });

  it('account_disabled: a text body cannot carry the field and stays as it was', async () => {
    const r = req();
    noteApiRefusal(r, 'account_disabled');
    const res = signedOutAnswer(r, 'unauthenticated');
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('unauthenticated');
  });

  it.each([
    ['a JSON body with headers', { error: 'unauthorized' }, NO_STORE],
    ['a text body', 'unauthenticated', undefined],
  ] as const)(
    'auth_unavailable (%s): the read gate could-not-check 503',
    async (_l, body, headers) => {
      const r = req();
      noteApiRefusal(r, 'auth_unavailable');
      const res = signedOutAnswer(r, body, headers);
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('5');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const json = await res.json();
      expect(json).toEqual(policyUnreadBody());
      expect(json).toEqual({
        error: 'check_failed',
        message: CONTEXT_UNAVAILABLE_COPY,
        details: { reason: 'context_unavailable', retryable: true },
      });
      // Never the marker: only the API context gate says nothing was written.
      expect(JSON.stringify(json)).not.toContain('nothingWritten');
      expect(JSON.stringify(json)).not.toContain('account_disabled');
    },
  );
});
