import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B40, part B: an invite sign-up that gets no answer used to leave
 * Accept & create account spinning with nothing said. The account may already
 * exist, so the sentence says it could not be confirmed and points to signing
 * in. Nothing sent or checked changes.
 */

const action = vi.fn();
const replace = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

const sendCode = vi.fn();

vi.mock('@/server/actions/team', () => ({
  acceptInviteWithSignupAction: (...a: unknown[]) => action(...a),
  sendInviteSignupCodeAction: (...a: unknown[]) => sendCode(...a),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace: (...a: unknown[]) => replace(...a), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  },
}));

import { outOfDate, signInRedirect } from '@/test/rejected-request';

import { InviteSignupForm } from './signup-form';

const LOST =
  "We couldn't confirm that your account was created. Try signing in before trying again.";
const RELOAD =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';
const VALUE = 'Sample-Value9';

/** Fills the details and presses the first button; the code step opens. */
async function openCodeStep() {
  render(<InviteSignupForm token="invite-ref-0001" email="new.member@example.test" />);
  fireEvent.change(screen.getByLabelText('Choose a password'), { target: { value: VALUE } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: VALUE } });
  fireEvent.click(screen.getByRole('button', { name: 'Accept & create account' }));
  await screen.findByLabelText(/Enter the 6-digit code/);
}

/** The whole way: details, the code step, the code, the create button. */
async function press() {
  await openCodeStep();
  fireEvent.change(screen.getByLabelText(/Enter the 6-digit code/), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  sendCode.mockResolvedValue({ ok: true, data: { challenge: 'v1.challenge', expiresAt: 1 } });
});

describe('InviteSignupForm when the request gets no answer', () => {
  it('says the account could not be confirmed, and the button works again', async () => {
    action.mockRejectedValue(new TypeError('Failed to fetch'));
    await press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(LOST));
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled(),
    );
  });

  it('tells a page older than the server to reload', async () => {
    action.mockRejectedValue(outOfDate());
    await press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(RELOAD));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it('shows nothing when the call is answered by a redirect', async () => {
    action.mockRejectedValue(signInRedirect());
    await press();
    await waitFor(() => expect(action).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled(),
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('still sends the same values and shows an answered refusal as before', async () => {
    action.mockResolvedValue({ ok: false, error: { message: 'This invite has expired.' } });
    await press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('This invite has expired.'));
    expect(action).toHaveBeenCalledWith({
      token: 'invite-ref-0001',
      password: VALUE,
      fullName: undefined,
      code: '123456',
      challenge: 'v1.challenge',
    });
  });

  it('a code request that gets no answer says so, opens no second step, and the button works again', async () => {
    sendCode.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<InviteSignupForm token="invite-ref-0001" email="new.member@example.test" />);
    fireEvent.change(screen.getByLabelText('Choose a password'), { target: { value: VALUE } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: VALUE } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept & create account' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "We couldn't send the code. Check your connection and try again.",
      ),
    );
    expect(screen.queryByLabelText(/Enter the 6-digit code/)).toBeNull();
    expect(action).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Accept & create account' })).toBeEnabled(),
    );
  });
});
