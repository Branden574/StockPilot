import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The request page message saves itself 800 ms after the last keystroke. When
 * the save is refused because the member may not change the message (only
 * owners and admins can), the box shows the refusal once and stops sending:
 * later keystrokes are not saved and the refusal is not repeated.
 */

const h = vi.hoisted(() => ({
  setBlurb: vi.fn(),
  setWarehouse: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/server/actions/order-requests', () => ({
  setPublicRequestBlurbAction: h.setBlurb,
  setWarehousePublicOrderableAction: h.setWarehouse,
}));

import { PublicRequestsGlobalSettings } from './public-requests-global-settings';

const REFUSED = 'Only owners and admins can change the request page message.';

/** The message box: the textarea the "Public blurb" heading labels. */
function messageBox(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: 'Public blurb' }) as HTMLTextAreaElement;
}

async function typeAndWait(value: string) {
  fireEvent.change(messageBox(), { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the request page message auto-save', () => {
  it('stops sending after a refusal that the member may not change the message', async () => {
    h.setBlurb.mockResolvedValue({ ok: false, error: { code: 'forbidden', message: REFUSED } });
    render(<PublicRequestsGlobalSettings initialBlurb="Open Tuesdays" warehouses={[]} />);

    await typeAndWait('Open Tuesdays and Thursdays');
    expect(h.setBlurb).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSED);
    expect(messageBox()).toHaveAttribute('readonly');

    await typeAndWait('Open Tuesdays and Thursdays only');
    await typeAndWait('Open every day');
    expect(h.setBlurb).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('after a failure that is not a refusal, the next edit still saves', async () => {
    h.setBlurb
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'internal_error', message: 'An internal error occurred. Please try again.' },
      })
      .mockResolvedValueOnce({ ok: true, data: undefined });
    render(<PublicRequestsGlobalSettings initialBlurb="Open Tuesdays" warehouses={[]} />);

    await typeAndWait('Open Tuesdays and Thursdays');
    await typeAndWait('Open Tuesdays and Thursdays only');
    expect(h.setBlurb).toHaveBeenCalledTimes(2);
    expect(messageBox()).not.toHaveAttribute('readonly');
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
});
