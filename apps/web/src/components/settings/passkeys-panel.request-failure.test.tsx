import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 10: the Passkeys panel's calls that finish a change. Finishing a
// setup and adding a passkey may have gone through when no answer comes back,
// so the panel says what could not be confirmed and to reload the page. The
// check that only asks the device for a passkey changes nothing, so it says
// to try again.

const refresh = vi.hoisted(() => vi.fn());
// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh }),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => true,
  startAuthentication: vi.fn(async () => ({ id: 'made-up-assertion' })),
  startRegistration: vi.fn(async () => ({ id: 'made-up-attestation' })),
}));
vi.mock('@/server/actions/mfa-recovery', () => ({
  generateMfaRecoveryCodesAction: vi.fn(),
  consumeMfaRecoveryCodeAction: vi.fn(),
}));
vi.mock('@/server/actions/passkeys', () => ({
  finishAddPasskeyAction: vi.fn(),
  finishPasskeySetupAction: vi.fn(),
  removePasskeyAction: vi.fn(),
  renamePasskeyAction: vi.fn(),
  startAddPasskeyAction: vi.fn(),
  startConfirmAddAction: vi.fn(),
  startPasskeySetupAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  consumeMfaRecoveryCodeAction,
  generateMfaRecoveryCodesAction,
} from '@/server/actions/mfa-recovery';
import {
  finishAddPasskeyAction,
  finishPasskeySetupAction,
  removePasskeyAction,
  startAddPasskeyAction,
  startConfirmAddAction,
  startPasskeySetupAction,
} from '@/server/actions/passkeys';
import type { PasskeysPanel as PanelData } from '@/server/security/passkeys';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { PASSKEYS_PANEL_WORDS } from './passkeys-copy';
import { PasskeysPanel } from './passkeys-panel';

const escaped = recordEscapedRejections();

const retry = (what: string) => `We couldn't ${what}. Check your connection and try again.`;
const reload = (what: string, see: string) =>
  `We couldn't confirm that ${what}. Reload the page to see ${see} before trying again.`;
const NOTHING_CHANGED =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';

const mocked = (action: unknown) => action as ReturnType<typeof vi.fn>;
const rejects = (action: unknown, error: Error = offline()) =>
  mocked(action).mockRejectedValueOnce(error);
const OPTIONS = { ok: true, data: { kind: 'options', optionsJSON: {}, challengeId: 'c-1' } };

const KEY = {
  id: 'p-1',
  name: 'Made-up laptop',
  createdAt: '2026-11-01T00:00:00Z',
  lastUsedAt: null,
  backedUp: true,
  unfinished: false,
};

function panel(extra: Partial<PanelData> = {}): PanelData {
  return {
    passkeys: [KEY],
    listOnly: null,
    canAdd: true,
    canFinish: false,
    atLimit: false,
    hasApp: true,
    proof: 'code',
    apps: [{ id: 'app-1', friendlyName: 'Made-up phone' }],
    phoneConfirmation: false,
    aal2: true,
    onlyMethodUnfinished: false,
    addBlocked: false,
    ...extra,
  } as PanelData;
}

async function click(name: string | RegExp, inside: HTMLElement = document.body) {
  await act(async () => {
    fireEvent.click(within(inside).getByRole('button', { name }));
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const alerts = () =>
  screen
    .queryAllByRole('alert')
    .map((el) => el.textContent ?? '')
    .filter((text) => text !== '');

async function saysOnly(sentence: string) {
  await waitFor(() => expect(alerts()).toEqual([sentence]));
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  await settle();
  expect(escaped).toEqual([]);
  expect(document.body.textContent).not.toContain('Failed to fetch');
}

async function saysNothing() {
  await settle();
  expect(alerts()).toEqual([]);
  expect(toast.error).not.toHaveBeenCalled();
  expect(escaped).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Passkeys > Finish when the request gets no answer', () => {
  const data = () => panel({ passkeys: [{ ...KEY, unfinished: true }], canFinish: true });

  async function finish(error: Error) {
    mocked(startPasskeySetupAction).mockResolvedValueOnce(OPTIONS);
    rejects(finishPasskeySetupAction, error);
    render(<PasskeysPanel data={data()} />);
    await click('Finish');
  }

  it('says the setup could not be confirmed, still shows it as not finished, and the buttons work again', async () => {
    await finish(offline());
    await saysOnly(reload("the passkey's setup was finished", 'your passkeys'));
    expect(screen.getByText(PASSKEYS_PANEL_WORDS.unfinished)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a page older than the server says nothing was changed', async () => {
    await finish(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await finish(signInRedirect());
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeEnabled();
  });

  it('the step before it, which changes nothing, keeps its own words', async () => {
    rejects(startPasskeySetupAction);
    render(<PasskeysPanel data={data()} />);
    await click('Finish');
    await saysOnly(PASSKEYS_PANEL_WORDS.noAnswer);
    expect(finishPasskeySetupAction).not.toHaveBeenCalled();
  });
});

/** Opens Add a passkey and walks to the proof step. */
async function toProof(data: PanelData) {
  render(<PasskeysPanel data={data} />);
  await click(PASSKEYS_PANEL_WORDS.add);
  const dialog = screen.getByRole('dialog');
  await click('Continue', dialog);
  return dialog;
}

/** From the proof step (a code or the password) to the press of Add. */
async function pressAdd(dialog: HTMLElement, data: PanelData) {
  const proof =
    data.proof === 'password'
      ? within(dialog).getByLabelText('Password')
      : within(dialog).getByLabelText('Authentication code');
  fireEvent.change(proof, {
    target: { value: data.proof === 'password' ? 'Typed-value-1' : '123456' },
  });
  await click('Continue', dialog);
  fireEvent.change(within(dialog).getByLabelText('Passkey name'), {
    target: { value: 'Made-up tablet' },
  });
  await click(PASSKEYS_PANEL_WORDS.add, dialog);
}

describe('Passkeys > Add a passkey when the last request gets no answer', () => {
  async function add(error: Error) {
    mocked(startAddPasskeyAction).mockResolvedValueOnce({
      ok: true,
      data: { optionsJSON: {}, challengeId: 'c-2' },
    });
    rejects(finishAddPasskeyAction, error);
    const data = panel();
    const dialog = await toProof(data);
    await pressAdd(dialog, data);
    return dialog;
  }

  it('says the passkey could not be confirmed, never that it was added, and the dialog can be closed', async () => {
    const dialog = await add(offline());
    await saysOnly(reload('the passkey was added', 'your passkeys'));
    expect(within(dialog).queryByText(PASSKEYS_PANEL_WORDS.done)).toBeNull();
    // Nothing is said about the device: whether it should keep the passkey is not known.
    expect(dialog.textContent).not.toContain(PASSKEYS_PANEL_WORDS.deviceKept);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(generateMfaRecoveryCodesAction).not.toHaveBeenCalled();
  });

  it('a page older than the server says nothing was changed', async () => {
    await add(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await add(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('the step before it keeps its own words', async () => {
    rejects(startAddPasskeyAction);
    const data = panel();
    const dialog = await toProof(data);
    await pressAdd(dialog, data);
    await saysOnly(PASSKEYS_PANEL_WORDS.noAnswer);
    expect(finishAddPasskeyAction).not.toHaveBeenCalled();
  });
});

describe('Passkeys > the first passkey when its recovery codes get no answer', () => {
  async function addFirst(error: Error) {
    mocked(startAddPasskeyAction).mockResolvedValueOnce({
      ok: true,
      data: { optionsJSON: {}, challengeId: 'c-3' },
    });
    mocked(finishAddPasskeyAction).mockResolvedValueOnce({
      ok: true,
      data: { firstPasskey: true },
    });
    rejects(generateMfaRecoveryCodesAction, error);
    const data = panel({ passkeys: [], proof: 'password', hasApp: false, apps: [] });
    const dialog = await toProof(data);
    await pressAdd(dialog, data);
    return dialog;
  }

  it('says the passkey was added (the server answered that) and that new codes could not be confirmed', async () => {
    const dialog = await addFirst(offline());
    await saysOnly(
      "We couldn't confirm that new recovery codes were made. Generate a new set and save it; codes you saved earlier may no longer work.",
    );
    expect(within(dialog).getByText(PASSKEYS_PANEL_WORDS.done)).toBeInTheDocument();
    expect(within(dialog).queryByText('Save your recovery codes')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeEnabled();
  });

  it('a page older than the server says nothing was changed', async () => {
    await addFirst(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    await addFirst(signInRedirect());
    await saysNothing();
  });
});

describe('Passkeys > Add a passkey when the passkey check cannot start', () => {
  async function prove(error: Error) {
    rejects(startConfirmAddAction, error);
    const dialog = await toProof(panel({ proof: 'passkey_or_code' }));
    await click('Continue', dialog);
    return dialog;
  }

  it('says so, stays on the same step, and Continue works again', async () => {
    const dialog = await prove(offline());
    await saysOnly(retry('start the passkey check'));
    expect(within(dialog).queryByLabelText('Passkey name')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await prove(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeEnabled();
  });
});

describe('Passkeys > Remove when the request gets no answer', () => {
  const SENTENCE = reload('the passkey was removed', 'your passkeys');

  async function remove(error: Error) {
    rejects(removePasskeyAction, error);
    render(<PasskeysPanel data={panel()} />);
    await click('Remove');
    const dialog = screen.getByRole('dialog');
    await click('Remove', dialog);
    return dialog;
  }

  it('says inside the question that it could not be confirmed, and the passkey is still listed', async () => {
    const dialog = await remove(offline());
    await saysOnly(SENTENCE);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(SENTENCE);
    expect(within(dialog).getByRole('button', { name: 'Remove' })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
    // Closed, the panel still says it, by the passkey that is still listed.
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(alerts()).toEqual([SENTENCE]);
    expect(screen.getByText('Made-up laptop')).toBeInTheDocument();
  });

  it('the question opened again starts with nothing said inside it', async () => {
    const dialog = await remove(offline());
    await saysOnly(SENTENCE);
    await click('Cancel', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click('Remove');
    expect(within(screen.getByRole('dialog')).queryByText(SENTENCE)).toBeNull();
    expect(alerts()).toEqual([]);
  });

  it('a page older than the server says nothing was changed', async () => {
    await remove(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await remove(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Remove' })).toBeEnabled();
  });
});

describe('Passkeys > Use a recovery code when the request gets no answer', () => {
  async function useCode(error: Error) {
    rejects(consumeMfaRecoveryCodeAction, error);
    render(
      <PasskeysPanel
        data={panel({
          passkeys: [{ ...KEY, unfinished: true }],
          aal2: false,
          onlyMethodUnfinished: true,
          canAdd: false,
        })}
      />,
    );
    await click(PASSKEYS_PANEL_WORDS.useRecoveryCode);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Recovery code'), {
      target: { value: 'MADE-UP-CODE' },
    });
    fireEvent.change(within(dialog).getByLabelText('Your password'), {
      target: { value: 'Typed-value-1' },
    });
    await click('Use recovery code', dialog);
    return dialog;
  }

  it('says inside the dialog that it could not be confirmed, and the button works again', async () => {
    const dialog = await useCode(offline());
    await saysOnly(reload('the recovery code was used', 'your sign-in methods'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Use recovery code' })).toBeEnabled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a page older than the server says nothing was changed', async () => {
    await useCode(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await useCode(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Use recovery code' })).toBeEnabled();
  });
});
