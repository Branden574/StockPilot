import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 10 (Settings > Integrations, the calls that handle a stored
// credential): connecting and disconnecting QuickBooks, Sage Intacct and
// EasyPost, and the Sage Intacct import. Each awaited its Server Action with
// no catch, so a call that got no answer said nothing. Each may have gone
// through, so each says what could not be confirmed and where to look, and
// the card keeps showing what the server last confirmed.

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/connections', () => ({
  beginConnectAction: vi.fn(),
  connectEasyPostAction: vi.fn(),
  disconnectAction: vi.fn(),
  disconnectEasyPostAction: vi.fn(),
  replaySyncAction: vi.fn(),
  saveAccountMappingAction: vi.fn(),
  saveIntacctSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/intacct-import', () => ({ importFromIntacctAction: vi.fn() }));

import { toast } from 'sonner';

import {
  beginConnectAction,
  connectEasyPostAction,
  disconnectAction,
  disconnectEasyPostAction,
} from '@/server/actions/connections';
import { importFromIntacctAction } from '@/server/actions/intacct-import';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { IntegrationsPanel, type EasyPostPanelProps } from './integrations-panel';
import { SageIntacctCard } from './sage-intacct-card';

const escaped = recordEscapedRejections();

const unconfirmed = (what: string, check: string) =>
  `We couldn't confirm that ${what}. Check ${check} before trying again.`;
const reload = (what: string, see: string) =>
  `We couldn't confirm that ${what}. Reload the page to see ${see} before trying again.`;
const NOTHING_CHANGED =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';

const rejects = (action: unknown, error: Error = offline()) =>
  (action as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);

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

/** Every sentence on screen as an alert, and every one raised as an error toast. */
function said(): string[] {
  return [
    ...screen.queryAllByRole('alert').map((el) => el.textContent ?? ''),
    ...vi.mocked(toast.error).mock.calls.map((call) => String(call[0])),
  ].filter((text) => text !== '');
}

async function saysOnly(sentence: string) {
  await waitFor(() => expect(said()).toEqual([sentence]));
  expect(toast.success).not.toHaveBeenCalled();
  await settle();
  expect(escaped).toEqual([]);
  expect(document.body.textContent).not.toContain('Failed to fetch');
}

async function saysNothing() {
  await settle();
  expect(said()).toEqual([]);
  expect(toast.success).not.toHaveBeenCalled();
  expect(escaped).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

function quickBooks(status: 'active' | null, easyPost: EasyPostPanelProps | null = null) {
  return render(
    <IntegrationsPanel
      showQuickBooks={easyPost === null}
      status={status}
      externalAccountId={status ? '9130 0000 0001' : null}
      lastConnectedAt={null}
      lastSyncedAt={null}
      lastError={null}
      accountIds={{}}
      health={[]}
      easyPost={easyPost}
    />,
  );
}

describe('Settings > Integrations > QuickBooks when a request gets no answer', () => {
  it('Connect: says it could not be confirmed, and the button works again', async () => {
    rejects(beginConnectAction);
    quickBooks(null);
    await click('Connect QuickBooks');
    await saysOnly(reload('the connection to QuickBooks was started', 'the connection'));
    expect(screen.getByRole('button', { name: 'Connect QuickBooks' })).toBeEnabled();
  });

  it('Connect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(beginConnectAction, signInRedirect());
    quickBooks(null);
    await click('Connect QuickBooks');
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Connect QuickBooks' })).toBeEnabled();
  });

  async function disconnect(error: Error) {
    rejects(disconnectAction, error);
    quickBooks('active');
    await click('Disconnect');
    const dialog = screen.getByRole('dialog');
    await click('Disconnect', dialog);
    return dialog;
  }

  it('Disconnect: says inside the question that it could not be confirmed, and is not shown as disconnected', async () => {
    const dialog = await disconnect(offline());
    await saysOnly(reload('QuickBooks was disconnected', 'the connection'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('Disconnected')).toBeNull();
  });

  it('Disconnect: a page older than the server says nothing was changed', async () => {
    await disconnect(outOfDate());
    await saysOnly(NOTHING_CHANGED);
  });

  it('Disconnect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await disconnect(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });
});

describe('Settings > Integrations > EasyPost when a request gets no answer', () => {
  const OFF: EasyPostPanelProps = {
    status: null,
    mode: null,
    lastConnectedAt: null,
    lastError: null,
  };
  const ON: EasyPostPanelProps = {
    status: 'active',
    mode: 'test',
    lastConnectedAt: null,
    lastError: null,
  };

  async function connect(error: Error) {
    rejects(connectEasyPostAction, error);
    quickBooks(null, OFF);
    fireEvent.change(screen.getByLabelText('EasyPost API key'), {
      target: { value: 'made-up-value' },
    });
    await click('Connect EasyPost');
  }

  it('Connect: says on the card that it could not be confirmed, and the button works again', async () => {
    await connect(offline());
    await saysOnly(reload('EasyPost was connected', 'the connection'));
    // On the card, not a toast: it stays next to the form until the page is read again.
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Connected')).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect EasyPost' })).toBeEnabled();
  });

  it('Connect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    await connect(signInRedirect());
    await saysNothing();
    expect(screen.getByRole('button', { name: 'Connect EasyPost' })).toBeEnabled();
  });

  async function disconnect(error: Error) {
    rejects(disconnectEasyPostAction, error);
    quickBooks(null, ON);
    await click('Disconnect');
    const dialog = screen.getByRole('dialog');
    await click('Disconnect', dialog);
    return dialog;
  }

  it('Disconnect: says inside the question that it could not be confirmed, and is not shown as disconnected', async () => {
    const dialog = await disconnect(offline());
    await saysOnly(reload('EasyPost was disconnected', 'the connection'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
    expect(screen.getByText('Connected')).toBeInTheDocument();
  });

  it('Disconnect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await disconnect(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });
});

function intacct(status: 'active' | null) {
  return render(
    <SageIntacctCard
      status={status}
      externalAccountId={status ? 'MADE-UP-CO' : null}
      lastConnectedAt={null}
      lastError={null}
      credentialsConfigured
      warehouses={[{ id: 'w1', name: 'Made-up warehouse' }]}
      settings={{}}
    />,
  );
}

describe('Settings > Integrations > Sage Intacct when a request gets no answer', () => {
  it('Connect: says it could not be confirmed, and the button works again', async () => {
    rejects(beginConnectAction);
    intacct(null);
    await click('Connect Sage Intacct');
    await saysOnly(reload('the connection to Sage Intacct was started', 'the connection'));
    expect(screen.getByRole('button', { name: 'Connect Sage Intacct' })).toBeEnabled();
  });

  it('Connect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(beginConnectAction, signInRedirect());
    intacct(null);
    await click('Connect Sage Intacct');
    await saysNothing();
  });

  async function disconnect(error: Error) {
    rejects(disconnectAction, error);
    intacct('active');
    await click('Disconnect');
    const dialog = screen.getByRole('dialog');
    await click('Disconnect', dialog);
    return dialog;
  }

  it('Disconnect: says inside the question that it could not be confirmed, and is not shown as disconnected', async () => {
    const dialog = await disconnect(offline());
    await saysOnly(reload('Sage Intacct was disconnected', 'the connection'));
    expect(within(dialog).getByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
    expect(screen.getByText('Connected')).toBeInTheDocument();
  });

  it('Disconnect: a redirect to sign-in says nothing and lets nothing escape', async () => {
    const dialog = await disconnect(signInRedirect());
    await saysNothing();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });

  it('Import: says it could not be confirmed and where to look, shows no result, and the button works again', async () => {
    rejects(importFromIntacctAction);
    intacct('active');
    await click('Import items from Intacct');
    await saysOnly(unconfirmed('the items were imported', 'the items list'));
    expect(screen.queryByText(/Scanned/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Import items from Intacct' })).toBeEnabled();
  });

  it('Import: a page older than the server says nothing was changed', async () => {
    rejects(importFromIntacctAction, outOfDate());
    intacct('active');
    await click('Import items from Intacct');
    await saysOnly(NOTHING_CHANGED);
  });

  it('Import: a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(importFromIntacctAction, signInRedirect());
    intacct('active');
    await click('Import items from Intacct');
    await saysNothing();
  });
});
