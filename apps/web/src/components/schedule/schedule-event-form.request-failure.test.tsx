import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the event form cleared its spinner when a request got no answer
// (offline, a dropped connection, a server failure, a deploy) but said
// nothing: the person could not tell whether the event was saved.

const h = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push, refresh: h.refresh }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/schedule', () => ({
  createScheduleEventAction: h.create,
  updateScheduleEventAction: h.update,
  deleteScheduleEventAction: h.remove,
}));
vi.mock('@/lib/timezone', () => ({ formatOrgDateTime: () => 'Oct 20, 9:00 AM' }));

import { toast } from 'sonner';

import { offline, outOfDate } from '@/test/rejected-request';

import { ScheduleEventForm } from './schedule-event-form';

const WAREHOUSES = [{ id: '00000000-0000-4000-8000-0000000000a1', name: 'Main' }];
const DEFAULTS = {
  id: '00000000-0000-4000-8000-0000000000e1',
  title: 'Book fair',
  startsAt: '2026-10-20T16:00:00.000Z',
  endsAt: null,
  allDay: false,
  locationText: 'Gym',
  warehouseId: WAREHOUSES[0]!.id,
  requesterName: 'Dana Reyes',
  details: 'Bring two carts',
  status: 'scheduled' as const,
  bundleId: null,
  bundleQuantity: null,
  bundleWarehouseId: null,
};

function renderEdit() {
  render(
    <ScheduleEventForm
      warehouses={WAREHOUSES}
      bundles={[]}
      defaults={DEFAULTS}
      timeZone="America/Los_Angeles"
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('the event form when the request gets no answer', () => {
  it('Create event says to check the schedule, stays on the form, and works again', async () => {
    h.create.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ScheduleEventForm warehouses={WAREHOUSES} bundles={[]} initialDate="2026-10-20" />);
    await user.type(screen.getByLabelText('Title'), 'Dock pickup');
    await user.click(screen.getByRole('button', { name: 'Create event' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the event was created. Check the schedule before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create event' })).toBeEnabled());
  });

  it('Save changes says to try again and stays on the form', async () => {
    h.update.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    renderEdit();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the event. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  });

  it('Save changes on a page older than the server says to reload', async () => {
    h.update.mockRejectedValueOnce(outOfDate());
    const user = userEvent.setup();
    renderEdit();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't save the event. Reload the page, then try again.",
      ),
    );
  });

  it('Delete event says to try again, keeps the question open, and works again', async () => {
    h.remove.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    renderEdit();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete event' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't delete the event. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete event' })).toBeEnabled(),
    );
  });
});
