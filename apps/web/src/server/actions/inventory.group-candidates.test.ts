import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions } from '@stockpilot/core';

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));

const candidates = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/product-groups', () => ({
  ProductGroupsService: class {
    static async forCurrentUser() {
      return new this();
    }
    candidates(...args: unknown[]) {
      return candidates(...args);
    }
  },
}));

const ctxHolder = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(async () => ctxHolder.ctx),
}));

import { findGroupCandidatesAction } from './inventory';

/**
 * The group suggestions on the item form follow the View items permission, as
 * the Items page does.
 */

type Role = 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';
function setCtx(role: Role, withoutRead: boolean) {
  ctxHolder.ctx = {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions: effectivePermissions(
      role,
      [],
      withoutRead ? [{ permission: 'items:read' as const, granted: false }] : [],
    ),
    mfaRequired: false,
    mfaSatisfied: true,
  };
}

const INPUT = { subcategoryKey: 'jerseys', brand: 'Acme' };

describe('findGroupCandidatesAction asks items:read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    candidates.mockResolvedValue([{ id: 'g-1', name: 'Group One', extra: 1 }]);
  });

  it.each(['owner', 'admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of the role gets the suggestions',
    async (role) => {
      setCtx(role, false);
      const res = await findGroupCandidatesAction(INPUT);
      expect(res).toEqual({ ok: true, data: [{ id: 'g-1', name: 'Group One' }] });
    },
  );

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without items:read is refused and nothing is read',
    async (role) => {
      setCtx(role, true);
      const res = await findGroupCandidatesAction(INPUT);
      expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(candidates).not.toHaveBeenCalled();
    },
  );
});
