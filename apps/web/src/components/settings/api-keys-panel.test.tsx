/**
 * Settings > Integrations server-renders the API keys, and each key says the
 * day it was last used with toLocaleDateString(): the server's zone (UTC on
 * Vercel) while it renders, the viewer's while the browser hydrates. A key
 * used in the evening in Los Angeles is the next day in UTC, so React threw
 * error #418. The day is printed once the page has hydrated.
 */
import { within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { hydrateAcrossClockShift, inZone, BROWSER_ZONE } from '@/test/hydration';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/api-keys', () => ({
  createApiKeyAction: vi.fn(),
  revokeApiKeyAction: vi.fn(),
}));

import { ApiKeysPanel, type PanelApiKey } from './api-keys-panel';

const T0 = Date.parse('2026-10-06T03:00:00.000Z');
// 7:30 PM on Oct 5 in Los Angeles; Oct 6 in UTC.
const LAST_USED = '2026-10-06T02:30:00.000Z';

const KEYS: PanelApiKey[] = [
  {
    id: 'k1',
    name: 'Zapier',
    keyPrefix: 'sp_live_ab12',
    scopes: ['inventory:read'],
    createdAt: '2026-09-01T17:00:00.000Z',
    lastUsedAt: LAST_USED,
    revokedAt: null,
    pausedAt: null,
    pausedUntil: null,
  },
  {
    id: 'k2',
    name: 'Spare',
    keyPrefix: 'sp_live_cd34',
    scopes: ['orders:read'],
    createdAt: '2026-09-02T17:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    pausedAt: null,
    pausedUntil: null,
  },
];

describe('ApiKeysPanel hydrates with the server in UTC and the browser in Los Angeles', () => {
  it("prints the viewer's last-used day once hydrated, never the server's, with no hydration error", async () => {
    const serverDay = inZone('UTC', () => new Date(LAST_USED).toLocaleDateString());
    const viewerDay = inZone(BROWSER_ZONE, () => new Date(LAST_USED).toLocaleDateString());
    const run = await hydrateAcrossClockShift(() => <ApiKeysPanel apiKeys={KEYS} />, {
      serverNow: T0,
      browserNow: T0 + 60_000,
    });
    try {
      expect(run.errors).toEqual([]);
      expect(run.html).not.toContain(serverDay);
      // A key never used says so at once; it has no date to wait for.
      expect(run.html).toContain('never used');
      expect(
        within(run.container).getByText(`last used ${viewerDay}`, { exact: false }),
      ).toBeInTheDocument();
    } finally {
      run.unmount();
    }
  });
});

describe('ApiKeysPanel names its icon buttons and keeps its scope boxes (CONFLICTS D17)', () => {
  it('names each Revoke button after its key, and the scope boxes toggle as checkboxes', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react');
    render(<ApiKeysPanel apiKeys={KEYS} />);
    expect(screen.getByRole('button', { name: 'Revoke Zapier' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Spare' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /New key/ }));
    const read = screen.getByRole('checkbox', { name: /Read inventory/ });
    // "Read inventory" is preselected, as before.
    expect(read).toBeChecked();
    fireEvent.click(read);
    expect(read).not.toBeChecked();
    const orders = screen.getByRole('checkbox', { name: /Read orders/ });
    expect(orders).not.toBeChecked();
    fireEvent.click(orders);
    expect(orders).toBeChecked();
  });

  it('names the show-once Copy button', async () => {
    const { render, screen, fireEvent, waitFor } = await import('@testing-library/react');
    const { createApiKeyAction } = await import('@/server/actions/api-keys');
    vi.mocked(createApiKeyAction).mockResolvedValueOnce({
      ok: true,
      data: { key: 'sk_live_example' },
    } as never);
    render(<ApiKeysPanel apiKeys={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /New key/ }));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Zapier' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    await waitFor(() => expect(screen.getByText('sk_live_example')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Copy API key' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});

describe('ApiKeysPanel: a key StockPilot paused', () => {
  const PAUSED_AT = '2026-11-29T18:00:00.000Z';
  const key = (over: Partial<PanelApiKey>): PanelApiKey => ({ ...KEYS[1]!, ...over });

  it('says "Paused by StockPilot" (not Active), since when and until when, that only StockPilot can lift it, and still offers Revoke', async () => {
    const { render, screen } = await import('@testing-library/react');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-11-29T19:00:00.000Z'));
    try {
      render(
        <ApiKeysPanel
          apiKeys={[key({ pausedAt: PAUSED_AT, pausedUntil: '2026-11-30T18:00:00.000Z' })]}
        />,
      );
      expect(screen.getByText('Paused by StockPilot')).toBeInTheDocument();
      expect(screen.queryByText('Active')).toBeNull();
      const since = new Date(PAUSED_AT).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      const note = screen.getByText(/Paused since/).closest('p')!;
      expect(note).toHaveTextContent(`Paused since ${since} · until `);
      expect(note).toHaveTextContent(
        'Requests that use this key are refused while it is paused. Only StockPilot can lift the pause; you can still revoke the key.',
      );
      expect(note).not.toHaveTextContent('release pending');
      // Revoking stays the organization's own control (final either way); nothing lifts the pause.
      expect(screen.getByRole('button', { name: 'Revoke Spare' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /resume|release|unpause|lift/i })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('with no end: until StockPilot releases it; with an end that has passed: release pending, never "ended"', async () => {
    const { render, screen } = await import('@testing-library/react');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-11-29T19:00:00.000Z'));
    try {
      render(
        <ApiKeysPanel
          apiKeys={[
            key({ id: 'k3', name: 'Open', pausedAt: PAUSED_AT, pausedUntil: null }),
            key({
              id: 'k4',
              name: 'Due',
              pausedAt: PAUSED_AT,
              pausedUntil: '2026-11-29T18:30:00.000Z',
            }),
          ]}
        />,
      );
      const [open, due] = screen.getAllByText(/Paused since/).map((e) => e.closest('p')!);
      expect(open).toHaveTextContent('· until StockPilot releases it.');
      expect(due).toHaveTextContent('· release pending');
      expect(due).not.toHaveTextContent(/ended/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a revoked key that was paused reads Revoked only (the pause is only its record)', async () => {
    const { render, screen } = await import('@testing-library/react');
    render(
      <ApiKeysPanel
        apiKeys={[key({ revokedAt: '2026-11-29T18:30:00.000Z', pausedAt: PAUSED_AT })]}
      />,
    );
    expect(screen.getByText('Revoked')).toBeInTheDocument();
    expect(screen.queryByText('Paused by StockPilot')).toBeNull();
    expect(screen.queryByText(/Paused since/)).toBeNull();
  });

  it('hydrates with the server in UTC and the browser in Los Angeles with no error, the times printed once hydrated', async () => {
    const run = await hydrateAcrossClockShift(
      () => (
        <ApiKeysPanel
          apiKeys={[key({ pausedAt: PAUSED_AT, pausedUntil: '2026-11-29T18:30:00.000Z' })]}
        />
      ),
      {
        serverNow: Date.parse('2026-11-29T19:00:00.000Z'),
        browserNow: Date.parse('2026-11-29T19:01:00.000Z'),
      },
    );
    try {
      expect(run.errors).toEqual([]);
      // The server prints no time and no clock-dependent words.
      expect(run.html).not.toContain('Paused since');
      expect(run.html).not.toContain('release pending');
      expect(run.html).toContain('Paused by StockPilot');
      expect(
        within(run.container)
          .getByText(/Paused since/)
          .closest('p'),
      ).toHaveTextContent('release pending');
    } finally {
      run.unmount();
    }
  });
});
