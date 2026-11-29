import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The session tools' dialogs on a member's security details (S5-R2b): what
 * each dialog promises (ruling M5: never "signed out now"), the typed email
 * for the account-wide two, the step-up asked in place and the press made
 * once more, the page read again after a press that changed something, each
 * button disabled with its reason when there is nothing it could do, and the
 * row named by its 8-character ref and sign-in time only. The actions are
 * stubs here; their services and the real gate have their own tests.
 * Made-up people only.
 */

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  ensure: vi.fn(async () => true),
  endOne: vi.fn(),
  endAll: vi.fn(),
  force: vi.fn(),
}));

// The real unstable_rethrow, so a sign-in redirect is told from a failure.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: h.refresh }),
}));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/platform/session-tools', () => ({
  endMemberSessionAction: (...a: unknown[]) => h.endOne(...a),
  endAllMemberSessionsAction: (...a: unknown[]) => h.endAll(...a),
  forceMemberPasswordResetAction: (...a: unknown[]) => h.force(...a),
}));

import { EndSessionButton, MemberSessionTools } from './member-session-tools';

const ORG = '0d000000-0000-4000-8000-000000000001';
const MEMBER = '0d000000-0000-4000-8000-0000000000b1';
const EMAIL = 'riley@example.test';
const HANDLE = { ref: '5e550001', signedInAt: '2026-11-28T17:00:00+00:00' };

const STEP_UP = {
  ok: false,
  error: {
    code: 'forbidden',
    message: 'Enter your authenticator code to continue.',
    details: { code: 'not_authorized', reason: 'aal2_required' },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.ensure.mockResolvedValue(true);
  h.endOne.mockResolvedValue({
    ok: true,
    data: { message: 'Session ended. It can no longer be renewed.', complete: true },
  });
  h.endAll.mockResolvedValue({
    ok: true,
    data: { message: '2 sessions ended.', complete: true },
  });
  h.force.mockResolvedValue({
    ok: true,
    data: { message: 'The password was replaced.', complete: true, steps: {} },
  });
});

function renderRow() {
  return render(
    <EndSessionButton
      organizationId={ORG}
      userId={MEMBER}
      session={HANDLE}
      device="Work laptop"
      who="Riley Example"
    />,
  );
}

function renderTools(
  over: Partial<{
    signInEmail: string | null | undefined;
    sessions: 'none' | 'some' | 'unknown';
    protectedAdmin: boolean;
  }> = {},
) {
  return render(
    <MemberSessionTools
      organizationId={ORG}
      userId={MEMBER}
      signInEmail={'signInEmail' in over ? over.signInEmail : EMAIL}
      who="Riley Example"
      sessions={over.sessions ?? 'some'}
      protectedAdmin={over.protectedAdmin ?? false}
    />,
  );
}

