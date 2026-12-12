import { describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission } from '@stockpilot/core';

import { EXPORT_FORBIDDEN_COPY, EXPORT_READ_FORBIDDEN_COPY } from '@/lib/exports/export-refusal';
import type { ServiceContext } from '@/server/services/context';

/**
 * Every assistant tool that reads data is offered to, and runs for, the
 * members who hold the read permission the matching page asks. The mocks are
 * tools.bundle-preview-offer.test.ts's. Every name below is made up.
 */

const inventoryListMock = vi.fn();

vi.mock('@/server/services/inventory', () => ({
  InventoryService: class {
    list(...args: unknown[]) {
      return inventoryListMock(...args);
    }
  },
}));
vi.mock('@/server/services/movements', () => ({
  MovementsService: class {},
  getDashboardActions: vi.fn(),
  getDashboardSummary: vi.fn(),
  getLowStockItems: vi.fn(),
}));
vi.mock('@/server/services/categories', () => ({ CategoriesService: class {} }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: class {} }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: class {} }));
vi.mock('@/server/services/order-requests', () => ({ OrderRequestsService: class {} }));
vi.mock('@/server/services/purchase-orders', () => ({ PurchaseOrdersService: class {} }));
vi.mock('@/server/services/bundles', () => ({ BundlesService: class {} }));
vi.mock('@/server/services/books-import', () => ({ BooksImportService: class {} }));
vi.mock('@/server/services/forecasting', () => ({
  getItemVelocity: vi.fn(),
  suggestReorderPoint: vi.fn(),
}));
vi.mock('@/lib/books/lookup', () => ({ lookupIsbn: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-2.0-flash',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test',
    NEXT_PUBLIC_APP_URL: 'https://app.stockpilot.test',
  },
}));

import { offeredTool, TOOL_CATALOG, toolDeclarations } from './tools';
import { ToolRefusal } from './tool-errors';

type Role = ServiceContext['role'];

function ctxFor(role: Role, revoke: Permission[] = []): ServiceContext {
  return {
    organizationId: 'org-test',
    userId: 'user-test',
    role,
    permissions: effectivePermissions(
      role,
      revoke.map((permission) => ({ permission, granted: false })),
    ),
  } as unknown as ServiceContext;
}

const names = (ctx: ServiceContext) => toolDeclarations(ctx).map((d) => d.name);

/** Tool name -> the permissions of which a member needs any one. */
const READ_RULES: Record<string, Permission[]> = {
  searchInventory: ['items:read'],
  getItemDetails: ['items:read'],
  listLowStock: ['items:read'],
  getDashboardSummary: ['items:read'],
  inventoryByWarehouse: ['items:read'],
  inventoryByCategory: ['items:read'],
  recentMovements: ['items:read'],
  predictRunout: ['items:read'],
  suggestReorderPoint: ['items:read'],
  suggestReorderPoints: ['items:read'],
  getRecentItems: ['items:read'],
  getMovements: ['items:read'],
  getDailyMovementCounts: ['items:read'],
  getTopMovers: ['items:read'],
  getStaleItems: ['items:read'],
  searchInventorySemantic: ['items:read'],
  exportInventory: ['items:read'],
  listCategories: ['categories:read'],
  listSuppliers: ['suppliers:read'],
  listBundles: ['bundles:read', 'bundles:distribute'],
  listScheduleEvents: ['schedule:read', 'schedule:manage'],
};

const ASSISTANT_ROLES = ['owner', 'admin', 'manager', 'staff'] as const;
/** Schedule reading is manager and above by design. */
const NOT_FOR_STAFF = new Set(['listScheduleEvents']);

describe('a read tool is offered to every default role that may chat, and runs for them', () => {
  it.each(Object.keys(READ_RULES))('%s is offered to the default roles that hold its permission', (tool) => {
    for (const role of ASSISTANT_ROLES) {
      if (role === 'staff' && NOT_FOR_STAFF.has(tool)) continue;
      expect(names(ctxFor(role)), `${role} ${tool}`).toContain(tool);
      expect(offeredTool(tool, ctxFor(role)), `${role} ${tool}`).toBeDefined();
    }
  });
});

