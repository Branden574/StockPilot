import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  read: vi.fn(),
  list: vi.fn(),
  text: vi.fn(),
  ctor: vi.fn(),
}));

vi.mock('@/server/lib/api-read-context', () => ({ apiReadContext: h.read }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: vi.fn(function (ctx: unknown) {
    h.ctor(ctx);
    return { list: h.list, text: h.text };
  }),
}));

import { ServiceError } from '@/server/services/context';

import { GET } from './route';

const CTX = { organizationId: 'org-test-1', userId: 'user-test-1' };
const ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const HASH = 'b'.repeat(64);

function view(over: Record<string, unknown> = {}) {
  return {
    policyId: ID,
    organizationId: 'org-test-1',
    kind: 'acceptable_use',
    status: 'published',
    currentVersionNumber: 3,
    versionId: VERSION_ID,
    versionNumber: 3,
    isCurrent: true,
    needsAcknowledgement: true,
    acknowledgementRound: 1,
    // Raw text on purpose: markup-looking, odd spacing, kept exactly.
    title: '  Test <b>Policy</b> & "Alpha"  ',
    body: 'Line one\r\n\r\n<script>x</script> [a link](http://example.test)\n  indented  ',
    textHash: HASH,
    publishedAt: '2026-01-01T00:00:00Z',
    myAcknowledgement: null,
    acknowledgedInCurrentRound: false,
    acknowledgedVersionNumber: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    owed: true,
    ...over,
  };
}

const call = (id: string, qs = '') =>
  GET(new NextRequest(`https://app.example.com/api/v1/policies/${id}${qs}`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  h.read.mockReset();
  h.list.mockReset();
  h.text.mockReset();
  h.ctor.mockReset();
  h.read.mockResolvedValue({ ctx: CTX });
  h.text.mockResolvedValue({ state: 'ok', value: view() });
  h.list.mockResolvedValue({ state: 'ok', value: [] });
});

describe('GET /api/v1/policies/[id]', () => {
  it('answers 401 when signed out and reads nothing', async () => {
    h.read.mockResolvedValue({ ctx: null });
    const res = await call(ID);
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.ctor).not.toHaveBeenCalled();
  });

  it("passes apiReadContext's own response through (403 mfa_required)", async () => {
    const response = NextResponse.json(
      { error: 'forbidden', details: { reason: 'mfa_required' } },
      { status: 403 },
    );
    h.read.mockResolvedValue({ response });
    const res = await call(ID);
    expect(res).toBe(response);
    expect(h.ctor).not.toHaveBeenCalled();
  });

  it.each(['not-a-uuid', '123', 'g1111111-1111-4111-8111-111111111111'])(
    'answers 400 for a malformed id %s and calls no service',
    async (bad) => {
      const res = await call(bad);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('validation_error');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(h.ctor).not.toHaveBeenCalled();
      expect(h.text).not.toHaveBeenCalled();
    },
  );

  it.each(['0', '1000000', 'abc', '-1', '01', '1.5', '', ' 2', '2 '])(
    'answers 400 for ?version=%j and calls no service',
    async (v) => {
      const res = await call(ID, `?version=${encodeURIComponent(v)}`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('validation_error');
      expect(h.ctor).not.toHaveBeenCalled();
      expect(h.text).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['1', 1],
    ['999999', 999999],
    ['42', 42],
  ])('reads version %s as the number %d', async (v, n) => {
    const res = await call(ID, `?version=${v}`);
    expect(res.status).toBe(200);
    expect(h.text).toHaveBeenCalledWith(ID, n);
  });

  it('reads the current version (null) without ?version=', async () => {
    await call(ID);
    expect(h.text).toHaveBeenCalledWith(ID, null);
  });

  it('answers the RAW title and body exactly as served, with textHash and format', async () => {
    const v = view();
    h.text.mockResolvedValue({ state: 'ok', value: v });
    const res = await call(ID);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    const body = await res.json();
    expect(body.organizationId).toBe('org-test-1');
    expect(body.policy.title).toBe(v.title);
    expect(body.policy.body).toBe(v.body);
    expect(body.policy.textHash).toBe(HASH);
    expect(body.policy.format).toBe('policy-text-1');
    expect(body.policy.versionId).toBe(VERSION_ID);
    expect(body.policy.canAcknowledge).toBe(true);
  });

  it('cannot acknowledge an older version, a retired policy, or one not owed', async () => {
    for (const over of [{ isCurrent: false }, { status: 'retired' }, { owed: false }]) {
      h.text.mockResolvedValue({ state: 'ok', value: view(over) });
      const body = await (await call(ID)).json();
      expect(body.policy.canAcknowledge).toBe(false);
    }
  });

  it("takes the member's acknowledgement time and method from the list row first", async () => {
    h.list.mockResolvedValue({
      state: 'ok',
      value: [
        { policyId: '99999999-9999-4999-8999-999999999999', acknowledgedAt: 'wrong', acknowledgedMethod: 'web' },
        { policyId: ID, acknowledgedAt: '2026-02-02T00:00:00Z', acknowledgedMethod: 'phone' },
      ],
    });
    const body = await (await call(ID)).json();
    expect(body.policy.acknowledgedAt).toBe('2026-02-02T00:00:00Z');
    expect(body.policy.acknowledgedMethod).toBe('phone');
  });

  it('still answers 200 when only the list could not be checked', async () => {
    h.list.mockResolvedValue({ state: 'could_not_check' });
    h.text.mockResolvedValue({
      state: 'ok',
      value: view({ myAcknowledgement: { acknowledgedAt: '2026-03-03T00:00:00Z', method: 'web' } }),
    });
    const res = await call(ID);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.policy.acknowledgedAt).toBe('2026-03-03T00:00:00Z');
    expect(body.policy.acknowledgedMethod).toBe('web');
  });

  it('answers 503 check_failed (retryable) when the policy could not be checked', async () => {
    h.text.mockResolvedValue({ state: 'could_not_check' });
    const res = await call(ID);
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('check_failed');
    expect(body.details).toEqual({ reason: 'could_not_check', retryable: true });
    expect(body.policy).toBeUndefined();
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('answers 404 for a not_found ServiceError', async () => {
    h.text.mockRejectedValue(new ServiceError('not_found', 'No such policy.'));
    const res = await call(ID);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('not_found');
    // Review 8-web S6: the service's answers are private and never stored too.
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });
});
