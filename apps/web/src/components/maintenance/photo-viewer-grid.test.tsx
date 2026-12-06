import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { PhotoViewerGrid } from './photo-viewer-grid';

const photos = [1, 2, 3].map((n) => ({
  id: `p${n}`,
  url: `https://files.example.test/full-${n}.jpg`,
  thumbUrl: `https://files.example.test/thumb-${n}.jpg`,
  originalFilename: `photo-${n}.jpg`,
}));

function viewer() {
  return screen.getByRole('dialog', { name: 'Image viewer' });
}
function large() {
  return within(viewer()).getByRole('img', { hidden: true }) as HTMLImageElement;
}

describe('PhotoViewerGrid', () => {
  it('names each thumbnail as a button and shows nothing large until clicked', () => {
    render(<PhotoViewerGrid photos={photos} />);
    expect(screen.getByRole('button', { name: 'Open photo 2 of 3 larger' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the full-size photo with its alt text, and Close returns focus', async () => {
    const user = userEvent.setup();
    render(<PhotoViewerGrid photos={photos} />);
    const tile = screen.getByRole('button', { name: 'Open photo 2 of 3 larger' });
    tile.focus();
    await user.keyboard('{Enter}');
    expect(large().getAttribute('src')).toBe(photos[1]!.url);
    expect(large().getAttribute('alt')).toBe('photo-2.jpg');
    await user.click(within(viewer()).getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(tile);
  });

  it('opens on Space and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<PhotoViewerGrid photos={photos} label="resolution proof photo" />);
    screen.getByRole('button', { name: 'Open resolution proof photo 1 of 3 larger' }).focus();
    await user.keyboard(' ');
    expect(viewer()).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('steps with the buttons and arrow keys, stopping at both ends', async () => {
    const user = userEvent.setup();
    render(<PhotoViewerGrid photos={photos} />);
    await user.click(screen.getByRole('button', { name: 'Open photo 1 of 3 larger' }));
    expect(within(viewer()).queryByRole('button', { name: 'Previous image' })).toBeNull();
    await user.click(within(viewer()).getByRole('button', { name: 'Next image' }));
    expect(large().getAttribute('alt')).toBe('photo-2.jpg');
    await user.keyboard('{ArrowRight}');
    expect(large().getAttribute('alt')).toBe('photo-3.jpg');
    expect(within(viewer()).queryByRole('button', { name: 'Next image' })).toBeNull();
    await user.keyboard('{ArrowRight}');
    expect(large().getAttribute('alt')).toBe('photo-3.jpg');
    await user.keyboard('{ArrowLeft}');
    expect(large().getAttribute('alt')).toBe('photo-2.jpg');
  });

  it('shows no step buttons for a single photo', async () => {
    const user = userEvent.setup();
    render(<PhotoViewerGrid photos={[photos[0]!]} />);
    await user.click(screen.getByRole('button', { name: 'Open photo 1 of 1 larger' }));
    expect(within(viewer()).queryByRole('button', { name: 'Next image' })).toBeNull();
    expect(within(viewer()).queryByRole('button', { name: 'Previous image' })).toBeNull();
  });
});
