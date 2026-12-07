// What the event edit form sends on Save changes (B158 e and p).
//   (e) Emptying Location, Requester or Details clears it. The shared schema
//       turns '' into "left out", so the form sends null for a field the event
//       had and the person emptied (the same rule #595 gave five other forms).
//   (p) The form sends the event's warehouse and its kit (bundle, quantity and
//       "Distribute from warehouse") only when they changed. Resending them
//       made the server check write access to both warehouses on every save,
//       so a title edit could be refused over a kit warehouse nobody touched.
// Made-up data only.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { updateScheduleEventSchema } from '@stockpilot/core';

const h = vi.hoisted(() => ({ update: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/schedule', () => ({
  createScheduleEventAction: vi.fn(),
  updateScheduleEventAction: h.update,
  deleteScheduleEventAction: vi.fn(),
}));
vi.mock('@/lib/timezone', () => ({ formatOrgDateTime: () => 'Oct 20, 9:00 AM' }));

import { ScheduleEventForm } from './schedule-event-form';

const EVENT_ID = '00000000-0000-4000-8000-0000000000e1';
const WH_MAIN = '00000000-0000-4000-8000-0000000000a1';
const WH_EAST = '00000000-0000-4000-8000-0000000000a2';
const KIT = '00000000-0000-4000-8000-0000000000f1';

const WAREHOUSES = [
  { id: WH_MAIN, name: 'Main' },
  { id: WH_EAST, name: 'East' },
];
const BUNDLES = [{ id: KIT, name: 'Reading kit', sku: null }];

const DEFAULTS = {
  id: EVENT_ID,
  title: 'Book fair',
  startsAt: '2026-10-20T16:00:00.000Z',
  endsAt: null,
  allDay: false,
  locationText: 'Gym',
  warehouseId: WH_MAIN,
  requesterName: 'Dana Reyes',
  details: 'Bring two carts',
  status: 'scheduled' as const,
  bundleId: KIT,
  bundleQuantity: 2,
  bundleWarehouseId: WH_EAST,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.update.mockResolvedValue({ ok: true, data: { id: EVENT_ID, notice: null } });
});

function renderEdit(defaults: Partial<typeof DEFAULTS> = {}) {
  render(
    <ScheduleEventForm
      warehouses={WAREHOUSES}
      bundles={BUNDLES}
      defaults={{ ...DEFAULTS, ...defaults }}
      timeZone="America/Los_Angeles"
    />,
  );
}

async function save(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
  return h.update.mock.calls[0]![1] as Record<string, unknown>;
}

describe('the event edit form (B158 e): an emptied field is cleared', () => {
  it('sends null for an emptied Location, Requester and Details, and the schema keeps it', async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.clear(screen.getByLabelText('Location'));
    await user.clear(screen.getByLabelText('Requester'));
    await user.clear(screen.getByLabelText('Details'));
    const payload = await save(user);
    expect(payload).toMatchObject({ locationText: null, requesterName: null, details: null });
    const parsed = updateScheduleEventSchema.parse(payload);
    expect(parsed).toMatchObject({ locationText: null, requesterName: null, details: null });
  });

  it('leaves out a field that was empty and still is', async () => {
    const user = userEvent.setup();
    renderEdit({ locationText: null as never, requesterName: null as never, details: null as never });
    const payload = await save(user);
    expect(payload.locationText).toBeUndefined();
    expect(payload.requesterName).toBeUndefined();
    expect(payload.details).toBeUndefined();
  });

  it('still sends text as typed', async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.clear(screen.getByLabelText('Location'));
    await user.type(screen.getByLabelText('Location'), 'Library');
    const payload = await save(user);
    expect(payload).toMatchObject({ locationText: 'Library', requesterName: 'Dana Reyes' });
  });
});

describe('the event edit form (B158 p): the warehouses are sent only when they changed', () => {
  it('a title edit sends neither warehouse and no kit fields', async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Spring book fair');
    const payload = await save(user);
    expect(payload.title).toBe('Spring book fair');
    expect('warehouseId' in payload).toBe(false);
    expect('bundleId' in payload).toBe(false);
    expect('bundleQuantity' in payload).toBe(false);
    expect('bundleWarehouseId' in payload).toBe(false);
  });

  it('a changed kit quantity sends the whole kit, and still not the event warehouse', async () => {
    const user = userEvent.setup();
    renderEdit();
    const qty = screen.getByRole('spinbutton', { name: 'Quantity' });
    await user.clear(qty);
    await user.type(qty, '3');
    const payload = await save(user);
    expect(payload).toMatchObject({ bundleId: KIT, bundleQuantity: 3, bundleWarehouseId: WH_EAST });
    expect('warehouseId' in payload).toBe(false);
  });
});
