import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Delete set a busy state, awaited the action with no catch and cleared
// the state only when the action answered, so a call that got no answer left
// the confirm spinning and said nothing. The dialog's submit sent the
// rejection to the error page.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard/tags',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/tags', () => ({
  createTagAction: vi.fn(),
  deleteTagAction: vi.fn(),
  updateTagAction: vi.fn(),
}));

import { toast } from 'sonner';

import { createTagAction, deleteTagAction, updateTagAction } from '@/server/actions/tags';
import { offline } from '@/test/rejected-request';

import { TagsManager, type TagManagerRow } from './tags-manager';

const ROWS: TagManagerRow[] = [{ id: 't-1', name: 'Fragile', color: '#f97316', usage_count: 3 }];

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe('TagsManager when the request gets no answer', () => {
  it('Delete says to try again, and the confirm stays open and can be pressed again', async () => {
    vi.mocked(deleteTagAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<TagsManager initial={ROWS} />);
    await user.click(screen.getByRole('button', { name: 'Delete Fragile' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await expectSaid('We couldn\'t delete "Fragile". Check your connection and try again.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled(),
    );
  });

  it('Save changes says to try again, and the dialog stays open', async () => {
    vi.mocked(updateTagAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<TagsManager initial={ROWS} />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await expectSaid("We couldn't save the tag. Check your connection and try again.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled(),
    );
  });

  it('Create tag says to check the list before trying again, and the dialog stays open', async () => {
    vi.mocked(createTagAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<TagsManager initial={ROWS} />);
    await user.click(screen.getByRole('button', { name: /New tag/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Heavy');
    await user.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    await expectSaid(
      "We couldn't confirm that the tag was created. Check the list of tags before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Heavy');
  });
});
