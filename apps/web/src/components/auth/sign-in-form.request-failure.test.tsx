import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B40, part B: a sign-in request that gets no answer (a dropped
 * connection, a deploy that no longer has the action) used to leave the side
 * panel stuck on "submitting" and said nothing. Now it says so, and the same
 * press can be made again. Only how the failure is shown is tested here; what
 * is sent and where a good answer goes is covered in sign-in-form.test.tsx.
 */

const signInAction = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();
const toastError = vi.fn();
const phases: string[] = [];

vi.mock('@/server/actions/auth', () => ({ signInAction: (...a: unknown[]) => signInAction(...a) }));
// The real module stays under the router: isControlFlow is Next's own check,
// and the redirect tests throw a real redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace, refresh }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() },
}));

import { AUTH_STATE_EVENT } from './auth-state';
import { SignInForm } from './sign-in-form';

function realRedirect(): unknown {
  try {
    redirect('/signin');
  } catch (e) {
    return e;
  }
  return null;
}

const NO_ANSWER = 'Could not reach the server. Try again.';
// Made-up values: neutral address, dull typed text.
const TYPED_VALUE = 'typed-value-1';

function press() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.com' } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), {
    target: { value: TYPED_VALUE },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  phases.length = 0;
  window.addEventListener(AUTH_STATE_EVENT, (e) => phases.push((e as CustomEvent).detail));
});

describe('SignInForm when the request gets no answer', () => {
  it('says so, puts the side panel back to idle, and lets the press be made again', async () => {
    signInAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<SignInForm />);
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(NO_ANSWER));
    expect(phases.at(-1)).toBe('idle');
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled());
  });

  it('shows nothing when the rejection is a redirect the router is already following', async () => {
    signInAction.mockRejectedValue(realRedirect());
    render(<SignInForm />);
    press();
    await waitFor(() => expect(signInAction).toHaveBeenCalled());
    await waitFor(() => expect(phases.at(-1)).toBe('idle'));
    expect(toastError).not.toHaveBeenCalled();
  });
});
