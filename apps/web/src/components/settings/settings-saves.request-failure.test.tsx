import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40, slice 5 (Settings): each of these set a busy state, awaited its Server
// Action with no catch and cleared the state only when the action answered. A
// call that got no answer (offline, a dropped connection, a server that failed
// before answering, a deploy that no longer has the action) left the control
// spinning or disabled for good and said nothing. Each now says what did not
// happen and is usable again.

const { refresh, push } = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
// The real unstable_rethrow is kept so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh, push }),
}));
vi.mock('next/image', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ src, alt }: { src: string; alt: string }) =>
      ReactModule.createElement('img', { src, alt }),
  };
});
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ data: {}, error: null })),
        getPublicUrl: () => ({ data: { publicUrl: 'https://files.example.test/new.png' } }),
      }),
    },
  }),
}));
vi.mock('@/server/actions/inventory-cleanup-settings', () => ({
  setAutoDeleteArchivedSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/auto-archive-settings', () => ({
  setAutoArchiveSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/auto-reorder-settings', () => ({
  setAutoReorderSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/restore-points', () => ({ createRestorePointAction: vi.fn() }));
vi.mock('@/server/actions/organization', () => ({
  renameOrganizationAction: vi.fn(),
  updateOrgTimezoneAction: vi.fn(),
  updateOrgPoTermsAction: vi.fn(),
}));
vi.mock('@/server/actions/planning-settings', () => ({ setPlanningParamsAction: vi.fn() }));
vi.mock('@/server/actions/po-approval-settings', () => ({
  setPoApprovalSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/profile', () => ({
  updateProfileNameAction: vi.fn(),
  setAvatarUrlAction: vi.fn(),
  setOrgLogoUrlAction: vi.fn(),
}));
vi.mock('@/server/actions/order-status-settings', () => ({
  setOrderStatusConfigAction: vi.fn(),
}));
vi.mock('@/server/actions/notification-preferences', () => ({
  updateNotificationPreferencesAction: vi.fn(),
}));
vi.mock('@/server/actions/digest', () => ({
  sendDigestPreviewAction: vi.fn(),
  setDigestPrefsAction: vi.fn(),
}));
vi.mock('@/server/actions/integration-endpoints', () => ({
  createIntegrationEndpointAction: vi.fn(),
  deleteIntegrationEndpointAction: vi.fn(),
  setIntegrationEndpointEnabledAction: vi.fn(),
  testIntegrationEndpointAction: vi.fn(),
}));
vi.mock('@/server/actions/embeddings', () => ({ backfillItemEmbeddingsAction: vi.fn() }));
vi.mock('@/server/actions/custom-fields', () => ({
  archiveCustomFieldAction: vi.fn(),
  createCustomFieldAction: vi.fn(),
  updateCustomFieldAction: vi.fn(),
}));
vi.mock('@/server/actions/module-settings', () => ({ setModuleEnabledAction: vi.fn() }));

import { toast } from 'sonner';

import type { CustomFieldDefinition } from '@stockpilot/core';

import { NOTIFICATION_PREF_KEYS, type NotificationPreferences } from '@/lib/notification-prefs';
import { setAutoArchiveSettingsAction } from '@/server/actions/auto-archive-settings';
import { setAutoReorderSettingsAction } from '@/server/actions/auto-reorder-settings';
import {
  archiveCustomFieldAction,
  createCustomFieldAction,
  updateCustomFieldAction,
} from '@/server/actions/custom-fields';
import { sendDigestPreviewAction, setDigestPrefsAction } from '@/server/actions/digest';
import { backfillItemEmbeddingsAction } from '@/server/actions/embeddings';
import { createIntegrationEndpointAction } from '@/server/actions/integration-endpoints';
import { setAutoDeleteArchivedSettingsAction } from '@/server/actions/inventory-cleanup-settings';
import { setModuleEnabledAction } from '@/server/actions/module-settings';
import { updateNotificationPreferencesAction } from '@/server/actions/notification-preferences';
import { setOrderStatusConfigAction } from '@/server/actions/order-status-settings';
import {
  renameOrganizationAction,
  updateOrgPoTermsAction,
  updateOrgTimezoneAction,
} from '@/server/actions/organization';
import { setPlanningParamsAction } from '@/server/actions/planning-settings';
import { setPoApprovalSettingsAction } from '@/server/actions/po-approval-settings';
import {
  setAvatarUrlAction,
  setOrgLogoUrlAction,
  updateProfileNameAction,
} from '@/server/actions/profile';
import { createRestorePointAction } from '@/server/actions/restore-points';
import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { ArchiveCleanupPanel } from './archive-cleanup-panel';
import { AutoArchivePanel } from './auto-archive-panel';
import { AutoReorderPanel } from './auto-reorder-panel';
import { AvatarUploader } from './avatar-uploader';
import { CreateRestorePointButton } from './create-restore-point-button';
import { CustomFieldsEditor } from './custom-fields-editor';
import { DigestControls } from './digest-controls';
import { EmbeddingsBackfillPanel } from './embeddings-backfill-panel';
import { ModuleToggles } from './module-toggles';
import { NotificationPreferencesForm } from './notification-preferences-form';
import { OrderStatusesEditor } from './order-statuses-editor';
import { OrgLogoUploader } from './org-logo-uploader';
import { OrgNameEditor } from './org-name-editor';
import { OrgTimezoneEditor } from './org-timezone-editor';
import { PlanningParamsPanel } from './planning-params-panel';
import { PoApprovalPanel } from './po-approval-panel';
import { PoTermsEditor } from './po-terms-editor';
import { ProfileNameEditor } from './profile-name-editor';
import { WebhooksPanel } from './webhooks-panel';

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

async function saidAsToast(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a Settings save that gets no answer says so, and Save works again', () => {
  interface Case {
    name: string;
    action: unknown;
    ui: () => React.ReactElement;
    /** Anything to type before the button is pressed. */
    prepare?: () => void;
    button: string | RegExp;
    sentence: string;
    /**
     * False where the button is not offered again straight away: the profile
     * name box goes back to the saved name once a save ends (as it does after
     * a refusal), so there is nothing to save until the name is typed again.
     */
    offeredAgain?: false;
  }
  const change = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  const cases: Case[] = [
    {
      name: 'Auto-delete archived items',
      action: setAutoDeleteArchivedSettingsAction,
      ui: () => (
        <ArchiveCleanupPanel
          initial={{ enabled: false, days: 90 }}
          archivedCount={0}
          windowedCounts={{}}
        />
      ),
      button: 'Save settings',
      sentence: retry('save the settings'),
    },
    {
      name: 'Automatic reordering',
      action: setAutoReorderSettingsAction,
      ui: () => (
        <AutoReorderPanel
          initial={{ enabled: false, mode: 'draft', maxAutoSendCents: null }}
          entitled
        />
      ),
      button: 'Save settings',
      sentence: retry('save the settings'),
    },
    {
      name: 'Create restore point (it may have been created)',
      action: createRestorePointAction,
      ui: () => <CreateRestorePointButton />,
      button: 'Create restore point',
      sentence: unconfirmed('the restore point was created', 'the list of restore points'),
    },
    {
      name: 'Organization name',
      action: renameOrganizationAction,
      ui: () => <OrgNameEditor current="Acme Supply" />,
      prepare: () => change('Name', 'Acme Supply West'),
      button: 'Save name',
      sentence: retry('save the name'),
    },
    {
      name: 'Organization timezone',
      action: updateOrgTimezoneAction,
      ui: () => <OrgTimezoneEditor current="Mars/Olympus" />,
      button: 'Save timezone',
      sentence: retry('save the timezone'),
    },
    {
      name: 'Planning settings',
      action: setPlanningParamsAction,
      ui: () => (
        <PlanningParamsPanel
          initial={{ leadTimeDays: 7, safetyMultiplier: 1.5, velocityWindowDays: 30 }}
        />
      ),
      button: 'Save settings',
      sentence: retry('save the settings'),
    },
    {
      name: 'PO approval threshold',
      action: setPoApprovalSettingsAction,
      ui: () => <PoApprovalPanel initialAmount={500} />,
      button: 'Save',
      sentence: retry('save the approval threshold'),
    },
    {
      name: 'Purchase order terms',
      action: updateOrgPoTermsAction,
      ui: () => <PoTermsEditor current={null} />,
      prepare: () => change('Terms text', 'Net 30 days.'),
      button: 'Save terms',
      sentence: retry('save the terms'),
    },
    {
      name: 'Profile name',
      action: updateProfileNameAction,
      ui: () => <ProfileNameEditor current="Pat Example" />,
      prepare: () => change('Full name', 'Pat Q. Example'),
      button: 'Save name',
      sentence: retry('save the name'),
      offeredAgain: false,
    },
    {
      name: 'Order status labels: Save changes',
      action: setOrderStatusConfigAction,
      ui: () => <OrderStatusesEditor initialConfig={null} />,
      button: 'Save changes',
      sentence: retry('save the order status labels'),
    },
    {
      name: 'Order status labels: Reset all to defaults',
      action: setOrderStatusConfigAction,
      ui: () => <OrderStatusesEditor initialConfig={null} />,
      button: 'Reset all to defaults',
      sentence: retry('reset the order statuses'),
    },
    {
      name: 'Send digest preview (it may have been sent)',
      action: sendDigestPreviewAction,
      ui: () => (
        <DigestControls
          initialOptIn
          initialSections={{ lowStock: true, openPos: true, cycleCounts: true }}
          scheduleLabel="Mondays at 7:00 AM PDT"
        />
      ),
      button: 'Send preview now',
      sentence: unconfirmed('the digest preview was sent', 'your inbox'),
    },
    {
      name: 'Remove avatar',
      action: setAvatarUrlAction,
      ui: () => (
        <AvatarUploader
          userId="user-1"
          initialUrl="https://files.example.test/old.png"
          fullName="Pat Example"
          email="pat@example.com"
        />
      ),
      button: 'Remove',
      sentence: retry('remove the avatar'),
    },
    {
      name: 'Remove organization logo',
      action: setOrgLogoUrlAction,
      ui: () => (
        <OrgLogoUploader organizationId="org-1" initialUrl="https://files.example.test/old.png" />
      ),
      button: 'Remove',
      sentence: retry('remove the logo'),
    },
  ];

  it.each(cases)('$name', async ({ action, ui, prepare, button, sentence, offeredAgain }) => {
    rejects(action);
    render(ui());
    prepare?.();
    await click(button);
    await saidAsToast(sentence);
    if (offeredAgain === false) {
      await waitFor(() =>
        expect(screen.getByRole('button', { name: button }).querySelector('svg')).toBeNull(),
      );
      return;
    }
    await waitFor(() => expect(screen.getByRole('button', { name: button })).toBeEnabled());
  });

  it('Auto-archive says it in the panel, where it says a refusal', async () => {
    rejects(setAutoArchiveSettingsAction);
    render(<AutoArchivePanel initial={{ enabled: true, dwellDays: 30 }} eligibleCount={0} />);
    await click('Save settings');
    expect(await screen.findByText(retry('save the settings'))).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeEnabled(),
    );
  });

  it('a page older than the server says to reload instead', async () => {
    rejects(renameOrganizationAction, outOfDate());
    render(<OrgNameEditor current="Acme Supply" />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Supply West' } });
    await click('Save name');
    await saidAsToast(
      "StockPilot was updated since this page was opened, so we couldn't save the name. Reload the page, then try again.",
    );
  });

  it('a redirect to sign-in says nothing and lets nothing escape', async () => {
    rejects(renameOrganizationAction, signInRedirect());
    render(<OrgNameEditor current="Acme Supply" />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme Supply West' } });
    await click('Save name');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
    expect(screen.getByRole('button', { name: 'Save name' })).toBeEnabled();
  });
});

describe('an upload whose save gets no answer', () => {
  const png = () => new File(['x'], 'photo.png', { type: 'image/png' });
  async function choose(container: HTMLElement) {
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [png()] } });
    });
  }

  it('the avatar says so and Upload works again', async () => {
    rejects(setAvatarUrlAction);
    const { container } = render(
      <AvatarUploader userId="user-1" initialUrl={null} fullName="Pat Example" email="p@e.test" />,
    );
    await choose(container);
    await saidAsToast(retry('upload the avatar'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toBeEnabled());
  });

  it('the organization logo says so and Upload works again', async () => {
    rejects(setOrgLogoUrlAction);
    const { container } = render(<OrgLogoUploader organizationId="org-1" initialUrl={null} />);
    await choose(container);
    await saidAsToast(retry('upload the logo'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Upload/ })).toBeEnabled());
  });
});

