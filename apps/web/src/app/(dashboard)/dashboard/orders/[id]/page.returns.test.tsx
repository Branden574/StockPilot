import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The PHONE's decision module for the same feature, imported by path so this
// file holds both surfaces at once: the real web page rendered below, and the
// module the native order screen (apps/mobile/app/order/[id].tsx) maps its
// rows through. Mobile's vitest cannot reach apps/web; web can reach this.
import * as mobile from '../../../../../../../mobile/src/lib/order-returns';

/**
 * ORDER-SIDE RETURN VISIBILITY (owner report, SO-000085, 2026-08-17).
 *
 * A delivered three-line order (all 1/1, owed 0) had a closed RMA that
 * restocked the Women's Polo S; the order page showed nothing about it, and
 * the swap for a Medium lived only in the RMA's notes. This file drives the
 * REAL order page (only the database and unrelated children are stubbed) and
 * pins, by mutation:
 *
 *   (a) a line with an APPLIED return shows the returned quantity beside the
 *       shipped count, names the RMA, and the RMA panel lists the return
 *       with its notes;
 *   (b) quantity_fulfilled is never rewritten by a return — the shipped
 *       figure and Owed are unchanged when returned_quantity flips 0 -> 1;
 *   (c) an order with NO returns renders exactly as before — no strip, no
 *       returned sub-line, no panel, no "returned" anywhere (golden by
 *       NEGATION against the pre-feature shape; there is no stored
 *       pre-feature HTML baseline — see the note on that test), plus a
 *       THROWN returns read degrades to the same render as an empty one;
 *   (d) an UNAPPLIED return (in flight, denied, cancelled) counts for nothing
 *       in the returned figure — the rule is the 0197 `applied` latch, and
 *       the number rendered is `returned_quantity`, which that latch bumps;
 *   (e) the phone's decisions equal what the web page renders for the same
 *       input — the strings are compared against the MOBILE module (which
 *       re-exports core), and the mobile screen source is scanned to prove it
 *       renders through that module rather than a hand-rolled copy;
 *   (f) the summary's "provided" figure is SHIPPED (quantity_fulfilled),
 *       never STAGED (quantity_picked) — a fixture where the two differ pins
 *       the shipped-vs-staged rule;
 *   (g) the exchange-gap caveat is PRINTED in the strip (not hover-only), in
 *       the same words the phone prints, so a reader who never hovers is not
 *       misled by "net 2 with requester" on an in-person swap.
 */

const orderGet = vi.fn();
const attachmentsList = vi.fn(async () => []);
const returnableLinesForOrder = vi.fn(async () => []);
const loadOrderReturnsMock = vi.fn(async (..._args: unknown[]) => [] as unknown[]);
const checkModuleAccessMock = vi.fn(async (_moduleId: string) => ({ enabled: false, canManage: false }));
const getWarehouseAccessMock = vi.fn(async (_ctx?: unknown) => ({ hasAllAccess: true, writableIds: [] as string[] }));

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  // The page mounts the needed-by dialog once (F2-4; it renders nothing
  // without a view), and it holds the router.
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href, ...rest }, children),
  };
});

// Every child component that is not the lines table / returns panel — stubbed
// to null. Their own behaviour is covered elsewhere.
vi.mock('@/components/orders/add-items-dialog', () => ({ AddItemsDialog: () => null }));
vi.mock('@/components/orders/cancel-order-button', () => ({ CancelOrderButton: () => null }));
vi.mock('@/components/orders/manager-actions-panel', () => ({ ManagerActionsPanel: () => null }));
vi.mock('@/components/orders/order-line-actions', () => ({ OrderLineActions: () => null }));
vi.mock('@/components/orders/delivery-location-share', () => ({ DeliveryLocationShare: () => null }));
vi.mock('@/components/returns/create-return-dialog', () => ({ CreateReturnDialog: () => null }));
vi.mock('@/components/orders/order-attachments-panel', () => ({ OrderAttachmentsPanel: () => null }));
vi.mock('@/components/orders/order-realtime-refresh', () => ({ OrderRealtimeRefresh: () => null }));
vi.mock('@/components/orders/order-timeline', () => ({ OrderTimeline: () => null }));
vi.mock('@/components/orders/shipping-panel', () => ({ ShippingPanel: () => null }));
vi.mock('@/components/orders/status-badge', () => ({ OrderStatusBadge: () => null }));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
vi.mock('@/components/onboarding/help-tip', () => ({ HelpTip: () => null }));
vi.mock('@/components/maintenance/report-problem-button', () => ({ ReportProblemButton: () => null }));
vi.mock('@/components/orders/send-delivery-request-button', () => ({ SendDeliveryRequestButton: () => null }));

vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgTimezone: vi.fn(async () => 'America/Chicago'),
  getOrgEmailRouting: vi.fn(async () => ({ state: 'unset' })),
}));

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'staff' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
    permissions: new Set<string>(['orders:read']),
  },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u1',
    role: ctxHolder.current.role,
    permissions: ctxHolder.current.permissions,
  })),
}));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  roleSeesEveryWarehouse: (await importOriginal<typeof import('@/lib/auth/warehouse')>()).roleSeesEveryWarehouse,
  getWarehouseAccess: (ctx: unknown) => getWarehouseAccessMock(ctx),
}));
vi.mock('@/lib/modules/module-gate', () => ({
  // Orders, the page's own module, is on: the page checks it before it reads
  // (B66). The mock answers every other module.
  checkModuleAccess: (moduleId: string) =>
    moduleId === 'orders'
      ? Promise.resolve({ enabled: true, canManage: false })
      : checkModuleAccessMock(moduleId),
}));

const SUPABASE_CLIENT = { from: () => ({}) } as const;
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => SUPABASE_CLIENT),
}));

vi.mock('@/server/services/order-attachments', () => ({
  ATTACHABLE_ORDER_STATUSES: ['staged_for_pickup', 'staged_for_delivery', 'in_transit', 'completed'],
  OrderAttachmentsService: { forCurrentUser: vi.fn(async () => ({ list: attachmentsList })) },
}));
vi.mock('@/server/services/order-requests', () => ({
  OrderRequestsService: { forCurrentUser: vi.fn(async () => ({ get: orderGet })) },
}));
vi.mock('@/server/services/returns', () => ({
  RMAService: { forCurrentUser: vi.fn(async () => ({ returnableLinesForOrder })) },
  loadOrderReturns: (...args: unknown[]) => loadOrderReturnsMock(...args),
}));

