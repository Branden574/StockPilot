import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Suppliers list route: who it opens for. The page asks the Suppliers
 * module first, then what its sidebar entry asks (suppliers:read), and only
 * then reads the list and the vendor reviews. SuppliersManager is tested on
 * its own; here it is a spy.
 */
const h = vi.hoisted(() => ({
  ctx: { organizationId: 'org-1', userId: 'u-1', role: 'manager' } as Record<string, unknown>,
  moduleEnabled: true,
  list: vi.fn(),
  risk: vi.fn(),
  withContext: vi.fn(),
  manager: vi.fn((_props: Record<string, unknown>) => null),
  unavailable: vi.fn((_props: Record<string, unknown>) => null),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock('@/styles/liquid-glass/pages/ops.css', () => ({}));
vi.mock('@/styles/liquid-glass/pages/po.css', () => ({}));
vi.mock('@/components/suppliers/suppliers-manager', () => ({ SuppliersManager: h.manager }));
vi.mock('@/components/dashboard/module-unavailable', () => ({
  ModuleUnavailable: h.unavailable,
}));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn(async () => h.ctx) }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: h.moduleEnabled, canManage: false })),
}));
vi.mock('@/lib/supplier-risk/list-risk', () => ({ loadSuppliersRiskView: h.risk }));
vi.mock('@/server/services/context', () => ({ withContext: h.withContext }));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: { forCurrentUser: vi.fn(async () => ({ list: h.list })) },
}));

import { effectivePermissions } from '@stockpilot/core';

import SuppliersPage from './page';

type Tree = { type: unknown; props: Record<string, unknown> };

const open = (view?: string) =>
  SuppliersPage({ searchParams: Promise.resolve(view ? { view } : {}) });

beforeEach(() => {
  vi.clearAllMocks();
  h.ctx = { organizationId: 'org-1', userId: 'u-1', role: 'manager' };
  h.moduleEnabled = true;
  h.list.mockResolvedValue([{ id: 'sup-1', name: 'Northwind Paper' }]);
  h.withContext.mockResolvedValue({});
  h.risk.mockResolvedValue(null);
});

describe('Suppliers page: only for a member who holds suppliers:read', () => {
  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s without it is sent to the dashboard, and no supplier or review is read',
    async (role) => {
      h.ctx = {
        organizationId: 'org-1',
        userId: 'u-2',
        role,
        permissions: effectivePermissions(
          role,
          [],
          [{ permission: 'suppliers:read', granted: false }],
        ),
      };
      const err = await open().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(Redirected);
      expect((err as Redirected).to).toBe('/dashboard');
      expect(h.list).not.toHaveBeenCalled();
      expect(h.risk).not.toHaveBeenCalled();
      expect(h.withContext).not.toHaveBeenCalled();
    },
  );

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of their role gets the list',
    async (role) => {
      h.ctx = {
        organizationId: 'org-1',
        userId: 'u-2',
        role,
        permissions: effectivePermissions(role, [], []),
      };
      const page = (await open()) as Tree;
      const manager = page.props.children as Tree;
      expect(manager.type).toBe(h.manager);
      expect(manager.props).toMatchObject({
        view: 'active',
        initial: [expect.objectContaining({ id: 'sup-1', name: 'Northwind Paper' })],
      });
      expect(h.list).toHaveBeenCalledWith({ includeArchived: false });
    },
  );

  it('with the Suppliers module off, the page says so first, as before', async () => {
    h.moduleEnabled = false;
    const page = (await open()) as Tree;
    expect(page.type).toBe(h.unavailable);
    expect(h.list).not.toHaveBeenCalled();
  });
});
