import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission } from '@stockpilot/core';

// The Edit item page in the redesign (P4.A1, matrix W-IT-03): the shared page
// header with the way back, one form card titled with the record's name, the
// items:update gate and the not-found page, and a tab title of its own
// (CONFLICTS D16: the page had none).

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'manager' as 'owner' | 'admin' | 'manager' | 'viewer',
    permissions: undefined as ReadonlySet<Permission> | undefined,
  },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
    ...(ctxHolder.current.permissions ? { permissions: ctxHolder.current.permissions } : {}),
  })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('not-found');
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
vi.mock('@/lib/auth/page-warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/page-warehouse')>()),
  forcedWarehouseForPage: vi.fn(async () => pageWarehouse.current),
}));

vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilter: vi.fn(async () => null) }));
// B27: the page's Sports facts, per test (the switch, the categories, the
// scales and the row's own variant values).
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
vi.mock('@/server/services/tags', () => ({
  TagsService: svc({ list: async () => [], listForItem: async () => [] }),
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: svc({ listNames: async () => [{ id: 'wh-1', name: 'North DC' }] }),
}));
// The page's active charters, the record's charter and the by-id names read
// for a record charter the active list lacks (S44).
const { charterState, reportError } = vi.hoisted(() => ({
  charterState: {
    list: [] as Array<{ id: string; name: string; status: string }>,
    recordCharterId: null as string | null,
    namesByIds: (async () => []) as (ids: readonly string[]) => Promise<unknown[]>,
  },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/charters', () => ({
  ChartersService: svc({
    list: async () => charterState.list,
    namesByIds: (ids: readonly string[]) => charterState.namesByIds(ids),
  }),
}));
// The page's warehouse charter pairs, and the shared LOOKUP_ROW_CEILING (a
// getter, so a test can lower it: the page reads the binding on every render).
const { pairs, ceiling, pickerRead } = vi.hoisted(() => ({
  pickerRead: vi.fn(),
  pairs: { current: [] as Array<{ warehouse_id: string; charter_id: string }> },
  ceiling: { value: 10_000 },
}));
vi.mock('@/server/services/warehouse-charters', () => ({
  // Re-pinned by fix/charter-picker-s10
  WarehouseChartersService: svc({
    listPairsMayPick: async (opts?: unknown) => {
      pickerRead(opts);
      return { pairs: pairs.current, capped: pairs.current.length >= ceiling.value };
    },
  }),
}));
vi.mock('@/server/services/lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: svc({
    get: async (id: string) => {
      // MISSING below: a well-formed id the service does not find.
      if (id === '5eed0000-0000-4000-8000-0000000000e2') {
        const { ServiceError } = await import('@/server/services/context');
        throw new ServiceError('not_found', 'Not found');
      }
      // UNREADABLE below: the caller's own warehouse access could not be read.
      if (id === '5eed0000-0000-4000-8000-0000000000e3') {
        const { ServiceError } = await import('@/server/services/context');
        throw new ServiceError('conflict', 'try again', { reason: 'failed', retryable: true });
      }
      return {
        id,
        name: 'Falcons Home Jersey',
        sku: 'FALC-07',
        quantity_on_hand: 4,
        unit_cost: 1,
        retail_price: 2,
        reorder_point: 0,
        reorder_quantity: 0,
        unit_of_measure: 'each',
        status: 'active',
        item_type: 'product',
        custom_fields: {},
        warehouse_id: 'wh-1',
        charter_id: charterState.recordCharterId,
        ...sports.row,
      };
    },
  }),
}));
vi.mock('@/server/services/item-grouping', () => ({
  ItemGroupingService: svc({ countSkuSiblings: async () => 0 }),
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

import EditItemPage, { metadata } from './page';

const REC = '5eed0000-0000-4000-8000-0000000000e1';
const MISSING = '5eed0000-0000-4000-8000-0000000000e2';
const UNREADABLE = '5eed0000-0000-4000-8000-0000000000e3';

const page = (id = REC, ret?: string) =>
  EditItemPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(ret === undefined ? {} : { return: ret }),
  });

beforeEach(() => {
  pageWarehouse.current = { blocked: false, forced: null };
  vi.clearAllMocks();
  ctxHolder.current = { role: 'manager', permissions: undefined };
  pairs.current = [];
  ceiling.value = 10_000;
  charterState.list = [];
  charterState.recordCharterId = null;
  charterState.namesByIds = async () => [];
  sports.on = false;
  sports.categories = [];
  sports.row = {};
});

describe('Edit item page', () => {
  it('has a tab title of its own (D16)', () => {
    expect(metadata.title).toBe('Edit item');
  });

  it('keeps the way back to the record, the heading and the card titled with its name', async () => {
    render(await page());
    expect(screen.getByRole('link', { name: '← Back to item' })).toHaveAttribute(
      'href',
      `/dashboard/inventory/${REC}`,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Edit item' })).toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'Falcons Home Jersey' });
    expect(card).toContainElement(screen.getByTestId('item-form'));
    expect(formProps).toHaveBeenCalledWith(
      expect.objectContaining({ returnHref: `/dashboard/inventory/${REC}` }),
    );
  });

  it('goes back to the list it came from when the link carried one', async () => {
    render(await page(REC, '/dashboard/inventory?page=2'));
    expect(screen.getByRole('link', { name: '← Back to item' })).toHaveAttribute(
      'href',
      '/dashboard/inventory?page=2',
    );
  });

  // B27: the server refuses an edit that leaves a Sports item without the
  // size, size system or number its category requires, so the form needs the
  // category's sports columns, the size scales and the row's own values. The
  // page passed only each category's name and sizing flag.
  it("hands the form the categories' sports columns, the size scales and the row's own variant values", async () => {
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
    sports.row = {
      category_id: 'cat-j',
      variant_size: 'M',
      variant_size_system: 'ALPHA',
      jersey_number: '07',
    };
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
    expect(props.defaults).toMatchObject({
      categoryId: 'cat-j',
      variantSize: 'M',
      variantSizeSystem: 'ALPHA',
      jerseyNumber: '07',
    });
  });

  it('never seeds a size system the form could not send back unchanged', async () => {
    // Free text from an import: the form would refuse it, or respell and
    // re-key the row on an unrelated save. Null sends nothing; the server
    // keeps what the row has.
    sports.row = { variant_size_system: 'us mens', jersey_number: null };
    render(await page());
    const props = formProps.mock.calls[0]![0] as { defaults: Record<string, unknown> };
    expect(props.defaults.variantSizeSystem).toBeNull();
    expect(props.defaults.jerseyNumber).toBe('');
    expect((formProps.mock.calls[0]![0] as Record<string, unknown>).sportsEnabled).toBe(false);
  });

  it('still sends someone without items:update to the record, and a missing one to not found', async () => {
    await expect(page(MISSING)).rejects.toThrow('not-found');
    ctxHolder.current = { role: 'viewer', permissions: undefined };
    await expect(page()).rejects.toThrow(`redirect:/dashboard/inventory/${REC}`);
  });

  // B63: a mistyped or cut-off link is Page not found, before the edit gate
  // sends anyone away and before anything is read.
  it('an id that is not a uuid is the not-found page, ahead of the items:update redirect', async () => {
    const { requireOrgContext } = await import('@/lib/auth/session');
    for (const role of ['manager', 'viewer'] as const) {
      ctxHolder.current = { role, permissions: undefined };
      vi.mocked(requireOrgContext).mockClear();
      await expect(page('not-a-uuid'), role).rejects.toThrow('not-found');
      await expect(page(REC.slice(0, -1)), role).rejects.toThrow('not-found');
      expect(requireOrgContext).not.toHaveBeenCalled();
    }
  });
});

/**
 * B47 decisions round (2026-11-01): listPairs stops at LOOKUP_ROW_CEILING
 * links. At that many the list may be cut, so the page tells the form, which
 * then keeps the record's charter on a warehouse change instead of clearing it
 * from part of the list (the save checks the pair on the server).
 */
describe('Edit item page: the warehouse charter list at the ceiling', () => {
  const pairsOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      warehouse_id: 'wh-1',
      charter_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }));

  it('a list that reached the ceiling is passed as cut', async () => {
    ceiling.value = 5;
    pairs.current = pairsOf(5);
    render(await page());
    expect(formProps).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseCharters: pairs.current, warehouseChartersCapped: true }),
    );
  });

  it('a list under the ceiling is passed as whole', async () => {
    ceiling.value = 5;
    pairs.current = pairsOf(4);
    render(await page());
    expect(formProps).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseChartersCapped: false }),
    );
  });
});

