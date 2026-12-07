import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ServiceError } from '@/server/services/context';
import { MaintenanceShareLinksService } from '@/server/services/maintenance-share-links';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/server/services/maintenance-share-links', () => ({ MaintenanceShareLinksService: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

const REQUEST_ID = '11111111-1111-1111-1111-111111111111';
const URL_ = `https://stockpilotusa.com/m/${'d'.repeat(64)}`;

const ensureDraftLink = vi.fn();
const issueLink = vi.fn();

function buildCtx() {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'staff' as const,
    permissions: undefined,
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['maintenance_requests']),
  };
}

function postReq(id: string) {
  return new NextRequest(`http://localhost/api/v1/maintenance-requests/${id}/draft-link`, { method: 'POST' });
}

const params = (id: string) => Promise.resolve({ id });

beforeEach(() => {
  vi.clearAllMocks();
  ensureDraftLink.mockReset();
  issueLink.mockReset();
  vi.mocked(MaintenanceShareLinksService).mockImplementation(function () {
    return { ensureDraftLink, issueLink } as unknown as InstanceType<typeof MaintenanceShareLinksService>;
  });
});

describe('POST /api/v1/maintenance-requests/[id]/draft-link', () => {
  it('401 with no context, nothing asked', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await POST(postReq(REQUEST_ID), { params: params(REQUEST_ID) });
    expect(res.status).toBe(401);
    expect(ensureDraftLink).not.toHaveBeenCalled();
  });

  it('400 for a malformed id, nothing asked', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx() as never);
    const res = await POST(postReq('nope'), { params: params('nope') });
    expect(res.status).toBe(400);
    expect(ensureDraftLink).not.toHaveBeenCalled();
  });

  it('answers { url, expiresAt } from the draft path (never the explicit one), no token field, no-store', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx() as never);
    ensureDraftLink.mockResolvedValueOnce({ token: 'd'.repeat(64), url: URL_, expiresAt: '2027-06-01T00:00:00.000Z' });
    const res = await POST(postReq(REQUEST_ID), { params: params(REQUEST_ID) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({ url: URL_, expiresAt: '2027-06-01T00:00:00.000Z' });
    expect(ensureDraftLink).toHaveBeenCalledWith(REQUEST_ID);
    expect(issueLink).not.toHaveBeenCalled();
  });

  it('no link (share links off, no photo, a manager revoked it): { url: null }, still no-store', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx() as never);
    ensureDraftLink.mockResolvedValueOnce(null);
    const res = await POST(postReq(REQUEST_ID), { params: params(REQUEST_ID) });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ url: null, expiresAt: null });
  });

  it.each([
    ['forbidden', 403],
    ['not_found', 404],
  ] as const)('passes a %s ServiceError through as %i (no route-level widening)', async (code, status) => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx() as never);
    ensureDraftLink.mockRejectedValueOnce(new ServiceError(code, 'refused'));
    const res = await POST(postReq(REQUEST_ID), { params: params(REQUEST_ID) });
    expect(res.status).toBe(status);
  });
});
