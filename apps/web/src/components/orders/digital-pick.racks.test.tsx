import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OrderReadinessResult, PickRackOption } from '@stockpilot/core';

import { completePickingAction, recordPickedLineAction } from '@/server/actions/order-requests';
import type { OrderRequestLineWithItem } from '@/server/services/order-requests';
import { orderReadinessFacts, readinessOk, visibleItemFacts } from '@/test/order-readiness-facts';

import { DigitalPick } from './digital-pick';

// 0495: the picker confirms or changes the rack at pick time. Each line shows
// the racks holding its item in the order the pick takes them, the suggested
// one first and chosen; the picker can choose another or split the line; a
// line left alone sends nothing. Invented names and ids only.

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/order-requests', () => ({
  completePickingAction: vi.fn(),
  recordPickedLineAction: vi.fn(),
}));
vi.mock('@/components/orders/fefo-lot-hint', () => ({ FefoLotHint: () => null }));

const complete = vi.mocked(completePickingAction);
const record = vi.mocked(recordPickedLineAction);

const ORDER = '11111111-1111-4111-8111-111111111111';
const RA = '33333333-3333-4333-8333-333333333331';
const CB = '33333333-3333-4333-8333-333333333332';
const RD = '33333333-3333-4333-8333-333333333333';

function line(id: string, name: string, requested: number, picked: number | null): OrderRequestLineWithItem {
  return {
    id,
    order_request_id: ORDER,
    item_id: `item-${id}`,
    quantity_requested: requested,
    quantity_fulfilled: 0,
    quantity_picked: picked,
    returned_quantity: 0,
    unit_cost_at_request: 0,
    notes: null,
    item: {
      id: `item-${id}`,
      name,
      sku: `SKU-${id}`,
      quantity_on_hand: 200,
      barcode: null,
      model_number: null,
      item_type: 'product',
      custom_fields: null,
      tracking_type: 'none',
      charter_name: null,
      charter_code: null,
    },
  } as unknown as OrderRequestLineWithItem;
}

function opt(
  locationId: string,
  locationName: string,
  quantity: number,
  drawRank: number,
  aheadQuantity: number,
  extra: Partial<PickRackOption> = {},
): PickRackOption {
  return {
    lineId: 'notebooks',
    itemId: 'item-notebooks',
    locationId,
    locationName,
    locationKind: 'rack',
    parentName: null,
    quantity,
    drawRank,
    aheadQuantity,
    ...extra,
  };
}

/** Notebook: 80 on RC-A (taken first), 70 in crate Blue 1 on RC-B, 30 on RC-D. */
const OPTIONS: PickRackOption[] = [
  opt(RD, 'RC-D', 30, 3, 150),
  opt(RA, 'RC-A', 80, 1, 0),
  opt(CB, 'Blue 1', 70, 2, 80, { locationKind: 'crate', parentName: 'RC-B' }),
];

const READY: OrderReadinessResult = readinessOk(
  orderReadinessFacts(ORDER, 'picking_in_progress', [{ lineId: 'notebooks', itemId: 'item-notebooks', requested: 60, picked: 60 }], [
    visibleItemFacts('item-notebooks', { name: 'Notebook', here: { rack: 180 }, heldOwn: 60 }),
  ]),
);

function renderPick(rackOptions: PickRackOption[] | null | undefined = OPTIONS, lines = [line('notebooks', 'Notebook', 60, 60)]) {
  const user = userEvent.setup();
  render(
    <DigitalPick
      orderId={ORDER}
      initialLines={lines}
      canPick
      assignedPickerName={null}
      readiness={READY}
      rackOptions={rackOptions}
    />,
  );
  return user;
}

beforeEach(() => {
  complete.mockReset();
  complete.mockResolvedValue({ ok: true, data: undefined });
  record.mockReset();
  record.mockResolvedValue({ ok: true, data: undefined });
  vi.mocked(toast.error).mockReset();
});

