import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Add more sizes, when the request gets no answer. The sizes may have
// been made, so the dialog says to check the list before trying again, stays
// open as typed, and the button is usable again. It used to leave the dialog
// with no word.

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', async (importOriginal) => ({
  // The real unstable_rethrow is kept so isControlFlow recognises a redirect.
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push, refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/inventory', () => ({
  bulkCreateSizedVariantsAction: vi.fn(),
}));

import { toast } from 'sonner';

import { bulkCreateSizedVariantsAction } from '@/server/actions/inventory';

import { AddSizedVariantsButton } from './add-sized-variants-button';

const SOURCE = {
  name: 'Team Jersey - M',
  sku: 'JER-M',
  barcode: null,
  description: null,
  categoryId: 'cat-1',
  supplierId: null,
  warehouseId: 'wh-1',
  charterId: null,
  primaryLocationId: null,
  binLocation: null,
  retailPrice: 0,
  unitCost: 0,
  reorderPoint: 0,
  reorderQuantity: 0,
};

async function pickLargeAndCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Add more sizes' }));
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: 'L' }));
  await user.click(within(dialog).getByRole('button', { name: 'Create variants' }));
}

beforeEach(() => vi.clearAllMocks());

describe('AddSizedVariantsButton: a request that gets no answer', () => {
  it('says to check the Items list before trying again, keeps the dialog and can be pressed again', async () => {
    vi.mocked(bulkCreateSizedVariantsAction).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<AddSizedVariantsButton source={SOURCE} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await pickLargeAndCreate(user);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the sizes were created. Check the Items list before trying again.",
      ),
    );
    expect(push).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Create variants' })).toBeEnabled();
  });

  it('names the Books list for a book', async () => {
    vi.mocked(bulkCreateSizedVariantsAction).mockRejectedValueOnce(new TypeError('Load failed'));
    render(<AddSizedVariantsButton source={{ ...SOURCE, itemType: 'book' }} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await pickLargeAndCreate(user);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the sizes were created. Check the Books list before trying again.",
      ),
    );
  });

  it('says nothing while the router is already on its way to sign-in', async () => {
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/signin;307;',
    });
    vi.mocked(bulkCreateSizedVariantsAction).mockRejectedValueOnce(redirect);
    render(<AddSizedVariantsButton source={SOURCE} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await pickLargeAndCreate(user);

    await waitFor(() => expect(bulkCreateSizedVariantsAction).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
