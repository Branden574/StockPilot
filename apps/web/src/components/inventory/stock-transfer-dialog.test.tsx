import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findLocationTile,
  getLocationTile,
  locationTileNames,
  pickLocation,
  selectedLocation,
} from '@/test/location-grid';
import { offline } from '@/test/rejected-request';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const { mockTransferStockAction, mockToast } = vi.hoisted(() => ({
  mockTransferStockAction: vi.fn(),
  // Mocked so the crate/rack SUCCESS warnings can be asserted. Without this the
  // real sonner swallows them and a dialog that says nothing looks identical to
  // one that says the right thing — which is exactly how crateSyncRackPreserved
  // went unrendered here.
  mockToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/server/actions/inventory', () => ({
  transferStockAction: mockTransferStockAction,
}));
vi.mock('sonner', () => ({ toast: mockToast }));

import { StockTransferDialog } from './stock-transfer-dialog';

// ---------------------------------------------------------------------------
// Field regression 2026-07-07: a rejected transfer (plan_limit_exceeded from
// the inline new-rack path) produced ZERO visible feedback — the only signal
// was a bottom-right toast that auto-dismisses outside the modal. The dialog
// now ALSO renders the server error inline (role="alert"), persistently,
// until the next attempt. These tests pin that.
// ---------------------------------------------------------------------------

const LOC_A = { id: 'loc-a', name: 'Receiving Dock', kind: null, warehouse_id: 'wh-1' };
const LOC_B = { id: 'loc-b', name: 'Aisle A', kind: null, warehouse_id: 'wh-1' };

function renderDialog() {
  return render(
    <StockTransferDialog
      itemId="item-1"
      itemName="Countertop Blender"
      currentQuantity={40}
      currentLocationId={null}
      locations={[LOC_A, LOC_B] as never}
      holdings={
        [
          {
            locationId: 'loc-a',
            locationName: 'Receiving Dock',
            quantity: 40,
            kind: null,
            warehouseId: 'wh-1',
          },
        ] as never
      }
      itemType="asset"
      canMintDestination
    />,
  );
}

async function openAndSubmitToExisting(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /transfer/i }));
  // Destination: the rack grid (N64; the source select auto-picks the only
  // holding). Each field is named by its label ("From location", "To
  // location"); see the field-names test below.
  await pickLocation(user, /aisle a/i);
  await user.click(screen.getByRole('button', { name: /transfer stock/i }));
}

describe('StockTransferDialog server-error surfacing', () => {
  it('renders a persistent inline alert when the action rejects, and stays open', async () => {
    mockTransferStockAction.mockResolvedValueOnce({
      ok: false,
      error: { code: 'plan_limit_exceeded', message: 'Upgrade to add more.' },
    });
    const user = userEvent.setup();
    renderDialog();
    await openAndSubmitToExisting(user);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Upgrade to add more.');
    // Dialog still open (title visible) so the user can correct and retry.
    expect(screen.getByText('Transfer stock', { selector: 'h2' })).toBeInTheDocument();
  });

  it('clears the inline error on the next attempt and closes on success', async () => {
    mockTransferStockAction
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'insufficient_stock', message: 'Not enough stock.' },
      })
      .mockResolvedValueOnce({ ok: true, data: { toLocationId: 'loc-b' } });
    const user = userEvent.setup();
    renderDialog();
    await openAndSubmitToExisting(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough stock.');

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Transfer stock', { selector: 'h2' })).not.toBeInTheDocument();
  });
});
describe('StockTransferDialog field names (redesign P3.3)', () => {
  it('names each field by its label: the selects, the quantity and the notes had no name before', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(screen.getByRole('combobox', { name: 'From location' })).toBeInTheDocument();
    expect(screen.getByRole('grid', { name: 'To location' })).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Notes (optional)').tagName).toBe('TEXTAREA');
  });
});

describe('StockTransferDialog: "+ New location…" beside the rack grid (N64; #1022 review, 5)', () => {
  it('opens the new-rack fields, and picking a tile closes them again', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    const button = screen.getByRole('button', { name: '+ New location…' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByLabelText(/rack number/i)).not.toBeInTheDocument();

    await user.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(/rack number/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Row (optional)')).toBeInTheDocument();
    expect(selectedLocation()).toBeNull();

    await pickLocation(user, 'Aisle A');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByLabelText(/rack number/i)).not.toBeInTheDocument();
    expect(selectedLocation()).toBe('Aisle A');
  });
});

// ---------------------------------------------------------------------------
// The BOOK destination — the four fields, always visible, seeded from the record.
//
// This form used to render "Rack number *" plus an optional free-text crate
// pair with no toggle, and always send the rack number ALONGSIDE the crate
// fields; then a Rack|Crate toggle behind "+ New location…". Both hid the crate
// from the operator moving a crated book — for a label-only crate (most of the
// ACE warehouse) the crate the book records was never in the dropdown, so the
// reachable destination was a bare rack, which clears the crate (Maus I,
// 2026-08-17). Now the four fields ARE the destination: rack number, row,
// crate colour, crate number — seeded from the recorded storage, filled by the
// dropdown, and the planner decides kind by what is filled in. A crate SITS ON
// a rack, so both facts are on screen at once and "Crate #9 on rack A1-Row 3"
// is one row named for both (REPRO B stays fixed).
// ---------------------------------------------------------------------------

