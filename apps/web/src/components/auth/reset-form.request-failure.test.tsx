import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B40, part B: a reset-link request that gets no answer used to stop
 * the spinner and say nothing, and the form then looked as if nothing had
 * happened. Now it says so and the same press can be made again.
 */

const requestPasswordResetAction = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock('@/server/actions/auth', () => ({
  requestPasswordResetAction: (...a: unknown[]) => requestPasswordResetAction(...a),
}));
vi.mock('sonner', () => ({
  toast: {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  },
}));

import { outOfDate } from '@/test/rejected-request';

import { ResetForm } from './reset-form';

const NO_ANSWER = 'Could not reach the server. Try again.';
const RELOAD =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';

function press() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
}

beforeEach(() => vi.clearAllMocks());

describe('ResetForm when the request gets no answer', () => {
  it('says so, does not claim the link was sent, and can be pressed again', async () => {
    requestPasswordResetAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<ResetForm />);
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_ANSWER));
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText('Check your inbox for a password reset link.')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send reset link' })).toBeEnabled(),
    );
  });

  it('tells a page older than the server to reload, and does not claim the link was sent', async () => {
    requestPasswordResetAction.mockRejectedValue(outOfDate());
    render(<ResetForm />);
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(RELOAD));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(screen.queryByText('Check your inbox for a password reset link.')).toBeNull();
  });

  it('shows nothing extra when the rejection is a redirect', async () => {
    requestPasswordResetAction.mockRejectedValue(
      Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/signin;307;' }),
    );
    render(<ResetForm />);
    press();
    await waitFor(() => expect(requestPasswordResetAction).toHaveBeenCalled());
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
