import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission, type Role } from '@stockpilot/core';

/**
 * The organization's own settings (labels, PO terms, time zone, name) are
 * changed by an owner or admin who also holds organization:update ("Edit
 * organization details"), as the warehouse and charter writers ask. The
 * refusal comes before the organization row is read or written.
 */

const h = vi.hoisted(() => ({
  role: 'owner' as string,
  permissions: undefined as Set<string> | undefined,
  reads: vi.fn(),
  writes: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => {
      h.reads();
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.update = (v: unknown) => {
        h.writes(v);
        return chain;
      };
      chain.maybeSingle = async () => ({ data: { id: 'org-1' }, error: null });
      return chain;
    },
  })),
}));

vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
  insertAuditRowReported: vi.fn(async () => undefined),
}));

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
      supabase: {},
      mfaRequired: false,
      mfaSatisfied: true,
    })),
  };
});

import {
  renameOrganizationAction,
  updateOrgPoTermsAction,
  updateOrgTimezoneAction,
  updateTerminologyAction,
} from './organization';

const TERMINOLOGY = {
  charter_singular: 'Group',
  charter_plural: 'Groups',
  warehouse_singular: 'Site',
  warehouse_plural: 'Sites',
};

const ACTIONS: Array<[string, () => Promise<{ ok: boolean; error?: { code: string } }>]> = [
  ['updateTerminologyAction', () => updateTerminologyAction(TERMINOLOGY as never)],
  ['updateOrgPoTermsAction', () => updateOrgPoTermsAction({ poTerms: 'Net 30' } as never)],
  ['updateOrgTimezoneAction', () => updateOrgTimezoneAction({ timezone: 'America/Chicago' } as never)],
  ['renameOrganizationAction', () => renameOrganizationAction({ name: 'Example Org' })],
];

function as(role: Role, overrides: Array<{ permission: Permission; granted: boolean }> = []) {
  h.role = role;
  h.permissions = effectivePermissions(role, overrides);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(ACTIONS)('%s asks organization:update', (_name, run) => {
  it.each(['owner', 'admin'] as const)('the default %s role still saves', async (role) => {
    as(role);
    const r = await run();
    expect(r.ok).toBe(true);
    expect(h.writes).toHaveBeenCalled();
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
    expect(h.writes).not.toHaveBeenCalled();
  });
});
