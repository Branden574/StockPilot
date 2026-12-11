import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VideoPlayer } from './video-player';

const two = [
  { id: 'v1', title: 'Dock walkthrough', signed_url: 'https://lab/v1.mp4', mime_type: 'video/mp4' },
  { id: 'v2', title: null, signed_url: 'https://lab/v2.mp4', mime_type: 'video/mp4' },
];

describe('VideoPlayer', () => {
  it('renders nothing without videos', () => {
    const { container } = render(<VideoPlayer videos={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('one clip: no tab strip, the player and its title', () => {
    const { container } = render(<VideoPlayer videos={[two[0]!]} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    const video = container.querySelector('video')!;
    expect(video).toHaveAttribute('src', 'https://lab/v1.mp4');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(screen.getByText('Dock walkthrough')).toBeInTheDocument();
  });

  it('several clips: a "Procedure videos" tablist that swaps the clip', () => {
    const { container } = render(<VideoPlayer videos={two} />);
    const list = screen.getByRole('tablist', { name: 'Procedure videos' });
    expect(list).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Dock walkthrough', 'Video 2']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(tabs[1]!);
    expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true');
    expect(container.querySelector('video')).toHaveAttribute('src', 'https://lab/v2.mp4');
  });

  it('a clip that fails says so instead of a dead black box', () => {
    const { container } = render(<VideoPlayer videos={[two[0]!]} />);
    fireEvent.error(container.querySelector('video')!);
    expect(
      screen.getByText(
        'This video failed to load — its link may have expired. Refresh the page to try again.',
      ),
    ).toBeInTheDocument();
  });

  it('a clip without a link says "Video unavailable."', () => {
    render(<VideoPlayer videos={[{ ...two[0]!, signed_url: null }]} />);
    expect(screen.getByText('Video unavailable.')).toBeInTheDocument();
  });

  describe('a clip that failed before hydration (N140)', () => {
    afterEach(() => vi.restoreAllMocks());
    const FAILED =
      'This video failed to load — its link may have expired. Refresh the page to try again.';

    it('shows the failed message when the element already carries an error on mount', () => {
      vi.spyOn(HTMLMediaElement.prototype, 'error', 'get').mockReturnValue({
        code: 4,
        message: '',
      } as MediaError);
      render(<VideoPlayer videos={[two[0]!]} />);
      expect(screen.getByRole('status')).toHaveTextContent(FAILED);
    });

    it('a new element whose load has not started (networkState 3, no error) keeps its player', () => {
      // What a browser reports for a <video> it has only just been given: a
      // clip tab just clicked, or a page opened from the list.
      vi.spyOn(HTMLMediaElement.prototype, 'networkState', 'get').mockReturnValue(3);
      const { container } = render(<VideoPlayer videos={two} />);
      expect(screen.queryByRole('status')).toBeNull();
      fireEvent.click(screen.getAllByRole('tab')[1]!);
      expect(screen.queryByRole('status')).toBeNull();
      expect(container.querySelector('video')).not.toBeNull();
    });

    it('a good clip (no error, still loading) keeps its player', () => {
      vi.spyOn(HTMLMediaElement.prototype, 'networkState', 'get').mockReturnValue(2);
      const { container } = render(<VideoPlayer videos={[two[0]!]} />);
      expect(screen.queryByRole('status')).toBeNull();
      expect(container.querySelector('video')).not.toBeNull();
    });

    it('a failed first clip does not poison the second clip tab', () => {
      const spy = vi
        .spyOn(HTMLMediaElement.prototype, 'error', 'get')
        .mockReturnValue({ code: 4, message: '' } as MediaError);
      render(<VideoPlayer videos={two} />);
      expect(screen.getByRole('status')).toBeInTheDocument();
      spy.mockReturnValue(null);
      fireEvent.click(screen.getAllByRole('tab')[1]!);
      expect(screen.queryByRole('status')).toBeNull();
    });
  });
});
