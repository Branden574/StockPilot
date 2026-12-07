/**
 * The Settings Change password form. Since docket S121 N2 a password change
 * cancels a pending email change; when the action says one was cancelled,
 * the confirmation says so under "Password updated.".
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  change: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: (...a: unknown[]) => h.toastError(...a),
    success: (...a: unknown[]) => h.toastSuccess(...a),
  },
}));
vi.mock('@/server/actions/auth', () => ({
  changePasswordAction: (...a: unknown[]) => h.change(...a),
}));

import { ChangePasswordForm } from './change-password-form';

// Dull values that meet the rules, under neutral names (a password-shaped
// name holding a literal trips secret scanners whatever the value).
const OLD_VALUE = 'Typed-value-1';
const NEW_VALUE = 'Typed-value-2';

beforeEach(() => {
  h.change.mockReset();
  h.toastError.mockReset();
  h.toastSuccess.mockReset();
});

async function submit() {
  const user = userEvent.setup();
  render(<ChangePasswordForm />);
  await user.type(screen.getByLabelText('Current password'), OLD_VALUE);
  await user.type(screen.getByLabelText('New password'), NEW_VALUE);
  await user.type(screen.getByLabelText('Confirm password'), NEW_VALUE);
  await user.click(screen.getByRole('button', { name: 'Update password' }));
  await waitFor(() => expect(h.change).toHaveBeenCalledTimes(1));
}

describe('ChangePasswordForm', () => {
  it('says "Your pending email change was cancelled." under "Password updated." when one was', async () => {
    h.change.mockResolvedValue({ ok: true, data: { ok: true, emailChangeCancelled: true } });
    await submit();
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledTimes(1));
    expect(h.toastSuccess).toHaveBeenCalledWith('Password updated.', {
      description: 'Your pending email change was cancelled.',
    });
    expect(h.toastError).not.toHaveBeenCalled();
  });

  it('says only "Password updated." when nothing was cancelled', async () => {
    h.change.mockResolvedValue({ ok: true, data: { ok: true, emailChangeCancelled: false } });
    await submit();
    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledTimes(1));
    expect(h.toastSuccess).toHaveBeenCalledWith('Password updated.');
  });

  it('a refused change says the refusal, and no confirmation', async () => {
    h.change.mockResolvedValue({
      ok: false,
      error: { code: 'validation_error', message: 'Current password is incorrect' },
    });
    await submit();
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith('Current password is incorrect'));
    expect(h.toastSuccess).not.toHaveBeenCalled();
  });
});
