import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IsbnScanner } from './isbn-scanner';

/**
 * B107: when the camera could not start, the scanner showed whatever the
 * browser said ("Permission denied", "Requested device not found"), or the
 * code's own "Camera not available in this browser" or "Camera failed". It
 * now shows one sentence, and the typed fallback stays.
 */

const SENTENCE =
  'The camera could not be started. Allow camera access for this site in your browser, then try again.';

function withMediaDevices(value: unknown) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value });
}

afterEach(() => {
  withMediaDevices(undefined);
  vi.restoreAllMocks();
});

describe('IsbnScanner when the camera cannot start', () => {
  it('shows the sentence, never the browser’s words, when camera access is refused', async () => {
    withMediaDevices({
      getUserMedia: vi.fn(async () => {
        throw new DOMException('Permission denied', 'NotAllowedError');
      }),
    });
    render(<IsbnScanner open onOpenChange={() => {}} onDetected={() => {}} />);
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(/Permission denied|NotAllowedError|Camera failed/)).toBeNull();
    expect(screen.getByText('Type the ISBN below instead.')).toBeInTheDocument();
  });

  it('shows the same sentence when the browser has no camera interface', async () => {
    withMediaDevices(undefined);
    render(<IsbnScanner open onOpenChange={() => {}} onDetected={() => {}} mode="barcode" />);
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(/Camera not available/)).toBeNull();
    expect(screen.getByText('Type the barcode below instead.')).toBeInTheDocument();
  });

  it('shows the same sentence for a failure that is not an Error', async () => {
    withMediaDevices({ getUserMedia: vi.fn(() => Promise.reject('NotFoundError')) });
    render(<IsbnScanner open onOpenChange={() => {}} onDetected={() => {}} />);
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(/NotFoundError|Camera failed/)).toBeNull();
  });
});