describe('a switch whose save gets no answer goes back and can be flipped again', () => {
  it('the weekly digest switch', async () => {
    rejects(setDigestPrefsAction);
    render(
      <DigestControls
        initialOptIn
        initialSections={{ lowStock: true, openPos: true, cycleCounts: true }}
        scheduleLabel="Mondays at 7:00 AM PDT"
      />,
    );
    const master = screen.getByRole('switch', { name: 'Toggle weekly digest' });
    await act(async () => {
      fireEvent.click(master);
    });
    await saidAsToast(retry('save the weekly digest setting'));
    expect(master).toHaveAttribute('aria-checked', 'true');
    expect(master).not.toHaveAttribute('aria-busy');
  });

  it('a digest section box', async () => {
    rejects(setDigestPrefsAction);
    render(
      <DigestControls
        initialOptIn
        initialSections={{ lowStock: true, openPos: true, cycleCounts: true }}
        scheduleLabel="Mondays at 7:00 AM PDT"
      />,
    );
    const box = screen.getByRole('checkbox', { name: /Open purchase orders/ });
    await act(async () => {
      fireEvent.click(box);
    });
    await saidAsToast(retry('save the weekly digest setting'));
    expect(box).toBeChecked();
    expect(box).not.toBeDisabled();
  });

  it('a notification switch', async () => {
    rejects(updateNotificationPreferencesAction);
    const initial = Object.fromEntries(
      NOTIFICATION_PREF_KEYS.map((key) => [key, true]),
    ) as unknown as NotificationPreferences;
    render(<NotificationPreferencesForm initial={initial} />);
    const first = screen.getAllByRole('switch')[0]!;
    await act(async () => {
      fireEvent.click(first);
    });
    await saidAsToast(retry('save the notification setting'));
    expect(first).toHaveAttribute('aria-checked', 'true');
    expect(first).not.toHaveAttribute('aria-busy');
  });

  it('a module switch, and the other switches unlock', async () => {
    rejects(setModuleEnabledAction);
    render(
      <ModuleToggles
        modules={[
          { id: 'inventory', title: 'Inventory', tier: 'core' },
          { id: 'rentals', title: 'Rentals', tier: 'optional' },
          { id: 'price_tracking', title: 'Price monitoring', tier: 'optional' },
        ]}
        enabledIds={['rentals']}
      />,
    );
    const rentals = screen.getByRole('switch', { name: 'Toggle Rentals' });
    await act(async () => {
      fireEvent.click(rentals);
    });
    await saidAsToast(retry('turn Rentals off'));
    expect(rentals).toHaveAttribute('aria-checked', 'true');
    expect(rentals).not.toHaveAttribute('aria-busy');
    expect(screen.getByRole('switch', { name: 'Toggle Price monitoring' })).not.toBeDisabled();
  });
});