// Returns RX-3 (section h): the requester's own order reads its return link
// and its requests' progress through the admin client. With no admin client
// configured (createAdminClient throws: the default) the page renders with
// neither, as before.
const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (!adminHolder.client) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
    return adminHolder.client;
  },
}));
const resolveReturnTokenMock = vi.fn(async (..._args: unknown[]): Promise<string | null> => null);
vi.mock('@/server/lib/order-secrets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/lib/order-secrets')>()),
  resolveReturnToken: (...args: unknown[]) => resolveReturnTokenMock(...args),
}));
const trackingForOrderMock = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
vi.mock('@/server/services/returns-requester', () => ({
  trackingForOrder: (...args: unknown[]) => trackingForOrderMock(...args),
}));
const exchangeSwitch = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/returns/exchange-switch', () => ({ exchangeCreateEnabled: () => exchangeSwitch.on }));

import { RequesterTracking } from '@/components/returns/requester-tracking';
import { getOrgEmailRouting } from '@/lib/dashboard/cached-org';

import OrderDetailPage from './page';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const S_LINE = '50000085-0000-0000-0000-000000000000';
const M_LINE = 'line-m';
const XL_LINE = 'line-xl';
const RMA_ID = '80000085-0000-0000-0000-000000000000';
const RMA_NUMBER = 'RMA-20260817-D3F0A1';
const RMA_NOTES = 'Size S shirt was swapped out for a size M';

function requestFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    order_number: 85,
    needed_by: null,
    organization_id: 'org-1',
    warehouse_id: 'wh-1',
    status: 'completed',
    requester_user_id: 'other-user',
    requester_email: null,
    requester_name: 'Juniper',
    requester_org_label: null,
    approved_by: null,
    approved_at: '2026-08-17T16:00:00Z',
    denied_reason: null,
    packaging_at: null,
    ready_at: null,
    delivered_at: null,
    cancelled_at: null,
    cancelled_by: null,
    notes: null,
    internal_notes: null,
    source: 'internal',
    created_at: '2026-08-17T15:00:00Z',
    updated_at: '2026-08-17T17:00:00Z',
    fulfillment_type: 'pickup',
    delivery_charter_id: null,
    pickup_location_notes: null,
    requester_phone: null,
    assigned_picker_id: null,
    pick_slip_generated_at: null,
    pick_slip_generated_by: null,
    picking_completed_at: null,
    picking_completed_by: null,
    packing_slip_generated_at: null,
    packing_slip_generated_by: null,
    staged_at: null,
    staged_by: null,
    assigned_delivery_user_id: null,
    assigned_delivery_by: null,
    assigned_delivery_at: null,
    in_transit_at: null,
    in_transit_by: null,
    signature_token: null,
    signature_token_expires_at: null,
    signed_by_name: null,
    signed_by_email: null,
    signature_data_url: null,
    signed_at: null,
    completed_at: '2026-08-17T16:40:00Z',
    completed_by: null,
    return_token: null,
    return_prompt_sent_at: null,
    ...overrides,
  };
}

function line(id: string, name: string, over: Record<string, unknown> = {}) {
  return {
    id,
    order_request_id: ORDER_ID,
    item_id: `item-${id}`,
    quantity_requested: 1,
    quantity_fulfilled: 1,
    quantity_picked: 1,
    returned_quantity: 0,
    unit_cost_at_request: 0,
    notes: null,
    item: {
      id: `item-${id}`,
      name,
      sku: `SKU-${id}`,
      quantity_on_hand: 18,
      charter_name: null,
      charter_code: null,
    },
    ...over,
  };
}

/** SO-000085 as modelled here: three lines 1/1; only the S line has returned_quantity 1. */
function so85Lines(sReturned = 1) {
  return [
    line(S_LINE, "Women's Polo S", { returned_quantity: sReturned }),
    line(M_LINE, "Women's Polo M"),
    line(XL_LINE, "Men's Polo XL"),
  ];
}

function detailFixture(overrides: Record<string, unknown> = {}) {
  return {
    request: requestFixture(overrides.request as Record<string, unknown>),
    lines: so85Lines(0),
    reservations: [],
    warehouseName: 'Warehouse A',
    requesterDisplay: 'Juniper',
    requesterName: 'Juniper',
    requesterEmail: null,
    assignedPickerName: null,
    pickSlipStale: false,
    ...overrides,
  };
}

/** The closed RMA exactly as loadOrderReturns hands it back for SO-000085. */
function closedRma(over: Record<string, unknown> = {}) {
  return {
    id: RMA_ID,
    returnNumber: RMA_NUMBER,
    status: 'closed',
    reasonCode: 'other',
    notes: RMA_NOTES,
    createdAt: '2026-08-17T17:10:00Z',
    closedAt: '2026-08-17T17:12:00Z',
    lines: [
      { orderRequestLineId: S_LINE, itemId: `item-${S_LINE}`, quantity: 1, disposition: 'restock', applied: true },
    ],
    ...over,
  };
}

function setViewer(perms: string[], role: 'staff' | 'manager' = 'staff') {
  ctxHolder.current = { role, permissions: new Set<string>(['orders:read', ...perms]) };
}

async function renderPage() {
  return render(await OrderDetailPage({ params: Promise.resolve({ id: ORDER_ID }) }));
}

/** The Fulfilled cell of the row whose Item cell names `itemName`. */
function fulfilledCell(container: HTMLElement, itemName: string): HTMLTableCellElement {
  const rows = Array.from(container.querySelectorAll('tbody tr'));
  const row = rows.find((r) => r.textContent?.includes(itemName));
  if (!row) throw new Error(`no row for ${itemName}`);
  // Columns: Item, Requested, Fulfilled, Owed, On hand (no actions column: viewer cannot edit a completed order).
  return row.querySelectorAll('td')[2] as HTMLTableCellElement;
}
function owedCell(container: HTMLElement, itemName: string): HTMLTableCellElement {
  const rows = Array.from(container.querySelectorAll('tbody tr'));
  const row = rows.find((r) => r.textContent?.includes(itemName));
  if (!row) throw new Error(`no row for ${itemName}`);
  return row.querySelectorAll('td')[3] as HTMLTableCellElement;
}
/** The shipped number = the cell's first text node, before any returned sub-line. */
function shippedFigure(cell: HTMLTableCellElement): string {
  return (cell.childNodes[0]?.textContent ?? '').trim();
}

beforeEach(() => {
  vi.clearAllMocks();
  orderGet.mockResolvedValue(detailFixture());
  attachmentsList.mockResolvedValue([]);
  returnableLinesForOrder.mockResolvedValue([]);
  loadOrderReturnsMock.mockResolvedValue([]);
  checkModuleAccessMock.mockResolvedValue({ enabled: false, canManage: false });
  setViewer([]);
  adminHolder.client = null;
  resolveReturnTokenMock.mockResolvedValue(null);
  trackingForOrderMock.mockResolvedValue([]);
  exchangeSwitch.on = true;
  vi.mocked(getOrgEmailRouting).mockResolvedValue({ state: 'unset' });
});

