import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  withApiContext: vi.fn(),
  checkRateLimit: vi.fn(),
  acknowledge: vi.fn(),
  ctor: vi.fn(),
}));

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: h.withApiContext }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: h.checkRateLimit }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: vi.fn(function (ctx: unknown) {
    h.ctor(ctx);
    return { acknowledge: h.acknowledge };
  }),
}));

import { ServiceError } from '@/server/services/context';

import { POST } from './route';

const CTX = { organizationId: 'org-test-1', userId: 'user-test-1' };
const ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const HASH = 'c'.repeat(64);

/**
 * A phone session sends its token as `Authorization: Bearer` (withApiContext's
 * Bearer path); a browser sends its session cookie and no Authorization. The
 * context itself is faked here: what the route reads of the kind of session is
 * the request's own header, the same test withApiContext makes.
 */
type Via = 'phone' | 'cookie';
const post = (raw: string | undefined, id = ID, via: Via = 'phone') =>
  POST(
    new NextRequest(`https://app.example.com/api/v1/policies/${id}/acknowledge`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(via === 'phone'
          ? { Authorization: 'Bearer test-token-not-real' }
          : { Cookie: 'sb-example-auth-token=not-real', Origin: 'https://app.example.com' }),
      },
      body: raw,
    }),
    { params: Promise.resolve({ id }) },
  );
const postJson = (body: unknown, id = ID, via: Via = 'phone') => post(JSON.stringify(body), id, via);
/** What the phone sends: the two values that came with the words, and its own check's result. */
const valid = () => ({ versionId: VERSION_ID, textHash: HASH, cannotShowEveryCharacter: false });

beforeEach(() => {
  for (const f of Object.values(h)) f.mockReset();
  h.withApiContext.mockResolvedValue(CTX);
  h.checkRateLimit.mockResolvedValue({ allowed: true, resetAt: Date.now() + 60_000 });
  h.acknowledge.mockResolvedValue({ versionId: VERSION_ID, method: 'phone', already: false });
});

