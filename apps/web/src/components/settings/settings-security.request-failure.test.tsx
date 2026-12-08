import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 10 (Settings, the sign-in and security screens). Each of these
// awaited its Server Action with no catch, so a call that got no answer
// (offline, a dropped connection, a server that failed before answering, a
// deploy that no longer has the action) said nothing, and several kept their
// spinner for good. After no answer the page does not know what the server
// holds, so each says what could not be confirmed and where to look, ends its
// busy state, and leaves on screen what the server last confirmed.

const { refresh, push, replace } = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));
// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh, push, replace }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(async () => true), modal: null }),
}));
vi.mock('@/server/actions/sessions', () => ({
  renameSessionAction: vi.fn(),
  revokeOtherSessionsAction: vi.fn(),
  revokeSessionAction: vi.fn(),
}));
vi.mock('@/server/actions/sign-in-alerts', () => ({
  confirmSignInAlertAction: vi.fn(),
  reportSignInAlertAction: vi.fn(),
}));
vi.mock('@/server/actions/api-keys', () => ({
  createApiKeyAction: vi.fn(),
  revokeApiKeyAction: vi.fn(),
}));
vi.mock('@/server/actions/auth', () => ({ changePasswordAction: vi.fn() }));
vi.mock('@/server/actions/profile', () => ({
  deleteOwnAccountAction: vi.fn(),
  requestAccountDeletionCodeAction: vi.fn(),
}));
vi.mock('@/server/actions/email-change', () => ({
  cancelEmailChangeAction: vi.fn(),
  requestEmailChangeAction: vi.fn(),
  resendEmailChangeAction: vi.fn(),
}));
vi.mock('@/server/actions/mfa', () => ({
  enrollFactorAction: vi.fn(),
  unenrollFactorAction: vi.fn(),
  verifyEnrollmentAction: vi.fn(),
  setOrgMfaPolicyAction: vi.fn(),
}));
vi.mock('@/server/actions/mfa-recovery', () => ({
  generateMfaRecoveryCodesAction: vi.fn(),
  consumeMfaRecoveryCodeAction: vi.fn(),
}));

import { toast } from 'sonner';

import { createApiKeyAction, revokeApiKeyAction } from '@/server/actions/api-keys';
import { changePasswordAction } from '@/server/actions/auth';
import {
  cancelEmailChangeAction,
  requestEmailChangeAction,
  resendEmailChangeAction,
} from '@/server/actions/email-change';
import {
  enrollFactorAction,
  setOrgMfaPolicyAction,
  unenrollFactorAction,
  verifyEnrollmentAction,
} from '@/server/actions/mfa';
import { generateMfaRecoveryCodesAction } from '@/server/actions/mfa-recovery';
import { deleteOwnAccountAction, requestAccountDeletionCodeAction } from '@/server/actions/profile';
import { renameSessionAction } from '@/server/actions/sessions';
import { confirmSignInAlertAction, reportSignInAlertAction } from '@/server/actions/sign-in-alerts';
import type { MySignInAlert } from '@/server/services/sign-in-alerts';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { ActiveSessions } from './active-sessions';
import { ApiKeysPanel, type PanelApiKey } from './api-keys-panel';
import { ChangePasswordForm } from './change-password-form';
import { DeleteAccountButton } from './delete-account-button';
import { DELETE_ACCOUNT_CONFIRM_COPY } from './delete-account-copy';
import { EmailSettingsCard } from './email-settings-card';
import { MfaEnrollment } from './mfa-enrollment';
import { MfaPolicyEditor } from './mfa-policy-editor';
import { MfaRecoveryCodes } from './mfa-recovery-codes';
import { leaveAfterReport, RecentSignInAlerts } from './sign-in-alert-answers';

const escaped = recordEscapedRejections();

const retry = (what: string) => `We couldn't ${what}. Check your connection and try again.`;
const unconfirmed = (what: string, check: string) =>
  `We couldn't confirm that ${what}. Check ${check} before trying again.`;
const reload = (what: string, see: string) =>
  `We couldn't confirm that ${what}. Reload the page to see ${see} before trying again.`;
// The owner's sentence for recovery codes that got no answer (2026-12-08).
const CODES_UNCONFIRMED =
  "We couldn't confirm that new recovery codes were made. Generate a new set and save it; codes you saved earlier may no longer work.";
const NOTHING_CHANGED =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';