describe('(c) golden — an order with no returns renders exactly as before', () => {
  it('completed, three lines, nothing returned: no strip, no sub-line, no panel, the word "returned" appears nowhere', async () => {
    const { container } = await renderPage();
    expect(container.querySelector('[data-testid="order-return-summary"]')).toBeNull();
    expect(container.querySelector('[data-testid="line-returned"]')).toBeNull();
    expect(container.querySelector('[data-testid="order-returns"]')).toBeNull();
    expect(container.textContent).not.toMatch(/returned/i);
    expect(container.textContent).not.toMatch(/Returns \(/);
    // The Fulfilled cells hold ONLY the number.
    for (const name of ["Women's Polo S", "Women's Polo M", "Men's Polo XL"]) {
      expect(fulfilledCell(container, name).textContent).toBe('1');
    }
    // The read was made (completed order) — it just found nothing.
    expect(loadOrderReturnsMock).toHaveBeenCalledTimes(1);
    expect(loadOrderReturnsMock).toHaveBeenCalledWith(SUPABASE_CLIENT, 'org-1', ORDER_ID);
  });

  // HONEST SCOPE: this compares two renders of the SAME (post-feature) page —
  // one where the returns read resolved [] and one where it THREW — and pins
  // that the throw degrades to exactly the empty-read render. It is NOT a diff
  // against a pre-feature baseline; no pre-feature HTML is stored (a stored
  // golden of a 1,100-line page would break on every unrelated copy change
  // and on the relative-time strings). The pre-feature SHAPE is pinned by
  // negation in the test above (no strip / sub-line / panel / "returned"
  // anywhere; Fulfilled cells hold only the number).
  it('a THROWN returns read renders the same HTML as an EMPTY one on a no-returns order (degrade, never break the page — same page both sides, not a pre-feature baseline)', async () => {
    const { container: ok } = await renderPage();
    const okHtml = ok.innerHTML;
    loadOrderReturnsMock.mockRejectedValueOnce(new Error('boom'));
    const { container: failed } = await renderPage();
    expect(loadOrderReturnsMock).toHaveBeenCalledTimes(2);
    expect(failed.innerHTML).toBe(okHtml);
    // And that render is the no-returns shape (so "same" is not "both broken").
    expect(failed.querySelector('[data-testid="order-return-summary"]')).toBeNull();
    expect(failed.querySelector('[data-testid="order-returns"]')).toBeNull();
    expect(failed.textContent).toContain('Total qty 3');
  });

  it.each(['approved', 'in_transit', 'backordered', 'cancelled', 'denied'] as const)(
    'a %s order never pays the returns read (nothing but a completed order can carry one)',
    async (status) => {
      orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ status }) }));
      await renderPage();
      expect(loadOrderReturnsMock).not.toHaveBeenCalled();
    },
  );

  it('the legacy "delivered" status IS returnable and pays the read', async () => {
    orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ status: 'delivered' }) }));
    await renderPage();
    expect(loadOrderReturnsMock).toHaveBeenCalledTimes(1);
  });
});

describe('(a) a line with an applied return shows the returned qty and the RMA; the panel shows the return with its notes', () => {
  beforeEach(() => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
  });

  it('S line: shipped "1" stays, "1 returned" appears beneath it, hover/aria names the RMA; M and XL untouched', async () => {
    const { container } = await renderPage();
    const s = fulfilledCell(container, "Women's Polo S");
    expect(shippedFigure(s)).toBe('1');
    const sub = s.querySelector('[data-testid="line-returned"]') as HTMLElement;
    expect(sub).not.toBeNull();
    expect(sub.textContent).toBe('1 returned');
    expect(sub.getAttribute('title')).toBe(`1 returned on ${RMA_NUMBER}`);
    expect(sub.getAttribute('aria-label')).toBe(`1 returned on ${RMA_NUMBER}`);
    expect(fulfilledCell(container, "Women's Polo M").textContent).toBe('1');
    expect(fulfilledCell(container, "Men's Polo XL").textContent).toBe('1');
    expect(container.querySelectorAll('[data-testid="line-returned"]')).toHaveLength(1);
  });

  it('summary strip: "3 provided · 1 returned · net 2 with requester", with the exchange caveat on hover/aria and a link to the panel', async () => {
    const { container } = await renderPage();
    const strip = container.querySelector('[data-testid="order-return-summary"]') as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain('3 provided · 1 returned · net 2 with requester');
    const figure = strip.querySelector('[title]') as HTMLElement;
    expect(figure.getAttribute('title')).toContain('not counted');
    // Re-pinned by returns RX-3 PR stage, polish (e) (was: 'return notes',
    // the pre-RX-2 words): the caveat now says the replacement is its own
    // order and still names one recorded only in a return's notes.
    expect(figure.getAttribute('title')).toContain('its own order');
    expect(figure.getAttribute('title')).toContain('a return’s notes');
    expect(strip.querySelector('a[href="#order-returns"]')?.textContent).toBe('See returns');
  });

  // (g) SO-000085: the records say "net 2 with requester" but the requester holds
  // three shirts (the S came back and a Medium went out in person, recorded
  // only in the RMA notes). A hover-only caveat leaves the plain figure
  // misleading for anyone who never hovers, so the caveat is PRINTED.
  it('(g) the exchange-gap caveat is PRINTED in the strip — visible text, not only title/aria — verbatim and in the phone\'s words', async () => {
    const { container } = await renderPage();
    const strip = container.querySelector('[data-testid="order-return-summary"]') as HTMLElement;
    const note = strip.querySelector('[data-testid="order-return-summary-note"]') as HTMLElement;
    expect(note).not.toBeNull();
    // Re-pinned by returns RX-3 PR stage, polish (e) (was the pre-RX-2
    // sentence: "A replacement handed over in person and recorded only in a
    // return’s notes is not counted — read the return notes below."): an
    // exchange's replacement is its own order since RX-2. Claim kept: the
    // caveat is printed, verbatim, in the phone's words.
    expect(note.textContent).toBe(
      'Net is provided minus returned, counting only returns that were received and closed. A replacement from an exchange is its own order, listed with its return below, and is not counted here; nor is one recorded only in a return’s notes.',
    );
    // It is real rendered text, not an attribute: the strip's textContent
    // carries it, and it is not hidden from anyone.
    expect(strip.textContent).toContain('and is not counted here; nor is one recorded only in a return’s notes.');
    expect(note.getAttribute('aria-hidden')).toBeNull();
    expect(note.hasAttribute('hidden')).toBe(false);
    expect(note.getAttribute('title')).toBeNull();
    // Same constant the phone prints beneath its Returns card.
    expect(note.textContent).toBe(mobile.ORDER_RETURN_SUMMARY_NOTE);
    // The figure itself still carries the caveat for a reader who lands on it alone.
    expect(strip.querySelector('[title]')?.getAttribute('title')).toBe(mobile.ORDER_RETURN_SUMMARY_NOTE);
    // And the strip prints it exactly once (no duplicate paragraph).
    expect(strip.querySelectorAll('[data-testid="order-return-summary-note"]')).toHaveLength(1);
  });

  it('panel: heading, RMA number, Closed badge, reason, the applied restock line naming the item, and the NOTES verbatim', async () => {
    const { container } = await renderPage();
    const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.id).toBe('order-returns');
    expect(panel.querySelector('h2')?.textContent).toBe('Returns (1)');
    const row = panel.querySelector('[data-testid="order-return"]') as HTMLElement;
    expect(row.textContent).toContain(RMA_NUMBER);
    expect(row.textContent).toContain('Closed');
    expect(row.textContent).toContain('Other');
    expect(row.textContent).toContain("1 × Women's Polo S — Restock · applied");
    expect(row.querySelector('[data-testid="order-return-notes"]')?.textContent).toBe(RMA_NOTES);
  });

  it('MUTATION: the same page with returned_quantity back at 0 and no returns has none of it', async () => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(0) }));
    loadOrderReturnsMock.mockResolvedValue([]);
    const { container } = await renderPage();
    expect(container.querySelector('[data-testid="line-returned"]')).toBeNull();
    expect(container.querySelector('[data-testid="order-return-summary"]')).toBeNull();
    expect(container.querySelector('[data-testid="order-returns"]')).toBeNull();
  });

  it('a returned figure with the returns read FAILED still renders from returned_quantity — the RMA name simply is not known', async () => {
    loadOrderReturnsMock.mockRejectedValueOnce(new Error('boom'));
    const { container } = await renderPage();
    const sub = container.querySelector('[data-testid="line-returned"]') as HTMLElement;
    expect(sub.textContent).toBe('1 returned');
    expect(sub.getAttribute('title')).toBe('1 returned');
    expect(container.querySelector('[data-testid="order-returns"]')).toBeNull();
    expect(container.querySelector('[data-testid="order-return-summary"]')?.textContent).toContain(
      '3 provided · 1 returned · net 2 with requester',
    );
  });
});

