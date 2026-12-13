// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Role } from '@stockpilot/core';

/**
 * Each PO imports page (the list, New PO import and the review) asks "Manage
 * purchase orders" itself, as the imports layout does, and reads nothing for
 * a member who does not hold it. The default roles that hold it (owner,
 * admin, manager) get the pages as before.
 */

const session = vi.hoisted(() => ({ ctx: null as unknown }));
const svc = vi.hoisted(() => ({
  list: vi.fn(),
  count: vi.fn(),
  get: vi.fn(),
  forCurrentUser: vi.fn(),
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/dashboard/purchase-orders/imports',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: true, canManage: true })),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => session.ctx),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({ timezone: 'America/Los_Angeles' })),
}));
vi.mock('@/lib/nav-labels', () => ({ effectiveNavLabel: vi.fn(async () => 'PO imports') }));
vi.mock('@/server/services/po-imports', () => ({
  PoImportsService: {
    forCurrentUser: async () => {
      svc.forCurrentUser();
      throw new Error('NOT_READ_FOR_THIS_TEST');
    },
  },
}));
vi.mock('@/components/po-imports/po-scan-form', () => ({ PoScanForm: () => <p>scan form</p> }));
vi.mock('@/components/po-imports/po-upload-form', () => ({ PoUploadForm: () => <p>upload form</p> }));
vi.mock('@/server/services/categories', () => ({ CategoriesService: class {} }));
vi.mock('@/server/services/charters', () => ({ ChartersService: class {} }));
vi.mock('@/server/services/inventory', () => ({ InventoryService: class {} }));
vi.mock('@/server/services/locations', () => ({ LocationsService: class {} }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: class {} }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: class {} }));

import ListPage from './page';
import ReviewPage from './[id]/page';
import NewPage from './new/page';

const ID = '00000000-0000-4000-8000-0000000000a1';

function as(role: Role, withoutManage = false) {
  session.ctx = {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions: effectivePermissions(
      role,
      withoutManage ? [{ permission: 'purchase_orders:manage' as const, granted: false }] : [],
    ),
  };
}

const pages = {
  list: async () => ListPage({ searchParams: Promise.resolve({}) }),
  new: async () => NewPage(),
  review: async () => ReviewPage({ params: Promise.resolve({ id: ID }) }),
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(Object.entries(pages))('PO imports %s page', (_name, run) => {
  it.each(['admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s without "Manage purchase orders" gets the manager-only panel and nothing is read',
    async (role) => {
      as(role, true);
      render(await run());
      expect(
        screen.getByRole('heading', { level: 1, name: 'PO imports are manager-only' }),
      ).toBeInTheDocument();
      expect(svc.forCurrentUser).not.toHaveBeenCalled();
    },
  );

  it.each(['staff', 'viewer'] as const)('a default %s gets the panel too', async (role) => {
    as(role);
    render(await run());
    expect(screen.getByText('PO imports are manager-only')).toBeInTheDocument();
  });
});

describe('PO imports: the roles that hold the permission are not turned away', () => {
  it.each(['owner', 'admin', 'manager'] as const)('%s: New PO import renders its forms', async (role) => {
    as(role);
    render(await pages.new());
    expect(screen.getByText('scan form')).toBeInTheDocument();
    expect(screen.queryByText('PO imports are manager-only')).toBeNull();
  });

  it.each(['list', 'review'] as const)('owner: the %s page goes on to read', async (name) => {
    as('owner');
    await pages[name]().catch(() => undefined);
    expect(svc.forCurrentUser).toHaveBeenCalled();
  });
});

describe('every page under purchase-orders/imports asks the permission itself', () => {
  function pageFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? pageFiles(path.join(dir, e.name))
        : e.name === 'page.tsx'
          ? [path.join(dir, e.name)]
          : [],
    );
  }

  it('finds the three pages, and each asks purchase_orders:manage and draws the panel', () => {
    const files = pageFiles(__dirname);
    expect(files.length).toBe(3);
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).toContain("if (!can(ctx, 'purchase_orders:manage')) return <PoImportsAccessDenied />;");
    }
  });
});
