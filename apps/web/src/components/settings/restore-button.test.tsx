/**
 * Settings > Recovery (CONFLICTS D13): a row's exact delete time (the tooltip
 * on "Deleted 3 days ago") was formatted by the server component, in the
 * server's zone (UTC on Vercel), so an evening delete in Los Angeles showed as
 * the next morning. DeletedAtTooltip adds it once hydrated, in the viewer's
 * zone, with no hydration error.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BROWSER_ZONE, hydrateAcrossClockShift, inZone } from '@/test/hydration';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/recovery', () => ({
  restoreDeletedAction: vi.fn(async () => ({ ok: true, data: null })),
}));

import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { restoreDeletedAction } from '@/server/actions/recovery';

import { DeletedAtTooltip, formatDeletedAtExact, RestoreButton } from './restore-button';

// 7:30 PM on Oct 5 in Los Angeles; 02:30 on Oct 6 in UTC.
const DELETED_AT = '2026-10-06T02:30:00.000Z';
const T0 = Date.parse('2026-10-08T03:00:00.000Z');

describe('DeletedAtTooltip', () => {
  it("shows the viewer's exact time once hydrated, never the server's", async () => {
    const serverText = inZone('UTC', () => formatDeletedAtExact(DELETED_AT));
    const viewerText = inZone(BROWSER_ZONE, () => formatDeletedAtExact(DELETED_AT));
    expect(serverText).not.toBe(viewerText);
    const run = await hydrateAcrossClockShift(
      () => <DeletedAtTooltip iso={DELETED_AT}>Deleted 2 days ago</DeletedAtTooltip>,
      { serverNow: T0, browserNow: T0 + 60_000 },
    );
    try {
      expect(run.errors).toEqual([]);
      expect(run.html).not.toContain(serverText);
      const span = run.container.querySelector('span');
      expect(span?.textContent).toBe('Deleted 2 days ago');
      expect(span?.getAttribute('title')).toBe(viewerText);
    } finally {
      run.unmount();
    }
  });
});

describe('RestoreButton asks first', () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(restoreDeletedAction).mockReset();
    vi.mocked(restoreDeletedAction).mockResolvedValue({ ok: true, data: { id: 'c1' } } as never);
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  function open() {
    render(<RestoreButton entity="categories" id="c1" label="Paper" />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    return screen.getByRole('dialog');
  }

  it('shows the question and restores nothing until it is answered', () => {
    const dialog = open();
    expect(within(dialog).getByText('Restore Paper?')).toBeInTheDocument();
    expect(
      within(dialog).getByText('It comes back where it was, with its history.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep in Recovery' })).toBeInTheDocument();
    expect(restoreDeletedAction).not.toHaveBeenCalled();
  });

  it('Keep in Recovery closes the question and restores nothing', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep in Recovery' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(restoreDeletedAction).not.toHaveBeenCalled();
  });

  it('Restore in the question runs the same action once, refreshes and closes', async () => {
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(restoreDeletedAction).toHaveBeenCalledTimes(1);
    expect(restoreDeletedAction).toHaveBeenCalledWith({ entity: 'categories', id: 'c1' });
    expect(toast.success).toHaveBeenCalledWith('Restored "Paper".');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('a refusal is shown inside the question, which stays open', async () => {
    vi.mocked(restoreDeletedAction).mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Made-up refusal.' },
    } as never);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Made-up refusal.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a request that got no answer says so inside the question, which can be answered again', async () => {
    vi.mocked(restoreDeletedAction).mockRejectedValue(new TypeError('Failed to fetch'));
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(SERVER_UNREACHABLE_COPY);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