describe('End this session (T2a)', () => {
  it('says what happens in the ruled words: cannot be undone, no longer renewed, open pages signed out right away and closed devices on their next page load, and what to use under attack', async () => {
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'End this session?' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Riley Example: Work laptop, session 5e550001.');
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(dialog).toHaveTextContent('The session can no longer be renewed');
    expect(dialog).toHaveTextContent(
      'The session can no longer be renewed. A page that is open is signed out right away; a device that is not open is signed out the next time it loads a page.',
    );
    expect(dialog.textContent).not.toMatch(/hour/i);
    expect(dialog).toHaveTextContent(
      'If this account is under attack, use Sign out everywhere and require a new password, or Disable the account on the Users tab, instead.',
    );
    expect(dialog.textContent).not.toMatch(/signed out (now|immediately|at once)/i);
    // No typed confirmation for one session.
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    // It scrolls rather than overflowing a phone screen.
    expect(dialog.className).toContain('overflow-y-auto');
  });

  it('presses with the row handle only (8 characters and the sign-in time), then reads the page again', async () => {
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.endOne).toHaveBeenCalledTimes(1));
    expect(h.endOne).toHaveBeenCalledWith({ organizationId: ORG, userId: MEMBER, session: HANDLE });
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(h.success).toHaveBeenCalledWith('Session ended. It can no longer be renewed.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a stale code: asks for it in place and presses once more', async () => {
    h.endOne.mockResolvedValueOnce(STEP_UP);
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.endOne).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('the code dialog cancelled: no second press, nothing refreshed', async () => {
    h.endOne.mockResolvedValueOnce(STEP_UP);
    h.ensure.mockResolvedValueOnce(false);
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.error).toHaveBeenCalled());
    expect(h.endOne).toHaveBeenCalledTimes(1);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a session that had already ended: said, the dialog closes and the list is read again', async () => {
    h.endOne.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'That session had already ended.',
        details: { code: 'already_ended' },
      },
    });
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('That session had already ended.'));
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('any other refusal: said, the dialog stays open, nothing refreshed', async () => {
    h.endOne.mockResolvedValueOnce({
      ok: false,
      error: { code: 'conflict', message: 'That session was busy.', details: { code: 'busy' } },
    });
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.error).toHaveBeenCalledWith('That session was busy.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a press that never got an answer: said; a sign-in redirect is left to the router', async () => {
    h.endOne.mockRejectedValueOnce(new Error('Failed to fetch'));
    const user = userEvent.setup();
    renderRow();
    await user.click(screen.getByRole('button', { name: 'End this session' }));
    await user.click(await screen.findByRole('button', { name: 'End session' }));
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledWith(
        'Could not reach the server. Reload this page to see whether anything changed.',
      ),
    );
    h.error.mockClear();
    h.endOne.mockRejectedValueOnce(
      Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/signin;307;' }),
    );
    await user.click(screen.getByRole('button', { name: 'End session' }));
    await waitFor(() => expect(h.endOne).toHaveBeenCalledTimes(2));
    expect(h.error).not.toHaveBeenCalled();
  });
});

