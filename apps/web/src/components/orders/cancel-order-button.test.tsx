import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cancelOrderRequestAction = vi.fn();
const refresh = vi.fn();

vi.mock('@/server/actions/order-requests', () => ({
  cancelOrderRequestAction: (...args: unknown[]) => cancelOrderRequestAction(...args),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';

import { offline } from '@/test/rejected-request';

import { CancelOrderButton } from './cancel-order-button';

/**
 * B51: the web's cancel dialog said the requester's words to everyone. Someone
 * who approves orders now reads the phone's words (apps/mobile
 * order-cancel-action.ts), with the backordered warning that delivered items
 * are not put back; a person cancelling their own request keeps theirs.
 */

const ORDER = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.clearAllMocks();
  cancelOrderRequestAction.mockResolvedValue({ ok: true, data: null });
});

async function openDialog(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name }));
  return { user, dialog: await screen.findByRole('dialog') };
}

describe('CancelOrderButton', () => {
  it("an approver reads the phone's words for an open order", async () => {
    render(<CancelOrderButton orderId={ORDER} status="approved" offer="approver" />);
    const { dialog } = await openDialog('Cancel order');
    expect(within(dialog).getByRole('heading', { name: 'Cancel this order?' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. The order stays on the record.',
    );
    expect(dialog).not.toHaveTextContent('Already-delivered items are NOT restocked');
    expect(within(dialog).getByRole('button', { name: 'Cancel order' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep order' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Reason/)).toBeInTheDocument();
  });

  it('an approver cancelling a backordered order with items delivered keeps the voided words', async () => {
    render(<CancelOrderButton orderId={ORDER} status="backordered" offer="approver" anythingDelivered />);
    const { dialog } = await openDialog('Cancel order');
    expect(within(dialog).getByRole('heading', { name: 'Cancel this order?' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'The order is voided. Already-delivered items are NOT restocked; the hold on the remaining items is released.',
    );
    expect(dialog).not.toHaveTextContent('Anything already picked goes back into stock');
    expect(within(dialog).getByRole('button', { name: 'Keep order' })).toBeInTheDocument();
  });

  // The delivered sentence follows what was delivered, not the status: a
  // cancel never restocks delivered items at any status.
  it('an approver cancelling an order with items delivered is told they are not restocked', async () => {
    render(<CancelOrderButton orderId={ORDER} status="picking_in_progress" offer="approver" anythingDelivered />);
    const { dialog } = await openDialog('Cancel order');
    expect(dialog).toHaveTextContent(
      'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. Already-delivered items are NOT restocked. The order stays on the record.',
    );
  });

  it('a backordered order with nothing delivered gets the default words, with no delivered sentence', async () => {
    render(<CancelOrderButton orderId={ORDER} status="backordered" offer="approver" anythingDelivered={false} />);
    const { dialog } = await openDialog('Cancel order');
    expect(dialog).toHaveTextContent(
      'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. The order stays on the record.',
    );
    expect(dialog).not.toHaveTextContent('Already-delivered items are NOT restocked');
  });

  it('a requester is never told about delivered items', async () => {
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="requester" anythingDelivered />);
    const { dialog } = await openDialog('Cancel request');
    expect(dialog).not.toHaveTextContent('Already-delivered items are NOT restocked');
  });

  it("a person cancelling their own request keeps today's words", async () => {
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="requester" />);
    const { dialog } = await openDialog('Cancel request');
    expect(
      within(dialog).getByRole('heading', { name: 'Cancel this order request?' }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'The request is marked cancelled and any stock reservations attached to it are released back to available stock. The request stays on the record for the audit trail.',
    );
    expect(within(dialog).getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep request' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Keep order' })).toBeNull();
  });

  it('keeping the order changes nothing', async () => {
    render(<CancelOrderButton orderId={ORDER} status="approved" offer="approver" />);
    const { user, dialog } = await openDialog('Cancel order');
    await user.click(within(dialog).getByRole('button', { name: 'Keep order' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cancelOrderRequestAction).not.toHaveBeenCalled();
  });

  it('confirming sends the cancel with the optional reason', async () => {
    render(<CancelOrderButton orderId={ORDER} status="approved" offer="approver" />);
    const { user, dialog } = await openDialog('Cancel order');
    await user.type(within(dialog).getByLabelText(/Reason/), '  Ordered twice  ');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(cancelOrderRequestAction).toHaveBeenCalledWith({ id: ORDER, reason: 'Ordered twice' });
  });

  it('the toast for an approver cancelling an approved order reads "Order cancelled."', async () => {
    render(<CancelOrderButton orderId={ORDER} status="approved" offer="approver" />);
    const { user, dialog } = await openDialog('Cancel order');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Order cancelled.'));
  });

  it('the toast for a request waiting for approval stays "Order request cancelled."', async () => {
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="requester" />);
    const { user, dialog } = await openDialog('Cancel request');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Order request cancelled.'));
    vi.clearAllMocks();
    cancelOrderRequestAction.mockResolvedValue({ ok: true, data: null });
  });

  it('an approver cancelling a request that is still waiting for approval keeps "Order request cancelled."', async () => {
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="approver" />);
    const { user, dialog } = await openDialog('Cancel order');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Order request cancelled.'));
  });

  it('offers nothing on a closed order', () => {
    for (const status of ['completed', 'denied', 'cancelled'] as const) {
      const view = render(<CancelOrderButton orderId={ORDER} status={status} offer="approver" />);
      expect(view.container, status).toBeEmptyDOMElement();
      view.unmount();
    }
  });
});

// B40: Cancel order set `busy`, awaited the action with no catch and cleared
// it only when it answered. A cancel that got no answer (offline, a server
// error, a deploy) left the confirm spinning for good with no message.
describe('CancelOrderButton when the cancel gets no answer', () => {
  it('says to check the order before trying again, and the confirm works again', async () => {
    cancelOrderRequestAction.mockRejectedValueOnce(offline());
    render(<CancelOrderButton orderId={ORDER} status="approved" offer="approver" />);
    const { user, dialog } = await openDialog('Cancel order');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the order was cancelled. Check the order before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Cancel order' })).toBeEnabled(),
    );
  });

  it("a requester's cancel names the request", async () => {
    cancelOrderRequestAction.mockRejectedValueOnce(offline());
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="requester" />);
    const { user, dialog } = await openDialog('Cancel request');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the request was cancelled. Check the request before trying again.",
      ),
    );
  });

  it('Escape closes the dialog and focus returns to Cancel request', async () => {
    const user = userEvent.setup();
    render(<CancelOrderButton orderId={ORDER} status="pending_approval" offer="requester" />);
    await user.tab();
    const opener = screen.getByRole('button', { name: 'Cancel request' });
    expect(opener).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });
});
