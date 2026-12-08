import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Assign (a driver, a picker) set `pending`, awaited the action with no
// catch and cleared it only when it answered. A call that got no answer left
// the dialog spinning for good (it refuses to close while pending) with no
// message. The person may have been assigned, and told so, before the answer
// was lost.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/order-requests', () => ({
  assignDeliveryAction: vi.fn(),
  assignPickingAction: vi.fn(),
}));

import { toast } from 'sonner';

import { assignDeliveryAction, assignPickingAction } from '@/server/actions/order-requests';
import { offline } from '@/test/rejected-request';

import { AssignDeliveryDialog } from './assign-delivery-dialog';
import { AssignPickerDialog } from './assign-picker-dialog';

const ORDER = '11111111-1111-4111-8111-111111111111';
const PEOPLE = [{ userId: 'user-1', fullName: 'Pat Example', email: 'pat@example.com' }];

beforeEach(() => vi.clearAllMocks());

describe('AssignDeliveryDialog when the request gets no answer', () => {
  it('says to check the order before trying again, stays open, and Assign works again', async () => {
    vi.mocked(assignDeliveryAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <AssignDeliveryDialog
        orderId={ORDER}
        drivers={PEOPLE}
        currentDriverId="user-1"
        trigger={<button type="button">Assign delivery</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Assign delivery' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Assign/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the delivery was assigned. Check the order before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /Assign/ })).toBeEnabled(),
    );
  });
});

describe('AssignPickerDialog when the request gets no answer', () => {
  it('says to check the order before trying again, stays open, and Assign works again', async () => {
    vi.mocked(assignPickingAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <AssignPickerDialog
        orderId={ORDER}
        pickers={PEOPLE}
        currentPickerId="user-1"
        trigger={<button type="button">Assign picker</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Assign picker' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Assign/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the picker was assigned. Check the order before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /Assign/ })).toBeEnabled(),
    );
  });
});
