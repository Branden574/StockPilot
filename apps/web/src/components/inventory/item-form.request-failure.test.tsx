import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// B40 / B107 / C21: what the item form says when a request gets no answer.
//
// A Server Action call or a fetch REJECTS when the browser is offline, the
// connection drops, or the page is older than the server. The form used to
// show the browser's own words ("Failed to fetch") for the ISBN and UPC
// lookups, say nothing for the saves (the button just came back), and say
// nothing at all when a step after the save (tags, public visibility, public
// details) got no answer. Each now says what did not happen and what to do.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn() },
  push: vi.fn(),
}));

vi.mock('next/navigation', async (importOriginal) => ({
  // The real unstable_rethrow is kept so isControlFlow recognises a redirect.
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: h.push, refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/server/actions/inventory', () => ({
  createItemAction: vi.fn(),
  updateItemAction: vi.fn(),
  bulkCreateSizedVariantsAction: vi.fn(),
  findGroupCandidatesAction: vi.fn(async () => ({ ok: true, data: [] })),
}));
vi.mock('@/server/actions/item-images', () => ({
  createImageUploadAction: vi.fn(),
  recordImageAction: vi.fn(),
}));
vi.mock('@/server/actions/tags', () => ({ setItemTagsAction: vi.fn() }));
vi.mock('@/server/actions/item-visibility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/actions/item-visibility')>()),
  setItemPublicVisibilityAction: vi.fn(),
  setItemPublicDisplayAction: vi.fn(),
}));
// The camera scanner is a modal over the device camera; a button stands in
// for "a barcode was read".
vi.mock('./isbn-scanner', () => ({
  IsbnScanner: ({ onDetected }: { onDetected: (code: string) => void }) => (
    <button type="button" onClick={() => onDetected('9780000000002')}>
      Pretend scan
    </button>
  ),
}));

import { createItemAction, updateItemAction } from '@/server/actions/inventory';
import {
  setItemPublicDisplayAction,
  setItemPublicVisibilityAction,
} from '@/server/actions/item-visibility';
import { setItemTagsAction } from '@/server/actions/tags';
import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';

import { ItemForm, type ItemFormDefaults } from './item-form';

const WAREHOUSE_ID = '66666666-6666-4666-8666-666666666666';
const TAG_ID = '99999999-9999-4999-8999-999999999999';

function renderForm(
  opts: { defaults?: ItemFormDefaults; itemType?: 'product' | 'book'; edit?: boolean } = {},
) {
  return render(
    <ItemForm
      defaults={{
        name: 'Spiral notebook',
        warehouseId: WAREHOUSE_ID,
        quantityOnHand: 10,
        ...(opts.edit ? { id: 'item-1' } : {}),
        ...opts.defaults,
      }}
      itemType={opts.itemType ?? 'product'}
      categories={[]}
      locations={[]}
      suppliers={[]}
      warehouses={[{ id: WAREHOUSE_ID, name: 'Warehouse A' }]}
      warehouseCharters={[]}
      charters={[]}
      warehouseLabel="Warehouse"
      charterLabel="Charter"
      tags={[{ id: TAG_ID, name: 'Fragile', color: null }]}
      canManagePublicVisibility
    />,
  );
}

const noAnswer = () => new TypeError('Failed to fetch');
/** What Next throws on a page older than the deploy. */
const outOfDate = () => {
  const e = new Error('Server Action "abc" was not found on the server.');
  e.name = 'UnrecognizedActionError';
  return e;
};

const NOT_THE_BROWSERS_WORDS = /Failed to fetch|Load failed|NetworkError|was not found on the server/;

function toastText(fn: ReturnType<typeof vi.fn>): string[] {
  return fn.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => vi.clearAllMocks());

describe('ItemForm lookups: the browser is never quoted (B107, C21)', () => {
  it('the UPC lookup says the server could not be reached, not "Failed to fetch"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(noAnswer())));
    renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.type(screen.getByLabelText(/^barcode/i), '012345678905');
    await user.click(screen.getByRole('button', { name: 'Lookup' }));

    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SERVER_UNREACHABLE_COPY));
    expect(toastText(h.toast.error).join(' ')).not.toMatch(NOT_THE_BROWSERS_WORDS);
  });

  it('the UPC lookup keeps its own sentence for any other failure, never the thrown text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON at position 0');
        },
      })),
    );
    renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.type(screen.getByLabelText(/^barcode/i), '012345678905');
    await user.click(screen.getByRole('button', { name: 'Lookup' }));

    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Couldn't look up that UPC."));
    expect(toastText(h.toast.error).join(' ')).not.toMatch(/Unexpected token/);
  });

  it('the ISBN lookup says the server could not be reached, not "Failed to fetch"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(noAnswer())));
    renderForm({ itemType: 'book', defaults: { name: 'Maus I' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: 'Scan' }));
    await user.click(await screen.findByRole('button', { name: 'Pretend scan' }));

    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SERVER_UNREACHABLE_COPY));
    expect(toastText(h.toast.error).join(' ')).not.toMatch(NOT_THE_BROWSERS_WORDS);
  });

  it('the ISBN lookup keeps its own sentence for any other failure, never the thrown text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      })),
    );
    renderForm({ itemType: 'book', defaults: { name: 'Maus I' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: 'Scan' }));
    await user.click(await screen.findByRole('button', { name: 'Pretend scan' }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        "Couldn't look up this ISBN. Check your network and try again.",
      ),
    );
  });
});

