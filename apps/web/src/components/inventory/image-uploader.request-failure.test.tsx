import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

// ---------------------------------------------------------------------------
// B40: the item page's Photos card. Remove awaited the action with no catch:
// a removal that got no answer (offline, a server error, a deploy) closed the
// question and said nothing, from the card and from the lightbox alike.
// ---------------------------------------------------------------------------

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));

// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), refresh }),
}));
// The lightbox is loaded on demand and never opened here.
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('next/image', () => ({
  default: (props: { src: string; alt?: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={props.src} alt={props.alt ?? ''} />
  ),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/item-images', () => ({
  createImageUploadAction: vi.fn(),
  recordImageAction: vi.fn(),
  removeImageAction: vi.fn(),
}));
// The canvas work is the browser's; here a photo is its own master.
vi.mock('@/lib/image-variants', () => ({
  compressImageVariants: vi.fn(async (file: File) => ({
    master: file,
    thumbBlob: null,
    lqip: null,
  })),
}));
vi.mock('@/lib/upload-with-progress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/upload-with-progress')>()),
  uploadWithProgress: vi.fn(async () => ({ ok: true, status: 200 })),
}));

import { toast } from 'sonner';

import { removeImageAction } from '@/server/actions/item-images';

import { ImageUploader } from './image-uploader';

const ITEM_ID = '99999999-9999-4999-8999-999999999999';

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ImageUploader when Remove gets no answer', () => {
  function renderOne() {
    render(
      <ImageUploader
        itemId={ITEM_ID}
        initialImages={[{ id: 'img-1', url: 'https://img.example.com/1.jpg', isPrimary: true }]}
      />,
    );
  }

  it('says the image was not removed, keeps it, and Remove image works again', async () => {
    vi.mocked(removeImageAction).mockRejectedValueOnce(offline());
    renderOne();
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't remove the image. Check your connection and try again.",
      ),
    );
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Remove image' })).toBeEnabled();
  });

  it('says nothing when the answer is the redirect to sign-in, and nothing is left to escape', async () => {
    vi.mocked(removeImageAction).mockRejectedValueOnce(signInRedirect());
    renderOne();
    fireEvent.click(screen.getByRole('button', { name: 'Remove image' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removeImageAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
