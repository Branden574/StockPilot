import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProcedureVideoThumb } from './procedure-video-thumb';

describe('ProcedureVideoThumb video mode (N140 same pattern)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('falls back to the band when the video already failed before hydration', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'error', 'get').mockReturnValue({
      code: 4,
      message: '',
    } as MediaError);
    const { container } = render(
      <ProcedureVideoThumb src="https://lab/x.mp4" kind="video" fallbackColor="#445566" />,
    );
    expect(container.querySelector('video')).toBeNull();
  });

  it('keeps the video while its load has not started (networkState 3, no error)', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'networkState', 'get').mockReturnValue(3);
    const { container } = render(
      <ProcedureVideoThumb src="https://lab/x.mp4" kind="video" fallbackColor="#445566" />,
    );
    expect(container.querySelector('video')).not.toBeNull();
  });

  it('keeps the video when nothing failed', () => {
    const { container } = render(
      <ProcedureVideoThumb src="https://lab/x.mp4" kind="video" fallbackColor="#445566" />,
    );
    expect(container.querySelector('video')).not.toBeNull();
  });
});
