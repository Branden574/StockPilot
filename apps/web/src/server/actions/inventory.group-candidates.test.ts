import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission } from '@stockpilot/core';

/**
 * findGroupCandidatesAction asks View items, Add items or Edit items (the
 * permissions of the pages that render the item form). A member who holds
 * none gets the standard permission refusal and nothing is read.
 */

const h = vi.hoisted(() => ({ withContext: vi.fn(), candidates: vi.fn() }));

vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return { ...actual, withContext: h.withContext };
});
vi.mock('@/server/services/product-groups', () => ({
  ProductGroupsService: {
    forCurrentUser: vi.fn(async () => ({ candidates: h.candidates })),
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { findGroupCandidatesAction } from './inventory';

type Role = 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';
const INPUT = { subcategoryKey: 'sample' };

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
    mfaRequired: false,
    mfaSatisfied: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.candidates.mockResolvedValue([{ id: 'g-1', name: 'Sample group' }]);
});

describe('findGroupCandidatesAction', () => {
  it.each(['owner', 'admin', 'manager', 'staff', 'viewer'] as const)(
    'the default %s role gets the candidates as before',
    async (role) => {
      h.withContext.mockResolvedValue(ctxOf(role));
      const r = await findGroupCandidatesAction(INPUT);
      expect(r.ok).toBe(true);
      expect(h.candidates).toHaveBeenCalled();
    },
  );

  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without View items, Add items and Edit items is refused and nothing is read',
    async (role) => {
      h.withContext.mockResolvedValue(ctxOf(role, ['items:read', 'items:create', 'items:update']));
      const r = await findGroupCandidatesAction(INPUT);
      expect(r.ok).toBe(false);
      expect(h.candidates).not.toHaveBeenCalled();
    },
  );

  it.each([['items:read'], ['items:create'], ['items:update']] as const)(
    'a member holding only %s is not refused',
    async (keep) => {
      const all: Permission[] = ['items:read', 'items:create', 'items:update'];
      h.withContext.mockResolvedValue(
        ctxOf('staff', all.filter((p) => p !== keep)),
      );
      expect((await findGroupCandidatesAction(INPUT)).ok).toBe(true);
    },
  );
});
