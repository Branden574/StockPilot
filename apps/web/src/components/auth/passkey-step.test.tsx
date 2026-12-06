// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The second-step page's passkey step: the same button and action, with true
 * words while the last passkey's removal is still to finish.
 */

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh }),
  useSearchParams: () => new URLSearchParams(),
}));
const startSecondStepAction = vi.fn();
vi.mock('@/server/actions/passkeys', () => ({
  startSecondStepAction: (...a: unknown[]) => startSecondStepAction(...a),
  finishSecondStepAction: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  startAuthentication: vi.fn(),
}));

import { PasskeyStep } from './passkey-step';

beforeEach(() => vi.clearAllMocks());

describe('PasskeyStep', () => {
  it('usually says Use your passkey', () => {
    render(<PasskeyStep hasApps={false} />);
    expect(screen.getByRole('button', { name: 'Use your passkey' })).toBeInTheDocument();
  });

  it('with the removal still to finish: Continue, and no word of using a passkey', () => {
    const { container } = render(<PasskeyStep hasApps={false} removalPending />);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/use your passkey|face, fingerprint/i);
    expect(container.textContent).toContain('Your passkey was removed.');
  });

  it('the button does the same thing: it starts the second step and refreshes when the removal finished', async () => {
    startSecondStepAction.mockResolvedValue({ ok: true, data: { kind: 'removal_finished' } });
    render(<PasskeyStep hasApps={false} removalPending />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(startSecondStepAction).toHaveBeenCalledTimes(1);
  });
});
