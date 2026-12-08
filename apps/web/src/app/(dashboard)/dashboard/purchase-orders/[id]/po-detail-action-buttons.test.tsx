import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Edit, Mark as ordered, Cancel PO and Make recurring follow the permission
 * the server asks for them (B11 part 2). updatePoStatusAction ->
 * PurchaseOrdersService.updateStatus, the edit page, and
 * seedRecurringTemplateFromPoAction -> RecurringPoTemplatesService.seedFromPo
 * all assert purchase_orders:manage, so the page draws the buttons only for a
 * member who holds it (the same check as the destination banner and file
 * buttons). Download PDF is a read and stays for every reader.
 */

const poGet = vi.fn();
const suppliersList = vi.fn(async () => [{ id: 'sup-1', name: 'Acme' }]);
const locationsList = vi.fn();
const receivingList = vi.fn(async () => ({ receipts: [], lines: [] }));
const warehousesListNames = vi.fn(async () => [{ id: 'wh-1', name: 'Main DC' }]);
const attachmentsList = vi.fn(async () => []);
const inventoryByIds = vi.fn(async () => []);
const loadSizeRunGroups = vi.fn(async () => ({}));

// The page's own module is on: the page checks it before it reads (B66).
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: true, canManage: true })),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u1',
    role: 'owner',
    permissions: null,
  })),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});

// Client components: stubbed to identifiable markers. What this test asserts is
// WHICH of them the page decides to render, not what they look like.
vi.mock('@/components/po/po-receive-dialog', () => ({
  PoReceiveDialog: ({ warehouseId }: { warehouseId: string }) => (
    <div data-testid="receive-dialog" data-warehouse={warehouseId} />
  ),
}));
vi.mock('@/components/po/po-set-destination', () => ({
  PoSetDestination: ({ canSet }: { canSet?: boolean }) => (
    <div data-testid="set-destination" data-can-set={String(canSet)} />
  ),
}));
vi.mock('@/components/po/make-recurring-button', () => ({
  MakeRecurringButton: () => <button type="button">Make recurring</button>,
}));
vi.mock('@/components/po/po-rename-button', () => ({ PoRenameButton: () => null }));
vi.mock('@/components/po/po-notes-editor', () => ({ PoNotesEditor: () => null }));
vi.mock('@/components/po/po-actions', () => ({
  PoActions: ({ part }: { part?: string }) => <span data-testid={`po-actions-${part ?? 'all'}`} />,
}));
vi.mock('@/components/po/po-attachments-panel', () => ({
  PoFileActions: () => null,
  PoAttachmentsList: () => null,
}));
vi.mock('@/components/po/receipt-history', () => ({
  ReceiptHistory: ({ canReverse }: { canReverse: boolean }) => (
    <div data-testid="receipt-history" data-can-reverse={String(canReverse)} />
  ),
}));
vi.mock('@/components/po/po-status-badge', () => ({ PoStatusBadge: () => null }));
vi.mock('@/components/po/po-access-denied', () => ({ PoAccessDenied: () => null }));
vi.mock('@/components/items/item-thumb', () => ({ ItemThumb: () => null }));

vi.mock('@/server/services/purchase-orders', () => ({
  PurchaseOrdersService: { forCurrentUser: vi.fn(async () => ({ get: poGet })) },
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: { forCurrentUser: vi.fn(async () => ({ listForLookups: suppliersList })) },
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: { forCurrentUser: vi.fn(async () => ({ list: locationsList })) },
}));
vi.mock('@/server/services/receiving', () => ({
  ReceivingService: {
    forCurrentUser: vi.fn(async () => ({ listForPurchaseOrder: receivingList })),
  },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: { forCurrentUser: vi.fn(async () => ({ listNames: warehousesListNames })) },
}));
vi.mock('@/server/services/po-attachments', () => ({
  PoAttachmentsService: { forCurrentUser: vi.fn(async () => ({ list: attachmentsList })) },
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: vi.fn(async () => ({ byIds: inventoryByIds })) },
}));
vi.mock('@/server/services/size-run-display', () => ({
  loadSizeRunGroups: (...args: unknown[]) => loadSizeRunGroups(...(args as [])),
}));
vi.mock('@/server/services/context', () => ({
  ServiceError: class ServiceError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

import PoDetailPage from './page';

const PO_ID = '5eed0000-0000-4000-8000-0000000000f2';

function poRow() {
  return {
    po: {
      po_number: 'PO-1700000000505',
      status: 'draft',
      supplier_id: 'sup-1',
      destination_location_id: 'loc-1',
      expected_at: null,
      subtotal: 0,
      total: 0,
      notes: null,
      created_at: new Date().toISOString(),
    },
    lines: [],
  };
}

async function renderAs(role: string, permissions: Set<string> | null) {
  const { requireOrgContext } = await import('@/lib/auth/session');
  vi.mocked(requireOrgContext).mockResolvedValueOnce({
    organizationId: 'org-1',
    userId: 'u1',
    role,
    permissions,
  } as never);
  return render(await PoDetailPage({ params: Promise.resolve({ id: PO_ID }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  locationsList.mockResolvedValue([
    {
      id: 'loc-1',
      parent_id: null,
      name: 'Main DC',
      type: 'warehouse',
      kind: null,
      warehouse_id: 'wh-1',
      deleted_at: null,
    },
  ]);
  loadSizeRunGroups.mockResolvedValue({});
  poGet.mockResolvedValue(poRow());
});

function expectButtons(r: ReturnType<typeof render>, shown: boolean) {
  expect(r.queryByText('Make recurring') !== null).toBe(shown);
  expect(r.queryByTestId('po-actions-secondary') !== null).toBe(shown);
  expect(r.queryByTestId('po-actions-commit') !== null).toBe(shown);
  // A read stays for everyone.
  expect(r.getByText('Download PDF')).toBeTruthy();
}

describe('PO detail page: the four status buttons follow purchase_orders:manage', () => {
  it.each(['owner', 'admin', 'manager'])('%s sees all four', async (role) => {
    expectButtons(await renderAs(role, null), true);
  });

  it.each(['staff', 'viewer'])('%s sees none of them and keeps Download PDF', async (role) => {
    expectButtons(await renderAs(role, null), false);
  });

  it('a manager whose manage permission was taken away sees none', async () => {
    expectButtons(
      await renderAs('manager', new Set(['purchase_orders:read', 'items:read'])),
      false,
    );
  });

  it('a viewer granted manage sees all four', async () => {
    expectButtons(
      await renderAs('viewer', new Set(['purchase_orders:read', 'purchase_orders:manage'])),
      true,
    );
  });

  it('a reader draws no status-button container in the header', async () => {
    const r = await renderAs('viewer', null);
    const header = r.container.querySelector('[data-slot="page-header"]')!;
    expect(header.querySelector('[data-testid^="po-actions"]')).toBeNull();
  });
});
