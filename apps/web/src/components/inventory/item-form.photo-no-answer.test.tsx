import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// B40: New item with photos, when a photo's request gets no answer (offline,
// a dropped connection). The item IS saved, so the form goes on to its page as
// before, the photo is counted as not added, and the page's uploader says so
// under the drop zone with the sentence it already uses for an unsent photo.
// It used to reject out of the save and leave the person on the form with the
// item made and no word.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn() },
  record: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push, refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/server/actions/inventory', () => ({
  createItemAction: vi.fn(async () => ({ ok: true, data: { id: 'item-new' } })),
  updateItemAction: vi.fn(),
  bulkCreateSizedVariantsAction: vi.fn(async () => ({ ok: true, data: { created: 2, ids: ['v-s', 'v-m'] } })),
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
vi.mock('@/server/actions/tags', () => ({ setItemTagsAction: vi.fn() }));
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

import { ImageUploader } from './image-uploader';
import { ItemForm } from './item-form';

type Category = Parameters<typeof ItemForm>[0]['categories'][number];

const WAREHOUSE_ID = '66666666-6666-4666-8666-666666666666';

function renderForm() {
  return render(
    <ItemForm
      defaults={{ name: 'Spiral notebook', warehouseId: WAREHOUSE_ID, quantityOnHand: 1 }}
      itemType="product"
      categories={[]}
      locations={[]}
      suppliers={[]}
      warehouses={[{ id: WAREHOUSE_ID, name: 'DC4' }]}
      warehouseCharters={[]}
      charters={[]}
      warehouseLabel="Warehouse"
      charterLabel="Charter"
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
  h.record.mockReset();
  h.push.mockReset();
});

describe('ItemForm, New item with a photo whose request gets no answer', () => {
  it('goes on to the saved item, counts the photo as not added, and the page says why', async () => {
    h.record.mockImplementation(async () => Promise.reject(new TypeError('Failed to fetch')));
    const { container } = renderForm();
    stagePhoto(container, 'shelf.png');
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: /create item/i }));

    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/dashboard/inventory/item-new'));
    expect(h.toast.warning).toHaveBeenCalledTimes(1);
    expect(String(h.toast.warning.mock.calls[0]?.[0])).toMatch(/^Item created\. No photos added\./);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();

    const { container: page } = render(<ImageUploader itemId="item-new" initialImages={[]} />);
    const region = page.querySelector<HTMLElement>('[data-slot="photo-results"]')!;
    expect(region.textContent).toContain('shelf.png');
    expect(region.textContent).toContain(`Couldn't upload "shelf.png". Check your network and try again.`);
    expect(region.textContent).not.toContain('Failed to fetch');
  });
});
