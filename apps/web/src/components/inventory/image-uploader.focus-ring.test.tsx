import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/server/actions/item-images', () => ({
  createImageUploadAction: vi.fn(),
  recordImageAction: vi.fn(),
  removeImageAction: vi.fn(),
}));

import { ImageUploader } from './image-uploader';

// Walk 2026-12-07 (C5): the keyboard ring on the photo's open button was an
// inset box-shadow on the button itself, and the photo, a later paint inside
// the button, covered it. The ring now belongs to the overlay that paints
// above the photo, so it shows in every appearance.
describe('the photo tile open button shows its keyboard focus ring', () => {
  function renderTile() {
    render(
      <ImageUploader
        itemId="item-1"
        initialImages={[{ id: 'img-1', url: 'https://files.example.test/a.jpg', isPrimary: true }]}
      />,
    );
    return screen.getByRole('button', { name: 'Open image full screen' });
  }

  it('draws the ring on a layer above the photo, not on the button under it', () => {
    const button = renderTile();
    expect(button.className).not.toMatch(/focus-visible:ring-(2|inset)/);
    const overlay = button.querySelector('span[aria-hidden]') as HTMLElement;
    expect(overlay).not.toBeNull();
    // The overlay comes after the photo in the button, so it paints over it.
    const photo = button.querySelector('img') as HTMLElement;
    expect(photo.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The descendant form, not a group variant (group-focus-variants.guard).
    const whenButtonHasKeyboardFocus = String.raw`[.group\/open:focus-visible_&]:`;
    for (const ring of ['ring-2', 'ring-inset', 'ring-ring']) {
      expect(overlay.className.split(' ')).toContain(`${whenButtonHasKeyboardFocus}${ring}`);
    }
    expect(button.className).toMatch(/\bgroup\/open\b/);
  });
});
