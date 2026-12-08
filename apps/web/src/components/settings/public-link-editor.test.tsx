// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Removing items from a public link. The service removes up to 1000 entries
 * 100 at a time and stops at the first failed batch; the batches before it
 * are gone. The editor used to close the dialog and clear the selection on
 * any ok result, so a partial removal looked complete. It now says how many
 * were left and keeps the dialog and the selection, so Remove again finishes.
 */

const { removeEntries, searchCandidates, effectiveCount } = vi.hoisted(() => ({
  removeEntries: vi.fn(),
  searchCandidates: vi.fn(),
  effectiveCount: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/server/actions/public-links', () => ({
  addPublicLinkEntriesAction: vi.fn(),
  deletePublicLinkAction: vi.fn(),
  getPublicLinkEffectiveCountAction: effectiveCount,
  removePublicLinkEntriesAction: removeEntries,
  rotatePublicLinkTokenAction: vi.fn(),
  searchPublicLinkCandidatesAction: searchCandidates,
  setPublicLinkEntryMaxQtyAction: vi.fn(),
  updatePublicLinkAction: vi.fn(),
}));

import type { PublicLinkCandidateRow, PublicLinkRow } from '@/server/services/public-links';

import { PublicLinkEditor } from './public-link-editor';

import { offline } from '@/test/rejected-request';

const link: PublicLinkRow = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Spring drive',
  purpose: null,
  instructions: null,
  active: true,
  expires_at: null,
  available_from: null,
  available_until: null,
  availability_display: 'exact',
  books_enabled: true,
  items_enabled: true,
  include_public_pool: false,
  default_max_qty: null,
  created_at: '2026-09-01T00:00:00Z',
  updated_at: '2026-09-01T00:00:00Z',
  entry_count: 2,
};
const rows: PublicLinkCandidateRow[] = ['Tent', 'Chair'].map((name, i) => ({
  id: `00000000-0000-4000-8000-00000000000${i}`,
  name,
  sku: null,
  item_type: 'product',
  status: 'active',
  category_id: null,
  warehouse_id: null,
  public_visibility: 'public',
  on_link: true,
  max_qty_per_request: null,
}));

function renderEditor() {
  render(
    <PublicLinkEditor
      appUrl="https://app.test"
      link={link}
      categories={[]}
      warehouses={[]}
      initialEffective={{ total: 2, byWarehouse: [] }}
      initialRows={rows}
      initialTotal={rows.length}
    />,
  );
}

async function removeAll(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('checkbox', { name: 'Select all items on this page' }));
  await user.click(screen.getByRole('button', { name: 'Remove from link' }));
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: /^Remove 2 items$/ }));
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
  searchCandidates.mockResolvedValue({ ok: true, data: { rows, total: rows.length } });
  effectiveCount.mockResolvedValue({ ok: true, data: { total: 2, byWarehouse: [] } });
});

describe('PublicLinkEditor bulk remove', () => {
  it('a partial removal says how many were left and keeps the dialog and the selection', async () => {
    const user = userEvent.setup();
    removeEntries.mockResolvedValue({ ok: true, data: { removed: 1, failed: 1 } });
    renderEditor();

    const dialog = await removeAll(user);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Removed 1 item. 1 item was not removed because of an error. Run it again to finish.',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    // The rows were re-read so the part that was removed shows.
    expect(searchCandidates).toHaveBeenCalled();
  });

  it('a complete removal closes the dialog and clears the selection', async () => {
    const user = userEvent.setup();
    removeEntries.mockResolvedValue({ ok: true, data: { removed: 2, failed: 0 } });
    renderEditor();

    await removeAll(user);

    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
  });
});

describe('PublicLinkEditor select names', () => {
  it('names every select: the stock display and the five catalog filters', () => {
    renderEditor();
    // The Catalog card title names the catalog table's scroll region, and
    // only that region: the card itself is not a second region named Catalog.
    const scroll = screen.getByRole('table').parentElement;
    expect(scroll).toHaveAttribute('role', 'region');
    expect(scroll).toHaveAccessibleName('Catalog');
    const regions = screen.getAllByRole('region', { name: 'Catalog' });
    expect(regions).toHaveLength(1);
    expect(regions[0]).toBe(scroll);
    for (const name of [
      'Stock shown to the public',
      'Filter by category',
      'Filter by type',
      'Filter by warehouse',
      'Filter by link membership',
      'Sort by',
    ]) {
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument();
    }
    // No select is left without a name.
    for (const box of screen.getAllByRole('combobox')) {
      expect(box).toHaveAccessibleName();
    }
  });
});

