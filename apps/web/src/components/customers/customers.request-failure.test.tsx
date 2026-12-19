import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: every write on the Customers page set a busy state, awaited the action
// with no catch and cleared the state only when the action answered. A call
// that got no answer (offline, a dropped connection) left the button off for
// good and said nothing.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/customers', () => ({
  addCatalogItemAction: vi.fn(),
  createCustomerAction: vi.fn(),
  createPriceListAction: vi.fn(),
  inviteCustomerUserAction: vi.fn(),
  removeCatalogItemAction: vi.fn(),
  removeCustomerUserAction: vi.fn(),
  removePriceAction: vi.fn(),
  setPortalPricingModeAction: vi.fn(),
  setPriceAction: vi.fn(),
  updateCustomerAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  addCatalogItemAction,
  createCustomerAction,
  createPriceListAction,
  inviteCustomerUserAction,
  removeCatalogItemAction,
  removeCustomerUserAction,
  removePriceAction,
  setPortalPricingModeAction,
  setPriceAction,
  updateCustomerAction,
} from '@/server/actions/customers';
import { offline, outOfDate } from '@/test/rejected-request';

import { CustomersPanel, ITEM_MATCH_ROW } from './customers-panel';
import { PortalPricingModePanel } from './portal-pricing-mode-panel';

import type { CustomerRow } from '@/server/services/customers';

const CUSTOMER = {
  id: 'cust-1',
  name: 'Example Academy',
  notes: null,
  status: 'active',
  price_list_id: null,
  price_list_name: null,
  user_count: 1,
  catalog_count: 1,
} as unknown as CustomerRow;

const ITEMS = [
  { id: 'item-0', name: 'Notebook 0', sku: 'NB-0' },
  { id: 'item-1', name: 'Notebook 1', sku: 'NB-1' },
  { id: 'item-2', name: 'Notebook 2', sku: 'NB-2' },
];

function renderPanel() {
  render(
    <CustomersPanel
      customers={[CUSTOMER]}
      priceLists={[{ id: 'pl-1', name: 'Standard', item_count: 1 }]}
      items={ITEMS}
      usersByCustomer={{
        'cust-1': [
          {
            user_id: 'pu-1',
            email: 'buyer@example.com',
            invited_at: '2026-09-01',
            accepted_at: null,
          },
        ],
      }}
      catalogByCustomer={{ 'cust-1': [{ item_id: 'item-0', name: 'Notebook 0', sku: 'NB-0' }] }}
      pricesByList={{
        'pl-1': [{ item_id: 'item-0', name: 'Notebook 0', sku: 'NB-0', unit_price: 2.5 }] as never,
      }}
      entitled
    />,
  );
}

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

const matchRows = () =>
  waitFor(() => {
    const rows = screen.getAllByRole('button').filter((b) => b.className === ITEM_MATCH_ROW);
    expect(rows.length).toBeGreaterThan(0);
    return rows;
  });

// Re-pinned by fix/item-pickers-search-the-server: the item box asks the server from 2 characters; with no server here it falls back to the loaded rows.
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('offline');
    }),
  );
});

describe('CustomersPanel when the request gets no answer', () => {
  it('Create says, in the dialog, to check the list before trying again, and can be pressed again', async () => {
    vi.mocked(createCustomerAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /New customer/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Example District');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "We couldn't confirm that the customer was created. Check the list of customers before trying again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Create' })).toBeEnabled(),
    );
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Example District');
  });

  it('Create on a page older than the server says to reload', async () => {
    vi.mocked(createCustomerAction).mockRejectedValueOnce(outOfDate());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /New customer/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Example District');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
    );
  });

  it('the price list select says to try again, and works again', async () => {
    vi.mocked(updateCustomerAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Example Academy/ }));
    fireEvent.change(screen.getByLabelText('Price list'), { target: { value: 'pl-1' } });
    await expectSaid("We couldn't change the price list. Check your connection and try again.");
    await waitFor(() => expect(screen.getByLabelText('Price list')).toBeEnabled());
  });

  it('Invite says, under the box, to check the portal users before trying again, and keeps the address', async () => {
    vi.mocked(inviteCustomerUserAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Example Academy/ }));
    await user.type(screen.getByPlaceholderText('buyer@customer.com'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't confirm that the invite was sent. Check this customer's portal users before trying again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Invite' })).toBeEnabled());
    expect(screen.getByPlaceholderText('buyer@customer.com')).toHaveValue('new@example.com');
  });

  it('removing a portal user says to try again, and the button works again', async () => {
    vi.mocked(removeCustomerUserAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Example Academy/ }));
    await user.click(screen.getByRole('button', { name: 'Remove buyer@example.com' }));
    await expectSaid("We couldn't remove the portal user. Check your connection and try again.");
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove buyer@example.com' })).toBeEnabled(),
    );
  });

  it('adding a catalog item says to try again', async () => {
    vi.mocked(addCatalogItemAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Example Academy/ }));
    await user.type(
      screen.getByPlaceholderText("Add an item to this customer's catalog…"),
      'notebook',
    );
    await user.click((await matchRows())[0]!);
    await expectSaid(
      "We couldn't add the item to the catalog. Check your connection and try again.",
    );
    await waitFor(() =>
      expect(screen.getByPlaceholderText("Add an item to this customer's catalog…")).toBeEnabled(),
    );
  });

  it('removing a catalog item says to try again, and the button works again', async () => {
    vi.mocked(removeCatalogItemAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Example Academy/ }));
    await user.click(screen.getByRole('button', { name: 'Remove Notebook 0 from the catalog' }));
    await expectSaid(
      "We couldn't remove the item from the catalog. Check your connection and try again.",
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Remove Notebook 0 from the catalog' }),
      ).toBeEnabled(),
    );
  });

  it('Add (a price list) says to check the price lists before trying again, and keeps the name', async () => {
    vi.mocked(createPriceListAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.type(screen.getByPlaceholderText('New price list name'), 'Wholesale');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await expectSaid(
      "We couldn't confirm that the price list was created. Check the price lists before trying again.",
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled());
    expect(screen.getByPlaceholderText('New price list name')).toHaveValue('Wholesale');
  });

  it('Save (a price) says to try again, keeps the amount, and works again', async () => {
    vi.mocked(setPriceAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Standard/ }));
    await user.type(screen.getByPlaceholderText('Price an item…'), 'notebook');
    await user.click((await matchRows())[0]!);
    await user.type(screen.getByLabelText('Price for Notebook 1'), '3.25');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await expectSaid("We couldn't save the price. Check your connection and try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByLabelText('Price for Notebook 1')).toHaveValue('3.25');
  });

  it('removing a price says to try again, and the button works again', async () => {
    vi.mocked(removePriceAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderPanel();
    await user.click(screen.getByRole('button', { name: /Standard/ }));
    await user.click(screen.getByRole('button', { name: 'Remove the price for Notebook 0' }));
    await expectSaid("We couldn't remove the price. Check your connection and try again.");
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove the price for Notebook 0' })).toBeEnabled(),
    );
  });
});

describe('PortalPricingModePanel when the request gets no answer', () => {
  it('Save says to try again, keeps the choice, and can be pressed again', async () => {
    vi.mocked(setPortalPricingModeAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<PortalPricingModePanel initial="no_charge" />);
    const priced = screen.getByRole('radio', { name: 'Customers are charged from a price list' });
    await user.click(priced);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await expectSaid("We couldn't save the pricing mode. Check your connection and try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(priced).toBeChecked();
  });
});
