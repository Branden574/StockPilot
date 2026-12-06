import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The invite sign-up form checks the shared password rule (packages/core
 * passwordSchema), the same one the reset and change forms check, shows the
 * rule under the field in the schema's own words, and sends nothing while the
 * password breaks it.
 */

const h = vi.hoisted(() => ({
  action: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/server/actions/team', () => ({
  acceptInviteWithSignupAction: (...args: unknown[]) => h.action(...args),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: h.replace, refresh: h.refresh }),
}));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));

import { InviteSignupForm } from './signup-form';

// Made-up values under neutral names.
const GOOD_VALUE = 'Sample-Value9';

beforeEach(() => {
  vi.clearAllMocks();
  h.action.mockResolvedValue({ ok: true, data: { organizationId: 'org-1' } });
});

function fill(value: string, confirm = value) {
  render(<InviteSignupForm token="invite-ref-0001" email="new.member@example.test" />);
  fireEvent.change(screen.getByLabelText('Choose a password'), { target: { value } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Accept & create account' }));
}

describe('InviteSignupForm password rule', () => {
  it('shows the shared rule under the field', () => {
    render(<InviteSignupForm token="invite-ref-0001" email="new.member@example.test" />);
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

  it('sends a password that meets the rule', async () => {
    fill(GOOD_VALUE);
    await waitFor(() => expect(h.action).toHaveBeenCalledTimes(1));
    expect(h.action).toHaveBeenCalledWith({
      token: 'invite-ref-0001',
      password: GOOD_VALUE,
      fullName: undefined,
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
    fill(GOOD_VALUE);
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(
        'This password has appeared in a known data breach. Choose a different one.',
      ),
    );
  });
});
