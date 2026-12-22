// The Accounts page says when its customer list or price list holds only the
// first rows of more (docket F11 piece 4, F7), and says nothing when the list
// is whole.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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

function renderPanel(cut: { customersCut?: boolean; priceListsCut?: boolean }) {
  render(
    <CustomersPanel
      customers={[
        {
          id: 'cust-1',
          name: 'Westfield Academy',
          notes: null,
          status: 'active',
          price_list_id: null,
          price_list_name: null,
          user_count: 0,
          catalog_count: 0,
        } as unknown as CustomerRow,
      ]}
      priceLists={[{ id: 'pl-1', name: 'Standard', item_count: 0 }]}
      items={[]}
      usersByCustomer={{}}
      catalogByCustomer={{}}
      pricesByList={{}}
      entitled
      {...cut}
    />,
  );
}

describe('Accounts lists that are cut say so', () => {
  it('customers cut: the sentence shows once', () => {
    renderPanel({ customersCut: true });
    expect(screen.getAllByText('Showing the 500 newest customers.')).toHaveLength(1);
    expect(screen.queryByText(/price lists by name/)).not.toBeInTheDocument();
  });

  it('price lists cut: the sentence shows once', () => {
    renderPanel({ priceListsCut: true });
    expect(screen.getAllByText('Showing the first 200 price lists by name.')).toHaveLength(1);
    expect(screen.queryByText(/newest customers/)).not.toBeInTheDocument();
  });

  it('neither cut: no sentence', () => {
    renderPanel({});
    expect(screen.queryByText(/^Showing the/)).not.toBeInTheDocument();
  });
});
