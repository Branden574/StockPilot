import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { LocationGridOption } from '@/lib/locations/location-grid';

import { keepTouchKeyboardClosed, LocationGridPicker } from './location-grid-picker';

// A spy on the tile naming, to count how many tiles draw (finding 1 of the
// #1022 review): every tile names itself once per draw.
const { tileNameCalls } = vi.hoisted(() => ({ tileNameCalls: { count: 0 } }));
vi.mock('@/lib/locations/location-grid', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locations/location-grid')>();
  return {
    ...actual,
    locationTileName: (...args: Parameters<typeof actual.locationTileName>) => {
      tileNameCalls.count += 1;
      return actual.locationTileName(...args);
    },
  };
});

const rack = (name: string): LocationGridOption => ({ id: `r-${name}`, name, kind: 'rack' });

const OPTIONS: LocationGridOption[] = [
  rack('29-C'),
  rack('3-A'),
  rack('28-A'),
  rack('28-C'),
  rack('3-B'),
  rack('28-B'),
  { id: 'c-1', name: 'Gray #4', kind: 'crate', rackNumber: '28', rackRow: 'A' },
  { id: 's-1', name: 'North Building', kind: '', type: 'warehouse' },
];

function Harness({
  initial,
  onChange,
  ...props
}: Partial<React.ComponentProps<typeof LocationGridPicker>> & { initial?: string }) {
  const [value, setValue] = React.useState(initial ?? '');
  return (
    <>
      <span id="to-label">To location</span>
      <LocationGridPicker
        labelledBy="to-label"
        options={OPTIONS}
        value={value}
        {...props}
        onChange={(id) => {
          setValue(id);
          onChange?.(id);
        }}
      />
    </>
  );
}

const rowNames = (grid: HTMLElement) =>
  within(grid)
    .getAllByRole('row')
    .map((row) =>
      within(row)
        .queryAllByRole('gridcell')
        .map((c) => c.getAttribute('aria-label')),
    );

