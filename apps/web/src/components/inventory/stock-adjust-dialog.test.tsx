import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { offline } from '@/test/rejected-request';

import { checkManualStockReason } from '@stockpilot/core';

/**
 * The item page's Adjust stock dialog (redesign P3.3; by-hand guards 2026-12).
 * Pinned here:
 *   - every field is named by its label;
 *   - Apply needs a reason from the list offered for the change's direction
 *     (Other needs details), and sends the signed change, the movement type,
 *     the reason code and details and the internal notes; it is refused at 0
 *     or below zero, with the same words;
 *   - an add answered with the open purchase order warning shows the orders,
 *     each linked to its purchase order, writes nothing, and "Add by hand
 *     anyway" sends the same change again with the ids of the orders shown.
 */
const adjustStockAction = vi.hoisted(() =>
  vi.fn(
    async (
      _input: Record<string, unknown>,
    ): Promise<
      | { ok: true; data: unknown }
      | { ok: false; error: { code: string; message: string; details?: unknown } }
    > => ({ ok: true as const, data: {} }),
  ),
);
vi.mock('@/server/actions/inventory', () => ({ adjustStockAction }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { StockAdjustDialog } from './stock-adjust-dialog';

function open() {
  render(<StockAdjustDialog itemId="item-1" itemName="Copy paper" currentQuantity={10} />);
  fireEvent.click(screen.getByRole('button', { name: 'Adjust stock' }));
}

async function chooseReason(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByLabelText('Reason'));
  await user.click(await screen.findByRole('option', { name: label }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('StockAdjustDialog', () => {
  it('names every field by its label', () => {
    open();
    expect(screen.getByLabelText('Type of change')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Reason')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Details (optional)')).toHaveAttribute(
      'placeholder',
      'What happened, in a few words',
    );
    expect(screen.getByLabelText('Internal notes').tagName).toBe('TEXTAREA');
  });

  it('Apply waits for a reason, then sends the change with the reason and internal notes', async () => {
    const user = userEvent.setup();
    open();
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Back room' } });
    expect(screen.getByText('13')).toBeInTheDocument();
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();

    await chooseReason(user, 'Found during a count');
    fireEvent.change(screen.getByLabelText('Details (optional)'), {
      target: { value: ' Behind the shelf ' },
    });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(1));
    expect(adjustStockAction).toHaveBeenCalledWith({
      itemId: 'item-1',
      quantityChange: 3,
      movementType: 'add',
      reasonCode: 'found_in_count',
      reasonText: 'Behind the shelf',
      notes: 'Back room',
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Stock adjusted to 13.'));
  });

  it('offers only the reasons for the direction, and Other needs details', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Reason'));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Delivery received without a purchase order',
      'Found during a count',
      'Correction of an earlier entry',
      'Other',
    ]);
    await user.click(screen.getByRole('option', { name: 'Other' }));
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(screen.getByLabelText('Details (required)')).toBeInTheDocument();
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Details (required)'), { target: { value: 'abcd' } });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Details (required)'), { target: { value: 'abcde' } });
    expect(apply).toBeEnabled();

    // Switching to a removal keeps Other (offered both ways) but would drop an
    // add-only reason.
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Stock removed' }));
    await user.click(screen.getByLabelText('Reason'));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Damaged or lost',
      'Correction of an earlier entry',
      'Other',
    ]);
  });

  it('a Return offers its own five reasons and sends the one chosen', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Return' }));
    await user.click(screen.getByLabelText('Reason'));
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
      'Returned by a customer',
      'Returned from an event',
      'Returned from a rental',
      'Correction of an earlier entry',
      'Other',
    ]);
    await user.click(screen.getByRole('option', { name: 'Returned from an event' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(1));
    expect(adjustStockAction).toHaveBeenCalledWith(
      expect.objectContaining({ movementType: 'return', reasonCode: 'returned_from_event' }),
    );
  });

  it('a return reason is dropped when the type changes to one that does not offer it', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Return' }));
    await chooseReason(user, 'Returned by a customer');
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Stock added' }));
    expect(screen.getByLabelText('Reason')).toHaveTextContent('Choose a reason');
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('names the two-choice direction control "Direction"', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Manual adjustment' }));
    expect(screen.getByRole('radiogroup', { name: 'Direction' })).toBeInTheDocument();
  });

  it('Apply is refused at 0 and when the change would go below zero', async () => {
    const user = userEvent.setup();
    open();
    await chooseReason(user, 'Correction of an earlier entry');
    const apply = screen.getByRole('button', { name: 'Apply' });
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '0' } });
    expect(apply).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '5' } });
    expect(apply).toBeEnabled();
    // A removal of more than the 10 on hand.
    await user.click(screen.getByLabelText('Type of change'));
    await user.click(await screen.findByRole('option', { name: 'Stock removed' }));
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '11' } });
    expect(screen.getByText('-1')).toBeInTheDocument();
    expect(apply).toBeDisabled();
    expect(adjustStockAction).not.toHaveBeenCalled();
  });

  it('every type of change sends a change going its own way (never one the server refuses)', async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByLabelText('Type of change'));
    const types = (await screen.findAllByRole('option')).map((o) => o.textContent ?? '');
    await user.keyboard('{Escape}');
    expect(types).toHaveLength(6);
    for (const type of types) {
      await user.click(screen.getByLabelText('Type of change'));
      await user.click(await screen.findByRole('option', { name: type }));
      // Offered both ways, so it stays chosen whatever the direction.
      await chooseReason(user, 'Correction of an earlier entry');
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      toast.success.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Adjust stock' }));
    }
    expect(adjustStockAction).toHaveBeenCalledTimes(6);
    for (const [sent] of adjustStockAction.mock.calls) {
      expect(
        checkManualStockReason(sent as Parameters<typeof checkManualStockReason>[0]),
      ).toMatchObject({ ok: true });
    }
  });

  // Manual adjustment and Correction go either way (core MANUAL_MOVEMENT_DIRECTION
  // is null for both). The direction control uses only words the dialog already
  // has: "Stock added" and "Stock removed". A downward change is recorded under
  // its own type, not as a removal.
  describe('Manual adjustment and Correction can go down as well as up', () => {
    async function chooseType(user: ReturnType<typeof userEvent.setup>, label: string) {
      await user.click(screen.getByLabelText('Type of change'));
      await user.click(await screen.findByRole('option', { name: label }));
    }

    it.each([
      ['Manual adjustment', 'adjust'],
      ['Correction', 'correction'],
    ])(
      '%s: a downward change is sent under its own type with a negative quantity',
      async (label, type) => {
        const user = userEvent.setup();
        open();
        await chooseType(user, label);
        const direction = screen.getByRole('radiogroup');
        expect(within(direction).getByRole('radio', { name: 'Stock added' })).toBeChecked();
        await user.click(within(direction).getByRole('radio', { name: 'Stock removed' }));
        expect(within(direction).getByRole('radio', { name: 'Stock removed' })).toBeChecked();
        fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '4' } });
        expect(screen.getByText('6')).toBeInTheDocument();
        await chooseReason(user, 'Correction of an earlier entry');
        fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
        await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(1));
        expect(adjustStockAction).toHaveBeenCalledWith(
          expect.objectContaining({ quantityChange: -4, movementType: type }),
        );
        expect(
          checkManualStockReason(
            adjustStockAction.mock.calls[0]![0] as Parameters<typeof checkManualStockReason>[0],
          ),
        ).toMatchObject({ ok: true });
      },
    );

    it('offers the removal reasons once it goes down, and drops an add-only reason', async () => {
      const user = userEvent.setup();
      open();
      await chooseType(user, 'Manual adjustment');
      await chooseReason(user, 'Found during a count');
      await user.click(screen.getByRole('radio', { name: 'Stock removed' }));
      expect(screen.getByLabelText('Reason')).toHaveTextContent('Choose a reason');
      await user.click(screen.getByLabelText('Reason'));
      expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
        'Damaged or lost',
        'Correction of an earlier entry',
        'Other',
      ]);
    });

    it('keeps the stock floor: a downward change past what is on hand cannot be applied', async () => {
      const user = userEvent.setup();
      open();
      await chooseType(user, 'Correction');
      await user.click(screen.getByRole('radio', { name: 'Stock removed' }));
      await chooseReason(user, 'Correction of an earlier entry');
      fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '11' } });
      expect(screen.getByText('-1')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
      expect(adjustStockAction).not.toHaveBeenCalled();
    });

    it('has no direction control for a type that only goes one way, and choosing another type goes back to up', async () => {
      const user = userEvent.setup();
      open();
      expect(screen.queryByRole('radiogroup')).toBeNull();
      await chooseType(user, 'Manual adjustment');
      await user.click(screen.getByRole('radio', { name: 'Stock removed' }));
      await chooseType(user, 'Stock removed');
      expect(screen.queryByRole('radiogroup')).toBeNull();
      await chooseType(user, 'Correction');
      expect(screen.getByRole('radio', { name: 'Stock added' })).toBeChecked();
    });
  });

  it('shows the open purchase order warning, and Add by hand anyway sends it acknowledged', async () => {
    const user = userEvent.setup();
    adjustStockAction.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'This item is on an open purchase order (PO-1001).',
        details: {
          reason: 'open_purchase_order',
          purchaseOrders: [
            {
              id: 'po-1',
              poNumber: 'PO-1001',
              supplierName: 'Sample Supply Co',
              quantityExpected: 12,
            },
          ],
          canReceive: true,
        },
      },
    });
    open();
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '12' } });
    await chooseReason(user, 'Delivery received without a purchase order');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const warning = await screen.findByTestId('open-po-warning');
    expect(warning).toHaveTextContent('This item is on an open purchase order.');
    expect(warning).toHaveTextContent('PO-1001 · Sample Supply Co · 12 still expected');
    expect(screen.getByRole('link', { name: 'Receive on PO-1001' })).toHaveAttribute(
      'href',
      '/dashboard/purchase-orders/po-1',
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add by hand anyway' }));
    await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(2));
    expect(adjustStockAction).toHaveBeenLastCalledWith({
      itemId: 'item-1',
      quantityChange: 12,
      movementType: 'add',
      reasonCode: 'delivery_without_po',
      reasonText: undefined,
      notes: undefined,
      acknowledgedPurchaseOrderIds: ['po-1'],
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Stock adjusted to 22.'));
  });

  it('an order opened since the warning brings it back with the new list, and that list is what is sent next', async () => {
    const user = userEvent.setup();
    const po = (id: string, poNumber: string) => ({
      id,
      poNumber,
      supplierName: 'Sample Supply Co',
      quantityExpected: 3,
    });
    const refusal = (purchaseOrders: unknown[]) => ({
      ok: false as const,
      error: {
        code: 'conflict',
        message: 'This item is on an open purchase order.',
        details: { reason: 'open_purchase_order', purchaseOrders, canReceive: true },
      },
    });
    adjustStockAction
      .mockResolvedValueOnce(refusal([po('po-1', 'PO-1001')]))
      .mockResolvedValueOnce(refusal([po('po-1', 'PO-1001'), po('po-2', 'PO-1002')]));
    open();
    await chooseReason(user, 'Delivery received without a purchase order');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByTestId('open-po-warning');

    fireEvent.click(screen.getByRole('button', { name: 'Add by hand anyway' }));
    await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(2));
    expect(adjustStockAction.mock.calls[1]![0]).toMatchObject({
      acknowledgedPurchaseOrderIds: ['po-1'],
    });
    // Nothing written; the warning now names both orders.
    await waitFor(() => expect(screen.getByTestId('open-po-warning')).toHaveTextContent('PO-1002'));
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add by hand anyway' }));
    await waitFor(() => expect(adjustStockAction).toHaveBeenCalledTimes(3));
    expect(adjustStockAction.mock.calls[2]![0]).toMatchObject({
      acknowledgedPurchaseOrderIds: ['po-1', 'po-2'],
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('for a member who cannot receive, links to the order and says who receives; an edit clears it', async () => {
    const user = userEvent.setup();
    adjustStockAction.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'x',
        details: {
          reason: 'open_purchase_order',
          purchaseOrders: [
            { id: 'po-2', poNumber: 'PO-2002', supplierName: null, quantityExpected: 4 },
          ],
          canReceive: false,
        },
      },
    });
    open();
    await chooseReason(user, 'Found during a count');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByTestId('open-po-warning');
    expect(screen.getByRole('link', { name: 'Open PO-2002' })).toBeInTheDocument();
    expect(screen.getByText('Only a manager can receive purchase orders.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    expect(screen.queryByTestId('open-po-warning')).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
  });
});

describe('the Liquid Glass keep hook', () => {
  it('the default trigger carries the inert data-glass-action="adjust" (the glass item page keeps it in its head row)', () => {
    render(<StockAdjustDialog itemId="item-1" itemName="Copy paper" currentQuantity={10} />);
    expect(screen.getByRole('button', { name: 'Adjust stock' })).toHaveAttribute(
      'data-glass-action',
      'adjust',
    );
  });
});

// B40: Apply set `submitting`, awaited the action with no catch and cleared it
// only when it answered. An adjustment that got no answer (offline, a server
// error, a deploy) left Apply spinning forever with no message.
describe('StockAdjustDialog when the adjustment gets no answer', () => {
  it("says to check the item's stock before trying again, and Apply works again", async () => {
    adjustStockAction.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    open();
    await chooseReason(user, 'Found during a count');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the stock was adjusted. Check the item's stock before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
  });
});
