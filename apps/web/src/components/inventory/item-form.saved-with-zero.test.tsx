import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// New item whose opening quantity was not recorded: the item WAS saved (with
// zero on hand), so everything the form does after a save still happens for
// it: its tags, its photos, and the page a rental item belongs on. The form
// then shows the server's sentence and goes to the saved record. Any other
// refusal saved nothing: no tag, no photo, the form stays.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn() },
  create: vi.fn(),
  bulk: vi.fn(),
  record: vi.fn(),
  setTags: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/server/actions/inventory', () => ({
  createItemAction: h.create,
  updateItemAction: vi.fn(),
  bulkCreateSizedVariantsAction: h.bulk,
  findGroupCandidatesAction: vi.fn(async () => ({ ok: true, data: [] })),
}));
vi.mock('@/server/actions/item-images', () => ({
  createImageUploadAction: vi.fn(async () => ({
    ok: true,
    data: { signedUrl: 'https://storage.example/up', thumbSignedUrl: 'https://storage.example/t', path: 'p', thumbPath: 't' },
  })),
  recordImageAction: h.record,
  removeImageAction: vi.fn(),
}));
vi.mock('@/server/actions/tags', () => ({ setItemTagsAction: h.setTags }));
vi.mock('@/lib/image-variants', () => ({
  compressImageVariants: vi.fn(async (file: File) => ({
    master: new File([new Uint8Array([1, 2, 3])], `${file.name}.webp`, { type: 'image/webp' }),
    thumbBlob: null,
    lqip: null,
  })),
}));
vi.mock('@/lib/upload-with-progress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/upload-with-progress')>()),
  uploadWithProgress: vi.fn(async () => ({ ok: true })),
}));

import { ItemForm } from './item-form';

type Category = Parameters<typeof ItemForm>[0]['categories'][number];

const WAREHOUSE_ID = '66666666-6666-4666-8666-666666666666';
const SHIRTS_ID = '88888888-8888-4888-8888-888888888888';
const TAG_ID = '99999999-9999-4999-8999-999999999999';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';
const SIZE_S = '44444444-4444-4444-8444-444444444444';
const SIZE_M = '55555555-5555-4555-8555-555555555555';
// The server's sentence is shown as written; this test only passes it through.
const SENTENCE = 'the sentence the server sent';

function savedWithZero(details: Record<string, unknown>) {
  return {
    ok: false as const,
    error: {
      code: 'conflict' as const,
      message: SENTENCE,
      details: { reason: 'opening_stock_not_recorded', cause: 'no_stock_permission', outcome: 'zero', ...details },
    },
  };
}

function renderForm(opts: { categories?: Category[]; categoryId?: string; rental?: boolean } = {}) {
  return render(
    <ItemForm
      defaults={{
        name: 'Spiral notebook',
        warehouseId: WAREHOUSE_ID,
        quantityOnHand: 4,
        ...(opts.categoryId ? { categoryId: opts.categoryId } : {}),
      }}
      itemType="product"
      categories={opts.categories ?? []}
      locations={[]}
      suppliers={[]}
      tags={[{ id: TAG_ID, name: 'Fragile', color: null }]}
      warehouses={[{ id: WAREHOUSE_ID, name: 'Warehouse A' }]}
      warehouseCharters={[]}
      charters={[]}
      warehouseLabel="Warehouse"
      charterLabel="Charter"
      isRentalFixed={opts.rental ?? false}
    />,
  );
}

function stagePhoto(container: HTMLElement, name: string) {
  const input = container.querySelector('#item-form-photos') as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/png' })] },
  });
}

beforeEach(() => {
  for (const fn of Object.values(h.toast)) fn.mockReset();
  for (const fn of [h.create, h.bulk, h.record, h.setTags, h.push]) fn.mockReset();
  h.record.mockImplementation(async () => ({ ok: true, data: { id: 'img' } }));
  h.setTags.mockImplementation(async () => ({ ok: true, data: null }));
});

describe('ItemForm, New item saved with zero on hand', () => {
  it('one item: its tags and its photo are saved for the saved id, then the sentence and the record', async () => {
    h.create.mockImplementation(async () => savedWithZero({ itemIds: [ITEM_ID], notOpened: 1, total: 1 }));
    const { container } = renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Fragile' }));
    stagePhoto(container, 'shelf.png');
    await user.click(screen.getByRole('button', { name: /create item/i }));

    await waitFor(() => expect(h.push).toHaveBeenCalledWith(`/dashboard/inventory/${ITEM_ID}`));
    expect(h.setTags).toHaveBeenCalledWith(ITEM_ID, [TAG_ID]);
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record.mock.calls[0]![0]).toMatchObject({ itemId: ITEM_ID });
    // The server's sentence, once, as an error; never a "created" success line.
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledWith(SENTENCE, { duration: 15000 });
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('a rental item goes to the rental catalog page of the saved item', async () => {
    h.create.mockImplementation(async () => savedWithZero({ itemIds: [ITEM_ID], notOpened: 1, total: 1 }));
    renderForm({ rental: true });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: /create item/i }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(`/dashboard/rentals/items/${ITEM_ID}`));
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.toast.error).toHaveBeenCalledWith(SENTENCE, { duration: 15000 });
  });

  it('a size run: every saved size gets the photo, then the sentence and the list', async () => {
    const SHIRTS = { id: SHIRTS_ID, name: 'Shirts', supports_sizes: true } as Category;
    h.bulk.mockImplementation(async () =>
      savedWithZero({ itemIds: [SIZE_S], notOpened: 1, total: 1, savedIds: [SIZE_S, SIZE_M] }),
    );
    const { container } = renderForm({ categories: [SHIRTS], categoryId: SHIRTS_ID });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'S' }));
    await user.click(screen.getByRole('button', { name: 'M' }));
    stagePhoto(container, 'shirt.png');
    await user.click(screen.getByRole('button', { name: /create item/i }));

    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/dashboard/inventory'));
    expect(h.record.mock.calls.map((c) => (c[0] as { itemId: string }).itemId).sort()).toEqual([SIZE_S, SIZE_M].sort());
    expect(h.toast.error).toHaveBeenCalledWith(SENTENCE, { duration: 15000 });
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it('a size run whose answer names no saved ids: the sentence and the list, no photo sent anywhere', async () => {
    const SHIRTS = { id: SHIRTS_ID, name: 'Shirts', supports_sizes: true } as Category;
    h.bulk.mockImplementation(async () => savedWithZero({ itemIds: [SIZE_S, SIZE_M], notOpened: 2, total: 2 }));
    const { container } = renderForm({ categories: [SHIRTS], categoryId: SHIRTS_ID });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'S' }));
    await user.click(screen.getByRole('button', { name: 'M' }));
    stagePhoto(container, 'shirt.png');
    await user.click(screen.getByRole('button', { name: /create item/i }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/dashboard/inventory'));
    expect(h.record).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith(SENTENCE, { duration: 15000 });
  });

  it('any other refusal saved nothing: no tag, no photo, and the form stays', async () => {
    h.create.mockImplementation(async () => ({
      ok: false as const,
      error: { code: 'conflict' as const, message: 'refused', details: { reason: 'something_else', itemIds: [ITEM_ID], total: 1 } },
    }));
    const { container } = renderForm();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Fragile' }));
    stagePhoto(container, 'shelf.png');
    await user.click(screen.getByRole('button', { name: /create item/i }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(h.setTags).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });
});