describe('(b) fulfilled is NEVER rewritten by a return', () => {
  it('returned_quantity 0 -> 1 on the S line: shipped figure stays "1", Owed stays "0", Total qty stays 3', async () => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(0) }));
    const before = await renderPage();
    expect(shippedFigure(fulfilledCell(before.container, "Women's Polo S"))).toBe('1');
    expect(owedCell(before.container, "Women's Polo S").textContent).toBe('0');
    expect(before.container.textContent).toContain('Total qty 3');

    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
    const after = await renderPage();
    expect(shippedFigure(fulfilledCell(after.container, "Women's Polo S"))).toBe('1');
    // A return does not re-owe a unit that shipped and came back.
    expect(owedCell(after.container, "Women's Polo S").textContent).toBe('0');
    expect(after.container.textContent).toContain('Total qty 3');
    // And no partial-fulfilment banner appears — nothing is owed.
    expect(after.container.textContent).not.toContain('Partially fulfilled');
  });
});

describe('(f) the summary reads SHIPPED (quantity_fulfilled), never STAGED (quantity_picked)', () => {
  // quantity_picked is what a picker STAGED; quantity_fulfilled is what
  // SHIPPED at hand-over. Every fixture elsewhere in this file has the two
  // equal, which is exactly the fixture under which summing the wrong column
  // stays green — so these two make them differ, in both directions.
  it('staged 2 / shipped 1 on the M line: the strip says "3 provided" (1+1+1 shipped), NOT "4 provided" (1+2+1 staged); Owed follows shipped', async () => {
    orderGet.mockResolvedValue(
      detailFixture({
        lines: [
          line(S_LINE, "Women's Polo S", { returned_quantity: 1 }),
          line(M_LINE, "Women's Polo M", { quantity_requested: 2, quantity_picked: 2, quantity_fulfilled: 1 }),
          line(XL_LINE, "Men's Polo XL"),
        ],
      }),
    );
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
    const { container } = await renderPage();
    const figure = container.querySelector('[data-testid="order-return-summary"] [title]') as HTMLElement;
    expect(figure.childNodes[0]?.textContent).toBe('3 provided · 1 returned · net 2 with requester');
    expect(figure.textContent).not.toContain('4 provided');
    // The M line: shipped 1 of 2 → Owed 1 (staged units are not provided).
    expect(shippedFigure(fulfilledCell(container, "Women's Polo M"))).toBe('1');
    expect(owedCell(container, "Women's Polo M").textContent).toBe('1');
  });

  it('staged NULL / shipped 1 on the M line (0245 close_partial clears quantity_picked): the strip still says "3 provided", NOT "2 provided"', async () => {
    orderGet.mockResolvedValue(
      detailFixture({
        lines: [
          line(S_LINE, "Women's Polo S", { returned_quantity: 1 }),
          line(M_LINE, "Women's Polo M", { quantity_picked: null, quantity_fulfilled: 1 }),
          line(XL_LINE, "Men's Polo XL"),
        ],
      }),
    );
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
    const { container } = await renderPage();
    const figure = container.querySelector('[data-testid="order-return-summary"] [title]') as HTMLElement;
    expect(figure.childNodes[0]?.textContent).toBe('3 provided · 1 returned · net 2 with requester');
    expect(figure.textContent).not.toContain('2 provided');
    expect(fulfilledCell(container, "Women's Polo M").textContent).toBe('1');
  });
});

