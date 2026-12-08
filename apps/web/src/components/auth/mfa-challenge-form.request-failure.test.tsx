import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B40, part B: an authenticator code sent on /signin/mfa that gets no
 * answer used to leave Verify & continue spinning with nothing said. Now it
 * says so, the code is kept, and the same press can be made again. Cancel and
 * sign out that gets no answer says so too. The recovery-code call is not
 * covered here (see the item).
 */

const challengeFactorAction = vi.fn();
const signOutAction = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();
const toastError = vi.fn();

vi.mock('@/server/actions/mfa', () => ({
  challengeFactorAction: (...a: unknown[]) => challengeFactorAction(...a),
}));
vi.mock('@/server/actions/mfa-recovery', () => ({ consumeMfaRecoveryCodeAction: vi.fn() }));
vi.mock('@/server/actions/auth', () => ({
  signOutAction: (...a: unknown[]) => signOutAction(...a),
}));
// The real module stays under the router: isControlFlow is Next's own check,
// and the redirect tests throw a real redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace, refresh }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn(), warning: vi.fn() },
}));

import { outOfDate } from '@/test/rejected-request';

import { MfaChallengeForm } from './mfa-challenge-form';

function realRedirect(): unknown {
  try {
    redirect('/signin');
  } catch (e) {
    return e;
  }
  return null;
}

const NO_ANSWER = 'Could not reach the server. Try again.';
const RELOAD =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';
const FACTORS = [{ id: 'factor-1', friendlyName: 'Phone' }];
const redirectError = () => realRedirect();

beforeEach(() => vi.clearAllMocks());

describe('MfaChallengeForm when a request gets no answer', () => {
  it('Verify & continue says so, keeps the code, and works again', async () => {
    challengeFactorAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MfaChallengeForm factors={FACTORS} />);
    const code = screen.getByLabelText('Authentication code');
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_ANSWER));
    expect(code).toHaveValue('123456');
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify & continue' })).toBeEnabled(),
    );
  });

  it('shows nothing when the code request is answered by a redirect', async () => {
    challengeFactorAction.mockRejectedValue(redirectError());
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.change(screen.getByLabelText('Authentication code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    await waitFor(() => expect(challengeFactorAction).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify & continue' })).toBeEnabled(),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it('Cancel and sign out says so and stays on the page when the request gets no answer', async () => {
    signOutAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel and sign out' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_ANSWER));
    expect(replace).not.toHaveBeenCalled();
  });

  it('Verify & continue tells a page older than the server to reload, and keeps the code', async () => {
    challengeFactorAction.mockRejectedValue(outOfDate());
    render(<MfaChallengeForm factors={FACTORS} />);
    const code = screen.getByLabelText('Authentication code');
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(RELOAD));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(code).toHaveValue('123456');
    expect(replace).not.toHaveBeenCalled();
  });

  it('Cancel and sign out tells a page older than the server to reload', async () => {
    signOutAction.mockRejectedValue(outOfDate());
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel and sign out' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(RELOAD));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it('Cancel and sign out shows nothing when the sign-out ends in its redirect (the real path)', async () => {
    // signOutAction always ends in redirect('/'), so a press that worked
    // rejects here and the router is already on its way.
    signOutAction.mockRejectedValue(redirectError());
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel and sign out' }));
    await waitFor(() => expect(signOutAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(toastError).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