const BOOK_LOCS = [
  { id: 'loc-a', name: 'Receiving Dock', kind: null, warehouse_id: 'wh-1' },
  { id: 'loc-b', name: '22-B', kind: 'rack', warehouse_id: 'wh-1', rackNumber: '22', rackRow: 'B' },
];

/** Blue 4, no rack recorded — the fixture every test in the next block seeds from. */
const BLUE_4_NO_RACK = {
  rackNumber: null,
  rackRow: null,
  crateColor: 'blue',
  crateNumber: '4',
  grade: null,
  rackLabel: null,
  crateLabel: 'Blue 4',
};

function renderBookDialog(
  opts: {
    bookStorage?: Record<string, unknown> | null;
    locations?: unknown[];
    holdings?: unknown[];
    canMintDestination?: boolean;
  } = {},
) {
  return render(
    <StockTransferDialog
      itemId="item-1"
      itemName="Persepolis"
      currentQuantity={40}
      currentLocationId={null}
      locations={(opts.locations ?? BOOK_LOCS) as never}
      holdings={
        (opts.holdings ?? [
          {
            locationId: 'loc-a',
            name: 'Receiving Dock',
            quantity: 40,
            kind: null,
            warehouseId: 'wh-1',
          },
        ]) as never
      }
      itemType="book"
      bookStorage={(opts.bookStorage === undefined ? BLUE_4_NO_RACK : opts.bookStorage) as never}
      canMintDestination={opts.canMintDestination ?? true}
    />,
  );
}

async function openBook(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /transfer/i }));
}

async function chooseCrateColor(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('combobox', { name: /^crate color$/i }));
  await user.click(await screen.findByRole('option', { name }));
}

async function retype(user: ReturnType<typeof userEvent.setup>, label: RegExp, value: string) {
  const box = screen.getByLabelText(label);
  await user.clear(box);
  if (value) await user.type(box, value);
}

