// The numbers on the Accounts page come from the database (docket F11, F8): a
// customer's "Catalog (N)" and a price list's "N priced items" are the true
// counts (the same counts the header lines use), never the length of the rows
// the page loaded, and a list that shows fewer rows than the count says so.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/customers', () => ({
  addCatalogItemAction: vi.fn(),
  createCustomerAction: vi.fn(),
  createPriceListAction: vi.fn(),
  inviteCustomerUserAction: vi.fn(),
  removeCatalogItemAction: vi.fn(),
  removeCustomerUserAction: vi.fn(),
  removePriceAction: vi.fn(),
  setPriceAction: vi.fn(),
  updateCustomerAction: vi.fn(),
}));

import { CustomersPanel } from './customers-panel';

import type { CustomerRow } from '@/server/services/customers';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('offline');
    }),
  );
});

const ITEMS = [{ id: 'item-0', name: 'Notebook 0', sku: 'NB-0' }];

function customer(catalogCount: number) {
  return {
    id: 'cust-1',
    name: 'Westfield Academy',
    notes: null,
    status: 'active',
    price_list_id: null,
    price_list_name: null,
    user_count: 0,
    catalog_count: catalogCount,
  } as unknown as CustomerRow;
}

function rows(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    item_id: `item-${i}`,
    name: `Notebook ${i}`,
    sku: `NB-${i}`,
    unit_price: 1.5,
  }));
}

function renderPanel(opts: {
  catalogCount: number;
  catalogShown: number;
  priceCount: number;
  pricesShown: number;
}) {
  render(
    <CustomersPanel
      customers={[customer(opts.catalogCount)]}
      priceLists={[{ id: 'pl-1', name: 'Standard', item_count: opts.priceCount }]}
      items={ITEMS}
      usersByCustomer={{ 'cust-1': [] }}
      catalogByCustomer={{ 'cust-1': rows(opts.catalogShown) }}
      pricesByList={{ 'pl-1': rows(opts.pricesShown) as never }}
      entitled
    />,
  );
}

describe('Accounts totals come from the database', () => {
  it("a customer's Catalog (N) is the true count when more entries exist than rows were loaded", async () => {
    const user = userEvent.setup();
    renderPanel({ catalogCount: 1240, catalogShown: 3, priceCount: 0, pricesShown: 0 });
    await user.click(screen.getByRole('button', { name: /Westfield Academy/ }));
    expect(screen.getByText('Catalog (1240)')).toBeInTheDocument();
    expect(screen.queryByText('Catalog (3)')).not.toBeInTheDocument();
  });

  it('the catalog says it shows the first rows of more, only when it does', async () => {
    const user = userEvent.setup();
    renderPanel({ catalogCount: 1240, catalogShown: 1000, priceCount: 0, pricesShown: 0 });
    await user.click(screen.getByRole('button', { name: /Westfield Academy/ }));
    expect(screen.getByText('Showing the first 1,000 of 1,240 entries.')).toBeInTheDocument();
  });

  it('a catalog that shows every entry carries no such sentence', async () => {
    const user = userEvent.setup();
    renderPanel({ catalogCount: 3, catalogShown: 3, priceCount: 0, pricesShown: 0 });
    await user.click(screen.getByRole('button', { name: /Westfield Academy/ }));
    expect(screen.getByText('Catalog (3)')).toBeInTheDocument();
    expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
  });

  it("a price list's priced-items number is the true count, with the sentence when rows are fewer", async () => {
    const user = userEvent.setup();
    renderPanel({ catalogCount: 0, catalogShown: 0, priceCount: 1240, pricesShown: 1000 });
    const toggle = screen.getByRole('button', { name: /Standard/ });
    expect(within(toggle).getByText('1240 priced items')).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText('Showing the first 1,000 of 1,240 entries.')).toBeInTheDocument();
  });

  it('a price list that shows every row carries no sentence', async () => {
    const user = userEvent.setup();
    renderPanel({ catalogCount: 0, catalogShown: 0, priceCount: 2, pricesShown: 2 });
    const toggle = screen.getByRole('button', { name: /Standard/ });
    expect(within(toggle).getByText('2 priced items')).toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
  });
});
