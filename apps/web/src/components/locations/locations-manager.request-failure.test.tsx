import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Archive and Restore set a busy state, awaited the action with no catch
// and cleared the state only when the action answered, so a call that got no
// answer left the confirm spinning and said nothing. The dialog's submit sent
// the rejection to the error page.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard/locations',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/locations', () => ({
  archiveLocationAction: vi.fn(),
  createLocationAction: vi.fn(),
  restoreLocationAction: vi.fn(),
  updateLocationAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  archiveLocationAction,
  createLocationAction,
  restoreLocationAction,
  updateLocationAction,
} from '@/server/actions/locations';
import { offline } from '@/test/rejected-request';

import { LocationsManager } from './locations-manager';

const ROWS = [
  { id: 'site-1', name: 'Warehouse A', type: 'warehouse', kind: null, notes: null, warehouseName: null },
];

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe('LocationsManager when the request gets no answer', () => {
  it('Archive says so inside the confirm, which stays open with plain Archive', async () => {
    vi.mocked(archiveLocationAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<LocationsManager initial={ROWS} canManage />);
    await user.click(screen.getByRole('button', { name: /archive warehouse a/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    const sentence = 'We couldn\'t archive "Warehouse A". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    // Never "Archive anyway": no stock was read to the person.
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });

  it('Restore says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(restoreLocationAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<LocationsManager initial={ROWS} view="archived" canManage />);
    await user.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    const sentence = 'We couldn\'t restore "Warehouse A". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
  });

  it('Save changes says to try again, and the dialog stays open', async () => {
    vi.mocked(updateLocationAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<LocationsManager initial={ROWS} canManage />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await expectSaid("We couldn't save the location. Check your connection and try again.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /save changes/i })).toBeEnabled(),
    );
  });

  it('Create says to check the list before trying again, and the dialog stays open', async () => {
    vi.mocked(createLocationAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<LocationsManager initial={ROWS} canManage />);
    await user.click(screen.getByRole('button', { name: /New location/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Annex');
    await user.click(within(dialog).getByRole('button', { name: /create location/i }));
    await expectSaid(
      "We couldn't confirm that the location was created. Check the list of locations before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Annex');
  });
});