describe('WebhooksPanel when Add endpoint gets no answer', () => {
  it('says to check the list before trying again, and keeps the form as typed', async () => {
    rejects(createIntegrationEndpointAction);
    render(<WebhooksPanel endpoints={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Add endpoint/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Webhook' }));
    fireEvent.change(screen.getByLabelText(/URL/), {
      target: { value: 'https://example.test/hook' },
    });
    const addButtons = screen.getAllByRole('button', { name: /Add endpoint/ });
    await act(async () => {
      fireEvent.click(addButtons[addButtons.length - 1]!);
    });
    await saidAsToast(unconfirmed('the endpoint was added', 'the list of endpoints'));
    expect(screen.getByLabelText(/URL/)).toHaveValue('https://example.test/hook');
    const again = screen.getAllByRole('button', { name: /Add endpoint/ });
    await waitFor(() => expect(again[again.length - 1]!).toBeEnabled());
  });
});

describe('EmbeddingsBackfillPanel when a batch gets no answer', () => {
  it('says so and stops the run, so it can be started again', async () => {
    rejects(backfillItemEmbeddingsAction);
    render(<EmbeddingsBackfillPanel initialRemaining={30} initialTotal={120} />);
    await click(/Start backfill/);
    await saidAsToast(retry('run the backfill'));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /Stop after current batch/ }),
      ).not.toBeInTheDocument(),
    );
  });
});