describe('the schedule tool follows the Schedule page', () => {
  it('a default staff member is not offered it and execute refuses', async () => {
    const ctx = ctxFor('staff');
    expect(names(ctx)).not.toContain('listScheduleEvents');
    expect(offeredTool('listScheduleEvents', ctx)).toBeUndefined();
    await expect(TOOL_CATALOG.listScheduleEvents!.execute({}, ctx)).rejects.toBeInstanceOf(ToolRefusal);
  });
  it('a default manager keeps it', () => {
    expect(offeredTool('listScheduleEvents', ctxFor('manager'))).toBeDefined();
  });
});

describe('a member without the read permission is not offered the tool and cannot run it', () => {
  it.each(Object.entries(READ_RULES))('%s', async (tool, perms) => {
    const ctx = ctxFor('manager', perms);
    expect(names(ctx)).not.toContain(tool);
    expect(offeredTool(tool, ctx)).toBeUndefined();
    // Reached directly, the tool itself still refuses and reads nothing.
    inventoryListMock.mockClear();
    const run = TOOL_CATALOG[tool]!.execute({ itemId: 'x', query: 'x' }, ctx);
    if (tool === 'exportInventory') {
      await expect(run).resolves.toMatchObject({
        error: 'forbidden',
        message: EXPORT_READ_FORBIDDEN_COPY,
      });
    } else {
      await expect(run).rejects.toBeInstanceOf(ToolRefusal);
    }
    expect(inventoryListMock).not.toHaveBeenCalled();
  });

  it('removing one read permission leaves the other tools alone', () => {
    const ctx = ctxFor('staff', ['suppliers:read']);
    expect(names(ctx)).not.toContain('listSuppliers');
    expect(names(ctx)).toContain('searchInventory');
    expect(names(ctx)).toContain('listBundles');
  });

  it('a member who holds only bundles:distribute still gets listBundles', () => {
    expect(names(ctxFor('staff', ['bundles:read']))).toContain('listBundles');
  });

  it('exportInventory keeps its export refusal for a member who may read but not export', async () => {
    const ctx = ctxFor('staff');
    await expect(TOOL_CATALOG.exportInventory!.execute({}, ctx)).resolves.toMatchObject({
      error: 'forbidden',
      message: EXPORT_FORBIDDEN_COPY,
    });
  });
});

/**
 * Tools that name no read permission, each with the reason. A tool added to
 * the catalog must either name a permission in offeredTo or be listed here.
 */
const NO_READ_PERMISSION: Record<string, string> = {
  // Reads nothing the organization stores (a public book database, or the
  // bytes the member sends).
  lookupIsbn: 'looks a book up outside the workspace',
  previewBulkBookImport: 'works on the rows the member sends',
  identifyFromPhoto: 'works on the photo the member sends',
  // The pages for these ask only the module switch, or ask a permission that
  // the default staff role does not hold.
  listWarehouses: 'no warehouse read permission exists; the page asks none',
  listOrderRequests: 'the Orders page asks only the module',
  getOrderRequestSummary: 'the Orders page asks only the module',
  getRecentOrders: 'the Orders page asks only the module',
  // Writes: each asks its own permission when it runs.
  adjustStock: 'write: stock:adjust',
  executeBulkBookImport: 'write: items:create',
  draftPos: 'write: purchase_orders:manage',
  draftPosFromForecast: 'write: purchase_orders:manage',
  applyReorderPoint: 'write: items:update',
  approveOrder: 'write: orders:approve',
  denyOrder: 'write: orders:approve',
  cancelOrder: 'write: orders:request',
  createScheduleEvent: 'write: schedule:manage',
  backfillEmbeddings: 'write: its own role and sign-in step gate',
};

describe('every assistant tool names a read permission or is listed with a reason', () => {
  const nobody = {
    organizationId: 'org-test',
    userId: 'user-test',
    role: 'owner',
    permissions: new Set<Permission>(),
  } as unknown as ServiceContext;

  it('the list names only tools that exist and only tools that name no permission', () => {
    for (const name of Object.keys(NO_READ_PERMISSION)) {
      expect(TOOL_CATALOG[name], `${name} is not in the catalog`).toBeDefined();
      expect(TOOL_CATALOG[name]!.offeredTo, `${name} names a permission`).toBeUndefined();
    }
  });

  it.each(Object.keys(TOOL_CATALOG))('%s', (name) => {
    if (name in NO_READ_PERMISSION) return;
    const tool = TOOL_CATALOG[name]!;
    expect(tool.offeredTo, `${name} names no permission in offeredTo`).toBeDefined();
    expect(tool.offeredTo!(nobody), `${name} is offered to a member with no permission`).toBe(false);
  });
});
