/**
 * Settings > Integrations server-renders the QuickBooks and EasyPost cards,
 * which print dates and times with toLocaleString(): the server's zone (UTC
 * on Vercel) while it renders, the viewer's while the browser hydrates. A
 * time of day differs in every zone but UTC, so a connected integration made
 * React throw error #418 on every load. The times are printed once the page
 * has hydrated.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateAcrossClockShift, inZone, BROWSER_ZONE } from '@/test/hydration';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/connections', () => ({
  beginConnectAction: vi.fn(),
  connectEasyPostAction: vi.fn(),
  disconnectAction: vi.fn(),
  disconnectEasyPostAction: vi.fn(),
  replaySyncAction: vi.fn(),
  saveAccountMappingAction: vi.fn(),
}));

import { disconnectAction, disconnectEasyPostAction } from '@/server/actions/connections';

import { IntegrationsPanel } from './integrations-panel';

const T0 = Date.parse('2026-10-06T03:00:00.000Z');
const CONNECTED_AT = '2026-10-01T16:05:00.000Z';
const SYNCED_AT = '2026-10-06T02:30:00.000Z';
const HEALTH_AT = '2026-10-05T20:10:00.000Z';
const FAILED_AT = '2026-10-04T18:45:00.000Z';
const EASYPOST_AT = '2026-09-30T23:15:00.000Z';
const ALL = [CONNECTED_AT, SYNCED_AT, HEALTH_AT, FAILED_AT, EASYPOST_AT];

describe('IntegrationsPanel hydrates with the server in UTC and the browser in Los Angeles', () => {
  it("prints every time in the viewer's zone once hydrated, never the server's, with no hydration error", async () => {
    const run = await hydrateAcrossClockShift(
      () => (
        <IntegrationsPanel
          status="active"
          externalAccountId="9130 3555 1234"
          lastConnectedAt={CONNECTED_AT}
          lastSyncedAt={SYNCED_AT}
          lastError={null}
          accountIds={{}}
          health={[
            {
              topic: 'receipt.posted',
              status: 'success',
              attempts: 1,
              externalId: 'bill-1',
              lastError: null,
              completedAt: HEALTH_AT,
              createdAt: HEALTH_AT,
            },
          ]}
          easyPost={{
            status: 'active',
            mode: 'test',
            lastConnectedAt: EASYPOST_AT,
            lastError: null,
          }}
          failedSyncs={[
            {
              id: 'f1',
              topic: 'receipt.posted',
              status: 'dead',
              attempts: 5,
              externalId: null,
              lastError: 'Token expired',
              nextAttemptAt: null,
              completedAt: null,
              createdAt: FAILED_AT,
              updatedAt: FAILED_AT,
            },
          ]}
        />
      ),
      { serverNow: T0, browserNow: T0 + 60_000 },
    );
    try {
      expect(run.errors).toEqual([]);
      const page = within(run.container);
      for (const at of ALL) {
        expect(run.html).not.toContain(inZone('UTC', () => new Date(at).toLocaleString()));
        expect(
          page.getByText(inZone(BROWSER_ZONE, () => new Date(at).toLocaleString())),
        ).toBeInTheDocument();
      }
    } finally {
      run.unmount();
    }
  });
});

describe('QuickBooks Disconnect asks first', () => {
  beforeEach(() => {
    vi.mocked(disconnectAction).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(
      <IntegrationsPanel
        status="active"
        externalAccountId="9130 0000 0001"
        lastConnectedAt={null}
        lastSyncedAt={null}
        lastError={null}
        accountIds={{}}
        health={[]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and runs nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Disconnect QuickBooks?')).toBeInTheDocument();
    expect(within(dialog).getByText('Syncing stops until you connect it again.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep connected' })).toBeInTheDocument();
    expect(disconnectAction).not.toHaveBeenCalled();
  });

  it('Keep connected closes the question and disconnects nothing', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep connected' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(disconnectAction).not.toHaveBeenCalled();
  });

  it('Disconnect in the question runs the same action once and closes', async () => {
    vi.mocked(disconnectAction).mockResolvedValue({ ok: true, data: undefined } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('QuickBooks disconnected.'));
    expect(disconnectAction).toHaveBeenCalledTimes(1);
    expect(disconnectAction).toHaveBeenCalledWith({ provider: 'quickbooks' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(disconnectAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('EasyPost Disconnect asks first', () => {
  beforeEach(() => {
    vi.mocked(disconnectEasyPostAction).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(
      <IntegrationsPanel
        showQuickBooks={false}
        status={null}
        externalAccountId={null}
        lastConnectedAt={null}
        lastSyncedAt={null}
        lastError={null}
        accountIds={{}}
        health={[]}
        easyPost={{ status: 'active', mode: 'test', lastConnectedAt: null, lastError: null }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and runs nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Disconnect EasyPost?')).toBeInTheDocument();
    expect(within(dialog).getByText('Buying labels and tracking updates stop until you connect it again.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep connected' })).toBeInTheDocument();
    expect(disconnectEasyPostAction).not.toHaveBeenCalled();
  });

  it('Keep connected closes the question and disconnects nothing', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep connected' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(disconnectEasyPostAction).not.toHaveBeenCalled();
  });

  it('Disconnect in the question runs the same action once and closes', async () => {
    vi.mocked(disconnectEasyPostAction).mockResolvedValue({ ok: true, data: undefined } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('EasyPost disconnected.'));
    expect(disconnectEasyPostAction).toHaveBeenCalledTimes(1);
    expect(disconnectEasyPostAction).toHaveBeenCalledWith();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(disconnectEasyPostAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