describe('CustomFieldsEditor when a request gets no answer', () => {
  const def = (id: string, label: string, sortOrder: number): CustomFieldDefinition => ({
    id,
    organizationId: 'org-1',
    entity: 'item',
    fieldKey: label.toLowerCase().replace(/\W+/g, '_'),
    label,
    fieldType: 'text',
    options: null,
    required: false,
    sortOrder,
    archived: false,
  });
  const two = () => [def('a', 'Warranty', 0), def('b', 'Voltage', 1)];

  it('an edit says it could not be saved, and the draft stays open', async () => {
    rejects(updateCustomFieldAction);
    render(<CustomFieldsEditor initialDefinitions={two()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Warranty' }));
    await click('Save changes');
    await saidAsToast(retry('save the field'));
    expect(screen.getByRole('heading', { name: 'Edit field' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  });

  it('a new field may have been added: it says to check the list first', async () => {
    rejects(createCustomFieldAction);
    render(<CustomFieldsEditor initialDefinitions={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Add field/ }));
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Warranty' } });
    fireEvent.change(screen.getByLabelText('Field key'), { target: { value: 'warranty' } });
    await click('Add field');
    await saidAsToast(unconfirmed('the field was added', 'the list of fields'));
    expect(screen.getByRole('heading', { name: 'New field' })).toBeInTheDocument();
  });

  it('archiving says it could not be archived, and the buttons work again', async () => {
    rejects(archiveCustomFieldAction);
    render(<CustomFieldsEditor initialDefinitions={[def('a', 'Warranty', 0)]} />);
    await click('Archive field');
    await saidAsToast(retry('archive the field'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Archive field' })).toBeEnabled(),
    );
  });

  it('a reorder says to reload the page to see the order', async () => {
    // One of the two saves lands and the other gets no answer.
    vi.mocked(updateCustomFieldAction)
      .mockResolvedValueOnce({ ok: true, data: { definition: def('a', 'Warranty', 1) } } as never)
      .mockRejectedValueOnce(offline());
    render(<CustomFieldsEditor initialDefinitions={two()} />);
    await click('Move Warranty down');
    await saidAsToast(
      "We couldn't confirm that the fields were reordered. Reload the page to see their order before trying again.",
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move Warranty down' })).toBeEnabled(),
    );
  });

  it('a reorder from a page older than the server says nothing was changed', async () => {
    vi.mocked(updateCustomFieldAction).mockRejectedValue(outOfDate());
    render(<CustomFieldsEditor initialDefinitions={two()} />);
    await click('Move Warranty down');
    await saidAsToast(
      'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
    );
    vi.mocked(updateCustomFieldAction).mockReset();
  });
});
