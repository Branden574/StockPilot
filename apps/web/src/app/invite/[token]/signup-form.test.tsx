import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The invite sign-up form checks the shared password rule (packages/core
 * passwordSchema), the same one the reset and change forms check, shows the
 * rule under the field in the schema's own words, and sends nothing while the
 * password breaks it. Pressing the button sends the emailed code and opens a
 * second step on the same page; the account is asked for only with the code.
 */

const h = vi.hoisted(() => ({
  action: vi.fn(),
  sendCode: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/server/actions/team', () => ({
  acceptInviteWithSignupAction: (...args: unknown[]) => h.action(...args),
  sendInviteSignupCodeAction: (...args: unknown[]) => h.sendCode(...args),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.replace, refresh: h.refresh }),
}));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));

import { InviteSignupForm } from './signup-form';

// Made-up values under neutral names.
const INVITE_REF = 'invite-ref-0001';
const GOOD_VALUE = 'Sample-Value9';

beforeEach(() => {
  vi.clearAllMocks();
  h.action.mockResolvedValue({ ok: true, data: { organizationId: 'org-1' } });
  h.sendCode.mockResolvedValue({ ok: true, data: { challenge: 'v1.challenge-1', expiresAt: 1 } });
});

function fill(value: string, confirm = value) {
  render(<InviteSignupForm token={INVITE_REF} email="new.member@example.test" />);
  fireEvent.change(screen.getByLabelText('Choose a password'), { target: { value } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Accept & create account' }));
}

/** The whole way to the create button: details, the code step, a six-digit code. */
async function fillAndCode(value: string, code = '123456') {
  fill(value);
  const input = await screen.findByLabelText("6-digit code");
  fireEvent.change(input, { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

describe('InviteSignupForm password rule', () => {
  it('shows the shared rule under the field', () => {
    render(<InviteSignupForm token={INVITE_REF} email="new.member@example.test" />);
    expect(
      screen.getByText(
        'At least 8 characters. Include a lowercase letter. Include an uppercase letter. Include a number.',
      ),
    ).toBeTruthy();
  });

  it.each([
    ['password1', 'Include an uppercase letter'],
    ['PASSWORD1', 'Include a lowercase letter'],
    ['Passwordx', 'Include a number'],
    ['Short1a', 'At least 8 characters'],
    [`Aa1${'x'.repeat(70)}`, 'Too long'],
  ])("refuses %s with the schema's words and sends nothing", async (value, words) => {
    fill(value);
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    expect(h.action).not.toHaveBeenCalled();
  });

  it('sends a password that meets the rule, with the code, on the second step', async () => {
    fill(GOOD_VALUE);
    await screen.findByLabelText("6-digit code");
    fireEvent.change(screen.getByLabelText("6-digit code"), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(h.action).toHaveBeenCalledTimes(1));
    expect(h.action).toHaveBeenCalledWith({
      token: INVITE_REF,
      password: GOOD_VALUE,
      fullName: undefined,
      code: '123456',
      challenge: 'v1.challenge-1',
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("shows the server's plain words when it refuses", async () => {
    h.action.mockResolvedValue({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'This password has appeared in a known data breach. Choose a different one.',
      },
    });
    await fillAndCode(GOOD_VALUE);
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(
        'This password has appeared in a known data breach. Choose a different one.',
      ),
    );
  });
});

describe('InviteSignupForm code step', () => {
  it('the first press sends only the token, never the password, and the account is not asked for', async () => {
    fill(GOOD_VALUE);
    await screen.findByLabelText("6-digit code");
    expect(h.sendCode).toHaveBeenCalledTimes(1);
    expect(h.sendCode).toHaveBeenCalledWith({ token: INVITE_REF });
    expect(h.action).not.toHaveBeenCalled();
  });

  it('shows the prompt with the address, a numeric one-time-code input, and the focus moves to it', async () => {
    fill(GOOD_VALUE);
    const input = (await screen.findByLabelText('6-digit code')) as HTMLInputElement;
    const ask = document.getElementById('invite-code-ask')!;
    expect(ask.textContent).toBe(
      'We emailed a 6-digit code to new.member@example.test. Enter it below. It works for 10 minutes.',
    );
    expect(ask.querySelector('span')?.textContent).toBe('new.member@example.test');
    expect(ask.querySelector('span')?.className).toContain('font-medium');
    expect(input.getAttribute('aria-describedby')).toBe('invite-code-ask');
    expect(input.getAttribute('autocomplete')).toBe('one-time-code');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(screen.queryByLabelText('Choose a password')).toBeNull();
  });

  it('keeps only digits, six at most, even when pasted with a space', async () => {
    fill(GOOD_VALUE);
    const input = (await screen.findByLabelText("6-digit code")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '123 456789' } });
    expect(input.value).toBe('123456');
  });

  it('a code shorter than six digits says the invalid sentence as an alert and sends nothing', async () => {
    await fillAndCode(GOOD_VALUE, '1234');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That code is not valid. Check the email we sent you and try again.',
    );
    expect(h.action).not.toHaveBeenCalled();
  });

  it('Send a new code asks again, replaces the challenge, clears the code and says so', async () => {
    h.sendCode
      .mockResolvedValueOnce({ ok: true, data: { challenge: 'v1.challenge-1', expiresAt: 1 } })
      .mockResolvedValueOnce({ ok: true, data: { challenge: 'v1.challenge-2', expiresAt: 2 } });
    fill(GOOD_VALUE);
    const input = (await screen.findByLabelText("6-digit code")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send a new code' }));
    await waitFor(() => expect(h.sendCode).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(h.success).toHaveBeenCalledWith('We sent a new code.'));
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '222222' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(h.action).toHaveBeenCalledTimes(1));
    expect(h.action).toHaveBeenCalledWith(
      expect.objectContaining({ code: '222222', challenge: 'v1.challenge-2' }),
    );
  });

  it('when the code could not be sent, the person reads why and stays on the details', async () => {
    h.sendCode.mockResolvedValue({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many attempts. Try again later.' },
    });
    fill(GOOD_VALUE);
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('Too many attempts. Try again later.'));
    expect(screen.queryByLabelText("6-digit code")).toBeNull();
    expect(screen.getByLabelText('Choose a password')).toBeTruthy();
  });

  it.each([
    'That code is not valid. Check the email we sent you and try again.',
    'That code has expired. Send a new code and try again.',
    'Too many attempts. Try again later.',
  ])('the server sentence "%s" shows at the code field, with no toast, focus and selection back', async (message) => {
    h.action.mockResolvedValue({ ok: false, error: { code: 'validation_error', message } });
    await fillAndCode(GOOD_VALUE);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(h.error).not.toHaveBeenCalled();
    const input = screen.getByLabelText('6-digit code') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('invite-code-ask invite-code-error');
    expect(alert.id).toBe('invite-code-error');
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(6);
  });

  it('another refusal at the last step still raises the toast, and no alert at the field', async () => {
    h.action.mockResolvedValue({
      ok: false,
      error: { code: 'validation_error', message: 'Invite has expired' },
    });
    await fillAndCode(GOOD_VALUE);
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('Invite has expired'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Send a new code refused by the limit shows that sentence at the field, with no toast', async () => {
    fill(GOOD_VALUE);
    await screen.findByLabelText('6-digit code');
    h.sendCode.mockResolvedValue({
      ok: false,
      error: { code: 'rate_limited', message: 'Too many attempts. Try again later.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again later.',
    );
    expect(h.error).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('6-digit code')));
  });

  it('Back returns to the details with the typed values kept, and sends nothing', async () => {
    render(<InviteSignupForm token={INVITE_REF} email="new.member@example.test" />);
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'New Member' } });
    fireEvent.change(screen.getByLabelText('Choose a password'), { target: { value: GOOD_VALUE } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: GOOD_VALUE } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept & create account' }));
    await screen.findByLabelText("6-digit code");
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('New Member');
    expect((screen.getByLabelText('Choose a password') as HTMLInputElement).value).toBe(GOOD_VALUE);
    expect(h.action).not.toHaveBeenCalled();
  });
});
