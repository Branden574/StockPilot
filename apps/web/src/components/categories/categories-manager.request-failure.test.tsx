import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Archive, Restore, Set up Sports and the public-visibility select set a
// busy state, awaited the action with no catch and cleared the state only when
// the action answered, so a call that got no answer left them spinning and
// said nothing. The dialog's submit sent the rejection to the error page.

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard/categories',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/categories', () => ({
  archiveCategoryAction: vi.fn(),
  createCategoryAction: vi.fn(),
  restoreCategoryAction: vi.fn(),
  setupSportsCategoriesAction: vi.fn(),
  updateCategoryAction: vi.fn(),
}));
vi.mock('@/server/actions/item-visibility', () => ({
  setCategoryPublicVisibilityAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  archiveCategoryAction,
  createCategoryAction,
  restoreCategoryAction,
  setupSportsCategoriesAction,
  updateCategoryAction,
} from '@/server/actions/categories';
import { setCategoryPublicVisibilityAction } from '@/server/actions/item-visibility';
import { offline } from '@/test/rejected-request';

import { CategoriesManager } from './categories-manager';

const APPAREL = {
  id: 'cat-1',
  name: 'Apparel',
  description: null,
  color: null,
  supports_sizes: false,
  public_visibility: 'public' as const,
  parent_id: null,
  tracking_mode: null,
  sports_subcategory_key: null,
  tracking_profile: null,
  default_unit_of_measure: null,
};

function renderManager(view: 'active' | 'archived' = 'active') {
  render(
    <CategoriesManager
      view={view}
      initial={[APPAREL]}
      canManage
      canManagePublicVisibility
      sportsEnabled
      canManageSports
    />,
  );
}

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

beforeEach(() => vi.clearAllMocks());

describe('CategoriesManager when the request gets no answer', () => {
  it('Archive says to try again, and the confirm stays open and can be pressed again', async () => {
    vi.mocked(archiveCategoryAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Archive Apparel' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await expectSaid('We couldn\'t archive "Apparel". Check your connection and try again.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });

  it('Restore says to try again, and the confirm stays open and can be pressed again', async () => {
    vi.mocked(restoreCategoryAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager('archived');
    await user.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await expectSaid('We couldn\'t restore "Apparel". Check your connection and try again.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
  });

  it('Set up Sports says to try again, and can be pressed again', async () => {
    vi.mocked(setupSportsCategoriesAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager();
    await user.click(screen.getByRole('button', { name: /Set up Sports/ }));
    await expectSaid("We couldn't set up Sports. Check your connection and try again.");
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Set up Sports/ })).toBeEnabled(),
    );
  });

  it('the public-visibility select says so under it, goes back to what it was, and works again', async () => {
    vi.mocked(setCategoryPublicVisibilityAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager();
    const select = screen.getByRole('combobox', { name: 'Public visibility for Apparel' });
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Internal only' }));
    expect(
      await screen.findByText(
        "We couldn't change the public visibility. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveTextContent('Public');
  });

  it('Save changes says to try again, and the dialog stays open', async () => {
    vi.mocked(updateCategoryAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager();
    await user.click(screen.getByRole('button', { name: 'Apparel' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await expectSaid("We couldn't save the category. Check your connection and try again.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /save changes/i })).toBeEnabled(),
    );
  });

  it('Create category says to check the list before trying again, and the dialog stays open', async () => {
    vi.mocked(createCategoryAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderManager();
    await user.click(screen.getByRole('button', { name: /New category/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Hoodies');
    await user.click(within(dialog).getByRole('button', { name: /create category/i }));
    await expectSaid(
      "We couldn't confirm that the category was created. Check the list of categories before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Hoodies');
  });
});
