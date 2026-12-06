import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NextResponse } from 'next/server';

const h = vi.hoisted(() => ({
  read: vi.fn(),
  list: vi.fn(),
  ctor: vi.fn(),
}));

vi.mock('@/server/lib/api-read-context', () => ({ apiReadContext: h.read }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/policies', () => ({
  PolicyMemberService: vi.fn(function (ctx: unknown) {
    h.ctor(ctx);
    return { list: h.list };
  }),
}));

import { ServiceError } from '@/server/services/context';

import { GET } from './route';

const CTX = { organizationId: 'org-test-1', userId: 'user-test-1' };
const POLICY_A = '11111111-1111-4111-8111-111111111111';
const POLICY_B = '22222222-2222-4222-8222-222222222222';

function row(over: Record<string, unknown> = {}) {
  return {
    policyId: POLICY_A,
    kind: 'acceptable_use',
    status: 'published',
    title: 'Test Policy Alpha',
    versionId: '33333333-3333-4333-8333-333333333333',
    versionNumber: 2,
    needsAcknowledgement: true,
    publishedAt: '2026-01-01T00:00:00Z',
    roundPublishedAt: '2026-01-01T00:00:00Z',
    textHash: 'a'.repeat(64),
    acknowledged: false,
    owed: true,
    acknowledgedAt: null,
    acknowledgedVersionNumber: null,
    acknowledgedMethod: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    myAcknowledgements: [],
    ...over,
  };
}

const req = () => new Request('https://app.example.com/api/v1/policies');

beforeEach(() => {
  h.read.mockReset();
  h.list.mockReset();
  h.ctor.mockReset();
  h.read.mockResolvedValue({ ctx: CTX });
});

describe('GET /api/v1/policies', () => {
  it('answers 401 when signed out and reads nothing', async () => {
    h.read.mockResolvedValue({ ctx: null });
    const res = await GET(req());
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
    const res = await GET(req());
    expect(res).toBe(response);
    expect(res.status).toBe(403);
    expect(h.ctor).not.toHaveBeenCalled();
  });

  it('answers 503 check_failed (retryable), never an empty list, when the list could not be checked', async () => {
    h.list.mockResolvedValue({ state: 'could_not_check' });
    const res = await GET(req());
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('check_failed');
    expect(body.details).toEqual({ reason: 'could_not_check', retryable: true });
    expect(body.policies).toBeUndefined();
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('omits versionId and textHash, counts owedCount, keeps owed first order given', async () => {
    h.list.mockResolvedValue({
      state: 'ok',
      value: [
        row(),
        row({ policyId: POLICY_B, title: 'Test Policy Beta', owed: false, acknowledged: true }),
        row({ policyId: '44444444-4444-4444-8444-444444444444', owed: true }),
      ],
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(h.ctor).toHaveBeenCalledWith(CTX);
    const body = await res.json();
    expect(body.organizationId).toBe('org-test-1');
    expect(body.owedCount).toBe(2);
    expect(body.policies).toHaveLength(3);
    expect(body.policies.map((p: { policyId: string }) => p.policyId)[1]).toBe(POLICY_B);
    for (const p of body.policies) {
      expect(p).not.toHaveProperty('versionId');
      expect(p).not.toHaveProperty('textHash');
      expect(p).not.toHaveProperty('myAcknowledgements');
      expect(p).not.toHaveProperty('roundPublishedAt');
    }
    expect(body.policies[0]).toMatchObject({ title: 'Test Policy Alpha', versionNumber: 2, owed: true });
  });

  it('answers an empty but checked list as 200 with owedCount 0', async () => {
    h.list.mockResolvedValue({ state: 'ok', value: [] });
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ organizationId: 'org-test-1', owedCount: 0, policies: [] });
  });

  it('maps a ServiceError to its status and keeps its code', async () => {
    h.list.mockRejectedValue(new ServiceError('forbidden', 'Not yours.', { reason: 'aal2_required' }));
    const res = await GET(req());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('forbidden');
    expect(body.details).toEqual({ reason: 'aal2_required' });
    // Review 8-web S6: the service's answers are private and never stored too.
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('answers a thrown unknown error as 500 with a fixed sentence', async () => {
    h.list.mockRejectedValue(new Error('relation org_policies secret detail'));
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret detail');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  });
});
