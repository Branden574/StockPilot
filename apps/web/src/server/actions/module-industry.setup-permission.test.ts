import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission, type Role } from '@stockpilot/core';

/**
 * Turning modules on or off and applying an industry template are done by an
 * owner or admin who also holds organization:update ("Edit organization
 * details"), as the database rules on the module rows ask. The refusal comes
 * after the sign-in, authenticator and role checks, and before anything is read
 * or written.
 */

const h = vi.hoisted(() => ({
  role: 'owner' as string,
  permissions: undefined as Set<string> | undefined,
  reads: vi.fn(),
  writes: vi.fn(),
  mfaRequired: false,
  mfaSatisfied: true,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
}));

function chainFor() {
  h.reads();
  const result = { data: [], error: null };
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.single = async () => ({ data: null, error: null });
  chain.upsert = (v: unknown) => {
    h.writes(v);
    return chain;
  };
  chain.update = (v: unknown) => {
    h.writes(v);
    return chain;
  };
  chain.then = (resolve: (v: unknown) => unknown) => resolve(result);
  return chain;
}

const supabase = {
  from: () => chainFor(),
  rpc: () => {
    h.reads();
    h.writes('rpc');
    return Promise.resolve({ data: null, error: null });
  },
};

vi.mock('@/server/services/context', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/context')>(
    '@/server/services/context',
  );
  return {
    ...actual,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'user-1',
      role: h.role,
      permissions: h.permissions,
      supabase,
      mfaRequired: h.mfaRequired,
      mfaSatisfied: h.mfaSatisfied,
      enabledModules: new Set(),
    })),
  };
});

import { applyIndustryPackAction } from './industry-pack';
import { setModuleEnabledAction } from './module-settings';

type Result = { ok: boolean; error?: { code: string; message?: string } };

const ACTIONS: Array<[string, () => Promise<Result>]> = [
  ['setModuleEnabledAction', () => setModuleEnabledAction({ moduleId: 'purchase_orders', enabled: true } as never)],
  ['applyIndustryPackAction', () => applyIndustryPackAction({ pack: 'distribution' } as never)],
];

function as(role: Role, overrides: Array<{ permission: Permission; granted: boolean }> = []) {
  h.role = role;
  h.permissions = effectivePermissions(role, overrides);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.mfaRequired = false;
  h.mfaSatisfied = true;
});

describe.each(ACTIONS)('%s asks organization:update', (_name, run) => {
  it.each(['owner', 'admin'] as const)('the default %s role still goes ahead', async (role) => {
    as(role);
    await run();
    expect(h.reads).toHaveBeenCalled();
  });

  it.each(['manager', 'staff', 'viewer'] as const)(
    'the default %s role is refused, nothing read or written',
    async (role) => {
      as(role);
      const r = await run();
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('forbidden');
      expect(h.reads).not.toHaveBeenCalled();
      expect(h.writes).not.toHaveBeenCalled();
    },
  );

  it('an admin whose role lost organization:update is refused, nothing read or written', async () => {
    as('admin', [{ permission: 'organization:update', granted: false }]);
    const r = await run();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('forbidden');
    expect(h.reads).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
  });

  it('an admin whose own organization:update was removed is refused, nothing read or written', async () => {
    h.role = 'admin';
    const held = new Set(effectivePermissions('admin'));
    held.delete('organization:update');
    h.permissions = held;
    const r = await run();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('forbidden');
    expect(h.reads).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
  });

  it('a manager granted organization:update is still refused (the role floor)', async () => {
    as('manager', [{ permission: 'organization:update', granted: true }]);
    const r = await run();
    expect(r.ok).toBe(false);
    expect(h.reads).not.toHaveBeenCalled();
    expect(h.writes).not.toHaveBeenCalled();
  });

  it('the authenticator answer still comes first for an admin without the permission', async () => {
    as('admin', [{ permission: 'organization:update', granted: false }]);
    h.mfaRequired = true;
    h.mfaSatisfied = false;
    const r = await run();
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/Multi-factor/);
    expect(h.reads).not.toHaveBeenCalled();
  });
});
