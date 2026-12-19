// @vitest-environment happy-dom
/**
 * The Accounts item box with more items than the page loads (docket F11 piece
 * 1): an item past the loaded rows is found by the server and added, the
 * request asks for the set the box always offered, and the first-N-of-more
 * sentence shows only when there are more.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ addCatalog: vi.fn(), setPrice: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/customers', () => ({
  addCatalogItemAction: h.addCatalog,
  createCustomerAction: vi.fn(),
  createPriceListAction: vi.fn(),
  inviteCustomerUserAction: vi.fn(),
  removeCatalogItemAction: vi.fn(),
  removeCustomerUserAction: vi.fn(),
  removePriceAction: vi.fn(),
  setPriceAction: h.setPrice,
  updateCustomerAction: vi.fn(),
}));

import { CustomersPanel } from './customers-panel';

import type { CustomerRow } from '@/server/services/customers';

const ALL = Array.from({ length: 1200 }, (_, i) => {
  const n = String(i).padStart(4, '0');
  return { id: `item-${n}`, sku: `SKU-${n}`, name: `Sample item ${n}` };
});
const LOADED = ALL.slice(0, 1000);
const PAST = ALL[1100]!;

const CUSTOMER = {
  id: 'cust-1',
  name: 'Test Academy',
  notes: null,
  status: 'active',
  price_list_id: null,
  price_list_name: null,
  user_count: 0,
  catalog_count: 0,
} as unknown as CustomerRow;

let requests: string[];
beforeEach(() => {
  vi.clearAllMocks();
  h.addCatalog.mockResolvedValue({ ok: true, data: null });
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      requests.push(input);
      const q = new URL(input, 'https://x.test').searchParams.get('q') ?? '';
      const items = ALL.filter((i) => i.sku.includes(q)).map((i) => ({
        ...i,
        barcode: null,
        item_type: 'product',
        unit_cost: 1,
        group_id: null,
        variant_size: null,
      }));
      return { ok: true, json: async () => ({ items, total: items.length }) } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function renderPanel(itemsTotal = 1200) {
  return render(
    <CustomersPanel
      customers={[CUSTOMER]}
      priceLists={[]}
      items={LOADED}
      itemsTotal={itemsTotal}
      usersByCustomer={{ 'cust-1': [] }}
      catalogByCustomer={{ 'cust-1': [] }}
      pricesByList={{}}
      entitled
    />,
  );
}

describe('CustomersPanel item box with more items than the page loads', () => {
  it('finds an item past the cut, adds it to the catalog, and asks for the set the box always offered', async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Test Academy/ }));
    await user.type(
      screen.getByPlaceholderText("Add an item to this customer's catalog…"),
      'SKU-1100',
    );
    await user.click(await screen.findByRole('button', { name: /Sample item 1100/ }));
    expect(h.addCatalog).toHaveBeenCalledWith({ customerId: 'cust-1', itemId: PAST.id });
    const p = new URL(requests.at(-1)!, 'https://x.test').searchParams;
    expect([...new Set(p.keys())].sort()).toEqual(['isbn', 'limit', 'q', 'slim', 'sort']);
  });

  it('says the loaded rows are the first 1,000 of 1,200, and nothing when they are all of them', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await user.click(screen.getByRole('button', { name: /Test Academy/ }));
    expect(screen.getByText(/Showing the first 1,000 of 1,200 items\./)).toBeInTheDocument();
    unmount();
    renderPanel(1000);
    await user.click(screen.getByRole('button', { name: /Test Academy/ }));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