/**
 * S44: the page lists active charters only. A record whose own charter has
 * been archived (or set inactive) still carries it, so the page reads that
 * charter's name and status by id and passes it to the form as
 * `recordCharter`, which names it '(archived)' instead of showing its id. A
 * label read: only when the active list lacks the record's charter, and a
 * failed read is a warning with a neutral label, never an error page.
 */
describe("Edit item page: the record's charter the active list lacks", () => {
  const ARCH = '66666666-6666-4666-8666-666666666666';
  const NORTH = '22222222-2222-4222-8222-222222222222';

  it('reads its name and status once and passes them as recordCharter', async () => {
    charterState.recordCharterId = ARCH;
    charterState.list = [{ id: NORTH, name: 'North Campus', status: 'active' }];
    const namesByIds = vi.fn(async () => [{ id: ARCH, name: 'Old Campus', status: 'archived' }]);
    charterState.namesByIds = namesByIds;

    render(await page());

    expect(namesByIds).toHaveBeenCalledTimes(1);
    expect(namesByIds).toHaveBeenCalledWith([ARCH]);
    expect(formProps).toHaveBeenCalledWith(
      expect.objectContaining({
        recordCharter: { id: ARCH, name: 'Old Campus', status: 'archived' },
        defaults: expect.objectContaining({ charterId: ARCH }),
      }),
    );
  });

  it('an active charter, or none, sends no read and passes recordCharter null', async () => {
    const namesByIds = vi.fn(async () => []);
    charterState.namesByIds = namesByIds;
    charterState.list = [{ id: NORTH, name: 'North Campus', status: 'active' }];

    charterState.recordCharterId = NORTH;
    render(await page());
    expect(formProps).toHaveBeenLastCalledWith(expect.objectContaining({ recordCharter: null }));

    charterState.recordCharterId = null;
    render(await page());
    expect(formProps).toHaveBeenLastCalledWith(expect.objectContaining({ recordCharter: null }));

    expect(namesByIds).not.toHaveBeenCalled();
  });

  it('a failed read still renders the form, with recordCharter null and one warning report', async () => {
    charterState.recordCharterId = ARCH;
    charterState.namesByIds = async () => {
      throw new Error('upstream connect error');
    };

    render(await page());

    expect(screen.getByTestId('item-form')).toBeInTheDocument();
    expect(formProps).toHaveBeenCalledWith(
      expect.objectContaining({
        recordCharter: null,
        defaults: expect.objectContaining({ charterId: ARCH }),
      }),
    );
    expect(reportError).toHaveBeenCalledTimes(1);
    const [, opts] = reportError.mock.calls[0] as [
      Error,
      { tag: string; level: string; extra: Record<string, unknown> },
    ];
    expect(opts.tag).toBe('inventory.edit.record_charter');
    expect(opts.level).toBe('warning');
    expect(String(opts.extra.detail)).toContain('upstream connect error');
  });
});

