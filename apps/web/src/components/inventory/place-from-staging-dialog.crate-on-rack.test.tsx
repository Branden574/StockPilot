import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/server/actions/inventory', () => ({ placeStockAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { PlaceFromStagingDialog } from './place-from-staging-dialog';

// Made-up data. Crate "Blue #42" sits on rack 22-B; "Red #7" sits on rack 9-A.
const DESTINATIONS = [
  { id: 'r-22b', name: '22-B', kind: 'rack', rackNumber: '22', rackRow: 'B', crateColor: null, crateNumber: null },
  { id: 'r-9a', name: '9-A', kind: 'rack', rackNumber: '9', rackRow: 'A', crateColor: null, crateNumber: null },
  { id: 'c-blue42', name: 'Blue #42 on rack 22-B', kind: 'crate', rackNumber: '22', rackRow: 'B', crateColor: 'blue', crateNumber: '42' },
  { id: 'c-red7', name: 'Red #7 on rack 9-A', kind: 'crate', rackNumber: '9', rackRow: 'A', crateColor: 'red', crateNumber: '7' },
];

const NOTICE =
  'This item is already in crate Blue #42 on this rack, so the crate is selected. Choose the rack again to place it on the rack itself.';

type Holdings = ReadonlyArray<{ locationId: string; quantity: number }>;

function renderDialog(opts: {
  placedHoldings?: Holdings;
  destinations?: typeof DESTINATIONS;
  itemType?: string;
}) {
  return render(
    <PlaceFromStagingDialog
      itemId="item-1"
      itemName="Trail Runner"
      itemType={opts.itemType ?? 'asset'}
      sourceLocationId="stg-1"
      sourceKind="staging"
      warehouseId="wh-1"
      warehouseName="Main Warehouse"
      availableQuantity={20}
      destinations={opts.destinations ?? DESTINATIONS}
      placedHoldings={opts.placedHoldings}
    />,
  );
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^place$/i }));
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(screen.getAllByRole('combobox')[0]!);
  await user.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PlaceFromStagingDialog: a rack pick goes to the crate on that rack that holds the item', () => {
  it('switches to the crate and says so under the picker', async () => {
    const user = userEvent.setup();
    renderDialog({ placedHoldings: [{ locationId: 'c-blue42', quantity: 6 }] });
    await open(user);
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('Blue #42 on rack 22-B');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
  });

  it('picking the rack again keeps the rack, drops the line and never switches twice', async () => {
    const user = userEvent.setup();
    renderDialog({ placedHoldings: [{ locationId: 'c-blue42', quantity: 6 }] });
    await open(user);
    await choose(user, '22-B');
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('22-B');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    // Another rack and back again: the rack stays remembered.
    await choose(user, '9-A');
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('22-B');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('no crate holding on that rack means no change', async () => {
    const user = userEvent.setup();
    // The only crate holding is on rack 9-A, not 22-B.
    renderDialog({ placedHoldings: [{ locationId: 'c-red7', quantity: 4 }] });
    await open(user);
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('22-B');
    expect(screen.queryByText(/already in crate/i)).not.toBeInTheDocument();
  });

  it('no holdings at all means no change', async () => {
    const user = userEvent.setup();
    renderDialog({});
    await open(user);
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('22-B');
    expect(screen.queryByText(/already in crate/i)).not.toBeInTheDocument();
  });

  it('a crate that is not among the destinations means no change', async () => {
    const user = userEvent.setup();
    renderDialog({
      placedHoldings: [{ locationId: 'c-blue42', quantity: 6 }],
      destinations: DESTINATIONS.filter((d) => d.id !== 'c-blue42'),
    });
    await open(user);
    await choose(user, '22-B');
    expect(screen.getByRole('combobox')).toHaveTextContent('22-B');
    expect(screen.queryByText(/already in crate/i)).not.toBeInTheDocument();
  });

  it('picking a crate directly changes nothing and shows no line', async () => {
    const user = userEvent.setup();
    renderDialog({ placedHoldings: [{ locationId: 'c-blue42', quantity: 6 }] });
    await open(user);
    await choose(user, 'Red #7 on rack 9-A');
    expect(screen.getByRole('combobox')).toHaveTextContent('Red #7 on rack 9-A');
    expect(screen.queryByText(/already in crate/i)).not.toBeInTheDocument();
  });

  it('a book gets the same switch, filling the crate fields', async () => {
    const user = userEvent.setup();
    renderDialog({
      itemType: 'book',
      placedHoldings: [{ locationId: 'c-blue42', quantity: 6 }],
    });
    await open(user);
    await choose(user, '22-B');
    expect(screen.getByRole('status')).toHaveTextContent(NOTICE);
    expect(screen.getByLabelText(/crate number/i)).toHaveValue('42');
  });
});
