import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ProductGroupsService } from '@/server/services/product-groups';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { GET as listGroups } from './route';
import { GET as listVariants } from './[id]/variants/route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));
vi.mock('@/server/services/product-groups', () => ({ ProductGroupsService: vi.fn() }));

/**
 * The product group lists the phone's pickers read follow the View items
 * permission, as the Items page does.
 */

const GROUP = '22222222-2222-4222-8222-222222222222';
type Role = 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';

function ctxOf(role: Role, withoutRead: boolean) {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions: effectivePermissions(
      role,
      [],
      withoutRead ? [{ permission: 'items:read' as const, granted: false }] : [],
    ),
    supabase: makeSupabaseStub({}).client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['inventory', 'sports']),
  };
}

const listReq = () =>
  new Request('https://test.local/api/v1/product-groups') as unknown as Parameters<typeof listGroups>[0];
const variantsReq = () =>
  new Request(`https://test.local/api/v1/product-groups/${GROUP}/variants`) as unknown as Parameters<
    typeof listVariants
  >[0];
const variantsArgs = { params: Promise.resolve({ id: GROUP }) };

const serviceCalls = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ProductGroupsService).mockImplementation(
    function () {
      return {
        list: async () => (serviceCalls('list'), []),
        rollups: async () => (serviceCalls('rollups'), new Map()),
        get: async () => (serviceCalls('get'), { id: GROUP, name: 'Group', default_counting_unit: 'each' }),
        variants: async () => (serviceCalls('variants'), []),
      } as never;
    },
  );
});

describe('the product group lists ask items:read', () => {
  it.each(['owner', 'admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of the role gets both lists',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, false));
      expect((await listGroups(listReq())).status).toBe(200);
      expect((await listVariants(variantsReq(), variantsArgs)).status).toBe(200);
    },
  );

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without items:read gets 403 forbidden from both, and nothing is read',
    async (role) => {
      vi.mocked(withApiContext).mockResolvedValue(ctxOf(role, true));
      for (const res of [await listGroups(listReq()), await listVariants(variantsReq(), variantsArgs)]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'forbidden' });
      }
      expect(serviceCalls).not.toHaveBeenCalled();
    },
  );
});