describe('POST /api/v1/policies/[id]/acknowledge', () => {
  it('answers 401 when signed out, without a rate-limit slot or a service call', async () => {
    h.withApiContext.mockResolvedValue(null);
    const res = await postJson(valid());
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.checkRateLimit).not.toHaveBeenCalled();
    expect(h.ctor).not.toHaveBeenCalled();
  });

  it('answers 400 for a malformed policy id and calls no service', async () => {
    const res = await postJson(valid(), 'nope');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(h.ctor).not.toHaveBeenCalled();
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After when rate limited, keyed on the member', async () => {
    h.checkRateLimit.mockResolvedValue({ allowed: false, resetAt: Date.now() + 20_000 });
    const res = await postJson(valid());
    expect(res.status).toBe(429);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect((await res.json()).error).toBe('rate_limited');
    expect(h.checkRateLimit).toHaveBeenCalledWith('policy-ack:user-test-1', 30, 60_000);
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it('answers 400 for invalid JSON and calls no service', async () => {
    const res = await post('{not json');
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it('answers 400 for an empty body', async () => {
    const res = await post(undefined);
    expect(res.status).toBe(400);
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it.each([
    ['an extra key', { ...valid(), method: 'web' }],
    ['a bad version uuid', { ...valid(), versionId: 'not-a-uuid' }],
    ['a short hash', { ...valid(), textHash: 'abc123' }],
    ['an upper-case hash', { ...valid(), textHash: 'C'.repeat(64) }],
    ['a 65-char hash', { ...valid(), textHash: 'c'.repeat(65) }],
    ['a missing hash', { versionId: VERSION_ID }],
    ['a missing version id', { textHash: HASH }],
    ['an array', [valid()]],
    ['null', null],
  ])('answers 400 for %s and calls no service', async (_name, body) => {
    const res = await postJson(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(h.ctor).not.toHaveBeenCalled();
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it("a phone (Bearer) session: method 'phone', the posted version id and hash, and the device's own check", async () => {
    const res = await postJson(valid());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.ctor).toHaveBeenCalledWith(CTX);
    expect(h.acknowledge).toHaveBeenCalledTimes(1);
    expect(h.acknowledge).toHaveBeenCalledWith({
      policyId: ID,
      versionId: VERSION_ID,
      textHash: HASH,
      method: 'phone',
      deviceCannotShowEveryCharacter: false,
    });
    expect(await res.json()).toEqual({
      acknowledgement: { versionId: VERSION_ID, method: 'phone', already: false },
    });
  });

  // Review 8-web S1: the method follows the kind of session the SERVER saw,
  // never a value the client sends. A browser's cookie session posting here is
  // recorded 'web', and the service applies the website's own rule to it (it
  // refuses words this server's reader cannot show whole).
  it("a cookie (browser) session is recorded 'web', whatever it sends", async () => {
    const res = await postJson({ versionId: VERSION_ID, textHash: HASH }, ID, 'cookie');
    expect(res.status).toBe(200);
    expect(h.acknowledge).toHaveBeenCalledWith({
      policyId: ID,
      versionId: VERSION_ID,
      textHash: HASH,
      method: 'web',
      deviceCannotShowEveryCharacter: undefined,
    });
    h.acknowledge.mockClear();
    // A cookie session that sends the phone's field is still the website.
    await postJson(valid(), ID, 'cookie');
    expect(h.acknowledge).toHaveBeenCalledWith(expect.objectContaining({ method: 'web' }));
  });

  it('a cookie session refused by the website\'s rule answers 409 cannot_show_all', async () => {
    h.acknowledge.mockRejectedValue(
      new ServiceError('conflict', 'This page cannot show every character.', { reason: 'cannot_show_all' }),
    );
    const res = await postJson({ versionId: VERSION_ID, textHash: HASH }, ID, 'cookie');
    expect(res.status).toBe(409);
    expect((await res.json()).details).toEqual({ reason: 'cannot_show_all' });
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it("a phone session must send the device's check: missing is 400, and nothing is recorded", async () => {
    const res = await postJson({ versionId: VERSION_ID, textHash: HASH });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(h.acknowledge).not.toHaveBeenCalled();
  });

  it("a phone session whose device cannot show every character: the service is told so (and refuses)", async () => {
    h.acknowledge.mockRejectedValue(
      new ServiceError('conflict', 'This device cannot show every character.', { reason: 'cannot_show_all' }),
    );
    const res = await postJson({ ...valid(), cannotShowEveryCharacter: true });
    expect(h.acknowledge).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'phone', deviceCannotShowEveryCharacter: true }),
    );
    expect(res.status).toBe(409);
  });

  it.each([['a string', 'false'], ['a number', 0], ['null', null]])(
    'the device\'s check as %s is 400',
    async (_label, value) => {
      const res = await postJson({ ...valid(), cannotShowEveryCharacter: value });
      expect(res.status).toBe(400);
      expect(h.acknowledge).not.toHaveBeenCalled();
    },
  );

  // Review 8-web S6: the service's own refusals are private and never stored too.
  it.each([
    ['403', new ServiceError('forbidden', 'No.', { reason: 'policy_act_as_read_only' }), 403],
    ['404', new ServiceError('not_found', 'No such policy.', { reason: 'policy_not_allowed' }), 404],
    ['409', new ServiceError('conflict', 'Reload.', { refusal: 'policy_text_changed', reload: true }), 409],
    ['500', new Error('boom'), 500],
  ])('a %s from the service is marked private, no-store', async (_label, err, status) => {
    h.acknowledge.mockRejectedValue(err);
    const res = await postJson(valid());
    expect(res.status).toBe(status);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('answers a repeat (already true) with 200', async () => {
    h.acknowledge.mockResolvedValue({ versionId: VERSION_ID, method: 'web', already: true });
    const res = await postJson(valid());
    expect(res.status).toBe(200);
    expect((await res.json()).acknowledgement.already).toBe(true);
  });

  it('answers 403 with the aal2_required reason for a forbidden ServiceError', async () => {
    h.acknowledge.mockRejectedValue(
      new ServiceError('forbidden', 'Confirm your sign-in first.', { reason: 'aal2_required' }),
    );
    const res = await postJson(valid());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('forbidden');
    expect(body.details).toEqual({ reason: 'aal2_required' });
  });

  it('answers 409 with reload for a conflict', async () => {
    h.acknowledge.mockRejectedValue(
      new ServiceError('conflict', 'The words changed.', {
        refusal: 'policy_text_changed',
        reload: true,
      }),
    );
    const res = await postJson(valid());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('conflict');
    expect(body.details).toEqual({ refusal: 'policy_text_changed', reload: true });
  });

  it('answers 404 for a not_found ServiceError', async () => {
    h.acknowledge.mockRejectedValue(new ServiceError('not_found', 'No such policy.', { reason: 'policy_not_allowed' }));
    const res = await postJson(valid());
    expect(res.status).toBe(404);
  });

  it('answers an unknown failure as 500 without its text', async () => {
    h.acknowledge.mockRejectedValue(new Error('constraint org_policy_acks_pkey leaked'));
    const res = await postJson(valid());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('org_policy_acks_pkey');
  });
});