// B40: every request of the editor set a busy state, awaited the action with
// no catch and cleared it only when it answered. A call that got no answer
// left its button, dialog or row spinning for good with no message.
describe('PublicLinkEditor when a request gets no answer', () => {
  const retry = (what: string) => `We couldn't ${what}. Check your connection and try again.`;
  async function actions() {
    return vi.mocked(await import('@/server/actions/public-links'));
  }

  it('Regenerate URL says so, and the confirm works again', async () => {
    const user = userEvent.setup();
    (await actions()).rotatePublicLinkTokenAction.mockRejectedValueOnce(offline());
    renderEditor();
    await user.click(screen.getByRole('button', { name: 'Regenerate URL' }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'));
    await user.click(within(dialog).getByRole('button', { name: 'Regenerate URL' }));
    expect(await screen.findByText(retry('regenerate the URL'))).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Regenerate URL' })).toBeEnabled(),
    );
  });

  it('Delete link says so, and goes nowhere', async () => {
    const user = userEvent.setup();
    (await actions()).deletePublicLinkAction.mockRejectedValueOnce(offline());
    renderEditor();
    await user.click(screen.getByRole('button', { name: 'Delete link' }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'));
    await user.click(within(dialog).getByRole('button', { name: 'Delete link' }));
    expect(await screen.findByText(retry('delete the link'))).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete link' })).toBeEnabled(),
    );
  });

  it('Save settings says so under the form, and works again', async () => {
    const user = userEvent.setup();
    (await actions()).updatePublicLinkAction.mockRejectedValueOnce(offline());
    renderEditor();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText(retry('save the settings'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled();
  });

  it('the count read after a save says so when it gets no answer', async () => {
    const user = userEvent.setup();
    (await actions()).updatePublicLinkAction.mockResolvedValueOnce({
      ok: true,
      data: null,
    } as never);
    effectiveCount.mockReset();
    effectiveCount.mockRejectedValueOnce(offline());
    renderEditor();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText(retry('load the item count'))).toBeInTheDocument();
  });

  it('the item list says so when its read gets no answer, and is not left loading', async () => {
    const user = userEvent.setup();
    searchCandidates.mockReset();
    searchCandidates.mockRejectedValueOnce(offline());
    renderEditor();
    await user.type(screen.getByLabelText('Search items by name or SKU'), 'te');
    expect(
      await screen.findByText(retry('load the items'), {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(document.querySelector('tr.opacity-60')).toBeNull();
  });

  it('Add to link says so in the dialog, and keeps the dialog and the selection', async () => {
    const user = userEvent.setup();
    (await actions()).addPublicLinkEntriesAction.mockRejectedValueOnce(offline());
    renderEditor();
    await user.click(screen.getByRole('checkbox', { name: 'Select all items on this page' }));
    await user.click(screen.getByRole('button', { name: 'Add to link' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^Add 2 items$/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(retry('add the items'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Add 2 items$/ })).toBeEnabled();
  });

  it('Remove from link says so in the dialog, and keeps the dialog and the selection', async () => {
    const user = userEvent.setup();
    removeEntries.mockRejectedValueOnce(offline());
    renderEditor();
    const dialog = await removeAll(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(retry('remove the items'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Remove 2 items$/ })).toBeEnabled();
  });

  it('a quantity limit says so, and keeps the number typed', async () => {
    const user = userEvent.setup();
    (await actions()).setPublicLinkEntryMaxQtyAction.mockRejectedValueOnce(offline());
    renderEditor();
    const box = screen.getByRole('spinbutton', { name: 'Max quantity per request for Tent' });
    await user.type(box, '3');
    await user.tab();
    expect(await screen.findByText(retry('save the quantity limit'))).toBeInTheDocument();
    expect(
      screen.getByRole('spinbutton', { name: 'Max quantity per request for Tent' }),
    ).toHaveValue(3);
  });
});