describe('End all sessions (T2b) and Sign out everywhere and require a new password (T3)', () => {
  it('End all sessions: the typed email arms it; the press carries what was typed', async () => {
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: 'End all sessions' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('in every organization they belong to, not just this one');
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(dialog).toHaveTextContent('The sessions can no longer be renewed');
    expect(dialog).toHaveTextContent(
      'The sessions can no longer be renewed. Pages that are open are signed out right away; devices that are not open are signed out the next time they load a page.',
    );
    expect(dialog.textContent).not.toMatch(/hour/i);
    expect(dialog).toHaveTextContent('Their password is not changed');
    expect(dialog.textContent).not.toMatch(/signed out (now|immediately|at once)/i);
    const confirm = within(dialog).getByRole('button', { name: 'End all sessions' });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(`Type the sign-in email ${EMAIL} to confirm`);
    await user.type(input, 'riley@example.tes');
    expect(confirm).toBeDisabled();
    await user.type(input, 't');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(h.endAll).toHaveBeenCalledWith({
        organizationId: ORG,
        userId: MEMBER,
        confirmEmail: EMAIL,
      }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toHaveTextContent('2 sessions ended.');
  });

  it('Sign out everywhere: the three steps in order, the second step untouched, and that it emails a real person', async () => {
    const user = userEvent.setup();
    renderTools();
    await user.click(
      screen.getByRole('button', { name: 'Sign out everywhere and require a new password' }),
    );
    const dialog = await screen.findByRole('dialog');
    const steps = within(dialog)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatch(/password is replaced with a random one nobody knows/);
    expect(steps[1]).toMatch(/Every session is ended: the sessions can no longer be renewed/);
    expect(steps[1]).toMatch(
      /Pages that are open are signed out right away; devices that are not open are signed out the next time they load a page\./,
    );
    expect(steps[1]).not.toMatch(/hour/i);
    expect(steps[2]).toMatch(`A password-reset email is sent to ${EMAIL}, the sign-in email.`);
    expect(dialog).toHaveTextContent('authenticator, passkeys and recovery codes are not changed');
    expect(dialog).toHaveTextContent('This emails a real person.');
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(dialog.textContent).not.toMatch(/signed out (now|immediately|at once)/i);
    const confirm = within(dialog).getByRole('button', {
      name: 'Sign out and require a new password',
    });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), EMAIL);
    await user.click(confirm);
    await waitFor(() =>
      expect(h.force).toHaveBeenCalledWith({
        organizationId: ORG,
        userId: MEMBER,
        confirmEmail: EMAIL,
      }),
    );
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('a press that did not finish every step: its whole sentence stays on screen, as an error', async () => {
    const sentence =
      'The password was replaced with one nobody knows, so the old one no longer works. The account had 1 session when you pressed, and it was ended; open pages are signed out right away, and other devices the next time they load a page. The reset email could NOT be sent: press Send password reset on the Users tab, or they cannot set a new password.';
    h.force.mockResolvedValueOnce({
      ok: true,
      data: { message: sentence, complete: false, steps: {} },
    });
    const user = userEvent.setup();
    renderTools();
    await user.click(
      screen.getByRole('button', { name: 'Sign out everywhere and require a new password' }),
    );
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Sign out and require a new password' }));
    await waitFor(() => expect(h.error).toHaveBeenCalledWith(sentence, { duration: 30_000 }));
    expect(h.success).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(sentence);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('a stale code on a typed press: asks in place and presses once more with the same input', async () => {
    h.endAll.mockResolvedValueOnce(STEP_UP);
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: 'End all sessions' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), EMAIL);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'End all sessions' }),
    );
    await waitFor(() => expect(h.endAll).toHaveBeenCalledTimes(2));
    expect(h.endAll.mock.calls[0]).toEqual(h.endAll.mock.calls[1]);
    expect(h.ensure).toHaveBeenCalledTimes(1);
  });

  it('a refusal: said, kept on screen, the dialog stays open', async () => {
    h.endAll.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'validation_error',
        message: "That is not this account's sign-in email address. Nothing was changed.",
        details: { code: 'email_mismatch' },
      },
    });
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: 'End all sessions' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), EMAIL);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'End all sessions' }),
    );
    await waitFor(() => expect(h.error).toHaveBeenCalled());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Behind the open dialog (hidden from the reader while it is open).
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('Nothing was changed.');
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('nothing to end: End all sessions disabled with its reason; the new password still offered', () => {
    renderTools({ sessions: 'none' });
    expect(screen.getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(screen.getByText('No active sessions to end.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Sign out everywhere and require a new password' }),
    ).toBeEnabled();
  });

  it("a platform administrator's account, or no email to type: both disabled, each with its reason", () => {
    const { unmount } = renderTools({ protectedAdmin: true });
    expect(screen.getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Sign out everywhere and require a new password' }),
    ).toBeDisabled();
    expect(
      screen.getByText("Not offered for a platform administrator's account."),
    ).toBeInTheDocument();
    unmount();
    const { unmount: unmount2 } = renderTools({ signInEmail: null });
    expect(screen.getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Sign out everywhere and require a new password' }),
    ).toBeDisabled();
    expect(screen.getByText(/no sign-in email to type/)).toBeInTheDocument();
    unmount2();
    renderTools({ signInEmail: undefined });
    expect(screen.getByRole('button', { name: 'End all sessions' })).toBeDisabled();
    expect(screen.getByText(/sign-in email could not be read/)).toBeInTheDocument();
  });

  it('a half-typed address does not carry over to the next opening', async () => {
    const user = userEvent.setup();
    renderTools();
    await user.click(screen.getByRole('button', { name: 'End all sessions' }));
    await user.type(within(await screen.findByRole('dialog')).getByRole('textbox'), 'riley@');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'End all sessions' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox')).toHaveValue('');
  });
});