describe('StockTransferDialog — the book destination fields', () => {
  it('a BOOK sees the four fields PRE-FILLED from its recorded storage — no toggle, no "+ New"', async () => {
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/crate number/i)).toHaveValue('4');
    expect(screen.getByRole('combobox', { name: /^crate color$/i })).toHaveTextContent('Blue');
    expect(screen.getByLabelText(/rack number/i)).toHaveValue('');
    // The dropdown is a shortcut that fills the fields; no "+ New location…"
    // entry for a book — the fields ARE the destination.
    expect(getLocationTile('22-B')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new location/i })).not.toBeInTheDocument();
  });

  it('a crate ON a rack sends BOTH, and the confirmation names both', async () => {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'new' } });
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);

    await retype(user, /crate number/i, '13');
    await user.type(screen.getByLabelText(/rack number/i), '38');
    await user.type(screen.getByLabelText(/^row/i), 'B');

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    // The colour stays as seeded (Blue): Blue 13 on rack 38-B.
    expect(await screen.findByText('Create new crate Blue #13 on rack 38-B?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /create and transfer/i }));

    const arg = mockTransferStockAction.mock.calls[0]![0] as {
      destination: { newRack: Record<string, unknown> };
    };
    expect(arg.destination.newRack).toEqual({
      warehouseId: 'wh-1',
      crateNumber: '13',
      crateColor: 'blue',
      rackNumber: '38',
      rackRow: 'B',
    });
  });

  it('a crate whose Row has no rack number cannot be submitted, and names nothing', async () => {
    // THE READINESS GATE IS THE PLANNER, OR IT DRIFTS FROM IT. This dialog's
    // gate checked `crateNumber` alone, so crate 13 + a Row with no rack
    // number passed it; `planNewLocation` refuses that pair
    // (`rack_needs_number`), the derived name was '', and the confirmation read
    // "Create new crate ? does not exist yet." — the string confirmed naming
    // nothing at all, ahead of a server schema that refuses the same input.
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);

    await retype(user, /crate number/i, '13');
    await user.type(screen.getByLabelText(/^row/i), 'B');

    expect(screen.getByText('Give the rack a number.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/create new crate/i)).not.toBeInTheDocument();
    expect(mockTransferStockAction).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/rack number/i), '38');
    expect(screen.queryByText('Give the rack a number.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();
  });

  it('a NUMBER-ONLY crate is reachable, and sends NO rack number', async () => {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'new' } });
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);

    await chooseCrateColor(user, 'No color');
    await retype(user, /crate number/i, '9');

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    // "Crate #9" does not exist in this warehouse, so it is a creation and the
    // confirmation names EXACTLY what will be made. Rack boxes left blank make
    // it position-less, and the payload proves nothing is invented for it.
    expect(await screen.findByText('Create new crate Crate #9?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /create and transfer/i }));

    expect(mockTransferStockAction).toHaveBeenCalledOnce();
    const arg = mockTransferStockAction.mock.calls[0]![0] as {
      destination: { newRack: Record<string, unknown> };
    };
    expect(arg.destination.newRack).toEqual({ warehouseId: 'wh-1', crateNumber: '9' });
  });

  it('a bare RACK (crate blanked) sends no crate fields, row and all', async () => {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'new' } });
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);

    await chooseCrateColor(user, 'No color');
    await retype(user, /crate number/i, '');
    await user.type(screen.getByLabelText(/rack number/i), 'A1');
    await user.type(screen.getByLabelText(/^row/i), 'Row 3');

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    // REPRO B produced "Crate #9" for this input. The confirmation now names
    // the rack, and the payload carries only rack fields.
    expect(await screen.findByText('Create new rack A1-Row 3?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /create and transfer/i }));

    const arg = mockTransferStockAction.mock.calls[0]![0] as {
      destination: { newRack: Record<string, unknown> };
    };
    expect(arg.destination.newRack).toEqual({
      warehouseId: 'wh-1',
      rackNumber: 'A1',
      rackRow: 'Row 3',
    });
  });

  it('the crate colour is the CRATE_COLORS registry, not a free-text box', async () => {
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);
    // A Select trigger, not an <input>: typing "navy" used to mint a colour no
    // swatch, filter or label sheet can render.
    expect(screen.getByRole('combobox', { name: /crate color/i })).toBeInTheDocument();
  });

  // ═══ MAUS I — the repair is the default: loose stock on the rack INTO the crate ═══
  it('for stock sitting LOOSE on the recorded rack, the default moves it INTO the recorded crate on that rack', async () => {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'new' } });
    const user = userEvent.setup();
    // Maus after the incident: label yellow 6 on 38-B, 79 units loose on the
    // plain rack "38-B", no crate row.
    renderBookDialog({
      bookStorage: {
        rackNumber: '38',
        rackRow: 'B',
        crateColor: 'yellow',
        crateNumber: '6',
        grade: null,
        rackLabel: '38-B',
        crateLabel: 'Yellow 6',
      },
      locations: [
        {
          id: 'loc-38b',
          name: '38-B',
          kind: 'rack',
          warehouse_id: 'wh-1',
          rackNumber: '38',
          rackRow: 'B',
        },
        {
          id: 'loc-b',
          name: '22-B',
          kind: 'rack',
          warehouse_id: 'wh-1',
          rackNumber: '22',
          rackRow: 'B',
        },
      ],
      holdings: [
        { locationId: 'loc-38b', name: '38-B', quantity: 79, kind: 'rack', warehouseId: 'wh-1' },
      ],
    });
    await openBook(user);
    // Pre-filled with the record.
    expect(screen.getByLabelText(/rack number/i)).toHaveValue('38');
    expect(screen.getByLabelText(/^row/i)).toHaveValue('B');
    expect(screen.getByLabelText(/crate number/i)).toHaveValue('6');
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    // No typo guard (it is the recorded truth) — straight through, unacknowledged.
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mockTransferStockAction).toHaveBeenCalledOnce();
    expect(mockTransferStockAction.mock.calls[0]![0]).toMatchObject({
      fromLocationId: 'loc-38b',
      destination: {
        newRack: {
          warehouseId: 'wh-1',
          crateNumber: '6',
          crateColor: 'yellow',
          rackNumber: '38',
          rackRow: 'B',
        },
      },
      acknowledgedRackChanges: [],
    });
    expect(mockTransferStockAction.mock.calls[0]![0]).not.toHaveProperty(
      'acknowledgedCrateChanges',
    );
  });

  it('moving OUT of the recorded crate opens with the source as destination — and says so', async () => {
    const user = userEvent.setup();
    renderBookDialog({
      bookStorage: {
        rackNumber: '38',
        rackRow: 'B',
        crateColor: 'yellow',
        crateNumber: '6',
        grade: null,
        rackLabel: '38-B',
        crateLabel: 'Yellow 6',
      },
      locations: [
        {
          id: 'loc-y6',
          name: 'Yellow #6 on rack 38-B',
          kind: 'crate',
          warehouse_id: 'wh-1',
          rackNumber: '38',
          rackRow: 'B',
          crateColor: 'yellow',
          crateNumber: '6',
        },
        {
          id: 'loc-b',
          name: '22-B',
          kind: 'rack',
          warehouse_id: 'wh-1',
          rackNumber: '22',
          rackRow: 'B',
        },
      ],
      holdings: [
        {
          locationId: 'loc-y6',
          name: 'Yellow #6 on rack 38-B',
          quantity: 20,
          kind: 'crate',
          warehouseId: 'wh-1',
        },
      ],
    });
    await openBook(user);
    expect(screen.getByText(/that is where this stock already is/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeDisabled();
    // Picking 22-B fills the fields (rack 22-B, crate blank) and re-arms it.
    await pickLocation(user, '22-B');
    expect(screen.getByLabelText(/rack number/i)).toHaveValue('22');
    expect(screen.getByLabelText(/crate number/i)).toHaveValue('');
    expect(screen.queryByText(/that is where this stock already is/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();
  });

  it('without the placement gate (stock:transfer / locations:manage), a destination that would have to be CREATED is said inline, not refused on submit', async () => {
    const user = userEvent.setup();
    renderBookDialog({ canMintDestination: false });
    await openBook(user);
    // Blue 4 (position-less) has no row in this warehouse.
    expect(screen.getByText(/needs the Transfer stock permission/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeDisabled();
    // An existing row is still fine.
    await pickLocation(user, '22-B');
    expect(screen.queryByText(/needs the Transfer stock permission/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// The book-crate confirmation, driven ENTIRELY by the server's refusal.
//
// transferStockAction used to move crated stock and never touch the summary,
// with a comment saying the Transfer modal had no way to ask. This is that way.
// The dialog deliberately does NOT predict from its own render-time snapshot —
// the only thing a stale snapshot can do here is ask the wrong question.
// ---------------------------------------------------------------------------

describe('StockTransferDialog — the crate confirmation', () => {
  const REFUSAL = {
    ok: false,
    error: {
      code: 'conflict',
      message: 'Persepolis is recorded in Blue 4. Placing it here will change that to no crate.',
      details: {
        reason: 'BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION',
        items: [
          {
            itemId: 'item-1',
            itemName: 'Persepolis',
            currentLabel: 'Blue 4',
            nextLabel: null,
            currentFingerprint: '["blue","4"]',
          },
        ],
      },
    },
  };

  async function submitToExistingRack(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await pickLocation(user, '22-B');
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
  }

  it('renders the server payload and retries with a SCOPED acknowledgement', async () => {
    mockTransferStockAction
      .mockResolvedValueOnce(REFUSAL)
      .mockResolvedValueOnce({ ok: true, data: { toLocationId: 'loc-b' } });
    const user = userEvent.setup();
    renderBookDialog();
    await submitToExistingRack(user);

    // The question names the crate the SERVER just read, not the snapshot.
    expect(await screen.findByText('Change this book’s crate?')).toBeInTheDocument();
    // The aggregated summary names the crate the server just read. (The
    // "Current storage" panel behind the confirmation also says Blue 4 — that
    // one is the render-time snapshot, and it is context only.)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('now in Blue 4');

    await user.click(screen.getByRole('button', { name: /continue transfer/i }));

    expect(mockTransferStockAction).toHaveBeenCalledTimes(2);
    // The FIRST request carried no acknowledgement — the gate is what asked.
    expect(mockTransferStockAction.mock.calls[0]![0]).not.toHaveProperty(
      'acknowledgedCrateChanges',
    );
    // The retry acknowledges EXACTLY the change that was displayed.
    expect(mockTransferStockAction.mock.calls[1]![0]).toMatchObject({
      acknowledgedCrateChanges: [{ itemId: 'item-1', currentFingerprint: '["blue","4"]' }],
    });
  });

  it('a refusal that survives the acknowledgement falls back to the inline error', async () => {
    // Not a staleness loop: the payload is identical to the one already
    // answered, so re-asking would offer a Continue button that can only fail.
    mockTransferStockAction.mockResolvedValue(REFUSAL);
    const user = userEvent.setup();
    renderBookDialog();
    await submitToExistingRack(user);
    await user.click(await screen.findByRole('button', { name: /continue transfer/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('recorded in Blue 4');
    expect(screen.queryByRole('button', { name: /continue transfer/i })).not.toBeInTheDocument();
  });

  // ═══ THE RACK HALF — its own question, its own acknowledgement ═══
  //
  // THE ORPHAN THIS CLOSES: `transferStockAction` has emitted
  // `crateSyncRackPreserved` since the rack channel shipped, and this dialog was
  // the one client of that action which neither sent `acknowledgedRackChanges`
  // nor rendered the flag. So every rack-clearing transfer here took the
  // fail-safe path — rack kept, nobody asked — and reported a bare success. No
  // data was lost; the operator was simply never told the label had gone stale,
  // which is the failure class this whole feature exists to eliminate.

  const RACK_REFUSAL = {
    ok: false,
    error: {
      code: 'conflict',
      message: 'Persepolis records rack 38-A. Rack 38-A will be cleared.',
      details: {
        reason: 'BOOK_RACK_CLEAR_REQUIRES_CONFIRMATION',
        rackItems: [
          {
            itemId: 'item-1',
            itemName: 'Persepolis',
            currentLabel: '38-A',
            line: 'Rack 38-A will be cleared.',
            currentFingerprint: '["38","a"]',
          },
        ],
      },
    },
  };

  it('declares it can answer a rack question on the FIRST request, even with nothing to say', async () => {
    // `[]` and absent are DIFFERENT MESSAGES: the action reads an absent key as
    // "this caller cannot answer" and then preserves the rack instead of asking.
    // Spread conditionally the way the crate list is, this dialog would opt
    // itself out of the question on the one request that decides the erasure.
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'loc-b' } });
    const user = userEvent.setup();
    renderBookDialog();
    await submitToExistingRack(user);

    const body = mockTransferStockAction.mock.calls[0]![0];
    expect(Object.hasOwn(body, 'acknowledgedRackChanges')).toBe(true);
    expect(body.acknowledgedRackChanges).toEqual([]);
    // …and the crate list keeps the opposite rule: an empty answer is no answer.
    expect(body).not.toHaveProperty('acknowledgedCrateChanges');
  });

  it('asks about the RACK without claiming the crate is changing', async () => {
    // The reported defect: crate "Blue Shelf" into ('blue','Shelf') is the SAME
    // crate, so the crate gate is silent and only the rack question is live.
    // "Change this book's crate?" would name a change that is not happening.
    mockTransferStockAction
      .mockResolvedValueOnce(RACK_REFUSAL)
      .mockResolvedValueOnce({ ok: true, data: { toLocationId: 'loc-b' } });
    const user = userEvent.setup();
    renderBookDialog();
    await submitToExistingRack(user);

    expect(await screen.findByText('Clear this book’s rack?')).toBeInTheDocument();
    expect(screen.queryByText('Change this book’s crate?')).not.toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Rack 38-A will be cleared.');

    await user.click(screen.getByRole('button', { name: /continue transfer/i }));

    expect(mockTransferStockAction).toHaveBeenCalledTimes(2);
    // The retry acknowledges EXACTLY the erasure that was displayed, over the
    // RACK pair — never the crate fingerprint, and never a blanket yes.
    expect(mockTransferStockAction.mock.calls[1]![0]).toMatchObject({
      acknowledgedRackChanges: [{ itemId: 'item-1', currentFingerprint: '["38","a"]' }],
    });
  });

  it('says so when the rack label was PRESERVED rather than erased', async () => {
    // The flag with no client. The stock moved and the crate label followed it;
    // the rack label was kept because nobody was shown the erasure, so it may
    // now name a rack this stock has left. Keeping it is only the safe choice
    // because it is recoverable — and it is recoverable only if this fires.
    mockTransferStockAction.mockResolvedValueOnce({
      ok: true,
      data: { toLocationId: 'loc-b', crateSyncRackPreserved: true },
    });
    const user = userEvent.setup();
    renderBookDialog();
    await submitToExistingRack(user);

    expect(mockToast.warning).toHaveBeenCalledWith(
      'Persepolis was moved, but its rack label was left as it was and may now be wrong — nobody was asked about clearing it.',
    );
  });

  it('a CREATION confirmation never answers a crate question nobody asked', async () => {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: { toLocationId: 'new' } });
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);
    // Blue 4 seeded; the operator adds a brand-new rack position: Blue 4 on
    // A1. Same crate (no crate question), a new row (creation question).
    await user.type(screen.getByLabelText(/rack number/i), 'A1');
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    await user.click(await screen.findByRole('button', { name: /create and transfer/i }));

    expect(mockTransferStockAction.mock.calls[0]![0]).not.toHaveProperty(
      'acknowledgedCrateChanges',
    );
  });
});

// ---------------------------------------------------------------------------
// THE DESTINATION LIST NEVER OFFERS A SYSTEM BUCKET
//
// transferStockAction now refuses a staging/unplaced destination server-side,
// matching its three siblings. That refusal is only safe because no shipped
// surface offers one: this dialog filters them out of the destination select
// (the phone's Move stock sheet queries `.in('kind', ['rack','crate'])`), and
// stock that is IN staging is placed through the staging workflow instead —
// which this dialog says in as many words when every source is a bucket.
//
// Pinned here so a future "show every location" tidy-up cannot quietly hand
// operators a destination the server will reject.
// ---------------------------------------------------------------------------
describe('StockTransferDialog — Staging is not a destination, Unplaced is', () => {
  // ═══ THE TEST THAT PASSED FOR THE WRONG REASON ═══
  //
  // This block used to assert that BOTH buckets were absent, with
  // `/^unplaced$/i`. When Unplaced became a real destination its option label
  // grew an explanation, and the anchored regex stopped matching — so the
  // assertion went on "passing" while asserting nothing about the behaviour it
  // was named for. Every check below now pins the option by its ROLE and its
  // full accessible name, so a relabel fails loudly instead of silently
  // vacating the test.
  //
  // The rule these pin: Staging is the RECEIVING inbox and stays out; Unplaced
  // is "on hand, on no rack" and is the non-destructive way off a rack — the
  // affordance whose absence cost 220 books on 2026-07-23 (rack 100-A).
  const WITH_BUCKETS = [
    { id: 'loc-a', name: 'Receiving Dock', kind: null, warehouse_id: 'wh-1' },
    { id: 'loc-b', name: 'Aisle A', kind: null, warehouse_id: 'wh-1' },
    { id: 'loc-stg', name: 'Staging', kind: 'staging', warehouse_id: 'wh-1' },
    { id: 'loc-unp', name: 'Unplaced', kind: 'unplaced', warehouse_id: 'wh-1' },
  ];

  function renderWithBuckets(itemType: string) {
    return render(
      <StockTransferDialog
        itemId="item-1"
        itemName={itemType === 'book' ? 'Persepolis' : 'Countertop Blender'}
        currentQuantity={40}
        currentLocationId={null}
        locations={WITH_BUCKETS as never}
        holdings={
          [
            {
              locationId: 'loc-a',
              locationName: 'Receiving Dock',
              quantity: 40,
              kind: null,
              warehouseId: 'wh-1',
            },
          ] as never
        }
        itemType={itemType}
        canMintDestination
      />,
    );
  }

  async function openDestinations(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(screen.getByRole('grid', { name: /^To location/ })).toBeInTheDocument();
  }

  it('omits Staging, and offers Unplaced with what it does spelled out', async () => {
    const user = userEvent.setup();
    renderWithBuckets('asset');
    await openDestinations(user);

    // A real destination is offered...
    expect(getLocationTile(/aisle a/i)).toBeInTheDocument();
    // ...Staging is not, in any spelling.
    expect(findLocationTile(/staging/i)).toBeNull();
    // ...and Unplaced IS, saying on the tile itself that the stock survives.
    // Pinned to the full string: "Unplaced" alone would pass on a bare relabel
    // and the reassurance is the entire reason this option exists.
    const unplaced = screen.getByRole('gridcell', { name: 'Unplaced, off the rack, stock kept' });
    expect(unplaced).toHaveTextContent('off the rack, stock kept');
  });

  it('lists Unplaced FIRST — the safe way off a rack is not buried under 48 racks', async () => {
    const user = userEvent.setup();
    renderWithBuckets('asset');
    await openDestinations(user);

    const names = locationTileNames();
    expect(names[0]).toBe('Unplaced');
    expect(names).toContain('Aisle A');
  });

  it('a BOOK can pick Unplaced — the four-fields destination model must not swallow it', async () => {
    // The risky path. For a book the destination is derived from the rack/crate
    // fields, not the dropdown, so an option that carries NO rack and NO crate
    // could easily resolve to "nothing chosen" and leave Transfer inert. It
    // must resolve to the picked row itself.
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: {} });
    const user = userEvent.setup();
    renderWithBuckets('book');
    await openDestinations(user);
    await pickLocation(user, 'Unplaced');
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));

    expect(mockTransferStockAction).toHaveBeenCalledWith(
      expect.objectContaining({ destination: { existingLocationId: 'loc-unp' } }),
    );
  });

  it('un-placing a book surfaces the stale-label warning rather than a silent success', async () => {
    // The honest-reporting half that made allowing this destination safe: the
    // reconciliation has no placed holding left to follow, so the crate label
    // may now name a crate holding none of it. The operator must hear that.
    mockTransferStockAction.mockResolvedValueOnce({
      ok: true,
      data: { crateSyncUnplaced: true },
    });
    const user = userEvent.setup();
    renderWithBuckets('book');
    await openDestinations(user);
    await pickLocation(user, 'Unplaced');
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));

    // Pinned verbatim, not by substring: this sentence IS the safeguard that
    // replaced the blanket refusal, so a reword must come back through here.
    expect(mockToast.warning).toHaveBeenCalledWith(
      'Persepolis was moved, but none of its stock is in a rack or crate now — its crate label was left unchanged and may be wrong.',
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// STOCK IN WAREHOUSES THE VIEWER CANNOT SEE (0371)
// ═══════════════════════════════════════════════════════════════════════════
//
// A staff member reads holdings only in their own warehouses, so `holdings`
// here lists those. The empty state used to blame Staging for stock that is in
// fact on another warehouse's rack; and the destination list offered every
// warehouse in the org, where only their own (and locations with no warehouse)
// can succeed (owner decision Q4; the server's 0365 check is unchanged).
describe('StockTransferDialog — stock in other warehouses, and where it may go', () => {
  const MAIN_RACK = { id: 'loc-main', name: 'Rack M-1', kind: 'rack', warehouse_id: 'wh-main' };
  const MAIN_UNPLACED = {
    id: 'loc-main-unp',
    name: 'Unplaced',
    kind: 'unplaced',
    warehouse_id: 'wh-main',
  };
  const ANNEX_RACK = { id: 'loc-annex', name: 'Rack A-9', kind: 'rack', warehouse_id: 'wh-annex' };
  const SITE = { id: 'loc-site', name: 'District Site', kind: null, warehouse_id: null };
  const LOCATIONS = [MAIN_RACK, MAIN_UNPLACED, ANNEX_RACK, SITE];
  const chrome = {
    status: 'some' as const,
    staged: 5,
    unplaced: 0,
    placed: 7,
    placedLocationIds: ['loc-annex'],
    rackLocationCount: 1,
  };

  function renderScoped(opts: {
    holdings: unknown[];
    elsewhere?: unknown;
    writableWarehouseIds?: string[] | null;
  }) {
    return render(
      <StockTransferDialog
        itemId="item-1"
        itemName="QA Chrome"
        currentQuantity={32}
        currentLocationId={null}
        locations={LOCATIONS as never}
        holdings={opts.holdings as never}
        elsewhere={opts.elsewhere as never}
        writableWarehouseIds={opts.writableWarehouseIds ?? null}
        itemType="asset"
      />,
    );
  }

  it('names stock in other warehouses instead of blaming Staging', async () => {
    const user = userEvent.setup();
    renderScoped({
      holdings: [
        {
          locationId: 'loc-main-unp',
          name: 'Unplaced',
          kind: 'unplaced',
          warehouseId: 'wh-main',
          quantity: 20,
        },
      ],
      elsewhere: chrome,
    });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(
      screen.getByText(
        /This item's stock is in Staging\/Unplaced — placement is handled in the staging workflow\. The rest of this item's stock \(12\) is in warehouses you don't manage\./,
      ),
    ).toBeInTheDocument();
  });

  it('says ALL of it is elsewhere when the viewer holds none of it', async () => {
    const user = userEvent.setup();
    renderScoped({ holdings: [], elsewhere: chrome });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(
      screen.getByText("This item's stock (12) is in warehouses you don't manage."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Staging\/Unplaced/)).not.toBeInTheDocument();
  });

  it('says it could not load the rest when that read failed', async () => {
    const user = userEvent.setup();
    renderScoped({ holdings: [], elsewhere: { status: 'unavailable' } });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(screen.getByText(/Could not load stock in other warehouses/)).toBeInTheDocument();
  });

  it("keeps today's copy when nothing is elsewhere", async () => {
    const user = userEvent.setup();
    renderScoped({ holdings: [], elsewhere: { status: 'none' } });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(
      screen.getByText(
        /This item's stock is in Staging\/Unplaced — placement is handled in the staging workflow\.$/,
      ),
    ).toBeInTheDocument();
  });

  it('with sources, still says the rest is elsewhere under the source list', async () => {
    const user = userEvent.setup();
    renderScoped({
      holdings: [
        {
          locationId: 'loc-main',
          name: 'Rack M-1',
          kind: 'rack',
          warehouseId: 'wh-main',
          quantity: 3,
        },
      ],
      elsewhere: chrome,
    });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(
      screen.getByText("The rest of this item's stock (12) is in warehouses you don't manage."),
    ).toBeInTheDocument();
  });

  it('Q4: a scoped member is offered only their warehouses and locations with no warehouse', async () => {
    const user = userEvent.setup();
    renderScoped({
      holdings: [
        {
          locationId: 'loc-main',
          name: 'Rack M-1',
          kind: 'rack',
          warehouseId: 'wh-main',
          quantity: 3,
        },
      ],
      elsewhere: { status: 'none' },
      writableWarehouseIds: ['wh-main'],
    });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    // The source (Rack M-1) is shown but cannot be chosen (N64).
    expect(locationTileNames()).toEqual(['Unplaced', 'Rack M-1', 'District Site']);
    expect(getLocationTile('Rack M-1')).toHaveAttribute('aria-disabled', 'true');
    expect(findLocationTile(/Rack A-9/)).toBeNull();
  });

  it('Q4: unrestricted (managers) still sees every warehouse', async () => {
    const user = userEvent.setup();
    renderScoped({
      holdings: [
        {
          locationId: 'loc-main',
          name: 'Rack M-1',
          kind: 'rack',
          warehouseId: 'wh-main',
          quantity: 3,
        },
      ],
      elsewhere: { status: 'none' },
      writableWarehouseIds: null,
    });
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    expect(getLocationTile(/Rack A-9/)).toBeInTheDocument();
  });
});

describe('StockTransferDialog — the Liquid Glass keep hook', () => {
  it('the default trigger carries the inert data-glass-action="transfer" (the glass item page keeps it in its head row)', () => {
    renderDialog();
    expect(screen.getByRole('button', { name: /transfer/i })).toHaveAttribute(
      'data-glass-action',
      'transfer',
    );
  });
});

// ---------------------------------------------------------------------------
// A RACK pick goes to the crate on that rack that already holds the item, once.
// A crate sits on a rack (same rack number and row, same warehouse), so moving
// onto the bare rack would record one pile under two locations. The dialog
// switches to the crate and says so; picking the rack again keeps the rack.
// ---------------------------------------------------------------------------
describe('StockTransferDialog — a rack pick goes to the crate on it that holds the item', () => {
  const SITE = { id: 'loc-site', name: 'Back Room', kind: null, warehouse_id: 'wh-1' };
  const RACK = {
    id: 'loc-rack',
    name: '22-B',
    kind: 'rack',
    warehouse_id: 'wh-1',
    rackNumber: '22',
    rackRow: 'B',
  };
  const CRATE = {
    id: 'loc-crate',
    name: 'Blue #42 on rack 22-B',
    kind: 'crate',
    warehouse_id: 'wh-1',
    rackNumber: '22',
    rackRow: 'B',
    crateColor: 'blue',
    crateNumber: '42',
  };
  const NOTICE =
    'This item is already in crate Blue #42 on this rack, so the crate is selected. Choose the rack again to place it on the rack itself.';

  function holding(locationId: string, quantity: number, kind: string | null) {
    return { locationId, name: locationId, quantity, kind, warehouseId: 'wh-1' };
  }

  function renderWith(holdings: ReturnType<typeof holding>[]) {
    return render(
      <StockTransferDialog
        itemId="item-1"
        itemName="Desk Lamp"
        currentQuantity={20}
        currentLocationId={null}
        locations={[SITE, RACK, CRATE] as never}
        holdings={holdings as never}
        itemType="asset"
      />,
    );
  }

  async function pickTo(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    await pickLocation(user, name);
  }

  async function submitAndDestination(user: ReturnType<typeof userEvent.setup>) {
    mockTransferStockAction.mockResolvedValueOnce({ ok: true, data: {} });
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    const call = mockTransferStockAction.mock.calls.at(-1)![0] as {
      destination: { existingLocationId?: string };
    };
    return call.destination.existingLocationId;
  }

  it('switches a rack pick to the crate on it that holds the item, and says so', async () => {
    mockTransferStockAction.mockClear();
    const user = userEvent.setup();
    renderWith([holding('loc-site', 12, null), holding('loc-crate', 8, 'crate')]);
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await pickTo(user, /^22-B$/);

    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(selectedLocation()).toBe('Blue #42 on rack 22-B');
    expect(await submitAndDestination(user)).toBe('loc-crate');
  });

  it('picking the rack again keeps the rack, and does not switch back', async () => {
    mockTransferStockAction.mockClear();
    const user = userEvent.setup();
    renderWith([holding('loc-site', 12, null), holding('loc-crate', 8, 'crate')]);
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await pickTo(user, /^22-B$/);
    await pickTo(user, /^22-B$/);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(selectedLocation()).toBe('22-B');

    // Away and back again: still the rack, never a loop.
    await pickTo(user, /blue #42/i);
    await pickTo(user, /^22-B$/);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(await submitAndDestination(user)).toBe('loc-rack');
  });

  it('no crate on the rack holding the item: the rack pick is unchanged', async () => {
    mockTransferStockAction.mockClear();
    const user = userEvent.setup();
    renderWith([holding('loc-site', 12, null)]);
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await pickTo(user, /^22-B$/);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(await submitAndDestination(user)).toBe('loc-rack');
  });

  it('moving OUT of that crate onto its rack: nothing is switched', async () => {
    mockTransferStockAction.mockClear();
    const user = userEvent.setup();
    // The crate is the only (so the default) source.
    renderWith([holding('loc-crate', 8, 'crate')]);
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await pickTo(user, /^22-B$/);

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(await submitAndDestination(user)).toBe('loc-rack');
  });
});

// B40: Transfer stock set `submitting`, awaited the action with no catch and
// cleared it only when it answered. A call that got no answer (offline, a
// server error, a deploy) left the button spinning forever with no message,
// and the new-location confirmation stuck open with its button spinning.
describe('StockTransferDialog when the transfer gets no answer', () => {
  const UNCONFIRMED =
    "We couldn't confirm that the stock was transferred. Check the item's stock before trying again.";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says to check the item's stock before trying again, and Transfer stock works again", async () => {
    mockTransferStockAction.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    renderDialog();
    await openAndSubmitToExisting(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(UNCONFIRMED);
    expect(mockToast.error).toHaveBeenCalledWith(UNCONFIRMED);
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();
  });

  it('closes the new-location confirmation instead of leaving it spinning', async () => {
    mockTransferStockAction.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    renderBookDialog();
    await openBook(user);
    await retype(user, /crate number/i, '13');
    await user.click(screen.getByRole('button', { name: /transfer stock/i }));
    await user.click(await screen.findByRole('button', { name: /create and transfer/i }));
    expect(mockToast.error).toHaveBeenCalledWith(UNCONFIRMED);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transfer stock/i })).toBeEnabled();
  });
});

// N102: Transfer stock may cross warehouses (the dialog says so and the server
// allows it for a member who works in both), so the grid keeps every
// warehouse's places but groups them under the warehouse's name.
describe('StockTransferDialog: places grouped by warehouse (N102)', () => {
  const LOCS = [
    { id: 'm-unp', name: 'Unplaced', kind: 'unplaced', warehouse_id: 'wh-main' },
    { id: 'm-3a', name: '3-A', kind: 'rack', warehouse_id: 'wh-main' },
    { id: 'm-3b', name: '3-B', kind: 'rack', warehouse_id: 'wh-main' },
    { id: 'b-unp', name: 'Unplaced', kind: 'unplaced', warehouse_id: 'wh-big' },
    { id: 'b-3a', name: '3-A', kind: 'rack', warehouse_id: 'wh-big' },
    { id: 'b-3b', name: '3-B', kind: 'rack', warehouse_id: 'wh-big' },
  ];
  const HOLDINGS = [
    { locationId: 'm-3a', name: '3-A', kind: 'rack', warehouseId: 'wh-main', quantity: 12 },
    { locationId: 'b-3b', name: '3-B', kind: 'rack', warehouseId: 'wh-big', quantity: 4 },
  ];

  function renderTwo() {
    return render(
      <StockTransferDialog
        itemId="item-1"
        itemName="Made-up Lamp"
        currentQuantity={16}
        currentLocationId={null}
        locations={LOCS as never}
        holdings={HOLDINGS as never}
        warehouseNames={{ 'wh-main': 'Main', 'wh-big': 'Big' }}
        itemType="asset"
      />,
    );
  }

  it('puts each warehouse under its own heading, the FROM warehouse first, so identical names are told apart', async () => {
    const user = userEvent.setup();
    renderTwo();
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    const grid = screen.getByRole('grid', { name: 'To location' });
    expect(
      within(grid)
        .getAllByTestId('loc-grid-warehouse')
        .map((h) => h.textContent),
    ).toEqual(['Main', 'Big']);
    const main = within(grid).getByRole('rowgroup', { name: 'Main, Racks' });
    const big = within(grid).getByRole('rowgroup', { name: 'Big, Racks' });
    expect(
      within(main)
        .getAllByRole('gridcell')
        .map((c) => c.getAttribute('aria-label')),
    ).toEqual(['Rack 3-A, Main, 12 here', 'Rack 3-B, Main']);
    expect(
      within(big)
        .getAllByRole('gridcell')
        .map((c) => c.getAttribute('aria-label')),
    ).toEqual(['Rack 3-A, Big', 'Rack 3-B, Big, 4 here']);
  });

  it('choosing FROM in the other warehouse moves that warehouse to the top', async () => {
    const user = userEvent.setup();
    renderTwo();
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    await user.click(screen.getByRole('combobox', { name: 'From location' }));
    await user.click(await screen.findByRole('option', { name: /3-B/ }));
    const grid = screen.getByRole('grid', { name: 'To location' });
    expect(
      within(grid)
        .getAllByTestId('loc-grid-warehouse')
        .map((h) => h.textContent),
    ).toEqual(['Big', 'Main']);
  });
  it('a source with no warehouse puts "No warehouse" first (N102 follow-up, A)', async () => {
    const user = userEvent.setup();
    const locs = [
      { id: 'site-1', name: 'Front Site', kind: null, warehouse_id: null },
      { id: 'm-3a', name: '3-A', kind: 'rack', warehouse_id: 'wh-main' },
      { id: 'b-3a', name: '3-A', kind: 'rack', warehouse_id: 'wh-big' },
    ];
    render(
      <StockTransferDialog
        itemId="item-1"
        itemName="Made-up Lamp"
        currentQuantity={5}
        currentLocationId={null}
        locations={locs as never}
        holdings={
          [
            {
              locationId: 'site-1',
              name: 'Front Site',
              kind: null,
              warehouseId: null,
              quantity: 5,
            },
          ] as never
        }
        warehouseNames={{ 'wh-main': 'Main', 'wh-big': 'Big' }}
        itemType="asset"
      />,
    );
    await user.click(screen.getByRole('button', { name: /transfer/i }));
    const grid = screen.getByRole('grid', { name: 'To location' });
    expect(
      within(grid)
        .getAllByTestId('loc-grid-warehouse')
        .map((h) => h.textContent),
    ).toEqual(['No warehouse', 'Big', 'Main']);
  });
});
