/**
 * Settings > Security server-renders the device list, and each device says
 * when it was last active ("active 4 min ago"). The current device was active
 * moments ago, so the minute often rolls over between the server render and
 * hydration; React then throws error #418. The line carries
 * suppressHydrationWarning.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateAcrossClockShift } from '@/test/hydration';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/sessions', () => ({
  renameSessionAction: vi.fn(),
  revokeOtherSessionsAction: vi.fn(),
  revokeSessionAction: vi.fn(),
}));

import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { revokeOtherSessionsAction, revokeSessionAction } from '@/server/actions/sessions';

import { ActiveSessions } from './active-sessions';

const T0 = Date.parse('2026-10-05T21:00:00.000Z');

describe('ActiveSessions hydrates across a clock tick', () => {
  it('"active 4 min ago" rendered on the server and hydrated a minute later: no hydration error', async () => {
    const run = await hydrateAcrossClockShift(
      () => (
        <ActiveSessions
          sessions={[
            {
              id: 's1',
              label: 'Chrome on macOS',
              customName: null,
              ip: '203.0.113.7',
              lastActiveAt: new Date(T0 - 210_000).toISOString(),
              createdAt: new Date(T0 - 86_400_000).toISOString(),
              isMfa: true,
              isCurrent: true,
            },
          ]}
        />
      ),
      { serverNow: T0, browserNow: T0 + 60_000 },
    );
    try {
      expect(run.html).toContain('4 min ago');
      expect(run.errors).toEqual([]);
    } finally {
      run.unmount();
    }
  });
});

const NOW = '2026-10-05T21:00:00.000Z';
const SESSIONS = [
  {
    id: 's1',
    label: 'Chrome on macOS',
    customName: null,
    ip: '203.0.113.7',
    lastActiveAt: NOW,
    createdAt: NOW,
    isMfa: true,
    isCurrent: true,
  },
  {
    id: 's2',
    label: 'Safari on iPhone',
    customName: null,
    ip: '203.0.113.8',
    lastActiveAt: NOW,
    createdAt: NOW,
    isMfa: false,
    isCurrent: false,
  },
];

describe('Signing a device out asks first', () => {
  beforeEach(() => {
    vi.mocked(revokeSessionAction).mockReset();
    vi.mocked(revokeOtherSessionsAction).mockReset();
    vi.mocked(revokeSessionAction).mockResolvedValue({ ok: true, data: undefined } as never);
    vi.mocked(revokeOtherSessionsAction).mockResolvedValue({ ok: true, data: undefined } as never);
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open(button: string) {
    render(<ActiveSessions sessions={SESSIONS as never} />);
    fireEvent.click(screen.getByRole('button', { name: button }));
    return screen.getByRole('dialog');
  }

  it('one device: shows the question and signs nothing out until it is answered', () => {
    const dialog = open('Sign out');
    expect(within(dialog).getByText('Sign out this device?')).toBeInTheDocument();
    expect(within(dialog).getByText('It will need to sign in again.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep signed in' })).toBeInTheDocument();
    expect(revokeSessionAction).not.toHaveBeenCalled();
    expect(revokeOtherSessionsAction).not.toHaveBeenCalled();
  });

  it('one device: Keep signed in closes the question and signs nothing out', async () => {
    const dialog = open('Sign out');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep signed in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(revokeSessionAction).not.toHaveBeenCalled();
    expect(revokeOtherSessionsAction).not.toHaveBeenCalled();
  });

  it('one device: Sign out in the question runs the same action once for that device and closes', async () => {
    const dialog = open('Sign out');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Signed out of that device.'));
    expect(revokeSessionAction).toHaveBeenCalledTimes(1);
    expect(revokeSessionAction).toHaveBeenCalledWith({ sessionId: 's2' });
    expect(revokeOtherSessionsAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('one device: a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(revokeSessionAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open('Sign out');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('all other devices: shows the question and signs nothing out until it is answered', () => {
    const dialog = open('Sign out all other devices');
    expect(within(dialog).getByText('Sign out all other devices?')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Every device except this one will need to sign in again.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep signed in' })).toBeInTheDocument();
    expect(revokeOtherSessionsAction).not.toHaveBeenCalled();
    expect(revokeSessionAction).not.toHaveBeenCalled();
  });

  it('all other devices: Keep signed in closes the question and signs nothing out', async () => {
    const dialog = open('Sign out all other devices');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep signed in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(revokeOtherSessionsAction).not.toHaveBeenCalled();
  });

  it('all other devices: Sign out in the question runs the same action once and closes', async () => {
    const dialog = open('Sign out all other devices');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Signed out of all other devices.'),
    );
    expect(revokeOtherSessionsAction).toHaveBeenCalledTimes(1);
    expect(revokeOtherSessionsAction).toHaveBeenCalledWith();
    expect(revokeSessionAction).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('all other devices: a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(revokeOtherSessionsAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open('Sign out all other devices');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('one device: a request that got no answer says so inside the question, which can be answered again', async () => {
    vi.mocked(revokeSessionAction).mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = open('Sign out');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_COPY);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Keep signed in' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep signed in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('all other devices: a request that got no answer says so inside the question, which can be answered again', async () => {
    vi.mocked(revokeOtherSessionsAction).mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = open('Sign out all other devices');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_COPY);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Sign out' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Keep signed in' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep signed in' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