describe('LocationGridPicker (N64)', () => {
  it('is a grid named by its label, with racks in aisle rows in natural order', () => {
    render(<Harness />);
    const grid = screen.getByRole('grid', { name: 'To location' });
    expect(rowNames(grid)).toEqual([
      ['Rack 3-A', 'Rack 3-B'],
      ['Rack 28-A', 'Rack 28-B', 'Rack 28-C'],
      ['Rack 29-C'],
      ['Crate Gray #4, on rack 28-A'],
      ['Site North Building'],
    ]);
    expect(screen.getByText('Racks')).toBeInTheDocument();
    expect(screen.getByText('Crates')).toBeInTheDocument();
    expect(screen.getByText('Sites')).toBeInTheDocument();
    // The crate shows the rack it sits on.
    expect(screen.getByText('on rack 28-A')).toBeInTheDocument();
  });

  it('selects a tile on click and marks it selected', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole('gridcell', { name: 'Rack 28-B' }));
    expect(onChange).toHaveBeenCalledWith('r-28-B');
    expect(screen.getByRole('gridcell', { name: 'Rack 28-B' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('gridcell', { name: 'Rack 28-A' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
  });

  it('a disabled tile (the source) cannot be chosen', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} disabledIds={['r-28-A']} />);
    const tile = screen.getByRole('gridcell', { name: 'Rack 28-A' });
    expect(tile).toHaveAttribute('aria-disabled', 'true');
    await user.click(tile);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the quantity of this item already on a place', () => {
    render(<Harness quantities={{ 'r-28-C': 12 }} />);
    expect(screen.getByRole('gridcell', { name: 'Rack 28-C, 12 here' })).toBeInTheDocument();
  });

  it('arrow keys move between tiles; Enter and Space select', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    // One tab stop: the first tile when nothing is chosen.
    await user.click(screen.getByRole('searchbox', { name: 'Search racks' }));
    await user.tab();
    expect(screen.getByRole('gridcell', { name: 'Rack 3-A' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('gridcell', { name: 'Rack 3-B' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    // The end of a row runs on to the next row.
    expect(screen.getByRole('gridcell', { name: 'Rack 28-A' })).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowDown}');
    // Down keeps the column where the next row has one, else its last tile.
    expect(screen.getByRole('gridcell', { name: 'Rack 29-C' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('gridcell', { name: 'Rack 28-A' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('gridcell', { name: 'Rack 3-B' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('gridcell', { name: 'Rack 3-B' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('r-3-B');
    await user.keyboard('{ArrowDown} ');
    expect(onChange).toHaveBeenLastCalledWith('r-28-B');
  });

  it('the chosen tile is the tab stop', async () => {
    const user = userEvent.setup();
    render(<Harness initial="r-29-C" />);
    await user.click(screen.getByRole('searchbox', { name: 'Search racks' }));
    await user.tab();
    expect(screen.getByRole('gridcell', { name: 'Rack 29-C' })).toHaveFocus();
  });

  it('search narrows the grid as you type and Escape clears it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const search = screen.getByRole('searchbox', { name: 'Search racks' });
    await user.type(search, '28');
    const grid = screen.getByRole('grid', { name: 'To location' });
    expect(rowNames(grid)).toEqual([
      ['Rack 28-A', 'Rack 28-B', 'Rack 28-C'],
      ['Crate Gray #4, on rack 28-A'],
    ]);
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(8);
  });

  it('says so when the search matches nothing', async () => {
    const user = userEvent.setup();
    render(<Harness options={OPTIONS.filter((o) => o.kind !== '')} />);
    await user.type(screen.getByRole('searchbox', { name: 'Search racks' }), 'zzz');
    expect(screen.getByText('No racks match "zzz".')).toBeInTheDocument();
  });

  it('Escape in the search clears it without closing the dialog; a second Escape closes', async () => {
    const user = userEvent.setup();
    function InDialog() {
      const [open, setOpen] = React.useState(true);
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Place</DialogTitle>
            <Harness />
          </DialogContent>
        </Dialog>
      );
    }
    render(<InDialog />);
    const search = screen.getByRole('searchbox', { name: 'Search racks' });
    await user.type(search, '28');
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers the new-place action as a pressed toggle with its existing words', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness onChange={onChange} newAction={{ value: '__new__', label: '+ New rack / crate' }} />,
    );
    const button = screen.getByRole('button', { name: '+ New rack / crate' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await user.click(button);
    expect(onChange).toHaveBeenCalledWith('__new__');
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('says plainly when there is nothing to pick', () => {
    render(<Harness options={[]} />);
    expect(screen.getByText('No racks to choose from.')).toBeInTheDocument();
  });

  it('typing elsewhere in the dialog redraws no tile (#1022 review, 1)', async () => {
    const user = userEvent.setup();
    function WithNotes() {
      const [notes, setNotes] = React.useState('');
      return (
        <>
          <label htmlFor="notes">Notes</label>
          <input id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <Harness />
        </>
      );
    }
    render(<WithNotes />);
    const before = tileNameCalls.count;
    await user.type(screen.getByLabelText('Notes'), 'four');
    expect(tileNameCalls.count).toBe(before);
    // Choosing still redraws, so the highlight moves.
    await user.click(screen.getByRole('gridcell', { name: 'Rack 28-B' }));
    expect(screen.getByRole('gridcell', { name: 'Rack 28-B' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('says "places", not "racks", when a site can be picked (#1022 review, 8)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByRole('searchbox', { name: 'Search racks' }), 'zzz');
    expect(screen.getByText('No places match "zzz".')).toBeInTheDocument();
  });
});

describe('keepTouchKeyboardClosed (#1022 review, 2)', () => {
  const realMatchMedia = window.matchMedia;
  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  function pointer(coarse: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }

  function InDialog() {
    return (
      <Dialog open>
        <DialogContent aria-describedby={undefined} onOpenAutoFocus={keepTouchKeyboardClosed}>
          <DialogTitle>Place</DialogTitle>
          <Harness />
        </DialogContent>
      </Dialog>
    );
  }

  it('on a touch screen the dialog opens with its frame focused, not the search box', () => {
    pointer(true);
    render(<InDialog />);
    expect(screen.getByRole('searchbox', { name: 'Search racks' })).not.toHaveFocus();
    expect(screen.getByRole('dialog')).toHaveFocus();
  });

  it('with a mouse the first field still takes focus as before', () => {
    pointer(false);
    render(<InDialog />);
    expect(screen.getByRole('searchbox', { name: 'Search racks' })).toHaveFocus();
  });
});

describe('LocationGridPicker across warehouses (N102)', () => {
  const two: LocationGridOption[] = [
    { id: 'u-main', name: 'Unplaced', kind: 'unplaced', warehouseId: 'wh-main' },
    { id: 'u-big', name: 'Unplaced', kind: 'unplaced', warehouseId: 'wh-big' },
    { id: 'm-3a', name: '3-A', kind: 'rack', warehouseId: 'wh-main' },
    { id: 'b-3a', name: '3-A', kind: 'rack', warehouseId: 'wh-big' },
  ];
  const names = { 'wh-main': 'Main', 'wh-big': 'Big' };

  it('shows a visible heading per warehouse and names each group by it', () => {
    render(<Harness options={two} warehouseNames={names} firstWarehouseId="wh-main" />);
    const grid = screen.getByRole('grid', { name: 'To location' });
    const headings = within(grid).getAllByTestId('loc-grid-warehouse');
    expect(headings.map((h) => h.textContent)).toEqual(['Main', 'Big']);
    expect(within(grid).getByRole('rowgroup', { name: 'Main, Racks' })).toBeInTheDocument();
    expect(within(grid).getByRole('rowgroup', { name: 'Big, Racks' })).toBeInTheDocument();
    expect(within(grid).getByRole('rowgroup', { name: 'Big' })).toBeInTheDocument();
  });

  it('one real warehouse plus a warehouse-less Site shows no heading (review 1070, 1)', () => {
    render(
      <Harness
        options={[
          ...two.filter((o) => o.warehouseId === 'wh-main'),
          { id: 's-1', name: 'Main Warehouse', kind: '', type: 'warehouse', warehouseId: null },
        ]}
        warehouseNames={names}
      />,
    );
    expect(screen.queryByTestId('loc-grid-warehouse')).not.toBeInTheDocument();
  });

  it('the tile names its warehouse when grouped, so same-named racks differ for a screen reader (review 1070, 3)', () => {
    render(<Harness options={two} warehouseNames={names} quantities={{ 'm-3a': 12 }} />);
    const cells = within(screen.getByRole('grid', { name: 'To location' }))
      .getAllByRole('gridcell')
      .map((c) => c.getAttribute('aria-label'));
    expect(cells).toEqual([
      'Unplaced, off the rack, stock kept, Big',
      'Rack 3-A, Big',
      'Unplaced, off the rack, stock kept, Main',
      'Rack 3-A, Main, 12 here',
    ]);
  });

  it('the heading leaves a positive gap above the first tile (review 1070, 2)', () => {
    render(<Harness options={two} warehouseNames={names} />);
    const heading = screen.getAllByTestId('loc-grid-warehouse')[0]!;
    expect(heading.className).toContain('mb-2');
    expect(heading.className).not.toContain('-mb-1');
  });

  it('arrow keys cross from the last row of one warehouse to the first of the next, and Enter chooses there (review 1070, 4)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Harness
        options={two}
        warehouseNames={names}
        firstWarehouseId="wh-main"
        onChange={onChange}
      />,
    );
    const grid = screen.getByRole('grid', { name: 'To location' });
    const main = within(grid).getByRole('rowgroup', { name: 'Main, Racks' });
    within(main).getByRole('gridcell').focus();
    expect(within(main).getByRole('gridcell')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    // Main is first: Unplaced, Racks; Big follows. Down from Main's last row lands in Big.
    const big = within(grid).getByRole('rowgroup', { name: 'Big' });
    expect(within(big).getByRole('gridcell')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('u-big');
    await user.keyboard('{ArrowUp}');
    expect(within(main).getByRole('gridcell')).toHaveFocus();
  });

  it('shows no warehouse heading when the places are all in one warehouse', () => {
    render(
      <Harness
        options={two.filter((o) => o.id.startsWith('m') || o.id === 'u-main')}
        warehouseNames={names}
      />,
    );
    expect(screen.queryByTestId('loc-grid-warehouse')).not.toBeInTheDocument();
  });

  it('a tile can still be chosen under its own warehouse', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness options={two} warehouseNames={names} onChange={onChange} />);
    const grid = screen.getByRole('grid', { name: 'To location' });
    const big = within(grid).getByRole('rowgroup', { name: 'Big, Racks' });
    await user.click(within(big).getByText('3-A'));
    expect(onChange).toHaveBeenCalledWith('b-3a');
  });
  it('keeps the chosen tile in view when the first warehouse re-orders the groups (N102 follow-up, B)', () => {
    const spy = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = spy;
    try {
      const { rerender } = render(
        <LocationGridPicker
          labelledBy="to-label"
          options={two}
          value="b-3a"
          onChange={() => {}}
          warehouseNames={names}
          firstWarehouseId="wh-main"
        />,
      );
      const before = spy.mock.calls.length;
      expect(before).toBeGreaterThan(0);
      rerender(
        <LocationGridPicker
          labelledBy="to-label"
          options={two}
          value="b-3a"
          onChange={() => {}}
          warehouseNames={names}
          firstWarehouseId="wh-big"
        />,
      );
      expect(spy.mock.calls.length).toBeGreaterThan(before);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('two warehouses with no readable name get different headings and tile names (N102 follow-up, C)', () => {
    render(<Harness options={two} warehouseNames={{}} />);
    const grid = screen.getByRole('grid', { name: 'To location' });
    const headings = within(grid)
      .getAllByTestId('loc-grid-warehouse')
      .map((h) => h.textContent);
    expect(headings).toEqual([
      'Warehouse name not available (1)',
      'Warehouse name not available (2)',
    ]);
    const cells = within(grid)
      .getAllByRole('gridcell')
      .map((c) => c.getAttribute('aria-label'));
    expect(new Set(cells).size).toBe(cells.length);
    expect(cells).toContain('Rack 3-A, Warehouse name not available (1)');
    expect(cells).toContain('Rack 3-A, Warehouse name not available (2)');
  });
});

// N121: the "Other" row holds rack names that fit no aisle pattern (an area
// like "Receiving Dock"). It sat in the narrow racks grid with `truncate`, so
// two areas read "Recei..." and "Recei..." with no way to tell them apart.
describe('LocationGridPicker Other row (N121)', () => {
  const OTHER: LocationGridOption[] = [
    rack('28-A'),
    rack('Receiving Dock'),
    rack('Receiving Bay'),
    rack('Returns Area'),
  ];
  const nameOf = (grid: HTMLElement, label: RegExp) =>
    within(grid).getByRole('gridcell', { name: label }).querySelector('span') as HTMLElement;

  it('lets an Other row name wrap onto two lines instead of cutting it', () => {
    render(<Harness options={OTHER} />);
    const grid = screen.getByRole('grid');
    for (const label of [/Receiving Dock/, /Receiving Bay/, /Returns Area/]) {
      const span = nameOf(grid, label);
      expect(span.className).toContain('line-clamp-2');
      expect(span.className).toContain('break-words');
      expect(span.className).not.toContain('truncate');
    }
  });

  it('gives the Other row the wide tile width, not the 4.25rem rack width', () => {
    render(<Harness options={OTHER} />);
    const grid = screen.getByRole('grid');
    const otherRow = within(grid).getByText('Other').closest('[role=row]') as HTMLElement;
    expect(otherRow.querySelector('[role=gridcell]')!.parentElement!.className).toContain('8.5rem');
  });

  it('keeps short rack names on one line in their aisle rows', () => {
    render(<Harness options={OTHER} />);
    const grid = screen.getByRole('grid');
    const span = nameOf(grid, /28-A/);
    expect(span.className).toContain('truncate');
    expect(span.className).not.toContain('line-clamp-2');
    const aisleRow = within(grid).getByText('28').closest('[role=row]') as HTMLElement;
    expect(aisleRow.querySelector('[role=gridcell]')!.parentElement!.className).toContain(
      '4.25rem',
    );
  });

  // A warehouse whose racks are named "100" or "Rack 5" fits no aisle, so they
  // all land in the Other row. They are short (a narrow tile at 1280 fits
  // about seven letters: "Rack 12", "Cage 12", "Freezer", "Returns"), so the
  // row keeps the narrow tile, five to a row, and one line.
  it('keeps an Other row of short names on the narrow tile and one line', () => {
    render(<Harness options={[rack('100'), rack('101'), rack('Rack 5')]} />);
    const grid = screen.getByRole('grid');
    const otherRow = within(grid).getByText('Other').closest('[role=row]') as HTMLElement;
    expect(otherRow.querySelector('[role=gridcell]')!.parentElement!.className).toContain(
      '4.25rem',
    );
    expect(otherRow.querySelector('[role=gridcell]')!.parentElement!.className).not.toContain(
      '8.5rem',
    );
    const span = nameOf(grid, /Rack 5/);
    expect(span.className).toContain('truncate');
    expect(span.className).not.toContain('line-clamp-2');
  });
});