describe('DigitalPick — choosing the rack (0495)', () => {
  it('lists the racks in the order the pick takes them, the suggested one first and chosen', () => {
    renderPick();
    const group = screen.getByRole('group', { name: 'Take 60 of Notebook from' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-labelledby') && document.getElementById(r.getAttribute('aria-labelledby')!)?.textContent)).toEqual([
      'RC-A Suggested',
      'Blue 1 (on RC-B)',
      'RC-D',
    ]);
    expect(within(group).getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
    // A rack that holds too little on its own is offered but cannot be chosen alone.
    expect(within(group).getByRole('radio', { name: 'RC-D' })).toBeDisabled();
    expect(within(group).getByText('Holds 30, not enough on its own')).toBeInTheDocument();
  });

  it('a line left alone sends nothing: completion is exactly as before', async () => {
    const user = renderPick();
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(complete).toHaveBeenCalledWith({ id: ORDER });
  });

  it('choosing another rack sends it for the whole line', async () => {
    const user = renderPick();
    await user.click(screen.getByRole('radio', { name: 'Blue 1 (on RC-B)' }));
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(complete).toHaveBeenCalledWith({
      id: ORDER,
      racks: [{ lineId: 'notebooks', racks: [{ locationId: CB, quantity: 60 }] }],
    });
  });

  it('a split takes a quantity per rack, shows the running total, and sends each', async () => {
    const user = renderPick();
    await user.click(screen.getByRole('button', { name: 'Split across racks' }));
    // The split starts from the suggestion: all 60 from RC-A.
    expect(screen.getByLabelText('Quantity from RC-A')).toHaveValue(60);
    expect(screen.getByTestId('pick-rack-total')).toHaveTextContent('60 of 60 chosen');

    await user.clear(screen.getByLabelText('Quantity from RC-A'));
    await user.type(screen.getByLabelText('Quantity from RC-A'), '40');
    expect(screen.getByTestId('pick-rack-total')).toHaveTextContent('40 of 60 chosen');
    await user.click(screen.getByRole('checkbox', { name: /RC-D/ }));
    expect(screen.getByLabelText('Quantity from RC-D')).toHaveValue(20);
    expect(screen.getByTestId('pick-rack-total')).toHaveTextContent('60 of 60 chosen');

    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(complete).toHaveBeenCalledWith({
      id: ORDER,
      racks: [
        {
          lineId: 'notebooks',
          racks: [
            { locationId: RA, quantity: 40 },
            { locationId: RD, quantity: 20 },
          ],
        },
      ],
    });
  });

  it('racks that do not add up stop Complete with the sentence, on the line', async () => {
    const user = renderPick();
    await user.click(screen.getByRole('button', { name: 'Split across racks' }));
    await user.clear(screen.getByLabelText('Quantity from RC-A'));
    await user.type(screen.getByLabelText('Quantity from RC-A'), '50');
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));

    expect(complete).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Notebook: The racks chosen add up to 50, but the line is picking 60. Make them match, or choose Use suggested.',
    );
    expect(screen.getByRole('group', { name: 'Take 60 of Notebook from' })).toHaveFocus();
  });

  it('"Use suggested" goes back to the automatic order and sends nothing', async () => {
    const user = renderPick();
    await user.click(screen.getByRole('radio', { name: 'Blue 1 (on RC-B)' }));
    await user.click(screen.getByRole('button', { name: 'Use suggested' }));
    expect(screen.getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(complete).toHaveBeenCalledWith({ id: ORDER });
  });

  it("a refusal from the server names the line's item and lands on its racks", async () => {
    complete.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'A rack you chose holds 2, less than the 60 you chose from it. Reload the page to see what it holds now.',
        details: { reason: 'pick_rack_short', lineId: 'notebooks', locationId: CB },
      },
    });
    const user = renderPick();
    await user.click(screen.getByRole('radio', { name: 'Blue 1 (on RC-B)' }));
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(toast.error).toHaveBeenCalledWith(
      'Notebook: A rack you chose holds 2, less than the 60 you chose from it. Reload the page to see what it holds now.',
    );
    expect(screen.getByRole('group', { name: 'Take 60 of Notebook from' })).toHaveFocus();
  });

  it('with nothing entered yet, the line says where the item is, in the order the pick takes it', () => {
    renderPick(OPTIONS, [line('notebooks', 'Notebook', 60, null)]);
    expect(screen.queryByRole('group', { name: /Take/ })).toBeNull();
    expect(screen.getByTestId('pick-rack-where')).toHaveTextContent('On RC-A ×80 · Blue 1 (on RC-B) ×70 · RC-D ×30');
  });

  it('says when places not listed come first', () => {
    renderPick([opt(RA, 'RC-A', 80, 3, 50)]);
    expect(screen.getByText(/50 will come from places not listed here/)).toBeInTheDocument();
  });

  it('racks that could not be read: a note, and the pick still completes as before', async () => {
    const user = renderPick(null);
    expect(screen.getByTestId('pick-racks-unavailable')).toHaveTextContent("The racks for this order couldn't be loaded.");
    expect(screen.queryByRole('group', { name: /Take/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(complete).toHaveBeenCalledWith({ id: ORDER });
  });

  it('no rack choice at all when the page passes none', () => {
    render(
      <DigitalPick
        orderId={ORDER}
        initialLines={[line('notebooks', 'Notebook', 60, 60)]}
        canPick
        assignedPickerName={null}
        readiness={READY}
      />,
    );
    expect(screen.queryByTestId('pick-racks-unavailable')).toBeNull();
    expect(screen.queryByTestId('pick-rack-chooser')).toBeNull();
  });
});
