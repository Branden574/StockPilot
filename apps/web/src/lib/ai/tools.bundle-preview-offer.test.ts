import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { effectivePermissions, type Permission } from '@stockpilot/core';

import type { ServiceContext } from '@/server/services/context';

/**
 * B158 (s), as the integrator decided after review: previewBundleDistribution
 * is a dry run that BundlesService.preview gates on items:read, so it is
 * offered to every member who holds items:read. Only what the answer tells
 * the model to do next follows who may hand kits out (canDistributeBundles,
 * the kit page's own rule and the database's): such a member is sent to the
 * kit's page; anyone else is told to ask a manager. A member without
 * items:read is not offered it, and a call is refused as an unknown tool.
 * The mocks are tools.export-permission.test.ts's.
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
const previewMock = vi.fn();
vi.mock('@/server/services/bundles', () => ({
  BundlesService: class {
    preview(...args: unknown[]) {
      return previewMock(...args);
    }
  },
}));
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

import { offeredTool, toolDeclarations } from './tools';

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

const BUNDLE = '00000000-0000-4000-8000-00000000b001';
const WAREHOUSE = '00000000-0000-4000-8000-00000000c001';
const PREVIEW = { canFulfill: true, lines: [] };

async function preview(ctx: ServiceContext) {
  previewMock.mockResolvedValueOnce(PREVIEW);
  const tool = offeredTool('previewBundleDistribution', ctx)!;
  return (await tool.execute(
    { bundleId: BUNDLE, quantity: 5, warehouseId: WAREHOUSE },
    ctx,
  )) as Record<string, unknown>;
}

describe('previewBundleDistribution is offered to every member who may read items', () => {
  it.each(['owner', 'admin', 'manager', 'staff', 'viewer'] as const)(
    'a %s is offered it',
    (role) => {
      expect(names(ctxFor(role))).toContain('previewBundleDistribution');
      expect(offeredTool('previewBundleDistribution', ctxFor(role))).toBeDefined();
    },
  );

  it('a member without items:read is not offered it, and a call is unknown', () => {
    const ctx = ctxFor('staff', ['items:read']);
    expect(names(ctx)).not.toContain('previewBundleDistribution');
    expect(offeredTool('previewBundleDistribution', ctx)).toBeUndefined();
    // The rest of the list is unchanged.
    expect(names(ctx)).toContain('listBundles');
  });

  it('every other tool is offered as before', () => {
    expect(offeredTool('listBundles', ctxFor('staff'))).toBeDefined();
    expect(offeredTool('noSuchTool', ctxFor('owner'))).toBeUndefined();
  });

  it("its description sends no one to the kit page; the answer's handOut says what to do", () => {
    const declaration = toolDeclarations(ctxFor('viewer')).find(
      (d) => d.name === 'previewBundleDistribution',
    )!;
    expect(declaration.description).not.toContain('/dashboard/bundles');
    expect(declaration.description).toContain('handOut');
  });
});

describe('the chat instructions say the same', () => {
  it("the system prompt sends the model to the preview's handOut, not everyone to the kit page", () => {
    const prompt = readFileSync(join(__dirname, 'chat.ts'), 'utf8');
    const kits = prompt.slice(prompt.indexOf('- Bundles / kits:'), prompt.indexOf('- Order requests'));
    expect(kits).toContain('handOut');
    expect(kits).not.toMatch(/Direct the\s+user to \/dashboard\/bundles/);
  });
});

describe('what the preview tells the model to do next follows who may hand kits out', () => {
  it.each(['owner', 'admin', 'manager'] as const)(
    'a %s is sent to the kit page to hand the kits out',
    async (role) => {
      const out = await preview(ctxFor(role));
      expect(out).toMatchObject(PREVIEW);
      expect(out.handOut).toContain(`/dashboard/bundles/${BUNDLE}`);
    },
  );

  it.each([
    ['staff', []],
    ['viewer', []],
    ['manager', ['bundles:distribute']],
  ] as const)('a %s (revoked: %j) gets the preview and is told to ask a manager', async (role, revoke) => {
    const out = await preview(ctxFor(role, [...revoke]));
    expect(out).toMatchObject(PREVIEW);
    expect(String(out.handOut)).not.toContain('/dashboard/bundles');
    expect(String(out.handOut)).toMatch(/ask a manager/i);
  });
});