/** The mocked action, typed loosely: only what it answers or rejects with matters here. */
const mocked = (action: unknown) => action as ReturnType<typeof vi.fn>;
const rejects = (action: unknown, error: Error = offline()) =>
  mocked(action).mockRejectedValueOnce(error);

async function click(name: string | RegExp, within_: HTMLElement = document.body) {
  await act(async () => {
    fireEvent.click(within(within_).getByRole('button', { name }));
  });
}

/** A timer turn, so a rejection nothing handled has been reported. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Every sentence on screen as an alert, and every one raised as an error toast. */
function said(): string[] {
  return [
    ...screen.queryAllByRole('alert').map((el) => el.textContent ?? ''),
    ...vi.mocked(toast.error).mock.calls.map((call) => String(call[0])),
  ].filter((text) => text !== '');
}

/** The sentence is said once, nothing is called a success, and nothing escapes. */
async function saysOnly(sentence: string) {
  await waitFor(() => expect(said()).toEqual([sentence]));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  await settle();
  expect(escaped).toEqual([]);
  // The error's own words are never shown.
  expect(document.body.textContent).not.toContain('Failed to fetch');
}

/** On the way to sign-in: nothing is said and nothing escapes. */
async function saysNothing() {
  await settle();
  expect(said()).toEqual([]);
  expect(toast.success).not.toHaveBeenCalled();
  expect(escaped).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------- devices

const NOW = '2026-10-05T21:00:00.000Z';
const SESSIONS = [
  {
    id: 's1',
    label: 'Made-up browser',
    customName: null,
    ip: '203.0.113.7',
    lastActiveAt: NOW,
    createdAt: NOW,
    isMfa: true,
    isCurrent: true,
  },
];

describe('Settings > Security > Active sessions when a device name gets no answer', () => {
  async function rename(error: Error) {
    rejects(renameSessionAction, error);
    render(<ActiveSessions sessions={SESSIONS as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Rename Made-up browser' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Front desk' } });
    await click('Save device name');
  }

  it('says so, keeps what was typed, and Save works again', async () => {
    await rename(offline());
    await saysOnly(retry('rename the device'));
    expect(screen.getByRole('textbox')).toHaveValue('Front desk');
    expect(screen.getByRole('button', { name: 'Save device name' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel rename' })).toBeEnabled();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await rename(signInRedirect());
    await saysNothing();
  });
});

// ---------------------------------------------------------------- sign-in alerts

const ALERT: MySignInAlert = {
  id: 'a1e27000-0000-4000-8000-000000000001',
  sessionId: null,
  newDevice: true,
  newCountry: false,
  client: 'web',
  deviceLabel: 'Made-up browser',
  country: null,
  city: null,
  status: 'open',
  createdAt: '2026-11-20T15:30:00Z',
  anonymizingNetwork: false,
};

describe('Settings > Security > sign-in alerts when an answer gets no answer', () => {
  it('"This was me": says it could not be confirmed, leaves the alert open, and both answers work again', async () => {
    rejects(confirmSignInAlertAction);
    render(<RecentSignInAlerts alerts={[ALERT]} />);
    await click('This was me');
    await saysOnly(reload('this sign-in was marked as yours', 'the alert'));
    expect(screen.queryByText('You said this was you.')).toBeNull();
    expect(screen.getByRole('button', { name: 'This was me' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'This was not me' })).toBeEnabled();
  });

  it('"This was me": a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(confirmSignInAlertAction, signInRedirect());
    render(<RecentSignInAlerts alerts={[ALERT]} />);
    await click('This was me');
    await saysNothing();
    expect(screen.getByRole('button', { name: 'This was me' })).toBeEnabled();
  });

  async function notMe(error: Error) {
    rejects(reportSignInAlertAction, error);
    leaveAfterReport.go = vi.fn();
    render(<RecentSignInAlerts alerts={[ALERT]} />);
    fireEvent.click(screen.getByRole('button', { name: 'This was not me' }));
    const dialog = screen.getByRole('dialog');
    await click('End every session', dialog);
    return dialog;
  }

  it('"This was not me": says inside the question that it could not be confirmed, and does not leave the page', async () => {
    const dialog = await notMe(offline());
    await saysOnly(reload('every session was ended', 'whether you are still signed in'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'End every session' })).toBeEnabled();
    expect(leaveAfterReport.go).not.toHaveBeenCalled();
  });

  it('"This was not me": a page older than the server says nothing was changed', async () => {
    await notMe(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('"This was not me": a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await notMe(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'End every session' })).toBeEnabled();
  });

  it('"This was not me": an answered report still leaves for the password reset with the question held', async () => {
    mocked(reportSignInAlertAction).mockResolvedValueOnce({ ok: true, data: undefined });
    leaveAfterReport.go = vi.fn();
    render(<RecentSignInAlerts alerts={[ALERT]} />);
    fireEvent.click(screen.getByRole('button', { name: 'This was not me' }));
    const dialog = screen.getByRole('dialog');
    await click('End every session', dialog);
    await waitFor(() => expect(leaveAfterReport.go).toHaveBeenCalledWith('/reset'));
    // Held: neither button can be pressed while the page is leaving.
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });
});

// ---------------------------------------------------------------- API keys

const KEYS: PanelApiKey[] = [
  {
    id: 'k1',
    name: 'Made-up key',
    keyPrefix: 'sk_live_made',
    scopes: ['inventory:read'],
    createdAt: NOW,
    lastUsedAt: null,
    revokedAt: null,
    pausedAt: null,
    pausedUntil: null,
  },
];

describe('Settings > API keys when Create key gets no answer', () => {
  async function create(error: Error) {
    rejects(createApiKeyAction, error);
    render(<ApiKeysPanel apiKeys={KEYS} />);
    fireEvent.click(screen.getByRole('button', { name: 'New key' }));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Made-up reader' } });
    await click('Create key');
  }

  it('says the key could not be confirmed and where to look, shows no key, and the button works again', async () => {
    await create(offline());
    await saysOnly(reload('the key was created', 'your API keys'));
    // On the page, not a toast: it stays until the page is read again.
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/copy it now/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Create key' })).toBeEnabled();
    expect(screen.getByLabelText('Key name')).toHaveValue('Made-up reader');
  });

  it('a page older than the server says nothing was changed', async () => {
    await create(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await create(signInRedirect());
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Create key' })).toBeEnabled();
  });
});

describe('Settings > API keys when Revoke gets no answer', () => {
  async function revoke(error: Error) {
    vi.stubGlobal('confirm', () => true);
    rejects(revokeApiKeyAction, error);
    render(<ApiKeysPanel apiKeys={KEYS} />);
    await click('Revoke Made-up key');
  }

  it('says the revoke could not be confirmed, and the key is not shown as revoked', async () => {
    await revoke(offline());
    await saysOnly(reload('the key was revoked', 'your API keys'));
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.queryByText('Revoked')).toBeNull();
    expect(screen.getByRole('button', { name: 'Revoke Made-up key' })).toBeEnabled();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await revoke(signInRedirect());
    await saysNothing();
  });
});

// ---------------------------------------------------------------- password

describe('Settings > Security > Change password when the request gets no answer', () => {
  // Dull values that meet the rules, under neutral names.
  const OLD_VALUE = 'Typed-value-1';
  const NEW_VALUE = 'Typed-value-2';

  async function submit(error: Error) {
    rejects(changePasswordAction, error);
    const user = userEvent.setup();
    render(<ChangePasswordForm />);
    await user.type(screen.getByLabelText('Current password'), OLD_VALUE);
    await user.type(screen.getByLabelText('New password'), NEW_VALUE);
    await user.type(screen.getByLabelText('Confirm password'), NEW_VALUE);
    await user.click(screen.getByRole('button', { name: 'Update password' }));
    await waitFor(() => expect(changePasswordAction).toHaveBeenCalledTimes(1));
  }

  it('says the change could not be confirmed, and the button works again', async () => {
    await submit(offline());
    await saysOnly(unconfirmed('your password was changed', 'which password signs you in'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Update password' })).toBeEnabled(),
    );
  });

  it('a page older than the server says nothing was changed', async () => {
    await submit(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await submit(signInRedirect());
    await saysNothing();
  });
});

// ---------------------------------------------------------------- delete account

describe('Settings > Profile > Delete my account when a request gets no answer', () => {
  async function openDialog() {
    const user = userEvent.setup();
    render(<DeleteAccountButton />);
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    return { user, dialog: screen.getByRole('dialog') };
  }

  async function deleteIt(error: Error) {
    rejects(deleteOwnAccountAction, error);
    const { user, dialog } = await openDialog();
    await user.type(
      within(dialog).getByLabelText(DELETE_ACCOUNT_CONFIRM_COPY.passwordLabel),
      'Typed-value-1',
    );
    await user.type(within(dialog).getByRole('textbox'), 'DELETE');
    await user.click(within(dialog).getByRole('button', { name: 'Delete account' }));
    await waitFor(() => expect(deleteOwnAccountAction).toHaveBeenCalledTimes(1));
    return dialog;
  }

  it('Delete account: says inside the question that it could not be confirmed, and stays on the page', async () => {
    const dialog = await deleteIt(offline());
    await saysOnly(reload('your account was deleted', 'whether you are still signed in'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('Delete account: a page older than the server says nothing was changed', async () => {
    await deleteIt(outOfDate());
    await saysOnly(NOTHING_CHANGED);
    expect(replace).not.toHaveBeenCalled();
  });

  it('Delete account: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await deleteIt(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  async function sendCode(error: Error) {
    rejects(requestAccountDeletionCodeAction, error);
    const { user, dialog } = await openDialog();
    await user.click(
      within(dialog).getByRole('button', { name: DELETE_ACCOUNT_CONFIRM_COPY.emailCode }),
    );
    await waitFor(() => expect(requestAccountDeletionCodeAction).toHaveBeenCalledTimes(1));
    return dialog;
  }

  it('the emailed code: says it could not be confirmed, stays on the password, and the link works again', async () => {
    const dialog = await sendCode(offline());
    await saysOnly(
      "We couldn't confirm that the code was sent. A code that arrives now will not work; ask for a new one.",
    );
    expect(
      within(dialog).getByRole('button', { name: DELETE_ACCOUNT_CONFIRM_COPY.emailCode }),
    ).toBeEnabled();
    expect(within(dialog).queryByLabelText(DELETE_ACCOUNT_CONFIRM_COPY.codeLabel)).toBeNull();
  });

  it('the emailed code: a page older than the server says nothing was changed', async () => {
    await sendCode(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('the emailed code: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await sendCode(signInRedirect());
    await saysNothing();
    expect(
      within(dialog).getByRole('button', { name: DELETE_ACCOUNT_CONFIRM_COPY.emailCode }),
    ).toBeEnabled();
  });
});

// ---------------------------------------------------------------- email

describe('Settings > Profile > Email when a request gets no answer', () => {
  const CURRENT = 'person@example.com';
  const WAITING = 'person.new@example.com';

  function waitingCard() {
    return render(
      <EmailSettingsCard
        email={CURRENT}
        pendingEmail={WAITING}
        sentAt={new Date(Date.now() - 5 * 60_000).toISOString()}
        expiresAt={new Date(Date.now() + 55 * 60_000).toISOString()}
        expired={false}
        startedHere
        justChanged={false}
      />,
    );
  }

  it('Cancel change: says it could not be confirmed and still shows the change as pending', async () => {
    rejects(cancelEmailChangeAction);
    waitingCard();
    await click('Cancel change');
    await click('Cancel change', screen.getByRole('dialog'));
    await saysOnly(reload('the email change was cancelled', 'whether it is still pending'));
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel change' }),
    ).toBeEnabled();
  });

  it('Cancel change: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(cancelEmailChangeAction, signInRedirect());
    waitingCard();
    await click('Cancel change');
    await click('Cancel change', screen.getByRole('dialog'));
    await saysNothing();
  });

  it('Resend verification: says it could not be confirmed, and the buttons work again', async () => {
    rejects(resendEmailChangeAction);
    waitingCard();
    await click('Resend verification');
    await saysOnly(reload('the verification links were sent again', 'when they were last sent'));
    expect(screen.getByRole('button', { name: 'Resend verification' })).toBeEnabled();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  it('Resend verification: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(resendEmailChangeAction, signInRedirect());
    waitingCard();
    await click('Resend verification');
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Resend verification' })).toBeEnabled();
  });

  async function request(error: Error) {
    rejects(requestEmailChangeAction, error);
    const user = userEvent.setup();
    render(
      <EmailSettingsCard
        email={CURRENT}
        pendingEmail={null}
        sentAt={null}
        expiresAt={null}
        expired={false}
        startedHere
        justChanged={false}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Change email' }));
    await user.type(screen.getByLabelText('New email'), WAITING);
    await user.type(screen.getByLabelText('Current password'), 'Typed-value-1');
    await user.click(screen.getByRole('button', { name: 'Send verification' }));
    await waitFor(() => expect(requestEmailChangeAction).toHaveBeenCalledTimes(1));
  }

  it('Send verification: says it could not be confirmed, and shows no change as pending', async () => {
    await request(offline());
    await saysOnly(reload('the email change was started', 'whether it is pending'));
    expect(screen.queryByText('Pending:')).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send verification' })).toBeEnabled(),
    );
  });

  it('Send verification: a redirect to sign-in says nothing and lets nothing escape', async () => {
    await request(signInRedirect());
    await saysNothing();
  });
});

// ---------------------------------------------------------------- authenticator

describe('Settings > Security > Authenticator app when a request gets no answer', () => {
  it('Set up: says the setup could not be confirmed, shows no secret, and the button works again', async () => {
    rejects(enrollFactorAction);
    render(<MfaEnrollment verifiedFactors={[]} policyRequired={false} />);
    await click('Set up authenticator app');
    await saysOnly(
      reload('the authenticator setup was started', 'whether an authenticator is set up'),
    );
    expect(screen.getByRole('button', { name: 'Set up authenticator app' })).toBeEnabled();
    expect(screen.queryByText(/Step 1/)).toBeNull();
  });

  it('Set up: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(enrollFactorAction, signInRedirect());
    render(<MfaEnrollment verifiedFactors={[]} policyRequired={false} />);
    await click('Set up authenticator app');
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Set up authenticator app' })).toBeEnabled();
  });

  async function verify(error: Error) {
    mocked(enrollFactorAction).mockResolvedValueOnce({
      ok: true,
      data: {
        factorId: 'f1',
        qrCode: 'data:image/svg+xml;utf8,made-up',
        secret: 'MADEUP',
        uri: '',
      },
    });
    rejects(verifyEnrollmentAction, error);
    render(<MfaEnrollment verifiedFactors={[]} policyRequired={false} />);
    await click('Set up authenticator app');
    fireEvent.change(screen.getByLabelText(/Step 2/), { target: { value: '123456' } });
    fireEvent.change(screen.getByLabelText(/Step 3/), { target: { value: 'Typed-value-1' } });
    await click(/Verify/);
  }

  it('Verify: says it could not be confirmed, never that two-factor is off, and the button works again', async () => {
    await verify(offline());
    await saysOnly(
      reload('the authenticator was turned on', 'whether two-factor authentication is on'),
    );
    expect(screen.queryByText('Two-factor authentication is off')).toBeNull();
    expect(screen.getByRole('button', { name: /Verify/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('Verify: a redirect to sign-in says nothing and lets nothing escape', async () => {
    await verify(signInRedirect());
    await saysNothing();
    expect(screen.getByRole('button', { name: /Verify/ })).toBeEnabled();
  });

  const FACTORS = [{ id: 'f1', status: 'verified' as const, friendlyName: 'Made-up phone' }];

  async function disable(error: Error) {
    rejects(unenrollFactorAction, error);
    render(<MfaEnrollment verifiedFactors={FACTORS} policyRequired={false} />);
    await click(/Disable/);
    const dialog = screen.getByRole('dialog');
    await click('Disable', dialog);
    return dialog;
  }

  const DISABLE_SENTENCE = reload(
    'the authenticator was turned off',
    'whether two-factor authentication is on',
  );
  /** The box that says two-factor authentication is on. */
  const onBox = () => screen.getByText('Two-factor authentication is on').parentElement!;

  it('Disable: says inside the question that it could not be confirmed, and then in the box that says two-factor is on', async () => {
    const dialog = await disable(offline());
    await saysOnly(DISABLE_SENTENCE);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(DISABLE_SENTENCE);
    expect(within(dialog).getByRole('button', { name: 'Disable' })).toBeEnabled();
    // Closed, the box that says "on" says it too: "on" is never shown alone.
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(onBox()).getByRole('alert')).toHaveTextContent(DISABLE_SENTENCE);
    expect(said()).toEqual([DISABLE_SENTENCE]);
    expect(screen.queryByText('Two-factor authentication is off')).toBeNull();
  });

  it('Disable: the question opened again starts with nothing said inside it, and the box still says it', async () => {
    const dialog = await disable(offline());
    await saysOnly(DISABLE_SENTENCE);
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click(/Disable/);
    const again = screen.getByRole('dialog');
    expect(within(again).queryByRole('alert')).toBeNull();
    await click('Cancel', again);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(onBox()).getByRole('alert')).toHaveTextContent(DISABLE_SENTENCE);
  });

  it('Disable: a later try that is refused clears the sentence in the question and leaves it on the box', async () => {
    const dialog = await disable(offline());
    await saysOnly(DISABLE_SENTENCE);
    mocked(unenrollFactorAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'Made-up refusal.' },
    });
    await click('Disable', dialog);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Made-up refusal.'));
    // The refusal answers this try only: the earlier try is still unconfirmed.
    expect(within(dialog).queryByRole('alert')).toBeNull();
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(DISABLE_SENTENCE)).toBeInTheDocument();
  });

  it('Disable: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await disable(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Disable' })).toBeEnabled();
  });
});

describe('Settings > Security > Organization MFA policy when Save gets no answer', () => {
  async function save(error: Error) {
    rejects(setOrgMfaPolicyAction, error);
    render(<MfaPolicyEditor current="optional" />);
    fireEvent.click(screen.getByRole('radio', { name: /Required for everyone/ }));
    await click('Save policy');
  }

  const POLICY_SENTENCE = reload('the MFA policy was saved', 'the policy');

  it('says in the editor that it could not be confirmed, keeps the choice as chosen and unsaved, and Save works again', async () => {
    await save(offline());
    await saysOnly(POLICY_SENTENCE);
    // In the editor, not a toast: it does not time out.
    expect(screen.getByRole('alert')).toHaveTextContent(POLICY_SENTENCE);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /Required for everyone/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save policy' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled();
  });

  it('Discard after it leaves the sentence beside the earlier policy', async () => {
    await save(offline());
    await saysOnly(POLICY_SENTENCE);
    await click('Discard');
    expect(screen.getByRole('radio', { name: /Optional/ })).toBeChecked();
    expect(screen.getByRole('alert')).toHaveTextContent(POLICY_SENTENCE);
  });

  it('a later save that is refused leaves the sentence in the editor', async () => {
    await save(offline());
    await saysOnly(POLICY_SENTENCE);
    mocked(setOrgMfaPolicyAction).mockResolvedValueOnce({
      ok: false,
      error: { code: 'forbidden', message: 'Made-up refusal.' },
    });
    await click('Save policy');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Made-up refusal.'));
    expect(screen.getByRole('alert')).toHaveTextContent(POLICY_SENTENCE);
  });

  it('a save that is answered takes the sentence away', async () => {
    await save(offline());
    await saysOnly(POLICY_SENTENCE);
    mocked(setOrgMfaPolicyAction).mockResolvedValueOnce({ ok: true, data: undefined });
    await click('Save policy');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('MFA policy updated.'));
    expect(screen.queryByText(POLICY_SENTENCE)).toBeNull();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await save(signInRedirect());
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Save policy' })).toBeEnabled();
  });
});

describe('Settings > Security > Recovery codes when Regenerate gets no answer', () => {
  async function regenerate(error: Error) {
    rejects(generateMfaRecoveryCodesAction, error);
    render(<MfaRecoveryCodes total={10} unused={7} />);
    await click('Regenerate codes');
    await click('Regenerate', screen.getByRole('dialog'));
  }

  const CODES_SENTENCE = CODES_UNCONFIRMED;

  it('says inside the question that new codes could not be confirmed, then on the card, and shows no codes', async () => {
    await regenerate(offline());
    await saysOnly(CODES_SENTENCE);
    // The question stays open with the sentence inside it.
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(CODES_SENTENCE);
    expect(within(dialog).getByRole('button', { name: 'Regenerate' })).toBeEnabled();
    expect(screen.queryByText('Save your recovery codes')).toBeNull();
    // Closed, the card still says it.
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(said()).toEqual([CODES_SENTENCE]);
    expect(screen.getByRole('button', { name: 'Regenerate codes' })).toBeEnabled();
  });

  it('the question opened again starts with nothing said inside it', async () => {
    await regenerate(offline());
    await saysOnly(CODES_SENTENCE);
    await click('Cancel', screen.getByRole('dialog'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click('Regenerate codes');
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('a page older than the server says nothing was changed', async () => {
    await regenerate(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await regenerate(signInRedirect());
    await saysNothing();
    expect(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Regenerate' }),
    ).toBeEnabled();
  });

  it('the first set: says the same, with no question to close', async () => {
    rejects(generateMfaRecoveryCodesAction);
    render(<MfaRecoveryCodes total={0} unused={0} />);
    await click('Generate codes');
    await saysOnly(CODES_UNCONFIRMED);
    expect(screen.getByRole('button', { name: 'Generate codes' })).toBeEnabled();
  });
});
