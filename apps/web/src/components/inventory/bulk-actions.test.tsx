import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BulkActions } from './bulk-actions';

import { isSplitRackItem } from '@/lib/inventory/rack-holdings';

import { bulkUpdateInventoryAction } from '@/server/actions/inventory';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

vi.mock('@/server/actions/inventory', () => ({
  bulkUpdateInventoryAction: vi.fn(async () => ({
    ok: true as const,
    data: { ok: 3, skipped: 0 },
  })),
}));

vi.mock('@/server/actions/purchase-orders', () => ({
  createDraftPosFromItemsAction: vi.fn(),
}));

const categories = [
  { id: 'c1', name: 'Books' },
  { id: 'c2', name: 'Electronics' },
];
const suppliers = [{ id: 's1', name: 'Acme' }];
const tags = [
  { id: 't1', name: 'Fragile', color: '#f97316' },
  { id: 't2', name: 'Heavy', color: null },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BulkActions', () => {
  it('renders selected count and a Print labels link that carries no ids', () => {
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b', 'c']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    // Handoff behaviour is pinned in bulk-actions.labels.test.tsx.
    const link = screen.getByRole('link', { name: /Print labels/i });
    expect(link.getAttribute('href')).not.toMatch(/items=/);
  });

  // B42: the button had no gate, so staff (and anyone else who could select
  // rows) were sent to Start a count, which the server always refuses below a
  // manager with cycle_counts:assign and stock:adjust. The page decides with
  // core countStartAllowed and passes the answer.
  it('Cycle count is offered only with canStartCount', async () => {
    const onCycleCount = vi.fn();
    const { rerender } = render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={onCycleCount}
      />,
    );
    expect(screen.queryByRole('button', { name: /Cycle count/ })).not.toBeInTheDocument();

    rerender(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={onCycleCount}
        canStartCount
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Cycle count/ }));
    expect(onCycleCount).toHaveBeenCalledTimes(1);
  });

  it('shows Archive when selection is not archived', () => {
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: /Archive/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore/i })).not.toBeInTheDocument();
  });

  it('shows Restore when selection has archived items', () => {
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
        hasArchivedSelection
      />,
    );
    expect(screen.getByRole('button', { name: /Restore/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Archive$/i })).not.toBeInTheDocument();
  });

  it('opens an archive confirmation dialog with the count when Archive is clicked', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Archive 2 items?')).toBeInTheDocument();
  });

  it('closes the dialog when Cancel is pressed', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Cancel/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('confirming archive triggers bulkUpdateInventoryAction', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={onClear}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const dialog = await screen.findByRole('dialog');
    // Confirm button is the destructive-styled "Archive" inside the dialog
    const buttons = within(dialog).getAllByRole('button', { name: /Archive/i });
    await user.click(buttons[buttons.length - 1]!);
    expect(bulkUpdateInventoryAction).toHaveBeenCalledWith({
      ids: ['a', 'b'],
      op: { kind: 'archive' },
    });
  });

  // A bulk op writes 100 items at a time and stops at the first failed
  // batch. The toolbar says how many were left, and KEEPS the selection so
  // running the same action again finishes them.
  it('a partial write names the items left and keeps the selection', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 100, skipped: 0, failed: 150 },
    });
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={onClear}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const dialog = await screen.findByRole('dialog');
    const buttons = within(dialog).getAllByRole('button', { name: /Archive/i });
    await user.click(buttons[buttons.length - 1]!);

    expect(toast.success).toHaveBeenCalledWith('Updated 100 items.');
    expect(toast.warning).toHaveBeenCalledWith(
      '150 items were not updated because of an error. Run it again on the same selection to finish.',
    );
    expect(onClear).not.toHaveBeenCalled();
  });

  it('a complete write clears the selection and warns about nothing', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={onClear}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const dialog = await screen.findByRole('dialog');
    const buttons = within(dialog).getAllByRole('button', { name: /Archive/i });
    await user.click(buttons[buttons.length - 1]!);

    expect(toast.warning).not.toHaveBeenCalled();
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('when archive is refused for having stock, offers "Archive anyway" instead of a dead-end toast', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: false as const,
      error: { code: 'validation_error', message: '2 items still hold stock — remove it first.' },
    });
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const confirm = await screen.findByRole('dialog');
    const confirmButtons = within(confirm).getAllByRole('button', { name: /Archive/i });
    await user.click(confirmButtons[confirmButtons.length - 1]!);

    // No toast — the guard message is surfaced as an actionable override dialog.
    expect(toast.error).not.toHaveBeenCalled();
    const override = await screen.findByText(/Archive with stock still on hand\?/i);
    expect(override).toBeInTheDocument();
    expect(screen.getByText(/2 items still hold stock/i)).toBeInTheDocument();
    // Owner report 2026-09-27: "on the books" reads as the Books section in an
    // organization that stocks books. The recorded quantity is "on record".
    const explanation = screen.getByText(/stays counted in valuation/i);
    expect(explanation).toHaveTextContent('keeps the stock on record');
    expect(explanation.textContent).not.toMatch(/\bbooks?\b/i);
  });

  it('"Archive anyway" re-runs the archive with acknowledgeStock', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction)
      .mockResolvedValueOnce({
        ok: false as const,
        error: { code: 'validation_error', message: '1 item still holds stock — remove it first.' },
      })
      .mockResolvedValueOnce({ ok: true as const, data: { ok: 1, skipped: 0 } });
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const confirm = await screen.findByRole('dialog');
    const confirmButtons = within(confirm).getAllByRole('button', { name: /Archive/i });
    await user.click(confirmButtons[confirmButtons.length - 1]!);

    await user.click(await screen.findByRole('button', { name: /Archive anyway/i }));

    expect(bulkUpdateInventoryAction).toHaveBeenLastCalledWith({
      ids: ['a'],
      op: { kind: 'archive' },
      acknowledgeStock: true,
    });
  });

  it('Set category dialog renders the provided categories', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set category/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Set category on 1 item')).toBeInTheDocument();
  });

  it('Add tags dialog renders the provided tags and dispatches the bulk add op', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={tags}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Add tags$/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Add tags on 2 items')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Fragile/i }));
    await user.click(within(dialog).getByRole('button', { name: /^Apply$/i }));
    expect(bulkUpdateInventoryAction).toHaveBeenCalledWith({
      ids: ['a', 'b'],
      op: { kind: 'add_tags', tagIds: ['t1'] },
    });
  });

  it('Add tags draws a stored colour that is not #rrggbb as the default grey (docket T14)', async () => {
    // A tag's colour is plain text a manager can write through the Data API;
    // only the #rrggbb form the app writes is ever drawn.
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[
          { id: 't-x', name: 'Injected', color: '#000;position:fixed;inset:0;z-index:2147483647' },
        ]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Add tags$/i }));
    const dialog = await screen.findByRole('dialog');
    const chip = within(dialog).getByRole('button', { name: /Injected/ });
    const grey = /^(#94a3b8|rgb\(148, 163, 184\))$/i;
    expect(chip.querySelector('span')!.style.backgroundColor).toMatch(grey);
    await user.click(chip);
    expect(chip.style.backgroundColor).toMatch(grey);
    for (const el of [chip, ...chip.querySelectorAll('span')]) {
      expect(el.getAttribute('style') ?? '').not.toContain('position');
    }
  });

  it('Remove tags dialog dispatches the bulk remove op', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={tags}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Remove tags$/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Heavy/i }));
    await user.click(within(dialog).getByRole('button', { name: /^Apply$/i }));
    expect(bulkUpdateInventoryAction).toHaveBeenCalledWith({
      ids: ['a'],
      op: { kind: 'remove_tags', tagIds: ['t2'] },
    });
  });

  it('Clear button calls onClear', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={onClear}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Clear$/i }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('Set rack dialog shows no split warning by default', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Set rack on 1 item/i)).toBeInTheDocument();
    expect(screen.queryByText(/split across multiple racks/i)).not.toBeInTheDocument();
  });

  it('Set rack dialog warns when the selection includes a split-placement item', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
        hasSplitRackSelection
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/stock split across multiple racks/i),
    ).toBeInTheDocument();
  });

  // Unit B review, Important finding: proves the derivation fix, not just
  // that the dialog can render the warning when told to. A cross-warehouse
  // split — the same rack NAME ("1-A") holding stock in two different
  // warehouses — collapses to ONE entry in a name-deduped list like
  // placed_racks, which is exactly the false negative the review caught.
  // isSplitRackItem reads rackHoldingsCount (by location_id) instead, so
  // it still reports this item as split.
  it('Set rack dialog warns for the cross-warehouse case: same rack name, two distinct holdings (rackHoldingsCount=2)', async () => {
    const user = userEvent.setup();
    const selectedIds = ['a'];
    const rows = [{ id: 'a', rackHoldingsCount: 2 }]; // "1-A" in wh-A + "1-A" in wh-B
    const hasSplitRackSelection = rows.some(
      (r) => selectedIds.includes(r.id) && isSplitRackItem(r),
    );
    expect(hasSplitRackSelection).toBe(true); // sanity: the derivation itself flips

    render(
      <BulkActions
        canEditItems
        selectedIds={selectedIds}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
        hasSplitRackSelection={hasSplitRackSelection}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/stock split across multiple racks/i),
    ).toBeInTheDocument();
  });

  it('Set rack dialog says up front that stock in other warehouses is not moved (0371)', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
        hasElsewhereSelection
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(
        /Some selected items also have stock in warehouses you don't manage\. Set rack does not move that stock\./,
      ),
    ).toBeInTheDocument();
  });

  it('Set rack dialog says nothing about other warehouses when nothing is there', async () => {
    const user = userEvent.setup();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/warehouses you don't manage/)).not.toBeInTheDocument();
  });

  // The bar swaps in over the toolbar when rows are selected, so this
  // leading checked box sits right where the user's attention is after a
  // select-all. It mirrors the table header's select-all: one click
  // unselects everything.
  it('renders a leading checked checkbox that unselects all on click', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={onClear}
        onCycleCount={() => {}}
      />,
    );
    const box = screen.getByRole('checkbox', { name: /unselect all 2 selected items/i });
    expect(box).toHaveAttribute('aria-checked', 'true');
    await user.click(box);
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// WHAT SET RACK DID TO THE CRATE LABELS
//
// Bulk "Set rack" MOVES stock, so for a book it also reconciles the crate
// summary. The service has always returned both counts; the action's return
// type erased them, so the toolbar could only ever say "Updated N items." —
// for an operation that had ALSO wiped crate labels the operator never
// mentioned, and left others naming a crate their stock has left.
// ═══════════════════════════════════════════════════════════════════════════