describe('(d) an unapplied return counts for nothing in the returned figure — the rule is the applied latch', () => {
  it.each(['requested', 'approved', 'received'] as const)(
    'in-flight %s RMA (applied=false, returned_quantity 0): no "returned" on the line or strip; the panel lists it as pending',
    async (status) => {
      orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(0) }));
      loadOrderReturnsMock.mockResolvedValue([
        closedRma({
          status,
          closedAt: null,
          lines: [{ orderRequestLineId: S_LINE, itemId: `item-${S_LINE}`, quantity: 1, disposition: 'restock', applied: false }],
        }),
      ]);
      const { container } = await renderPage();
      expect(container.querySelector('[data-testid="line-returned"]')).toBeNull();
      expect(container.querySelector('[data-testid="order-return-summary"]')).toBeNull();
      const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
      expect(panel).not.toBeNull();
      expect(panel.textContent).toContain(mobile.RETURN_STATUS_LABELS[status]);
      expect(panel.textContent).toContain("1 × Women's Polo S — Restock · pending");
    },
  );

  it.each(['denied', 'cancelled'] as const)(
    '%s RMA (applied=false): nothing returned anywhere; the panel still shows the history with its status',
    async (status) => {
      orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(0) }));
      loadOrderReturnsMock.mockResolvedValue([
        closedRma({
          status,
          closedAt: null,
          lines: [{ orderRequestLineId: S_LINE, itemId: `item-${S_LINE}`, quantity: 1, disposition: 'scrap', applied: false }],
        }),
      ]);
      const { container } = await renderPage();
      expect(container.querySelector('[data-testid="line-returned"]')).toBeNull();
      expect(container.querySelector('[data-testid="order-return-summary"]')).toBeNull();
      const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
      expect(panel.textContent).toContain(mobile.RETURN_STATUS_LABELS[status]);
      // Re-pinned by returns RX-3 PR stage, polish (d) (was: "Scrap ·
      // pending"): a denied or cancelled RMA waits for nothing, so its
      // unapplied line reads "not returned". Claim kept: nothing returned.
      expect(panel.textContent).toContain("1 × Women's Polo S — Scrap · not returned");
      expect(panel.textContent).not.toContain('· pending');
    },
  );

  it('MUTATION: the same RMA once APPLIED (closed, applied=true, returned_quantity 1) IS counted', async () => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
    const { container } = await renderPage();
    expect(container.querySelector('[data-testid="line-returned"]')?.textContent).toBe('1 returned');
    expect(container.querySelector('[data-testid="order-return-summary"]')).not.toBeNull();
  });

  it('a pending RMA on a line that ALSO has an applied one: the figure is the applied count; the hover names both; every row renders; date prefers closedAt; the strip aria carries the caveat', async () => {
    // Fixed clock (Date only — timers untouched) so the relative dates are
    // literal: the closed RMA was CREATED two days ago and CLOSED three hours
    // ago; the pending one was created 32 minutes ago and has no closedAt.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-17T20:12:00Z'));
    try {
      orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
      loadOrderReturnsMock.mockResolvedValue([
        closedRma({ createdAt: '2026-08-15T17:10:00Z', closedAt: '2026-08-17T17:12:00Z' }),
        closedRma({
          id: 'r2',
          returnNumber: 'RMA-2',
          status: 'requested',
          createdAt: '2026-08-17T19:40:00Z',
          closedAt: null,
          notes: null,
          lines: [{ orderRequestLineId: S_LINE, itemId: `item-${S_LINE}`, quantity: 1, disposition: 'restock', applied: false }],
        }),
      ]);
      const { container } = await renderPage();
      const sub = container.querySelector('[data-testid="line-returned"]') as HTMLElement;
      expect(sub.textContent).toBe('1 returned');
      expect(sub.getAttribute('title')).toBe(`1 returned on ${RMA_NUMBER}; 1 pending on RMA-2`);
      const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
      expect(panel.querySelector('h2')?.textContent).toBe('Returns (2)');

      // W18: the heading's count is the number of rows actually rendered —
      // both RMAs, oldest first, each with its own handle, status and line.
      const rows = Array.from(panel.querySelectorAll('[data-testid="order-return"]')) as HTMLElement[];
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain(RMA_NUMBER);
      expect(rows[0]!.textContent).toContain('Closed');
      expect(rows[0]!.textContent).toContain("1 × Women's Polo S — Restock · applied");
      expect(rows[0]!.querySelector('[data-testid="order-return-notes"]')?.textContent).toBe(RMA_NOTES);
      expect(rows[1]!.textContent).toContain('RMA-2');
      expect(rows[1]!.textContent).toContain('Requested');
      expect(rows[1]!.textContent).toContain("1 × Women's Polo S — Restock · pending");
      expect(rows[1]!.querySelector('[data-testid="order-return-notes"]')).toBeNull();

      // W16: the date beside the reason is closedAt when the return closed
      // ("3 hours ago", not the "2 days ago" of its createdAt), and createdAt
      // when it has not (RMA-2: "32 minutes ago").
      expect(rows[0]!.textContent).toContain('Other · 3 hours ago');
      expect(rows[0]!.textContent).not.toContain('2 days ago');
      expect(rows[1]!.textContent).toContain('Other · 32 minutes ago');

      // W17: the strip's figure carries the summary AND the caveat in its
      // aria-label, literally.
      const figure = container.querySelector('[data-testid="order-return-summary"] [title]') as HTMLElement;
      expect(figure.getAttribute('aria-label')).toBe(
        // Re-pinned by returns RX-3 PR stage, polish (e): the caveat's new words.
        '3 provided · 1 returned · net 2 with requester. Net is provided minus returned, counting only returns that were received and closed. A replacement from an exchange is its own order, listed with its return below, and is not counted here; nor is one recorded only in a return’s notes.',
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the RMA number links to the returns page only when that page would open for this viewer', () => {
  beforeEach(() => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
  });

  it('no returns permission: plain text, no link — but the panel and notes still render', async () => {
    setViewer([]);
    const { container } = await renderPage();
    const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
    expect(panel.querySelector(`a[href="/dashboard/returns/${RMA_ID}"]`)).toBeNull();
    expect(panel.textContent).toContain(RMA_NUMBER);
    expect(panel.textContent).toContain(RMA_NOTES);
    // No module check paid for a viewer who gets no link.
    expect(checkModuleAccessMock).not.toHaveBeenCalledWith('returns');
  });

  it('returns:read + module ON: the number is a link to /dashboard/returns/[id]', async () => {
    setViewer(['returns:read']);
    checkModuleAccessMock.mockImplementation(async (m) => ({ enabled: m === 'returns', canManage: false }));
    const { container } = await renderPage();
    const a = container.querySelector(`a[href="/dashboard/returns/${RMA_ID}"]`);
    expect(a?.textContent).toBe(RMA_NUMBER);
  });

  it('returns:read + module OFF: no link (that page redirects when the module is off); panel still renders', async () => {
    setViewer(['returns:read']);
    checkModuleAccessMock.mockResolvedValue({ enabled: false, canManage: false });
    const { container } = await renderPage();
    expect(container.querySelector(`a[href="/dashboard/returns/${RMA_ID}"]`)).toBeNull();
    expect(container.querySelector('[data-testid="order-returns"]')).not.toBeNull();
  });

  it('returns:manage + module ON: linked as well', async () => {
    setViewer(['returns:manage'], 'manager');
    checkModuleAccessMock.mockImplementation(async (m) => ({ enabled: m === 'returns', canManage: false }));
    const { container } = await renderPage();
    expect(container.querySelector(`a[href="/dashboard/returns/${RMA_ID}"]`)).not.toBeNull();
  });
});

describe('(e) the phone says what the web page renders — pinned against the MOBILE module', () => {
  const MOBILE_LINES = so85Lines(1).map((l) => ({
    orderRequestLineId: l.id,
    name: l.item.name,
    requested: l.quantity_requested,
    fulfilled: l.quantity_fulfilled,
    returned: l.returned_quantity,
  }));

  beforeEach(() => {
    orderGet.mockResolvedValue(detailFixture({ lines: so85Lines(1) }));
    loadOrderReturnsMock.mockResolvedValue([closedRma()]);
  });

  it('summary strip text === mobile.formatOrderReturnSummary(mobile.orderReturnSummary(lines))', async () => {
    const { container } = await renderPage();
    const web = container.querySelector('[data-testid="order-return-summary"] [title]')?.childNodes[0]?.textContent;
    const phone = mobile.formatOrderReturnSummary(mobile.orderReturnSummary(MOBILE_LINES)!);
    expect(web).toBe(phone);
    expect(phone).toBe('3 provided · 1 returned · net 2 with requester');
    // and the caveat both surfaces PRINT is the same constant — the phone
    // prints it beneath its Returns card; web prints it beneath the figure
    // (visible text) and also carries it in the figure's title.
    expect(
      container.querySelector('[data-testid="order-return-summary"] [data-testid="order-return-summary-note"]')
        ?.textContent,
    ).toBe(mobile.ORDER_RETURN_SUMMARY_NOTE);
    expect(container.querySelector('[data-testid="order-return-summary"] [title]')?.getAttribute('title')).toBe(
      mobile.ORDER_RETURN_SUMMARY_NOTE,
    );
  });

  it('per line: web\'s "N returned" sub-cell is exactly the fragment the phone appends after "fulfilled"', async () => {
    const { container } = await renderPage();
    for (const l of MOBILE_LINES) {
      const phone = mobile.describeLineFulfilment(l);
      const cell = fulfilledCell(container, l.name);
      const web = cell.querySelector('[data-testid="line-returned"]')?.textContent ?? null;
      if (l.returned > 0) {
        expect(phone).toBe(`fulfilled · ${web}`);
      } else {
        expect(web).toBeNull();
        expect(phone).toBe('fulfilled');
      }
    }
  });

  it('panel row + status + reason === the phone\'s describeReturnLine / returnStatusLabel / returnReasonLabel', async () => {
    const { container } = await renderPage();
    const row = container.querySelector('[data-testid="order-return"]') as HTMLElement;
    const rma = closedRma();
    const rl = rma.lines[0]!;
    const phoneLine = mobile.describeReturnLine({
      quantity: rl.quantity,
      itemName: mobile.returnLineItemName(rl, MOBILE_LINES),
      disposition: rl.disposition,
      applied: rl.applied,
      returnStatus: rma.status,
    });
    expect(row.textContent).toContain(phoneLine);
    expect(row.textContent).toContain(mobile.returnStatusLabel('closed'));
    expect(row.textContent).toContain(mobile.returnReasonLabel('other'));
    expect(row.textContent).toContain(mobile.returnHandle(rma));
  });

  it('the phone reads the SAME columns web reads (select strings agree column for column)', () => {
    const webSource = readFileSync(
      path.resolve(__dirname, '../../../../../server/services/returns.ts'),
      'utf8',
    );
    const m = webSource.match(/export async function loadOrderReturns[\s\S]*?\.select\(\s*`([\s\S]*?)`/);
    expect(m, 'loadOrderReturns select not found').not.toBeNull();
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
    expect(norm(m![1]!)).toBe(norm(mobile.ORDER_RETURNS_SELECT));
  });

  it('the mobile screen renders THROUGH the module (no hand-rolled copy of the sub-line or the summary)', () => {
    const screen = readFileSync(
      path.resolve(__dirname, '../../../../../../../mobile/app/order/[id].tsx'),
      'utf8',
    );
    for (const call of [
      'describeLineFulfilment(',
      'formatOrderReturnSummary(',
      'orderReturnSummary(',
      'describeReturnLine(',
      'returnStatusLabel(',
      'describeReturnMeta(',
      'returnHandle(',
      'parseOrderReturns(',
      'shouldLoadOrderReturns(',
      'shouldShowReturnsSection(',
      '.select(ORDER_RETURNS_SELECT)',
      'ORDER_RETURN_SUMMARY_NOTE',
    ]) {
      expect(screen, `mobile screen must call ${call}`).toContain(call);
    }
    // The pre-feature hand-rolled ternary is gone.
    expect(screen).not.toContain('{l.fulfilled} provided · {l.requested - l.fulfilled} owed');
    // And no literal "returned" WORDING is typed into the screen itself —
    // only the field name (`l.returned`, `returned: …`) may appear once
    // comments are stripped.
    const code = screen
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(code).not.toMatch(/(?<![.\w])returned(?![\w])(?!\s*[:,}])/);
  });
});

describe("(h) the requester's own order: Return or exchange, and their requests in their words (returns RX-3)", () => {
  const ADMIN = { tag: 'service-role' };
  // A placeholder for the return link's token: a valid v4 UUID with low entropy,
  // so it never reads as a secret, and no other id in this file shares it.
  const LINK_ID = '22222222-2222-4222-8222-222222222222';
  const REQUEST = {
    returnNumber: 'RMA-20261011-ABC123',
    createdAt: '2026-10-11T17:00:00.000Z',
    returnStatus: 'approved',
    exchangeStatus: 'waiting_for_return',
    sentences: ['Replacement reserved. Waiting for your return.'],
    replacementOrderNumber: 'SO-000104',
    lines: [
      {
        returning: { name: "Women's Polo", sizeLabel: 'Size S', quantity: 1 },
        exchange: { state: 'approved', replacement: { name: "Women's Polo", sizeLabel: 'Size M', quantity: 1 }, substituted: false },
      },
    ],
  };

  beforeEach(() => {
    adminHolder.client = ADMIN;
    // The requester's own completed order, in an organization with Returns on.
    orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ requester_user_id: 'u1' }) }));
    checkModuleAccessMock.mockImplementation(async (moduleId: string) => ({ enabled: moduleId === 'returns', canManage: false }));
    resolveReturnTokenMock.mockResolvedValue(LINK_ID);
    trackingForOrderMock.mockResolvedValue([REQUEST]);
  });

  it('labels the link Return or exchange, and lists their requests with the sentences, the items and the replacement SO', async () => {
    const { container } = await renderPage();
    const link = Array.from(container.querySelectorAll('a')).find((a) => a.getAttribute('href') === `/returns/request/${LINK_ID}`);
    expect(link?.textContent).toBe('Return or exchange');
    expect(resolveReturnTokenMock).toHaveBeenCalledWith(ADMIN, ORDER_ID);
    expect(trackingForOrderMock).toHaveBeenCalledTimes(1);
    expect(trackingForOrderMock).toHaveBeenCalledWith(ADMIN, 'org-1', ORDER_ID);
    const section = container.querySelector('#your-requests') as HTMLElement;
    expect(section).not.toBeNull();
    expect(section.querySelector('h2')?.textContent).toBe('Your requests on this order');
    expect(section.textContent).toContain('RMA-20261011-ABC123');
    expect(section.textContent).toContain('Replacement reserved. Waiting for your return.');
    expect(section.textContent).toContain("Women's Polo, S ×1");
    expect(section.textContent).toContain("Women's Polo, M ×1");
    expect(section.textContent).toContain('SO-000104');
  });

  // RX-3 fix round 1 (desk checks L6): a handed-over member order with no
  // return token (9 in production at 0395) had no web entry while the phone's
  // member routes served it. The page opens the requester form over the
  // member routes instead of a link.
  it('an order with no return token opens the form over the member routes: a button, never a token link', async () => {
    resolveReturnTokenMock.mockResolvedValue(null);
    const { container } = await renderPage();
    expect(Array.from(container.querySelectorAll('a')).some((a) => (a.getAttribute('href') ?? '').startsWith('/returns/request/'))).toBe(false);
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Return or exchange');
    expect(button).toBeDefined();
    // The requests still show.
    expect(container.querySelector('#your-requests')).not.toBeNull();
  });

  it('says Request a return while exchanges are switched off', async () => {
    exchangeSwitch.on = false;
    const { container } = await renderPage();
    const link = Array.from(container.querySelectorAll('a')).find((a) => a.getAttribute('href') === `/returns/request/${LINK_ID}`);
    expect(link?.textContent).toBe('Request a return');
  });

  it('shows no section when the requester has no requests on the order', async () => {
    trackingForOrderMock.mockResolvedValue([]);
    const { container } = await renderPage();
    expect(container.querySelector('#your-requests')).toBeNull();
    expect(container.textContent).not.toContain('Your requests on this order');
  });

  it("never reads another member's requests: someone else's order pays no read and shows no section", async () => {
    orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ requester_user_id: 'other-user' }) }));
    const { container } = await renderPage();
    expect(trackingForOrderMock).not.toHaveBeenCalled();
    expect(container.querySelector('#your-requests')).toBeNull();
  });

  it('a viewer who manages returns gets the staff dialog instead, and pays no requester read', async () => {
    setViewer(['returns:manage']);
    await renderPage();
    expect(trackingForOrderMock).not.toHaveBeenCalled();
    expect(resolveReturnTokenMock).not.toHaveBeenCalled();
  });

  it('reads nothing while Returns is switched off, or before the order is handed over', async () => {
    checkModuleAccessMock.mockResolvedValue({ enabled: false, canManage: false });
    await renderPage();
    expect(trackingForOrderMock).not.toHaveBeenCalled();
    checkModuleAccessMock.mockImplementation(async (moduleId: string) => ({ enabled: moduleId === 'returns', canManage: false }));
    orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ requester_user_id: 'u1', status: 'approved' }) }));
    await renderPage();
    expect(trackingForOrderMock).not.toHaveBeenCalled();
  });

  it('renders without the section when no admin client is configured', async () => {
    adminHolder.client = null;
    const { container } = await renderPage();
    expect(trackingForOrderMock).not.toHaveBeenCalled();
    expect(container.querySelector('#your-requests')).toBeNull();
  });

  // RX-3 fix round 1 (desk checks H1, M1 and M2): the staff "Returns (N)"
  // panel renders for every member (RLS), so the requester's own request
  // showed twice, the second time in staff words (the reason, "Restock ·
  // pending", "Waiting for returned item", the staff notes). One core rule
  // with the phone (requesterReturnsView): a requester who cannot read
  // returns sees it once, as their tracking.
  describe("each own request once, in the requester's words", () => {
    const ownRma = closedRma({
      id: 'rma-own',
      returnNumber: REQUEST.returnNumber,
      status: 'approved',
      reasonCode: 'wrong_size',
      notes: 'Staff note: customer called twice',
      closedAt: null,
      lines: [{ orderRequestLineId: S_LINE, itemId: `item-${S_LINE}`, quantity: 1, disposition: 'restock', applied: false }],
      exchangeLines: ["Exchange: Women's Polo, M ×1 → SO-000104 (Waiting for returned item)"],
    });
    const staffRma = closedRma({ id: 'rma-staff', returnNumber: 'RMA-STAFF-1' });

    it('a requester without returns:read: the tracking only, no staff panel and no staff words', async () => {
      loadOrderReturnsMock.mockResolvedValue([ownRma]);
      const { container } = await renderPage();
      const text = container.textContent ?? '';
      expect(text.split(REQUEST.returnNumber).length - 1).toBe(1);
      expect(container.querySelector('#your-requests')?.textContent).toContain(REQUEST.returnNumber);
      expect(container.querySelector('[data-testid="order-returns"]')).toBeNull();
      expect(text).not.toContain('Restock');
      expect(text).not.toContain('Waiting for returned item');
      expect(text).not.toContain('Staff note: customer called twice');
      expect(text).not.toMatch(/Returns \(\d+\)/);
    });

    it('a return staff made on their order keeps its card beside the tracking (D15)', async () => {
      loadOrderReturnsMock.mockResolvedValue([ownRma, staffRma]);
      const { container } = await renderPage();
      const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
      expect(panel).not.toBeNull();
      expect(panel.textContent).toContain('Returns (1)');
      expect(panel.textContent).toContain('RMA-STAFF-1');
      expect(panel.textContent).not.toContain(REQUEST.returnNumber);
    });

    it('a requester who can read returns (not manage) gets the tracking and keeps the card that opens the RMA, as on the phone', async () => {
      setViewer(['returns:read']);
      loadOrderReturnsMock.mockResolvedValue([ownRma]);
      const { container } = await renderPage();
      expect(trackingForOrderMock).toHaveBeenCalledTimes(1);
      expect(container.querySelector('#your-requests')?.textContent).toContain(REQUEST.returnNumber);
      const panel = container.querySelector('[data-testid="order-returns"]') as HTMLElement;
      expect(panel.querySelector('a[href="/dashboard/returns/rma-own"]')).not.toBeNull();
    });
  });
});

