import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The New book page in the redesign (P4.A1, matrix W-BK-04): the shared page
// header and one form card, the items:create gate, and two Stage 1 defects:
//  - D3: the Books scan shortcut's "Create new book" sends ?isbn=, which this
//    page never read, so the scanned ISBN had to be typed in again;
//  - D16: the page had no tab title of its own.

const ctxHolder = vi.hoisted(() => ({
  current: { role: 'manager' as 'owner' | 'manager' | 'viewer' },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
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
// B27: the page's Sports facts, per test (the switch, the categories and the
// row's own variant values).
const sports = vi.hoisted(() => ({
  on: false,
  categories: [] as Array<Record<string, unknown>>,
  row: {} as Record<string, unknown>,
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (module: string) => ({
    enabled: module === 'sports' && sports.on,
    canManage: false,
  })),
}));
vi.mock('@/server/loaders/item-form-sports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/loaders/item-form-sports')>()),
  loadItemFormSizeScales: vi.fn(async () => ({
    sizeScales: { 'scale-1': [{ value: 'M', isHalf: false }] },
    sizeScaleSystems: { 'scale-1': null },
  })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
    }),
  })),
}));
const { svc } = vi.hoisted(() => ({
  svc: (methods: Record<string, unknown>) => ({ forCurrentUser: async () => methods }),
}));
vi.mock('@/server/services/categories', () => ({
  CategoriesService: svc({ list: async () => sports.categories }),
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

import NewBookPage, { metadata } from './page';

const page = (isbn?: string | string[]) =>
  NewBookPage({ searchParams: Promise.resolve(isbn === undefined ? {} : { isbn }) });

beforeEach(() => {
  pageWarehouse.current = { blocked: false, forced: null };
  vi.clearAllMocks();
  ctxHolder.current = { role: 'manager' };
  sports.on = false;
  sports.categories = [];
  sports.row = {};
});

describe('New book page', () => {
  it('has a tab title of its own (D16)', () => {
    expect(metadata.title).toBe('New book');
  });

  it('keeps the way back, the heading, its sentence and the Book details card around the form', async () => {
    render(await page());
    expect(screen.getByRole('link', { name: '← Back to books' })).toHaveAttribute(
      'href',
      '/dashboard/books',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'New book' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Books are tracked alongside regular inventory but live on their own tab. Title, ISBN, author, qty.',
      ),
    ).toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'Book details' });
    expect(card).toContainElement(screen.getByTestId('item-form'));
    expect(formProps).toHaveBeenCalledWith(expect.objectContaining({ itemType: 'book' }));
  });

  it('fills the ISBN a scan link hands it (D3)', async () => {
    render(await page(' 9780140283334 '));
    expect(formProps.mock.calls[0]![0]).toMatchObject({
      defaults: { warehouseId: null, primaryLocationId: null, barcode: '9780140283334' },
    });
  });

  it('leaves the ISBN empty with no link value, a repeated one or an over-long one', async () => {
    for (const value of [undefined, '   ', ['978', '979'], 'x'.repeat(129)]) {
      formProps.mockClear();
      render(await page(value));
      const defaults = (formProps.mock.calls[0]![0] as { defaults: Record<string, unknown> })
        .defaults;
      expect(defaults).not.toHaveProperty('barcode');
    }
  });

  // B27: a book saved under a Sports category is refused without the size the
  // category requires, and this page passed only each category's name, so the
  // form showed no Size box to give it in.
  it("hands the form the categories' sports columns, the size scales and the Sports switch", async () => {
    sports.on = true;
    sports.categories = [
      {
        id: 'cat-j',
        name: 'Jerseys',
        supports_sizes: true,
        parent_id: null,
        tracking_mode: 'NUMBERED_VARIANT',
        sports_subcategory_key: 'jerseys',
        size_scale_id: 'scale-1',
        tracking_profile: null,
      },
    ];
    render(await page());
    const props = formProps.mock.calls[0]![0] as Record<string, unknown>;
    expect(props.sportsEnabled).toBe(true);
    expect(props.categories).toEqual([
      expect.objectContaining({
        id: 'cat-j',
        sports_subcategory_key: 'jerseys',
        tracking_mode: 'NUMBERED_VARIANT',
        size_scale_id: 'scale-1',
      }),
    ]);
    expect(props.sizeScales).toEqual({ 'scale-1': [{ value: 'M', isHalf: false }] });
    expect(props.sizeScaleSystems).toEqual({ 'scale-1': null });
  });

  it('still sends a viewer back to the books list', async () => {
    ctxHolder.current = { role: 'viewer' };
    await expect(page()).rejects.toThrow('redirect:/dashboard/books');
  });
});

describe('New book: staff who cannot add here (B96)', () => {
  it('a staff member with no warehouse sees the no-warehouse sentence and no form', async () => {
    pageWarehouse.current = {
      blocked: true,
      reason: 'none',
      message:
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
    };
    render(await page());
    expect(
      screen.getByText(
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'New book' })).toBeInTheDocument();
    expect(screen.queryByTestId('item-form')).not.toBeInTheDocument();
  });

  it('a failed access read shows the could-not-check sentence and no form', async () => {
    pageWarehouse.current = {
      blocked: true,
      reason: 'unreadable',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    };
    render(await page());
    expect(
      screen.getByText("We couldn't check your warehouse access. Try again in a moment."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('item-form')).not.toBeInTheDocument();
  });
});
