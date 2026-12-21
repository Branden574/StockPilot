import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The New rental item page renders the shared item form for a warehouse. A
// staff member with no warehouse, or one whose warehouse access could not be
// read, sees why instead of the form (B96); before, the page threw while
// rendering and showed the dashboard error card.

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'manager' as 'owner' | 'manager' | 'viewer',
    permissions: undefined as Set<string> | undefined,
  },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
    permissions: ctxHolder.current.permissions,
  })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href, ...rest }, children),
  };
});
vi.mock('@/lib/auth/warehouse', () => ({ forcedWarehouseId: vi.fn(async () => null) }));
// B96: the page asks forcedWarehouseForPage, which answers a staff member with
// no warehouse, or a failed access read, as a sentence instead of throwing.
const pageWarehouse = vi.hoisted(() => ({
  current: { blocked: false, forced: null } as
    | { blocked: false; forced: string | null }
    | { blocked: true; reason: 'none' | 'unreadable'; message: string },
}));
vi.mock('@/lib/auth/page-warehouse', () => ({
  forcedWarehouseForPage: vi.fn(async () => pageWarehouse.current),
}));

vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilter: vi.fn(async () => null) }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: false, canManage: false })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    // Every read this page makes: the org's terminology and the size scales.
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      maybeSingle: async () => ({ data: null }),
      then: (done: (v: { data: unknown[] }) => unknown) => done({ data: [] }),
    };
    return { from: () => chain };
  }),
}));
const { svc } = vi.hoisted(() => ({
  svc: (methods: Record<string, unknown>) => ({ forCurrentUser: async () => methods }),
}));
vi.mock('@/server/services/categories', () => ({
  CategoriesService: svc({ list: async () => [] }),
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: svc({ list: async () => [] }),
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: svc({ listForLookups: async () => [] }),
}));
vi.mock('@/server/services/tags', () => ({ TagsService: svc({ list: async () => [] }) }));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: svc({ listNames: async () => [{ id: 'wh-1', name: 'North DC' }] }),
}));
vi.mock('@/server/services/charters', () => ({ ChartersService: svc({ list: async () => [] }) }));
vi.mock('@/server/services/warehouse-charters', () => ({
  // Re-pinned by fix/charter-picker-s10
  WarehouseChartersService: svc({ listPairsMayPick: async () => ({ pairs: [], capped: false }) }),
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: svc({ getRecentDefaults: async () => null }),
}));
vi.mock('@/server/services/custom-fields', () => ({
  CustomFieldsService: svc({ listDefinitions: async () => [] }),
}));
const { formProps } = vi.hoisted(() => ({ formProps: vi.fn() }));
vi.mock('@/components/inventory/item-form', () => ({
  ItemForm: (props: Record<string, unknown>) => {
    formProps(props);
    return <p data-testid="item-form" />;
  },
}));

import NewRentalItemPage from './page';

beforeEach(() => {
  pageWarehouse.current = { blocked: false, forced: null };
  vi.clearAllMocks();
  ctxHolder.current = { role: 'manager', permissions: undefined };
});

describe('New rental item page', () => {
  it('shows the form, with the way back, for someone who can add here', async () => {
    render(await NewRentalItemPage());
    expect(screen.getByRole('link', { name: '← Back to rental items' })).toHaveAttribute(
      'href',
      '/dashboard/rentals/items',
    );
    expect(screen.getByTestId('item-form')).toBeInTheDocument();
  });

  it('hands a forced warehouse to the form', async () => {
    pageWarehouse.current = { blocked: false, forced: 'wh-1' };
    render(await NewRentalItemPage());
    expect(formProps.mock.calls[0]?.[0]).toMatchObject({ forcedWarehouseId: 'wh-1' });
  });
});

describe('New rental item: staff who cannot add here (B96)', () => {
  it('a staff member with no warehouse sees the no-warehouse sentence and no form', async () => {
    pageWarehouse.current = {
      blocked: true,
      reason: 'none',
      message:
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
    };
    render(await NewRentalItemPage());
    expect(
      screen.getByText(
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'New rental item' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to rental items' })).toBeInTheDocument();
    expect(screen.queryByTestId('item-form')).not.toBeInTheDocument();
  });

  it('a failed access read shows the could-not-check sentence and no form', async () => {
    pageWarehouse.current = {
      blocked: true,
      reason: 'unreadable',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    };
    render(await NewRentalItemPage());
    expect(
      screen.getByText("We couldn't check your warehouse access. Try again in a moment."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('item-form')).not.toBeInTheDocument();
  });
});