// F14: "Send return request" on the requester's own requests. The draft goes
// to the organization's delivery-request mailboxes (reserved test domains
// here); nothing in this file opens a window or sends anything.
describe("(i) the requester's own request carries Send return request (F14)", () => {
  const ADMIN = { tag: 'service-role' };
  const ROUTING = {
    state: 'valid' as const,
    recipients: { to: 'intake@warehouse.test', cc: 'copy@warehouse.test' },
  };
  function request(over: Record<string, unknown> = {}) {
    return {
      returnNumber: 'RMA-20261110-AB12CD',
      createdAt: '2026-11-10T17:00:00.000Z',
      returnStatus: 'requested',
      exchangeStatus: 'none',
      sentences: ['Requested. The warehouse will review it.'],
      replacementOrderNumber: null,
      lines: [{ returning: { name: "Women's Polo", sizeLabel: 'Size S', quantity: 1 }, exchange: null }],
      ...over,
    };
  }
  const buttons = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Send return request');

  beforeEach(() => {
    adminHolder.client = ADMIN;
    orderGet.mockResolvedValue(
      detailFixture({
        request: requestFixture({ requester_user_id: 'u1' }),
        requesterEmail: 'juniper@school.test',
      }),
    );
    checkModuleAccessMock.mockImplementation(async (moduleId: string) => ({ enabled: moduleId === 'returns', canManage: false }));
    trackingForOrderMock.mockResolvedValue([request()]);
    vi.mocked(getOrgEmailRouting).mockResolvedValue(ROUTING);
  });

  it('an open request with the mailboxes saved: one button inside the card, reading the delivery-request routing of this organization', async () => {
    const { container } = await renderPage();
    const section = container.querySelector('#your-requests') as HTMLElement;
    expect(buttons(section)).toHaveLength(1);
    expect(buttons(container)).toHaveLength(1);
    expect(getOrgEmailRouting).toHaveBeenCalledWith('org-1', 'delivery_request');
  });

  it('the dialog names both mailboxes and the draft says what the card says, with the order facts and no reason or SKU', async () => {
    const { container } = await renderPage();
    await userEvent.click(buttons(container)[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Send return request' });
    expect(dialog.textContent).toContain(
      'This request will be emailed to intake@warehouse.test. A copy will also be sent to copy@warehouse.test.',
    );
    const body = dialog.querySelector('[data-testid="return-request-preview"]')!.textContent ?? '';
    expect(body.split('\n')).toEqual([
      'Return request',
      '',
      'Return: RMA-20261110-AB12CD',
      'Order: SO-000085',
      'Status: Requested',
      'Requested by: Juniper, juniper@school.test',
      'Warehouse: Warehouse A',
      '',
      'Items coming back:',
      "- Women's Polo, S ×1",
      '',
      'Open in StockPilot:',
      `https://stockpilotusa.com/dashboard/orders/${ORDER_ID}#your-requests`,
    ]);
    expect(dialog.textContent).toContain('StockPilot does not send it and does not create a ticket');
  });

  it('one button per open request; a closed, denied or cancelled request has none', async () => {
    trackingForOrderMock.mockResolvedValue([
      request({ returnNumber: 'RMA-A', returnStatus: 'requested' }),
      request({ returnNumber: 'RMA-B', returnStatus: 'approved' }),
      request({ returnNumber: 'RMA-C', returnStatus: 'received' }),
      request({ returnNumber: 'RMA-D', returnStatus: 'closed' }),
      request({ returnNumber: 'RMA-E', returnStatus: 'denied' }),
      request({ returnNumber: 'RMA-F', returnStatus: 'cancelled' }),
      request({ returnNumber: null, returnStatus: 'requested' }),
    ]);
    const { container } = await renderPage();
    expect(container.querySelectorAll('#your-requests > ul > li')).toHaveLength(7);
    expect(buttons(container)).toHaveLength(3);
  });

  it('no button when the mailboxes are not set, the saved value is invalid, or only the compiled fallback pair exists (the requests still show)', async () => {
    for (const state of [{ state: 'unset' as const }, { state: 'invalid' as const }, { state: 'fallback' as const }]) {
      vi.mocked(getOrgEmailRouting).mockResolvedValue(state as never);
      const { container, unmount } = await renderPage();
      expect(container.querySelector('#your-requests')).not.toBeNull();
      expect(buttons(container)).toHaveLength(0);
      unmount();
    }
  });

  it("someone else's order: no section, no button, and the mailboxes are not read", async () => {
    orderGet.mockResolvedValue(detailFixture({ request: requestFixture({ requester_user_id: 'other-user' }) }));
    const { container } = await renderPage();
    expect(buttons(container)).toHaveLength(0);
    expect(getOrgEmailRouting).not.toHaveBeenCalled();
  });

  it('a viewer who manages returns gets no button here (theirs is on the return page), and no mailbox read', async () => {
    setViewer(['returns:manage']);
    const { container } = await renderPage();
    expect(buttons(container)).toHaveLength(0);
    expect(getOrgEmailRouting).not.toHaveBeenCalled();
  });

  // RequesterTracking is a client component: whatever the page hands it is
  // written into the page's HTML, button or not. So the props are read off
  // the page's element tree, not off the rendered DOM.
  function requesterTrackingProps(node: unknown): Record<string, unknown> | null {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = requesterTrackingProps(child);
        if (found) return found;
      }
      return null;
    }
    if (!React.isValidElement(node)) return null;
    const props = node.props as Record<string, unknown>;
    if (node.type === RequesterTracking) return props;
    for (const value of Object.values(props)) {
      const found = requesterTrackingProps(value);
      if (found) return found;
    }
    return null;
  }
  const pageTree = () => OrderDetailPage({ params: Promise.resolve({ id: ORDER_ID }) });

  it('the mailboxes reach the client only when a card draws the button: none with no request, or with only closed or unnumbered ones', async () => {
    // The skeptic round (2026-11-12, replay.log lines 17 and 18): the HTML of
    // a requester's own completed order with no return named the mailboxes.
    for (const tracking of [
      [],
      [request({ returnNumber: 'RMA-D', returnStatus: 'closed' }), request({ returnNumber: 'RMA-E', returnStatus: 'denied' })],
      [request({ returnNumber: 'RMA-F', returnStatus: 'cancelled' }), request({ returnNumber: null, returnStatus: 'requested' })],
    ]) {
      trackingForOrderMock.mockResolvedValue(tracking);
      const props = requesterTrackingProps(await pageTree());
      expect(props, JSON.stringify(tracking)).not.toBeNull();
      expect(props!.returnRequest, JSON.stringify(tracking)).toBeNull();
      expect(JSON.stringify(props), JSON.stringify(tracking)).not.toContain('intake@warehouse.test');
    }
    // Control: one open request among closed ones hands the mailboxes over.
    trackingForOrderMock.mockResolvedValue([
      request({ returnNumber: 'RMA-D', returnStatus: 'closed' }),
      request({ returnNumber: 'RMA-B', returnStatus: 'approved' }),
    ]);
    const props = requesterTrackingProps(await pageTree());
    expect((props!.returnRequest as { recipients: { to: string } }).recipients.to).toBe('intake@warehouse.test');
  });

  it('no button while Returns is switched off', async () => {
    checkModuleAccessMock.mockResolvedValue({ enabled: false, canManage: false });
    const { container } = await renderPage();
    expect(buttons(container)).toHaveLength(0);
  });
});