describe('BulkActions — Set rack reports the crate labels', () => {
  async function applySetRack(user: ReturnType<typeof userEvent.setup>) {
    render(
      <BulkActions
        canEditItems
        selectedIds={['a', 'b', 'c']}
        categories={categories}
        suppliers={suppliers}
        locations={[]}
        tags={[]}
        onClear={() => {}}
        onCycleCount={() => {}}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Set rack/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Rack number/i), '38');
    await user.type(within(dialog).getByLabelText(/Rack row/i), 'A');
    await user.click(within(dialog).getByRole('button', { name: /Apply/i }));
  }

  it('names the crate labels it CLEARED on the success line', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 3, crateCleared: 2 },
    });
    await applySetRack(user);

    expect(toast.success).toHaveBeenCalledWith(
      'Updated 3 items. Cleared the crate label on 2 books now on the rack.',
    );
  });

  it('WARNS about the labels that did not follow the stock', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 3, crateUnchanged: 2 },
    });
    await applySetRack(user);

    // The warning is what stops a picker walking to an empty crate — a plain
    // "Updated 3 items." next to a label naming a crate the stock has left is
    // the exact falsehood the crate gate exists to prevent.
    expect(toast.warning).toHaveBeenCalledWith(
      '2 books’ crate labels were left unchanged and may now be wrong — check those books’ details.',
    );
  });

  it('says it in the singular for one book', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 3, crateCleared: 1, crateUnchanged: 1 },
    });
    await applySetRack(user);

    expect(toast.success).toHaveBeenCalledWith(
      'Updated 3 items. Cleared the crate label on 1 book now on the rack.',
    );
    expect(toast.warning).toHaveBeenCalledWith(
      'One book’s crate label was left unchanged and may now be wrong — check that book’s details.',
    );
  });

  it('WARNS about a label it rewrote to a different crate', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 2, crateChanged: 1 },
    });
    await applySetRack(user);

    // Neither cleared nor left alone: the stock never reached the rack, so the
    // summary followed it to the crate that still holds it. A human typed the
    // crate it used to name, and the operator only asked for a rack number.
    expect(toast.warning).toHaveBeenCalledWith(
      'One book’s stock did not reach the rack, so its crate label now names the crate that holds it — check that book’s details.',
    );
    // Still a success overall, and the success line never claims a clear.
    expect(toast.success).toHaveBeenCalledWith('Updated 3 items.');
  });

  it('WARNS when the stock never moved onto the rack, for ANY item type', async () => {
    const user = userEvent.setup();
    // A non-book: no crate summary exists, so every crate count is absent and
    // this is the ONLY thing standing between the operator and a bare
    // "Updated 3 items." for a rack their stock never reached. `placed: 0` is
    // no help — a batch already sitting on the rack returns 0 as well.
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 0, placeFailed: 3 },
    });
    await applySetRack(user);

    expect(toast.success).toHaveBeenCalledWith('Updated 3 items.');
    // "ahead of the stock" is the precise claim: the label WAS written, because
    // the operator typed it and this op does not quietly revert a human
    // instruction — the world is what failed to keep up.
    expect(toast.warning).toHaveBeenCalledWith(
      '3 items’ stock did not move onto the rack. Their rack labels were still set, so the labels are ahead of the stock — move them with Transfer.',
    );
  });

  it('says the un-moved stock in the singular for one item', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 1, skipped: 0, placed: 0, placeFailed: 1, crateUnchanged: 1 },
    });
    await applySetRack(user);

    expect(toast.warning).toHaveBeenCalledWith(
      'One item’s stock did not move onto the rack. Its rack label was still set, so the label is ahead of the stock — move it with Transfer.',
    );
  });

  it('says the rewrite in the plural for several books', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 4, skipped: 0, placed: 2, crateChanged: 2 },
    });
    await applySetRack(user);

    expect(toast.warning).toHaveBeenCalledWith(
      '2 books’ stock did not reach the rack, so their crate labels now name the crates that hold them — check those books’ details.',
    );
  });

  // 0371: stock in warehouses the operator does not manage is never moved by
  // Set rack. Not a failure (nothing was refused), and "move it with
  // Transfer" is not something they can do there, so it gets its own line.
  it('says so when part of the stock is in warehouses the operator does not manage', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 3, skipped: 0, placed: 1, placeElsewhere: 2 },
    });
    await applySetRack(user);
    expect(toast.success).toHaveBeenCalledWith('Updated 3 items.');
    expect(toast.warning).toHaveBeenCalledWith(
      '2 items also have stock in warehouses you don’t manage. That stock was not moved, so their rack labels are ahead of it.',
    );
    expect(toast.warning).not.toHaveBeenCalledWith(expect.stringContaining('move them with Transfer'));
  });

  it('says the elsewhere line in the singular for one item', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 1, skipped: 0, placed: 0, placeElsewhere: 1 },
    });
    await applySetRack(user);
    expect(toast.warning).toHaveBeenCalledWith(
      'One item also has stock in warehouses you don’t manage. That stock was not moved, so its rack label is ahead of it.',
    );
  });

  it('keeps the skipped clause, and adds nothing when no crate was involved', async () => {
    const user = userEvent.setup();
    vi.mocked(bulkUpdateInventoryAction).mockResolvedValueOnce({
      ok: true as const,
      data: { ok: 2, skipped: 1 },
    });
    await applySetRack(user);

    expect(toast.success).toHaveBeenCalledWith(
      "Updated 2 items. Skipped 1 you don't have write access to.",
    );
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
