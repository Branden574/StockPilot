import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

// Settings > Integrations hosts two cards: QuickBooks and Sage Intacct (the
// integrations module, Manage integrations) and EasyPost (the shipping module,
// Manage shipping). Whenever a card shows, the page loads the dead-letter view
// of failed exports (ConnectionsService.listFailedSyncs, run here for real).
// Its gate picked the key to assert by the STATIC role and asserted it on the
// effective set, so with both modules on it refused a manager given Manage
// shipping and an admin whose Manage integrations was taken away, and the page
// crashed for both instead of showing the EasyPost card (docket S27).

const ctxHolder = vi.hoisted(() => ({
  role: 'manager' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  permissions: new Set<string>(),
  modules: new Set<string>(['integrations', 'shipping']),
  client: null as unknown,
}));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'user-1',
    role: ctxHolder.role,
    permissions: ctxHolder.permissions,
  })),
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (moduleId: string) => ({
    enabled: ctxHolder.modules.has(moduleId),
    canManage: false,
  })),
}));
vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ...actual,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'user-1',
      role: ctxHolder.role,
      permissions: ctxHolder.permissions,
      supabase: ctxHolder.client,
      mfaRequired: false,
      mfaSatisfied: true,
      mfaEnrolled: false,
      enabledModules: new Set(ctxHolder.modules),
    })),
  };
});
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(async () => ctxHolder.client) }));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ writableIds: [] })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
}));
vi.mock('@/server/services/integration-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/integration-events')>()),
  IntegrationEndpointsService: { forCurrentUser: async () => ({ list: async () => [] }) },
}));
vi.mock('@/server/services/api-keys', () => ({
  ApiKeysService: { forCurrentUser: async () => ({ list: async () => [] }) },
}));
vi.mock('@/components/settings/settings-nav', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  SettingsPanel: ({ title }: { title: string }) => <section>{title}</section>,
}));
vi.mock('@/components/settings/integrations-panel', () => ({
  IntegrationsPanel: (props: {
    showQuickBooks: boolean;
    easyPost: object | null;
    failedSyncs: unknown[] | null;
  }) => (
    <div
      data-testid="integrations-panel"
      data-quickbooks={props.showQuickBooks ? 'shown' : 'hidden'}
      data-easypost={props.easyPost ? 'shown' : 'hidden'}
      data-failed-syncs={
        props.failedSyncs === null ? 'not loaded' : String(props.failedSyncs.length)
      }
    />
  ),
}));
vi.mock('@/components/settings/sage-intacct-card', () => ({
  SageIntacctCard: () => <div data-testid="sage-intacct-card" />,
}));
vi.mock('@/components/settings/webhooks-panel', () => ({
  WebhooksPanel: () => <div data-testid="webhooks-panel" />,
}));
vi.mock('@/components/settings/api-keys-panel', () => ({
  ApiKeysPanel: () => <div data-testid="api-keys-panel" />,
}));

import IntegrationsSettingsPage from './page';

/** The organization's rows, as the member's own client reads them. */
function database() {
  return makeSupabaseStub({
    'org_connections.select': {
      data: [
        { id: 'conn-qbo', provider_id: 'quickbooks', status: 'active', settings: {} },
        { id: 'conn-ep', provider_id: 'easypost', status: 'active', settings: { mode: 'test' } },
      ],
      error: null,
    },
    'connection_sync_log.select': {
      data: [
        {
          id: 'sync-1',
          topic: 'purchase_order.ordered',
          status: 'dead',
          attempts: 8,
          created_at: '2026-10-01T00:00:00Z',
        },
      ],
      error: null,
    },
    'organization_modules.select': { data: [{ enabled: true }], error: null },
  }).client;
}

function as(role: typeof ctxHolder.role, permissions: string[]) {
  ctxHolder.role = role;
  ctxHolder.permissions = new Set(permissions);
}

const panel = () => screen.getByTestId('integrations-panel');

/** The page's props: what the address carries back from an accounting connection. */
const returnedWith = (query: {
  error?: string | string[];
  provider?: string | string[];
  connected?: string | string[];
}) => ({
  searchParams: Promise.resolve(query),
});
const noReturn = () => returnedWith({});

beforeEach(() => {
  vi.clearAllMocks();
  ctxHolder.modules = new Set(['integrations', 'shipping']);
  ctxHolder.client = database();
});

