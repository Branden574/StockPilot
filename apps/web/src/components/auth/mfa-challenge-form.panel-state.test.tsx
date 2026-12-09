import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The side panel beside the authenticator code page. It used to keep the
 * "Verifying" state the sign-in form left it in for the whole time the code
 * page was open. Display only: the panel is idle on arrival, shows the
 * in-flight state only while a code is being checked, and mirrors the sign-in
 * form on success, refusal and a call that gets no answer.
 */

const challengeFactorAction = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();

vi.mock('@/server/actions/mfa', () => ({
  challengeFactorAction: (...a: unknown[]) => challengeFactorAction(...a),
}));
vi.mock('@/server/actions/mfa-recovery', () => ({ consumeMfaRecoveryCodeAction: vi.fn() }));
const signOutAction = vi.fn();
vi.mock('@/server/actions/auth', () => ({ signOutAction: (...a: unknown[]) => signOutAction(...a) }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace, refresh }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { AUTH_STATE_EVENT } from './auth-state';
import { MfaChallengeForm } from './mfa-challenge-form';

const FACTORS = [{ id: 'factor-1', friendlyName: 'Phone' }];
const phases: string[] = [];
const order: string[] = [];
const listen = (e: Event) => {
  phases.push((e as CustomEvent).detail);
  order.push(`panel:${(e as CustomEvent).detail}`);
};

function press() {
  fireEvent.change(screen.getByLabelText('Authentication code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  phases.length = 0;
  order.length = 0;
  replace.mockImplementation((to: string) => order.push(`replace:${to}`));
  window.addEventListener(AUTH_STATE_EVENT, listen);
});
afterEach(() => window.removeEventListener(AUTH_STATE_EVENT, listen));

describe('MfaChallengeForm side panel', () => {
  it('is idle when the code page opens', () => {
    render(<MfaChallengeForm factors={FACTORS} />);
    expect(phases).toEqual(['idle']);
  });

  it('shows the in-flight state only while the code is checked, then success', async () => {
    let finish: (v: unknown) => void = () => {};
    challengeFactorAction.mockReturnValue(new Promise((r) => (finish = r)));
    render(<MfaChallengeForm factors={FACTORS} />);
    press();
    await waitFor(() => expect(phases.at(-1)).toBe('submitting'));
    finish({ ok: true, data: {} });
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(phases).toEqual(['idle', 'submitting', 'success']);
    // The panel is told before the page moves on, and nothing follows the move.
    expect(order).toEqual([
      'panel:idle',
      'panel:submitting',
      'panel:success',
      'replace:/dashboard',
    ]);
  });

  it('goes back to idle when the code is refused', async () => {
    challengeFactorAction.mockResolvedValue({ ok: false, error: { message: 'Wrong code.' } });
    render(<MfaChallengeForm factors={FACTORS} />);
    press();
    await waitFor(() => expect(phases).toEqual(['idle', 'submitting', 'idle']));
    expect(replace).not.toHaveBeenCalled();
  });

  it('goes back to idle when the call gets no answer', async () => {
    challengeFactorAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MfaChallengeForm factors={FACTORS} />);
    press();
    await waitFor(() => expect(phases).toEqual(['idle', 'submitting', 'idle']));
  });

  it('keeps its state when the answer is a redirect', async () => {
    let err: unknown;
    try {
      redirect('/signin');
    } catch (e) {
      err = e;
    }
    challengeFactorAction.mockRejectedValue(err);
    render(<MfaChallengeForm factors={FACTORS} />);
    press();
    await waitFor(() => expect(challengeFactorAction).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify & continue' })).toBeEnabled(),
    );
    expect(phases).toEqual(['idle', 'submitting']);
  });

  // The panel is display only: the paths that never show it a state say so.
  it('publishes nothing when the code is not six digits', () => {
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.change(screen.getByLabelText('Authentication code'), { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
    expect(challengeFactorAction).not.toHaveBeenCalled();
    expect(phases).toEqual(['idle']);
  });

  it('publishes nothing when the recovery code dialog is used', async () => {
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.click(screen.getByRole('button', { name: /use a recovery code/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use recovery code' }));
    expect(phases).toEqual(['idle']);
  });

  it('publishes nothing on "Cancel and sign out"', async () => {
    render(<MfaChallengeForm factors={FACTORS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel and sign out' }));
    await waitFor(() => expect(signOutAction).toHaveBeenCalled());
    expect(phases).toEqual(['idle']);
  });
});
