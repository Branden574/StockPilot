import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dbPermissionRefusedCopy, effectivePermissions, type Role } from '@stockpilot/core';

/**
 * Receiving is an optional module that depends on Purchase orders, so an
 * owner or admin can switch it off while Purchase orders stays on (B67).
 * ReceivingService.listForPurchaseOrder() refuses with module_disabled then.
 * The page read it beside the purchase order itself, so every purchase
 * order's page rejected and the error page was shown.
 *
 * With Receiving off the page opens without the receipts read: no Receipts
 * section (the purchase order's PDF leaves it out too), no Receive items, no
 * receiving note and no card asking for a warehouse to receive into. Each
 * line's received against ordered stays. With Receiving on nothing changes.
 */

const poGet = vi.fn();
const inventoryByIds = vi.fn();
const locationsList = vi.fn();
const attachmentsList = vi.fn(async () => []);
let role = 'owner';
let permissions: Set<string> | null = null;
let receivingOn = true;
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

// The receipts read as the real service answers it: it refuses when the
// Receiving module is off (the first case below pins that on the real class).
const listForPurchaseOrder = vi.fn(async () => {
  if (!receivingOn) {
    throw Object.assign(new Error('module_disabled'), { code: 'module_disabled' });
  }
  return { receipts: [], lines: [] };
});

// Purchase orders is on; Receiving follows the case.
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (moduleId: string) => ({
    enabled: moduleId === 'receiving' ? receivingOn : true,
    canManage: true,
  })),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u1',
    role,
    permissions,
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
    default: ({
      href,
      children,
      prefetch: _prefetch,
      ...rest
    }: {
      href: string;
      children: React.ReactNode;
      prefetch?: unknown;
    }) => React.createElement('a', { href, ...rest }, children),
  };
});

vi.mock('@/components/po/po-receive-dialog', () => ({
  PoReceiveDialog: () => <button type="button">Receive items</button>,
}));
vi.mock('@/components/po/po-set-destination', () => ({
  PoSetDestination: () => <div data-testid="set-destination" />,
}));
vi.mock('@/components/po/make-recurring-button', () => ({
  MakeRecurringButton: () => <button type="button">Make recurring</button>,
}));
vi.mock('@/components/po/po-rename-button', () => ({
  PoRenameButton: () => <button type="button" aria-label="Edit PO number" />,
}));
vi.mock('@/components/po/po-notes-editor', () => ({
  PoNotesEditor: () => <div data-testid="notes-editor" />,
}));
vi.mock('@/components/po/po-actions', () => ({
  PoActions: ({ part }: { part?: string }) => <span data-testid={`po-actions-${part ?? 'all'}`} />,
}));
vi.mock('@/components/po/po-attachments-panel', () => ({
  PoFileActions: () => <span data-testid="file-actions" />,
  PoAttachmentsList: () => <section data-testid="attachments" />,
}));
vi.mock('@/components/po/receipt-history', () => ({
  ReceiptHistory: ({ canReverse }: { canReverse: boolean }) => (
    <div data-testid="receipt-history" data-can-reverse={String(canReverse)} />
  ),
}));
vi.mock('@/components/po/po-status-badge', () => ({
  PoStatusBadge: ({ status }: { status: string }) => <span data-testid="status">{status}</span>,
}));
vi.mock('@/components/po/po-access-denied', () => ({ PoAccessDenied: () => null }));
vi.mock('@/components/items/item-thumb', () => ({
  ItemThumb: ({ alt, imageUrl, size }: { alt: string; imageUrl: string | null; size?: string }) => (
    <span data-testid="thumb" data-alt={alt} data-src={imageUrl ?? ''} data-size={size ?? ''} />
  ),
}));

vi.mock('@/server/services/purchase-orders', () => ({
  PurchaseOrdersService: { forCurrentUser: vi.fn(async () => ({ get: poGet })) },
}));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: {
    forCurrentUser: vi.fn(async () => ({
      listForLookups: vi.fn(async () => [{ id: 'sup-1', name: 'Lantern Peak School Supply' }]),
    })),
  },
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: { forCurrentUser: vi.fn(async () => ({ list: locationsList })) },
}));
vi.mock('@/server/services/receiving', () => ({
  ReceivingService: { forCurrentUser: vi.fn(async () => ({ listForPurchaseOrder })) },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: {
    forCurrentUser: vi.fn(async () => ({
      listNames: vi.fn(async () => [{ id: 'wh-1', name: 'North DC' }]),
    })),
  },
}));
vi.mock('@/server/services/po-attachments', () => ({
  PoAttachmentsService: { forCurrentUser: vi.fn(async () => ({ list: attachmentsList })) },
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: vi.fn(async () => ({ byIds: inventoryByIds })) },
}));
vi.mock('@/server/services/size-run-display', () => ({
  loadSizeRunGroups: vi.fn(async () => ({})),
}));

import PoDetailPage from './page';

const PO_ID = '5eed0000-0000-4000-8000-0000000000f2';