describe('Settings > Integrations with both modules on', () => {
  it('a manager given only Manage shipping gets the EasyPost card and the dead-letter view', async () => {
    as('manager', ['shipping:manage']);
    render(await IntegrationsSettingsPage(noReturn()));
    expect(panel()).toHaveAttribute('data-easypost', 'shown');
    expect(panel()).toHaveAttribute('data-quickbooks', 'hidden');
    expect(panel()).toHaveAttribute('data-failed-syncs', '1');
    expect(screen.queryByTestId('webhooks-panel')).toBeNull();
  });

  it('an admin whose Manage integrations was taken away gets the EasyPost card; with both keys, both cards (unchanged)', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    const { unmount } = render(await IntegrationsSettingsPage(noReturn()));
    expect(panel()).toHaveAttribute('data-quickbooks', 'shown');
    expect(panel()).toHaveAttribute('data-easypost', 'shown');
    expect(panel()).toHaveAttribute('data-failed-syncs', '1');
    expect(screen.getByTestId('webhooks-panel')).toBeInTheDocument();
    unmount();

    as('admin', ['shipping:manage']);
    render(await IntegrationsSettingsPage(noReturn()));
    expect(panel()).toHaveAttribute('data-quickbooks', 'hidden');
    expect(panel()).toHaveAttribute('data-easypost', 'shown');
    expect(panel()).toHaveAttribute('data-failed-syncs', '1');
    expect(screen.queryByTestId('webhooks-panel')).toBeNull();
  });
});

// An accounting connection that was refused comes back here with
// ?error=forbidden (api/integrations/{quickbooks,sage_intacct}/callback). The
// page says why, and where to go, to the people the accounting cards show to.
describe('Settings > Integrations after a refused accounting connection', () => {
  // True of every reason the callbacks answer forbidden for, and says what to
  // do when an authenticator is the reason.
  const SENTENCE =
    'The connection was not finished because your access could not be confirmed. If your organization requires an authenticator, set one up in Settings > Security, then connect again.';

  it('error=forbidden: says the access could not be confirmed and points to Settings > Security', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ error: 'forbidden' })));
    const line = screen.getByRole('status');
    expect(line.textContent?.replace(/\s+/g, ' ').trim()).toBe(SENTENCE);
    expect(screen.getByRole('link', { name: 'Settings > Security' })).toHaveAttribute(
      'href',
      '/dashboard/settings/security',
    );
  });

  it('says nothing with no error, with another code, or with the code given twice', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    // Re-pinned by S35: connect_failed and connected= now have their own sentences (below).
    for (const query of [{}, { error: 'not_a_code' }, { error: 'invalid_state', provider: 'not_a_provider' }, { connected: 'not_a_provider' }]) {
      const { unmount } = render(await IntegrationsSettingsPage(returnedWith(query)));
      expect(screen.queryByRole('status'), JSON.stringify(query)).toBeNull();
      unmount();
    }
    const { unmount } = render(
      await IntegrationsSettingsPage(returnedWith({ error: ['forbidden', 'forbidden'] })),
    );
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
  });

  it('says nothing to someone the accounting cards do not show to', async () => {
    as('manager', ['shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ error: 'forbidden' })));
    expect(panel()).toHaveAttribute('data-quickbooks', 'hidden');
    expect(screen.queryByRole('status')).toBeNull();
  });
});

// Every outcome of an accounting sign-in is said on this page, in fixed words
// (lib/integrations/connect-notices.ts), and only to the people the accounting
// cards show to.
describe('Settings > Integrations says how an accounting connection ended', () => {
  it('?connected=quickbooks: says QuickBooks is connected, as a status', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ connected: 'quickbooks' })));
    expect(screen.getByRole('status').textContent).toBe('QuickBooks is connected.');
  });

  it.each([
    ['expired_state', 'QuickBooks was not connected: more than 30 minutes passed after the connection was started. Start again from the QuickBooks card.'],
    ['invalid_state', 'QuickBooks was not connected: this sign-in does not match a connection you started in this browser, or it was already used. Start again from the QuickBooks card.'],
    ['connect_failed', 'QuickBooks did not finish connecting. Start again from the QuickBooks card.'],
    ['access_denied', 'QuickBooks was not connected: the QuickBooks sign-in was cancelled or did not allow access. You can start again from the QuickBooks card.'],
    ['invalid_request', 'QuickBooks was not connected: the QuickBooks sign-in came back incomplete. Start again from the QuickBooks card.'],
    ['module_disabled', 'QuickBooks was not connected because Integrations is switched off for your organization.'],
    ['internal_error', 'QuickBooks was not connected because something went wrong on our side. Try again in a moment.'],
  ])('?error=%s&provider=quickbooks: its own sentence, as an alert, above the cards', async (error, sentence) => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ error, provider: 'quickbooks' })));
    expect(screen.getByRole('alert').textContent).toBe(sentence);
  });

  it('names Sage Intacct for its own provider', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ error: 'expired_state', provider: 'sage_intacct' })));
    expect(screen.getByRole('alert').textContent).toContain('Sage Intacct was not connected');
    expect(screen.getByRole('alert').textContent).toContain('the Sage Intacct card');
  });

  it('shows nothing for a value that is not in the table, and nothing to someone the accounting cards do not show to', async () => {
    as('admin', ['integrations:manage', 'shipping:manage']);
    const first = render(await IntegrationsSettingsPage(returnedWith({ error: 'made_up', provider: 'quickbooks' })));
    expect(screen.queryByRole('alert')).toBeNull();
    first.unmount();

    as('manager', ['shipping:manage']);
    render(await IntegrationsSettingsPage(returnedWith({ error: 'expired_state', provider: 'quickbooks' })));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
