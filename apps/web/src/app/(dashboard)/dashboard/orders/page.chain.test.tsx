import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Orders list's server chain before rows: the service context (whose
 * GoTrue factors read the list waits on) starts beside the module gate, not
 * after it, and the gate still answers before any order is read. Same change
 * and reasoning as the Books page (books/page.chain.test.tsx): each serial
 * Supabase level is another chance at a 1-8 s gateway stall (3-5% of calls
 * from Vercel on weekday daytimes, 2026-09-22), and started after the gate
 * the GoTrue request waited for the gate's own round trip.
 */

const events: string[] = [];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0));
};

const h = vi.hoisted(() => ({
  enabled: true,
  gate: null as null | Promise<void>,
  contextFails: false,
}));

const m = vi.hoisted(() => ({
  checkModuleAccess: vi.fn(),
  requireOrgContext: vi.fn(),
  withContext: vi.fn(),
  list: vi.fn(),
  myRequests: vi.fn(),
  notEnabledProps: vi.fn(),
}));

function logged<T>(name: string, fn: () => Promise<T>): Promise<T> {
  events.push(`${name}:start`);
  return fn().then(
    (v) => {
      events.push(`${name}:end`);
      return v;
    },
    (e: unknown) => {
      events.push(`${name}:error`);
      throw e;
    },
  );
}

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/lib/modules/module-gate', () => ({ checkModuleAccess: m.checkModuleAccess }));
vi.mock('@/components/dashboard/module-not-enabled', () => ({
  ModuleNotEnabled: (props: Record<string, unknown>) => {
    m.notEnabledProps(props);
    return null;
  },
}));
vi.mock('@/components/orders/orders-export-menu', () => ({ OrdersExportMenu: () => null }));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
vi.mock('@/components/perf/perf-useful', () => ({
  PerfUseful: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: m.requireOrgContext }));
vi.mock('@/server/services/context', () => ({ withContext: m.withContext }));
vi.mock('@/server/services/order-requests', () => ({
  OrderRequestsService: {
    forCurrentUser: vi.fn(async () => {
      // forCurrentUser resolves auth through the request-cached withContext.
      await m.withContext();
      return { list: m.list, myRequests: m.myRequests };
    }),
  },
}));

import OrdersPage from './page';

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

beforeEach(() => {
  vi.clearAllMocks();
  events.length = 0;
  h.enabled = true;
  h.gate = null;
  h.contextFails = false;
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
  m.checkModuleAccess.mockImplementation((id: string) =>
    logged(`module:${id}`, async () => {
      if (h.gate) await h.gate;
      return { enabled: h.enabled, canManage: true };
    }),
  );
  m.requireOrgContext.mockImplementation(() =>
    logged('ctx', async () => ({
      organizationId: 'org-1',
      userId: 'u-1',
      role: 'admin',
      permissions: new Set(['orders:approve']),
    })),
  );
  // Request-cached in production: every call gets the same promise.
  let started: Promise<unknown> | null = null;
  m.withContext.mockImplementation(() => {
    started ??= logged('withContext', async () => {
      if (h.contextFails) throw new Error('context read failed');
      return { organizationId: 'org-1' };
    });
    return started;
  });
  m.list.mockImplementation(() => logged('list', async () => []));
  m.myRequests.mockImplementation(() => logged('myRequests', async () => []));
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

function callPage(params: Record<string, string> = {}) {
  return OrdersPage({ searchParams: Promise.resolve(params) });
}

describe('Orders page: server chain before rows', () => {
  it('the service context starts beside the orders gate, before it answers', async () => {
    const gate = deferred<void>();
    h.gate = gate.promise;

    const page = callPage();
    await flush();
    expect(events).toContain('withContext:start');
    expect(events).not.toContain('module:orders:end');
    expect(m.list).not.toHaveBeenCalled();

    gate.resolve();
    render(await page);
    expect(m.list).toHaveBeenCalledTimes(1);
    // One context for the whole render, the early one.
    expect(events.filter((e) => e === 'withContext:start')).toHaveLength(1);
  });

  it('nothing is read when the gate says no, and a failing early context is observed', async () => {
    h.enabled = false;
    h.contextFails = true;

    render(await callPage());
    await flush();
    expect(m.notEnabledProps).toHaveBeenCalledWith(expect.objectContaining({ moduleId: 'orders' }));
    expect(m.list).not.toHaveBeenCalled();
    expect(m.myRequests).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });
});

// L88: the dashboard's "waiting for signature" card opens this filter. It is
// not in the tab strip, so the page says what it shows and links back.
describe('Orders page: the Waiting for signature filter (L88)', () => {
  it('lists staged-for-pickup and in-transit orders, says so, and links back to all active orders', async () => {
    const view = render(await callPage({ status: 'awaiting_signature' }));

    expect(m.list).toHaveBeenCalledWith(
      expect.objectContaining({ status: ['staged_for_pickup', 'in_transit'] }),
    );
    expect(view.getByText('Waiting for signature')).toBeTruthy();
    const back = view.getByText('Show all active orders').closest('a');
    expect(back?.getAttribute('href')).toBe('/dashboard/orders?status=all_active');
    // Not a tab: the strip does not grow a tenth entry.
    const strip = view.getByRole('navigation', { name: 'Status' });
    expect(strip.querySelectorAll('a')).toHaveLength(9);
  });

  it('an ordinary tab shows no filter line', async () => {
    const view = render(await callPage({ status: 'in_transit' }));
    expect(view.queryByText('Show all active orders')).toBeNull();
  });
});

describe('Orders page: the Exchange chip (returns RX-2)', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 'o1',
    orderNumber: 104,
    status: 'approved',
    warehouseId: 'w1',
    warehouseName: 'Warehouse A',
    requesterUserId: null,
    requesterEmail: 'pat@example.com',
    requesterName: 'Pat',
    requesterOrgLabel: null,
    requesterDeleted: false,
    source: 'internal',
    lineCount: 1,
    totalQuantity: 1,
    notes: null,
    createdAt: '2026-10-05T00:00:00Z',
    updatedAt: '2026-10-05T00:00:00Z',
    approvedAt: null,
    deliveredAt: null,
    fulfillmentType: 'pickup',
    assignedPickerId: null,
    assignedPickerName: null,
    assignedDeliveryUserId: null,
    assignedDeliveryUserName: null,
    ...over,
  });

  it('a replacement row says Exchange and the gate words; an ordinary row says nothing', async () => {
    m.list.mockImplementation(() =>
      logged('list', async () => [
        row({ id: 'o1', replacementForReturnId: 'rma-1', exchange: { returnId: 'rma-1', returnNumber: 'RMA-1', state: 'Waiting for return' } }),
        row({ id: 'o2', orderNumber: 105, replacementForReturnId: null, exchange: null }),
      ]),
    );
    const { container } = render(await callPage());
    const chips = container.querySelectorAll('[data-testid="order-exchange-chip"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toBe('Exchange · Waiting for return');
  });
});