function po(status = 'partially_received', destination: string | null = 'loc-1') {
  return {
    po: {
      po_number: 'PO-2026-0031',
      status,
      supplier_id: 'sup-1',
      destination_location_id: destination,
      expected_at: '2026-10-09T00:00:00.000Z',
      subtotal: 3600,
      total: 3600,
      notes: null,
      created_at: '2026-10-01T16:00:00.000Z',
    },
    lines: [
      {
        id: 'pol-1',
        item_id: 'item-1',
        quantity_ordered: 200,
        quantity_received: 120,
        unit_cost: 18,
        line_total: 3600,
        imageUrl: null,
        previewUrl: null,
      },
    ],
  };
}

async function renderAs(r: Role) {
  role = r;
  permissions = effectivePermissions(r, [], []) as Set<string>;
  return render(await PoDetailPage({ params: Promise.resolve({ id: PO_ID }) }));
}

function lineItems() {
  return screen.getByRole('heading', { name: 'Line items' }).closest('section')!;
}

beforeEach(() => {
  vi.clearAllMocks();
  role = 'owner';
  permissions = null;
  receivingOn = true;
  poGet.mockResolvedValue(po());
  inventoryByIds.mockResolvedValue([
    { id: 'item-1', name: 'Polo, Navy', sku: 'POLO-M', tracking_type: 'none' },
  ]);
  locationsList.mockResolvedValue([
    { id: 'loc-1', name: 'North DC Building', warehouse_id: 'wh-1', kind: null },
  ]);
});

describe('a purchase order page with the Receiving module off', () => {
  it('the receipts read itself refuses with module_disabled when Receiving is off', async () => {
    const actual = await vi.importActual<typeof import('@/server/services/receiving')>(
      '@/server/services/receiving',
    );
    const svc = new actual.ReceivingService({
      organizationId: 'org-1',
      userId: 'u1',
      enabledModules: new Set(['purchase_orders']),
    } as never);
    await expect(svc.listForPurchaseOrder(PO_ID)).rejects.toMatchObject({
      code: 'module_disabled',
    });
  });

  it('opens, with the lines and their received quantities, and reads no receipts', async () => {
    receivingOn = false;
    await renderAs('owner');
    expect(screen.getByRole('heading', { name: 'PO-2026-0031' })).toBeInTheDocument();
    const lines = lineItems();
    expect(lines.textContent).toContain('Polo, Navy');
    expect(lines.textContent).toContain('120');
    expect(lines.textContent).toContain('200');
    expect(listForPurchaseOrder).not.toHaveBeenCalled();
  });

  it('leaves out the Receipts section, Receive items and the receiving note', async () => {
    receivingOn = false;
    await renderAs('owner');
    expect(screen.queryByRole('heading', { name: 'Receipts' })).toBeNull();
    expect(screen.queryByTestId('receipt-history')).toBeNull();
    const lines = lineItems();
    expect(within(lines).queryByRole('button', { name: 'Receive items' })).toBeNull();
    expect(lines.textContent).not.toContain('Items arrived?');
  });

  it('gives no reason receiving is not offered to a member who could not receive anyway', async () => {
    receivingOn = false;
    await renderAs('viewer');
    const lines = lineItems();
    expect(lines.textContent).not.toContain(dbPermissionRefusedCopy('receipt_post'));
    expect(within(lines).queryByRole('button', { name: 'Receive items' })).toBeNull();
  });

  it('does not ask for a warehouse to receive into', async () => {
    receivingOn = false;
    poGet.mockResolvedValue(po('ordered', null));
    await renderAs('owner');
    expect(screen.queryByTestId('set-destination')).toBeNull();
  });

  it('keeps the rest of the page: Summary and Attachments', async () => {
    receivingOn = false;
    await renderAs('owner');
    expect(screen.getByRole('heading', { name: 'Summary' })).toBeInTheDocument();
    expect(screen.getByTestId('attachments')).toBeInTheDocument();
  });
});

describe('a purchase order page with the Receiving module on', () => {
  it('reads the receipts and shows Receipts, Receive items and the receiving note as before', async () => {
    await renderAs('owner');
    expect(listForPurchaseOrder).toHaveBeenCalledWith(PO_ID);
    expect(screen.getByRole('heading', { name: 'Receipts' })).toBeInTheDocument();
    expect(screen.getByTestId('receipt-history')).toBeInTheDocument();
    const lines = lineItems();
    expect(within(lines).getByRole('button', { name: 'Receive items' })).toBeInTheDocument();
    expect(lines.textContent).toContain(
      'Items arrived? Use “Receive items” to record what was received.',
    );
  });

  it('still asks for a warehouse to receive into when the destination has none', async () => {
    poGet.mockResolvedValue(po('ordered', null));
    await renderAs('owner');
    expect(screen.getByTestId('set-destination')).toBeInTheDocument();
  });

  it('says so when the receipts could not be loaded, and never shows an empty history for them', async () => {
    listForPurchaseOrder.mockRejectedValueOnce(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        code: 'internal_error',
      }),
    );
    await renderAs('owner');
    expect(screen.getByRole('heading', { name: 'PO-2026-0031' })).toBeInTheDocument();
    const receipts = screen.getByRole('heading', { name: 'Receipts' }).closest('section')!;
    // Approved sentence: OWNER-LIST-2026-12-08.md line 148.
    expect(receipts.textContent).toContain(
      'Receipts could not be loaded. Reload the page to try again.',
    );
    expect(screen.queryByTestId('receipt-history')).toBeNull();
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