describe('ItemForm save: a save that gets no answer says so (B40)', () => {
  it('New item says to check the Items list before saving again, and can be pressed again', async () => {
    vi.mocked(createItemAction).mockRejectedValueOnce(noAnswer());
    renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /create item/i }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the item was created. Check the Items list before trying again.",
      ),
    );
    expect(h.push).not.toHaveBeenCalled();
    // The form is still there, as typed, and the button is usable again.
    expect(screen.getByRole('button', { name: /create item/i })).toBeEnabled();
    expect(screen.getByDisplayValue('Spiral notebook')).toBeInTheDocument();
  });

  it('New book names the Books list', async () => {
    vi.mocked(createItemAction).mockRejectedValueOnce(noAnswer());
    renderForm({ itemType: 'book', defaults: { name: 'Maus I' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /create (item|book)/i }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that this book was created. Check the Books list before trying again.",
      ),
    );
  });

  it('a page older than the server is told nothing was changed and to reload', async () => {
    vi.mocked(createItemAction).mockRejectedValueOnce(outOfDate());
    renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /create item/i }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
      ),
    );
    expect(toastText(h.toast.error).join(' ')).not.toMatch(NOT_THE_BROWSERS_WORDS);
  });

  it('Edit item says it could not confirm the save, and to check the item first', async () => {
    vi.mocked(updateItemAction).mockRejectedValueOnce(noAnswer());
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the item was saved. Check the item before trying again.",
      ),
    );
    expect(screen.getByRole('button', { name: /save changes/i })).toBeEnabled();
  });

  it('Edit book names the book, not the item', async () => {
    vi.mocked(updateItemAction).mockRejectedValueOnce(noAnswer());
    renderForm({ itemType: 'book', edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /save (changes|book)/i }));

    await waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that this book was saved. Check this book before trying again.",
      ),
    );
  });

  it('says nothing while the router is already on its way to sign-in', async () => {
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/signin;307;',
    });
    vi.mocked(updateItemAction).mockRejectedValueOnce(redirect);
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.toast.error).not.toHaveBeenCalled();
  });
});

describe('ItemForm: "Item saved, but ..." when a step after the save gets no answer (B40)', () => {
  const TAGS = "Item saved, but we couldn't update its tags. Check your connection and try again from the item's page.";
  const VISIBILITY =
    "Item saved, but we couldn't update its public visibility. Check your connection and try again from the item's page.";
  const DETAILS =
    "Item saved, but we couldn't update its public details. Check your connection and try again from the item's page.";

  it('tags', async () => {
    vi.mocked(updateItemAction).mockResolvedValueOnce({ ok: true, data: { id: 'item-1' } } as never);
    vi.mocked(setItemTagsAction).mockRejectedValueOnce(noAnswer());
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: 'Fragile' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(h.toast.warning).toHaveBeenCalledWith(TAGS));
    // The item WAS saved: the form goes on to its page, as for any save.
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Item updated.'));
  });

  it('public details, and a later step still runs after an earlier one failed', async () => {
    vi.mocked(updateItemAction).mockResolvedValueOnce({ ok: true, data: { id: 'item-1' } } as never);
    vi.mocked(setItemTagsAction).mockRejectedValueOnce(noAnswer());
    vi.mocked(setItemPublicDisplayAction).mockRejectedValueOnce(noAnswer());
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: 'Fragile' }));
    await user.type(screen.getByLabelText('Public display name'), 'Notebook');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(h.toast.warning).toHaveBeenCalledWith(DETAILS));
    expect(h.toast.warning).toHaveBeenCalledWith(TAGS);
    expect(setItemPublicDisplayAction).toHaveBeenCalledTimes(1);
  });

  it('public visibility', async () => {
    vi.mocked(updateItemAction).mockResolvedValueOnce({ ok: true, data: { id: 'item-1' } } as never);
    vi.mocked(setItemPublicVisibilityAction).mockRejectedValueOnce(noAnswer());
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByLabelText('Public visibility'));
    await user.click(await screen.findByRole('option', { name: 'Hidden' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(h.toast.warning).toHaveBeenCalledWith(VISIBILITY));
  });

  it('a refusal the server answered keeps the server\'s own sentence', async () => {
    vi.mocked(updateItemAction).mockResolvedValueOnce({ ok: true, data: { id: 'item-1' } } as never);
    vi.mocked(setItemTagsAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'You cannot change tags.' },
    } as never);
    renderForm({ edit: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByRole('button', { name: 'Fragile' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() =>
      expect(h.toast.warning).toHaveBeenCalledWith(
        "Item saved, but tags couldn't be updated: You cannot change tags.",
      ),
    );
  });
});