describe('Edit item: staff who cannot add here (B96)', () => {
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
    expect(screen.getByRole('heading', { level: 1, name: 'Edit item' })).toBeInTheDocument();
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

// B96 site 1: a failed read of the member's own warehouse access is told as
// that, with the way back, not as "Page not found".
describe('Edit item page: warehouse access that could not be read', () => {
  it('says so, with the way back, and shows no form and no not-found page', async () => {
    render(await page(UNREADABLE));
    expect(screen.getByTestId('warehouse-blocked')).toHaveTextContent(
      "We couldn't check your warehouse access. Try again in a moment.",
    );
    expect(screen.getByRole('link', { name: '← Back to item' })).toHaveAttribute(
      'href',
      `/dashboard/inventory/${UNREADABLE}`,
    );
    expect(screen.queryByTestId('item-form')).not.toBeInTheDocument();
  });
});

// The page asks what the item page asks (items:read) as well as items:update:
// a member who may edit but may not read items gets neither the record nor the
// form.
describe('Edit page: only for a member who also holds items:read', () => {
  it.each(['admin', 'manager'] as const)(
    'a %s who holds items:update but not items:read is sent to the dashboard, and nothing is read',
    async (role) => {
      ctxHolder.current = {
        role,
        permissions: effectivePermissions(role, [], [{ permission: 'items:read', granted: false }]),
      };
      await expect(page()).rejects.toThrow('redirect:/dashboard');
      expect(formProps).not.toHaveBeenCalled();
    },
  );

  it.each(['admin', 'manager'] as const)('a %s with the defaults of the role gets the form', async (role) => {
    ctxHolder.current = { role, permissions: effectivePermissions(role, [], []) };
    render(await page());
    expect(formProps).toHaveBeenCalled();
  });
});

/**
 * The charter picker offers a member only the charters they may save under
 * (WarehouseChartersService.listPairsMayPick). On an edit page the record's own
 * warehouse and charter go with the read, so the stored charter stays visible
 * and selected and a save never silently changes it.
 */
describe('Edit item page: the charter picker keeps the record\'s own charter', () => {
  it('asks for the links with the record\'s own warehouse and charter to keep', async () => {
    charterState.recordCharterId = '00000000-0000-4000-8000-0000000000c9';
    render(await page());
    expect(pickerRead).toHaveBeenCalledWith({
      keep: { warehouseId: 'wh-1', charterId: '00000000-0000-4000-8000-0000000000c9' },
    });
  });

  it('keeps nothing for a record with no charter', async () => {
    charterState.recordCharterId = null;
    render(await page());
    expect(pickerRead).toHaveBeenCalledWith({ keep: { warehouseId: 'wh-1', charterId: null } });
  });
});
