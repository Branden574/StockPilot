import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { newRackConfirmationDetail } from '@stockpilot/core';

import { bulkUpdateInventoryAction } from '@/server/actions/inventory';
import { pressWhenEnabled } from '@/test/press-when-enabled';

import { BulkActions } from './bulk-actions';

// B16: bulk Set rack asks "Create new rack 99?" before it creates a rack, in
// the same dialog and words as New item and Duplicate. The server's half is
// inventory.edit-new-rack-question.test.ts.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/inventory', () => ({ bulkUpdateInventoryAction: vi.fn() }));
vi.mock('@/server/actions/purchase-orders', () => ({ createDraftPosFromItemsAction: vi.fn() }));

const WAREHOUSE_A_RACKS = ['17-B', '18-B', '20-A'];

function asked(label: string, units: number) {
  const detail = newRackConfirmationDetail({
    label,
    warehouseName: 'Warehouse A',
    quantity: units,
    existingLabels: WAREHOUSE_A_RACKS,
  })!;
  return { ok: false as const, error: { code: 'conflict', message: detail.message, details: { ...detail } } };
}

const done = { ok: true as const, data: { ok: 3, skipped: 0, placed: 3 } };

async function openAndApply(user: ReturnType<typeof userEvent.setup>, number: string, row: string) {
  render(
    <BulkActions
      canEditItems
      selectedIds={['a', 'b', 'c']}
      categories={[]}
      suppliers={[]}
      locations={[]}
      tags={[]}
      onClear={() => {}}
      onCycleCount={() => {}}
    />,
  );
  await user.click(screen.getByRole('button', { name: /Set rack/i }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Rack number/i), number);
  if (row) await user.type(within(dialog).getByLabelText(/Rack row/i), row);
  await user.click(within(dialog).getByRole('button', { name: /Apply/i }));
}

const call = (n: number) =>
  vi.mocked(bulkUpdateInventoryAction).mock.calls[n]?.[0] as unknown as Record<string, unknown>;

beforeEach(() => vi.clearAllMocks());

describe('BulkActions, Set rack: a rack that does not exist is asked about first', () => {
  it('asks in the server words, changes nothing until the answer, and creates the rack on yes', async () => {
    vi.mocked(bulkUpdateInventoryAction)
      .mockResolvedValueOnce(asked('99', 30) as never)
      .mockResolvedValueOnce(done as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openAndApply(user, '99', '');

    const question = await screen.findByRole('alertdialog');
    expect(within(question).getByText('Create new rack 99?')).toBeInTheDocument();
    expect(within(question).getByRole('button', { name: 'Go back' })).toBeInTheDocument();
    expect(bulkUpdateInventoryAction).toHaveBeenCalledTimes(1);
    expect(call(0)).not.toHaveProperty('confirmNewRack');
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();

    await pressWhenEnabled(user, within(question).getByRole('button', { name: 'Create rack and save' }));

    await waitFor(() => expect(bulkUpdateInventoryAction).toHaveBeenCalledTimes(2));
    expect(call(1)).toMatchObject({
      ids: ['a', 'b', 'c'],
      op: { kind: 'set_rack', rackNumber: '99', rackRow: null },
      confirmNewRack: true,
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Updated 3 items.'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('"Use 17-B instead" sets the existing rack and sends no yes', async () => {
    vi.mocked(bulkUpdateInventoryAction)
      .mockResolvedValueOnce(asked('1-B', 30) as never)
      .mockResolvedValueOnce(done as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openAndApply(user, '1', 'B');

    await pressWhenEnabled(
      user,
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Use 17-B instead' }),
    );

    await waitFor(() => expect(bulkUpdateInventoryAction).toHaveBeenCalledTimes(2));
    expect(call(1)).toMatchObject({ op: { kind: 'set_rack', rackNumber: '17', rackRow: 'B' } });
    expect(call(1)).not.toHaveProperty('confirmNewRack');
  });

  it('Go back changes nothing, keeps the Set rack dialog and what was typed, and the next Apply asks again', async () => {
    vi.mocked(bulkUpdateInventoryAction)
      .mockResolvedValueOnce(asked('99', 30) as never)
      .mockResolvedValueOnce(asked('99', 30) as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openAndApply(user, '99', '');

    await pressWhenEnabled(
      user,
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Go back' }),
    );

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(bulkUpdateInventoryAction).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(/Rack number/i)).toHaveValue('99');
    expect(toast.error).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /Apply/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(call(1)).not.toHaveProperty('confirmNewRack');
  });

  it('any other refusal is said as before, with no question', async () => {
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: false as const,
      error: { code: 'forbidden', message: 'You cannot do that.' },
    } as never);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openAndApply(user, '99', '');

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('You cannot do that.'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
