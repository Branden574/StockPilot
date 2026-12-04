import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pickRackTakeSchema, type OrderReadinessResult, type PickRackOption } from '@stockpilot/core';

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

/**
 * One row of pick_rack_options. The database works the automatic split out
 * for the line's owed quantity (suggestedFor, 60 here unless given) and says
 * what it takes from each listed place and, once a line, from places not
 * listed (unlistedTake).
 */
function opt(
  locationId: string,
  locationName: string,
  quantity: number,
  listOrder: number,
  suggestedTake: number,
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
    listOrder,
    suggestedFor: 60,
    suggestedTake,
    unlistedTake: 0,
    ...extra,
  };
}

/** Notebook: 80 on RC-A (taken first), 70 in crate Blue 1 on RC-B, 30 on RC-D. */
const OPTIONS: PickRackOption[] = [
  opt(RD, 'RC-D', 30, 3, 0),
  opt(RA, 'RC-A', 80, 1, 60),
  opt(CB, 'Blue 1', 70, 2, 0, { locationKind: 'crate', parentName: 'RC-B' }),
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

/** Complete picking, going ahead through the short-pick confirm when it asks. */
async function clickComplete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Complete picking/ }));
  const dialog = screen.queryByTestId('completion-confirm');
  if (dialog) await user.click(within(dialog).getByRole('button', { name: /Complete/ }));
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

  it('keyboard: Enter on "Split across racks" lands on the first rack quantity, and "Use suggested" lands back on the split control', async () => {
    const user = renderPick();
    screen.getByRole('button', { name: 'Split across racks' }).focus();
    await user.keyboard('{Enter}');
    // The button that had focus is gone; focus is on the line's first rack quantity, never the page.
    expect(screen.queryByRole('button', { name: 'Split across racks' })).toBeNull();
    expect(screen.getByLabelText('Quantity from RC-A')).toHaveFocus();
    expect(document.body).not.toHaveFocus();

    screen.getByRole('button', { name: 'Use suggested' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: 'Use suggested' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Split across racks' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
  });

  it('keyboard: a split with no rack chosen yet lands on the first rack box (its quantity cannot be typed in yet)', async () => {
    const hidden = [
      opt(RA, 'RC-A', 80, 1, 50, { unlistedTake: 10 }),
      opt(RD, 'RC-D', 30, 2, 0, { unlistedTake: 10 }),
    ];
    const user = renderPick(hidden, [line('notebooks', 'Notebook', 60, 40)]);
    screen.getByRole('button', { name: 'Split across racks' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText('Quantity from RC-A')).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /RC-A/ })).toHaveFocus();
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

  it("the server's zero-quantity refusal names the line's item too, and lands on its racks", async () => {
    // The answer completePickingAction gives (core pickRacksSchemaRefusal).
    complete.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Each rack needs a quantity above zero, with at most four decimal places.',
        details: { reason: 'pick_rack_quantity_invalid', lineId: 'notebooks', locationId: CB },
      },
    });
    const user = renderPick();
    await user.click(screen.getByRole('radio', { name: 'Blue 1 (on RC-B)' }));
    await user.click(screen.getByRole('button', { name: /Complete picking/ }));
    expect(toast.error).toHaveBeenCalledWith(
      'Notebook: Each rack needs a quantity above zero, with at most four decimal places.',
    );
    expect(screen.getByRole('group', { name: 'Take 60 of Notebook from' })).toHaveFocus();
  });

  it("0496: a line this warehouse can't cover says so in the server's words and lands on the line's quantity", async () => {
    complete.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message:
          'Notebook: This warehouse has only 40 to pick, and this pick needs 60. Transfer stock in from another warehouse, or pick fewer.',
        details: { reason: 'pick_short_in_warehouse', itemId: 'item-notebooks', lineId: 'notebooks', available: 40, picking: 60, staging: 0 },
      },
    });
    const user = renderPick();
    await clickComplete(user);
    expect(complete).toHaveBeenCalledWith({ id: ORDER });
    expect(toast.error).toHaveBeenCalledWith(
      'Notebook: This warehouse has only 40 to pick, and this pick needs 60. Transfer stock in from another warehouse, or pick fewer.',
    );
    expect(document.getElementById('pick-line-notebooks')).toHaveFocus();
  });

  it('with nothing entered yet, the racks are listed at once, the first suggested, with the one line saying what to do', () => {
    renderPick(OPTIONS, [line('notebooks', 'Notebook', 60, null)]);
    expect(screen.queryByRole('group', { name: /Take/ })).toBeNull();
    const group = screen.getByRole('group', { name: 'Racks holding Notebook' });
    // The hint is the group's description, word for word.
    expect(group).toHaveAccessibleDescription('Enter a quantity, then choose the rack to take it from.');
    expect(within(group).getAllByTestId('pick-rack-resting-row').map((r) => r.textContent)).toEqual([
      'RC-A Suggested · holds 80',
      'Blue 1 (on RC-B) · holds 70',
      'RC-D · holds 30',
    ]);
    // Nothing to choose yet, and nothing that takes focus and does nothing.
    expect(within(group).queryAllByRole('radio')).toEqual([]);
    expect(within(group).queryAllByRole('button')).toEqual([]);
    expect(within(group).queryAllByRole('checkbox')).toEqual([]);
    expect(within(group).queryAllByRole('spinbutton')).toEqual([]);
    expect(group).not.toHaveAttribute('tabindex');
    expect(group.querySelectorAll('[tabindex], input, button, a, select, textarea')).toHaveLength(0);
    // Heard once: as the description, with its visible text hidden from screen readers.
    expect(within(group).getByText('Enter a quantity, then choose the rack to take it from.')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(within(group).queryByTestId('pick-rack-resting-more')).toBeNull();
  });

  it('resting: a long list shows the first four racks in pick order, then "and N more"; the full list comes with a quantity', async () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      opt(`33333333-3333-4333-8333-${String(400 + i).padStart(12, '0')}`, `Crate ${i + 1}`, 2, i + 1, i < 30 ? 2 : 0, {
        locationKind: 'crate',
        parentName: 'RC-A',
      }),
    );
    const user = renderPick([...many].reverse(), [line('notebooks', 'Notebook', 60, null)]);
    const group = screen.getByRole('group', { name: 'Racks holding Notebook' });
    expect(within(group).getAllByTestId('pick-rack-resting-row').map((r) => r.textContent)).toEqual([
      'Crate 1 (on RC-A) Suggested · holds 2',
      'Crate 2 (on RC-A) · holds 2',
      'Crate 3 (on RC-A) · holds 2',
      'Crate 4 (on RC-A) · holds 2',
    ]);
    expect(within(group).getByTestId('pick-rack-resting-more')).toHaveTextContent('and 36 more');

    await user.type(screen.getByLabelText('Picked quantity for Notebook'), '2');
    const chooser = screen.getByRole('group', { name: 'Take 2 of Notebook from' });
    expect(within(chooser).getAllByRole('radio')).toHaveLength(40);
    expect(screen.queryByTestId('pick-rack-resting-more')).toBeNull();
  });

  it('once a quantity is entered the resting list becomes the chooser, exactly as before', async () => {
    const user = renderPick(OPTIONS, [line('notebooks', 'Notebook', 60, null)]);
    await user.type(screen.getByLabelText('Picked quantity for Notebook'), '60');
    expect(screen.queryByRole('group', { name: 'Racks holding Notebook' })).toBeNull();
    const group = screen.getByRole('group', { name: 'Take 60 of Notebook from' });
    expect(within(group).getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
    expect(within(group).queryByText('Enter a quantity, then choose the rack to take it from.')).toBeNull();
    // Clearing the quantity goes back to the list.
    await user.clear(screen.getByLabelText('Picked quantity for Notebook'));
    expect(screen.getByRole('group', { name: 'Racks holding Notebook' })).toBeInTheDocument();
  });

  it('resting: "Suggested" is not put on a rack the automatic draw takes nothing from', () => {
    renderPick([opt(RA, 'RC-A', 80, 1, 0, { unlistedTake: 60 })], [line('notebooks', 'Notebook', 60, null)]);
    const group = screen.getByRole('group', { name: 'Racks holding Notebook' });
    expect(within(group).getAllByTestId('pick-rack-resting-row').map((r) => r.textContent)).toEqual(['RC-A · holds 80']);
    expect(within(group).queryByText('Suggested')).toBeNull();
  });

  it('says when places not listed come first', () => {
    renderPick([opt(RA, 'RC-A', 80, 1, 10, { unlistedTake: 50 })]);
    expect(
      screen.getByText(
        "50 will come from places not listed here (organization-level places, or places you can't see), unless you choose racks.",
      ),
    ).toBeInTheDocument();
  });

  it('a smaller pick walks the listed racks when the full pick takes nothing unlisted', () => {
    renderPick(OPTIONS, [line('notebooks', 'Notebook', 60, 30)]);
    expect(screen.getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
  });

  it('a smaller pick with places not listed involved: nothing preselected, nothing sent unless chosen', async () => {
    const hidden = [
      opt(RA, 'RC-A', 80, 1, 50, { unlistedTake: 10 }),
      opt(RD, 'RC-D', 30, 2, 0, { unlistedTake: 10 }),
    ];
    const user = renderPick(hidden, [line('notebooks', 'Notebook', 60, 40)]);
    const group = screen.getByRole('group', { name: 'Take 40 of Notebook from' });
    for (const r of within(group).getAllByRole('radio')) expect(r).not.toBeChecked();
    expect(within(group).queryByText('Suggested')).toBeNull();
    expect(screen.getByTestId('pick-rack-usual')).toHaveTextContent(
      'Left alone, this line is taken in the usual order, which can include places not listed here.',
    );
    await clickComplete(user);
    expect(complete).toHaveBeenLastCalledWith({ id: ORDER });

    await user.click(within(group).getByRole('radio', { name: 'RC-A' }));
    await clickComplete(user);
    expect(complete).toHaveBeenLastCalledWith({
      id: ORDER,
      racks: [{ lineId: 'notebooks', racks: [{ locationId: RA, quantity: 40 }] }],
    });
  });

  it('fractional quantities are sent at four decimal places (1 - 0.7 is 0.3, not 0.30000000000000004)', async () => {
    const frac = [
      opt(RA, 'RC-A', 0.7, 1, 0.7, { suggestedFor: 1 }),
      opt(RD, 'RC-D', 2, 2, 0.3, { suggestedFor: 1 }),
    ];
    const user = renderPick(frac, [line('notebooks', 'Notebook', 1, 1)]);
    // The suggestion is a split: 0.7 from RC-A, 0.3 from RC-D.
    expect(screen.getByLabelText('Quantity from RC-A')).toHaveValue(0.7);
    expect(screen.getByLabelText('Quantity from RC-D')).toHaveValue(0.3);
    // Taking RC-D out and back fills in what is left: 1 - 0.7, rounded.
    await user.click(screen.getByRole('checkbox', { name: /RC-D/ }));
    await user.click(screen.getByRole('checkbox', { name: /RC-D/ }));
    expect(screen.getByLabelText('Quantity from RC-D')).toHaveValue(0.3);
    expect(screen.getByTestId('pick-rack-total')).toHaveTextContent('1 of 1 chosen');
    await clickComplete(user);
    expect(toast.error).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledWith({
      id: ORDER,
      racks: [
        {
          lineId: 'notebooks',
          racks: [
            { locationId: RA, quantity: 0.7 },
            { locationId: RD, quantity: 0.3 },
          ],
        },
      ],
    });
    // Each rack sent passes the request schema, which is exact at four places
    // (0.30000000000000004 would not).
    const sent = complete.mock.calls[0]![0] as { racks: { racks: unknown[] }[] };
    for (const r of sent.racks[0]!.racks) expect(pickRackTakeSchema.safeParse(r).success).toBe(true);
    expect(pickRackTakeSchema.safeParse({ locationId: RD, quantity: 1 - 0.7 }).success).toBe(false);
  });

  it('racks that could not be read: a note, and the pick still completes as before', async () => {
    const user = renderPick(null);
    expect(screen.getByTestId('pick-racks-unavailable')).toHaveTextContent("The racks for this order couldn't be loaded.");
    expect(screen.queryByRole('group', { name: /Take/ })).toBeNull();
    await clickComplete(user);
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

describe('DigitalPick — one rack, and an item on more than one line', () => {
  it('a line with one listed rack offers no "Split across racks"; "Use suggested" lands on the line\'s racks', async () => {
    // The full pick: RC-A suggested and chosen; nothing to split across.
    renderPick([opt(RA, 'RC-A', 80, 1, 60)]);
    const group = screen.getByRole('group', { name: 'Take 60 of Notebook from' });
    expect(within(group).getByRole('radio', { name: 'RC-A Suggested' })).toBeChecked();
    expect(within(group).queryByRole('button', { name: 'Split across racks' })).toBeNull();
  });

  it('one listed rack, a smaller pick with places not listed involved: choosing it, then "Use suggested", lands on the group', async () => {
    const user = renderPick([opt(RA, 'RC-A', 80, 1, 50, { unlistedTake: 10 })], [line('notebooks', 'Notebook', 60, 40)]);
    const group = screen.getByRole('group', { name: 'Take 40 of Notebook from' });
    expect(within(group).queryByRole('button', { name: 'Split across racks' })).toBeNull();
    await user.click(within(group).getByRole('radio', { name: 'RC-A' }));
    expect(within(group).queryByRole('button', { name: 'Split across racks' })).toBeNull();
    screen.getByRole('button', { name: 'Use suggested' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: 'Use suggested' })).toBeNull();
    expect(group).toHaveFocus();
  });

  // Notebook on two lines (one item), Pens on one. Invented ids.
  const PENS_A = '33333333-3333-4333-8333-333333333334';
  function lineOf(id: string, name: string, itemId: string, requested: number, picked: number | null) {
    const l = line(id, name, requested, picked) as unknown as { item: Record<string, unknown> };
    return { ...l, item_id: itemId, item: { ...l.item, id: itemId } } as unknown as OrderRequestLineWithItem;
  }
  const notebookRows = (lineId: string, suggestedFor: number): PickRackOption[] =>
    OPTIONS.map((o) => ({ ...o, lineId, suggestedFor, suggestedTake: o.locationId === RA ? suggestedFor : 0 }));
  const SAME_LINES = [
    lineOf('notebooks', 'Notebook', 'item-notebooks', 60, 60),
    lineOf('pens', 'Pens', 'item-pens', 5, 5),
    lineOf('notebooks-2', 'Notebook', 'item-notebooks', 20, 20),
  ];
  const SAME_ROWS: PickRackOption[] = [
    ...notebookRows('notebooks', 60),
    ...notebookRows('notebooks-2', 20),
    opt(PENS_A, 'RC-P', 9, 1, 5, { lineId: 'pens', itemId: 'item-pens', suggestedFor: 5 }),
    opt(RD, 'RC-D', 30, 2, 0, { lineId: 'pens', itemId: 'item-pens', suggestedFor: 5 }),
  ];
  const SAME_READY: OrderReadinessResult = readinessOk(
    orderReadinessFacts(
      ORDER,
      'picking_in_progress',
      [
        { lineId: 'notebooks', itemId: 'item-notebooks', requested: 60, picked: 60 },
        { lineId: 'pens', itemId: 'item-pens', requested: 5, picked: 5 },
        { lineId: 'notebooks-2', itemId: 'item-notebooks', requested: 20, picked: 20 },
      ],
      [
        visibleItemFacts('item-notebooks', { name: 'Notebook', here: { rack: 180 }, heldOwn: 80 }),
        visibleItemFacts('item-pens', { name: 'Pens', here: { rack: 39 }, heldOwn: 5 }),
      ],
    ),
  );
  function renderSame(lines = SAME_LINES, rows = SAME_ROWS) {
    const user = userEvent.setup();
    render(
      <DigitalPick
        orderId={ORDER}
        initialLines={lines}
        canPick
        assignedPickerName={null}
        readiness={SAME_READY}
        rackOptions={rows}
      />,
    );
    return user;
  }

  it('a line whose item is on another line lists what each rack holds and offers nothing to choose, whatever is entered', async () => {
    const user = renderSame();
    const lists = screen.getAllByRole('group', { name: 'Racks holding Notebook' });
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      expect(list).toHaveAttribute('data-testid', 'pick-rack-plain');
      expect(within(list).getAllByTestId('pick-rack-resting-row').map((r) => r.textContent)).toEqual([
        'RC-A · holds 80',
        'Blue 1 (on RC-B) · holds 70',
        'RC-D · holds 30',
      ]);
      // No hint to choose, no "Suggested", no control.
      expect(within(list).queryByText('Enter a quantity, then choose the rack to take it from.')).toBeNull();
      expect(within(list).queryByText('Suggested')).toBeNull();
      expect(within(list).queryAllByRole('radio')).toHaveLength(0);
      expect(within(list).queryAllByRole('checkbox')).toHaveLength(0);
      expect(within(list).queryAllByRole('button')).toHaveLength(0);
    }
    expect(screen.queryByRole('group', { name: /Take .* of Notebook from/ })).toBeNull();
    // Another quantity entered changes nothing.
    const field = screen.getAllByLabelText('Picked quantity for Notebook')[1]!;
    await user.clear(field);
    await user.type(field, '7');
    expect(screen.getAllByRole('group', { name: 'Racks holding Notebook' })).toHaveLength(2);
    expect(screen.queryByRole('group', { name: /Take .* of Notebook from/ })).toBeNull();
    // The item on one line keeps its choice.
    expect(screen.getByRole('group', { name: 'Take 5 of Pens from' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'RC-P Suggested' })).toBeChecked();
  });

  it('Complete sends racks only for the line the picker chose them on; the Notebook lines send nothing', async () => {
    const user = renderSame();
    await user.click(screen.getByRole('radio', { name: 'RC-D' }));
    await clickComplete(user);
    expect(complete).toHaveBeenCalledWith({
      id: ORDER,
      racks: [{ lineId: 'pens', racks: [{ locationId: RD, quantity: 5 }] }],
    });
  });

  it('with only lines of one item, Complete sends no racks at all', async () => {
    const lines = SAME_LINES.filter((l) => l.id !== 'pens');
    const user = renderSame(lines, SAME_ROWS.filter((r) => r.lineId !== 'pens'));
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    await clickComplete(user);
    expect(complete).toHaveBeenCalledWith({ id: ORDER });
  });
});
