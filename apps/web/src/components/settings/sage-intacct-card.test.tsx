/**
 * Settings > Integrations server-renders the Sage Intacct card, which prints
 * "Last connected" with toLocaleString(): the server's zone (UTC on Vercel)
 * while it renders, the viewer's while the browser hydrates, so a connected
 * card made React throw error #418 on every load. The time is printed once
 * the page has hydrated.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateAcrossClockShift, inZone, BROWSER_ZONE } from '@/test/hydration';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/connections', () => ({
  beginConnectAction: vi.fn(),
  disconnectAction: vi.fn(),
  saveIntacctSettingsAction: vi.fn(),
}));
vi.mock('@/server/actions/intacct-import', () => ({ importFromIntacctAction: vi.fn() }));

import { disconnectAction } from '@/server/actions/connections';

import { SageIntacctCard } from './sage-intacct-card';

const T0 = Date.parse('2026-10-06T03:00:00.000Z');
const CONNECTED_AT = '2026-10-06T02:30:00.000Z';

describe('SageIntacctCard hydrates with the server in UTC and the browser in Los Angeles', () => {
  it("prints Last connected in the viewer's zone once hydrated, never the server's, with no hydration error", async () => {
    const run = await hydrateAcrossClockShift(
      () => (
        <SageIntacctCard
          status="active"
          externalAccountId="ACME-CO"
          lastConnectedAt={CONNECTED_AT}
          lastError={null}
          credentialsConfigured
          warehouses={[]}
          settings={{}}
        />
      ),
      { serverNow: T0, browserNow: T0 + 60_000 },
    );
    try {
      expect(run.errors).toEqual([]);
      expect(run.html).toContain('ACME-CO');
      expect(run.html).not.toContain(inZone('UTC', () => new Date(CONNECTED_AT).toLocaleString()));
      expect(
        within(run.container).getByText(
          inZone(BROWSER_ZONE, () => new Date(CONNECTED_AT).toLocaleString()),
        ),
      ).toBeInTheDocument();
    } finally {
      run.unmount();
    }
  });
});

describe('Sage Intacct Disconnect asks first', () => {
  beforeEach(() => {
    vi.mocked(disconnectAction).mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(
      <SageIntacctCard
        status="active"
        externalAccountId="ACME-CO"
        lastConnectedAt={null}
        lastError={null}
        credentialsConfigured
        warehouses={[]}
        settings={{}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and runs nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Disconnect Sage Intacct?')).toBeInTheDocument();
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
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Sage Intacct disconnected.'));
    expect(disconnectAction).toHaveBeenCalledTimes(1);
    expect(disconnectAction).toHaveBeenCalledWith({ provider: 'sage_intacct' });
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
