import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 8 (Settings, the calls slice 5 left): none of these has a busy
// flag of its own that stuck, so the scanner did not list them. Each awaited
// its Server Action with no catch, so a call that got no answer (offline, a
// dropped connection, a server that failed before answering, a deploy that no
// longer has the action) said nothing at all. Each now says what did not
// happen, in one sentence, and its button works again.

const { refresh, push } = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh, push }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/dashboard-settings', () => ({ setDashboardLayoutAction: vi.fn() }));
vi.mock('@/server/actions/nav-settings', () => ({ setNavOverridesAction: vi.fn() }));
vi.mock('@/server/actions/industry-pack', () => ({ applyIndustryPackAction: vi.fn() }));
vi.mock('@/server/actions/organization', () => ({ updateTerminologyAction: vi.fn() }));
vi.mock('@/server/actions/integration-endpoints', () => ({
  createIntegrationEndpointAction: vi.fn(),
  deleteIntegrationEndpointAction: vi.fn(),
  setIntegrationEndpointEnabledAction: vi.fn(),
  testIntegrationEndpointAction: vi.fn(),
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
  replaySyncAction,
  saveAccountMappingAction,
  saveIntacctSettingsAction,
} from '@/server/actions/connections';
import { setDashboardLayoutAction } from '@/server/actions/dashboard-settings';
import { applyIndustryPackAction } from '@/server/actions/industry-pack';
import {
  deleteIntegrationEndpointAction,
  setIntegrationEndpointEnabledAction,
  testIntegrationEndpointAction,
} from '@/server/actions/integration-endpoints';
import { setNavOverridesAction } from '@/server/actions/nav-settings';
import { updateTerminologyAction } from '@/server/actions/organization';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { DashboardCustomizer } from './dashboard-customizer';
import { IndustryPacks } from './industry-packs';
import { IntegrationsPanel, type FailedSyncRow } from './integrations-panel';
import { NavCustomizer } from './nav-customizer';
import { SageIntacctCard } from './sage-intacct-card';
import { TerminologyEditor } from './terminology-editor';
import { WebhooksPanel, type PanelEndpoint } from './webhooks-panel';

const escaped = recordEscapedRejections();

const retry = (what: string) => `We couldn't ${what}. Check your connection and try again.`;
const unconfirmed = (what: string, check: string) =>
  `We couldn't confirm that ${what}. Check ${check} before trying again.`;

/** The mocked action, typed loosely: only what it rejects with matters here. */
const rejects = (action: unknown, error: Error = offline()) =>
  (action as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);

async function click(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

/** A timer turn, so a rejection nothing handled has been reported. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function saidAsToast(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  await settle();
  expect(escaped).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
});

const WIDGETS = [
  { id: 'made-up-a', title: 'Made-up widget A' },
  { id: 'made-up-b', title: 'Made-up widget B' },
];

function dashboard() {
  return render(<DashboardCustomizer widgets={WIDGETS} initialLayout={null} />);
}

describe('Settings > Dashboard when Save changes gets no answer', () => {
  it('says so, keeps the layout as arranged, and Save works again', async () => {
    rejects(setDashboardLayoutAction);
    dashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Made-up widget A' }));
    await click('Save changes');
    await saidAsToast(retry('save the dashboard'));
    // What was arranged is still on screen, to be saved again.
    expect(screen.getByRole('button', { name: 'Show Made-up widget A' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('a page older than the server is told to reload', async () => {
    rejects(setDashboardLayoutAction, outOfDate());
    dashboard();
    await click('Save changes');
    await saidAsToast(
      "StockPilot was updated since this page was opened, so we couldn't save the dashboard. Reload the page, then try again.",
    );
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(setDashboardLayoutAction, signInRedirect());
    dashboard();
    await click('Save changes');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Navigation when Save changes gets no answer', () => {
  const base = [
    {
      section: 'overview' as const,
      items: [{ href: '/dashboard', label: 'Made-up home', iconName: 'Home' }],
    },
  ];

  it('says so and Save works again', async () => {
    rejects(setNavOverridesAction);
    render(<NavCustomizer baseSections={base as never} initialOverrides={null} />);
    await click('Save changes');
    await saidAsToast(retry('save the navigation'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(setNavOverridesAction, signInRedirect());
    render(<NavCustomizer baseSections={base as never} initialOverrides={null} />);
    await click('Save changes');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Industry when Set up gets no answer', () => {
  const presets = [
    { id: 'charter_school' as const, label: 'Made-up schools', blurb: 'A made-up setup.' },
    { id: 'distribution' as const, label: 'Made-up distribution', blurb: 'Another one.' },
  ];

  it('says so, leaves the question open, and marks no other setup as active', async () => {
    rejects(applyIndustryPackAction);
    render(<IndustryPacks presets={presets} activePack="charter_school" />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up as this' }));
    await click('Set up');
    await saidAsToast(retry('apply this setup'));
    // The question stays, so Set up can be pressed again.
    expect(screen.getByRole('button', { name: 'Set up' })).toBeEnabled();
    expect(screen.getAllByText('Active')).toHaveLength(1);
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(applyIndustryPackAction, signInRedirect());
    render(<IndustryPacks presets={presets} activePack="charter_school" />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up as this' }));
    await click('Set up');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Terminology when Save labels gets no answer', () => {
  const labels = {
    charter_singular: 'Charter',
    charter_plural: 'Charters',
    warehouse_singular: 'Warehouse',
    warehouse_plural: 'Warehouses',
  };

  function edit() {
    render(<TerminologyEditor current={labels} defaults={labels} />);
    fireEvent.change(screen.getByLabelText('Charter (singular)'), {
      target: { value: 'Region' },
    });
  }

  it('says so, keeps what was typed, and Save works again', async () => {
    rejects(updateTerminologyAction);
    edit();
    await click('Save labels');
    await saidAsToast(retry('save the labels'));
    expect(screen.getByLabelText('Charter (singular)')).toHaveValue('Region');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save labels' })).toBeEnabled());
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(updateTerminologyAction, signInRedirect());
    edit();
    await click('Save labels');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Webhooks when a row button gets no answer', () => {
  const endpoint = (over: Partial<PanelEndpoint> = {}): PanelEndpoint => ({
    id: 'ep-1',
    type: 'slack',
    url: 'https://hooks.example.test/made-up',
    eventTypes: ['order.created'],
    enabled: true,
    description: 'made-up alerts',
    lastDeliveryAt: null,
    lastStatus: null,
    hasSecret: false,
    ...over,
  });

  it('Send test says the test may have been sent', async () => {
    rejects(testIntegrationEndpointAction);
    render(<WebhooksPanel endpoints={[endpoint()]} />);
    await click('Send test to Slack endpoint made-up alerts');
    await saidAsToast(unconfirmed('the test was sent', 'the destination'));
  });

  it('Disable says the endpoint may have been disabled, and the button works again', async () => {
    rejects(setIntegrationEndpointEnabledAction);
    render(<WebhooksPanel endpoints={[endpoint()]} />);
    await click('Disable');
    await saidAsToast(unconfirmed('the endpoint was disabled', 'the list of endpoints'));
    expect(setIntegrationEndpointEnabledAction).toHaveBeenCalledWith('ep-1', false);
    expect(screen.getByRole('button', { name: 'Disable' })).toBeEnabled();
  });

  it('Enable says the endpoint may have been enabled', async () => {
    rejects(setIntegrationEndpointEnabledAction);
    render(<WebhooksPanel endpoints={[endpoint({ enabled: false })]} />);
    await click('Enable');
    await saidAsToast(unconfirmed('the endpoint was enabled', 'the list of endpoints'));
    expect(setIntegrationEndpointEnabledAction).toHaveBeenCalledWith('ep-1', true);
  });

  it('Delete says so and keeps the row', async () => {
    window.confirm = vi.fn(() => true);
    rejects(deleteIntegrationEndpointAction);
    render(<WebhooksPanel endpoints={[endpoint()]} />);
    await click('Delete Slack endpoint made-up alerts');
    await saidAsToast(retry('delete the endpoint'));
    expect(screen.getByText('https://hooks.example.test/made-up')).toBeInTheDocument();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    window.confirm = vi.fn(() => true);
    rejects(testIntegrationEndpointAction, signInRedirect());
    rejects(setIntegrationEndpointEnabledAction, signInRedirect());
    rejects(deleteIntegrationEndpointAction, signInRedirect());
    render(<WebhooksPanel endpoints={[endpoint()]} />);
    await click('Send test to Slack endpoint made-up alerts');
    await click('Disable');
    await click('Delete Slack endpoint made-up alerts');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Integrations (QuickBooks) when a request gets no answer', () => {
  const failed: FailedSyncRow = {
    id: 'f1',
    topic: 'receipt.posted',
    status: 'dead',
    attempts: 5,
    externalId: null,
    lastError: 'Made-up failure',
    nextAttemptAt: null,
    completedAt: null,
    createdAt: '2026-10-04T18:45:00.000Z',
    updatedAt: '2026-10-04T18:45:00.000Z',
  };

  function panel() {
    return render(
      <IntegrationsPanel
        status="active"
        externalAccountId="made-up company"
        lastConnectedAt={null}
        lastSyncedAt={null}
        lastError={null}
        accountIds={{ billExpense: '54' }}
        health={[]}
        failedSyncs={[failed]}
      />,
    );
  }

  it('Save mapping says so, keeps what was typed, and works again', async () => {
    rejects(saveAccountMappingAction);
    panel();
    fireEvent.change(screen.getByLabelText('Expense account ID'), { target: { value: '61' } });
    await click('Save mapping');
    await saidAsToast(retry('save the account mapping'));
    expect(screen.getByLabelText('Expense account ID')).toHaveValue('61');
    expect(screen.getByRole('button', { name: 'Save mapping' })).toBeEnabled();
  });

  it('Replay says the export may have been re-queued, and does not mark it re-queued', async () => {
    rejects(replaySyncAction);
    panel();
    await click('Replay');
    await saidAsToast(unconfirmed('the export was re-queued', 'the failed exports'));
    expect(screen.getByRole('button', { name: 'Replay' })).toBeEnabled();
    expect(screen.queryByText('Re-queued')).not.toBeInTheDocument();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(saveAccountMappingAction, signInRedirect());
    rejects(replaySyncAction, signInRedirect());
    panel();
    await click('Save mapping');
    await click('Replay');
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});

describe('Settings > Integrations (Sage Intacct) when Save settings gets no answer', () => {
  function card() {
    return render(
      <SageIntacctCard
        status="active"
        externalAccountId="MADE-UP-CO"
        lastConnectedAt={null}
        lastError={null}
        credentialsConfigured
        warehouses={[]}
        settings={{ journalSymbol: 'GJ' }}
      />,
    );
  }

  it('says so and Save works again', async () => {
    rejects(saveIntacctSettingsAction);
    card();
    await click(/^Save/);
    await saidAsToast(retry('save the Sage Intacct settings'));
    expect(screen.getByRole('button', { name: /^Save/ })).toBeEnabled();
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(saveIntacctSettingsAction, signInRedirect());
    card();
    await click(/^Save/);
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });
});
