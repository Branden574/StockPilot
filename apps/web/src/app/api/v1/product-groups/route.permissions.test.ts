import { NextRequest } from 'next/server';
import { effectivePermissions, type ModuleId, type Permission } from '@stockpilot/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { ProductGroupsService } from '@/server/services/product-groups';

import { GET as listGroups } from './route';
import { GET as listVariants } from './[id]/variants/route';

/**
 * The two group lists the web count picker reads follow View items or Adjust
 * stock (the page that hosts the picker). Refused members get
 * 403 {"error":"forbidden"} and nothing is read.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/product-groups', () => ({ ProductGroupsService: vi.fn() }));

const GROUP_ID = '11111111-1111-4111-8111-111111111111';
const calls = { list: vi.fn(), rollups: vi.fn(), get: vi.fn(), variants: vi.fn() };

type Role = 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';
const DEFAULT_ROLES: Role[] = ['owner', 'admin', 'manager', 'staff', 'viewer'];

function ctxOf(role: Role, removed: Permission[] = []) {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions: effectivePermissions(
      role,
      [],
      removed.map((permission) => ({ permission, granted: false })),
    ),
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['sports']),
  };
}

const listReq = () => new NextRequest('http://localhost/api/v1/product-groups');
const variantsReq = () => new NextRequest(`http://localhost/api/v1/product-groups/${GROUP_ID}/variants`);
const params = (id = GROUP_ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 });
  calls.list.mockResolvedValue([]);
  calls.rollups.mockResolvedValue(new Map());
  calls.get.mockResolvedValue({ id: GROUP_ID, name: 'Sample group', default_counting_unit: 'each' });
  calls.variants.mockResolvedValue([]);
  vi.mocked(ProductGroupsService).mockImplementation(function (this: object) {
    Object.assign(this, calls);
  } as never);
});

describe('GET /api/v1/product-groups', () => {
  it.each(DEFAULT_ROLES)('the default %s role gets the list as before', async (role) => {
    vi.mocked(withApiContext).mockResolvedValue(ctxOf(role));
    const res = await listGroups(listReq());
    expect(res.status).toBe(200);
    expect(calls.list).toHaveBeenCalled();
  });

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without View items and Adjust stock gets 403 forbidden and nothing is read',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, ['items:read', 'stock:adjust']));
      const res = await listGroups(listReq());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
      expect(calls.list).not.toHaveBeenCalled();
      expect(calls.rollups).not.toHaveBeenCalled();
    },
  );

  it.each([['items:read'], ['stock:adjust']] as const)(
    'a member who lost only %s still gets the list',
    async (lost) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf('staff', [lost]));
      expect((await listGroups(listReq())).status).toBe(200);
    },
  );
});

describe('GET /api/v1/product-groups/[id]/variants', () => {
  it.each(DEFAULT_ROLES)('the default %s role gets the variants as before', async (role) => {
    vi.mocked(withApiContext).mockResolvedValue(ctxOf(role));
    const res = await listVariants(variantsReq(), params());
    expect(res.status).toBe(200);
    expect(calls.variants).toHaveBeenCalledWith(GROUP_ID);
  });

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without View items and Adjust stock gets 403 forbidden and nothing is read',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, ['items:read', 'stock:adjust']));
      const res = await listVariants(variantsReq(), params());
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'forbidden' });
      expect(calls.get).not.toHaveBeenCalled();
      expect(calls.variants).not.toHaveBeenCalled();
    },
  );

  it('a malformed id is still answered 400 before the permission is asked', async () => {
    vi.mocked(withApiContext).mockResolvedValue(ctxOf('staff', ['items:read', 'stock:adjust']));
    const res = await listVariants(variantsReq(), params('not-an-id'));
    expect(res.status).toBe(400);
  });

  it.each([['items:read'], ['stock:adjust']] as const)(
    'a member who lost only %s still gets the variants',
    async (lost) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf('staff', [lost]));
      expect((await listVariants(variantsReq(), params())).status).toBe(200);
    },
  );
});
