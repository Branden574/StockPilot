import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: Duplicate awaited the action inside a transition with no catch. A call
// that got no answer (offline, a server error, a deploy) threw out of the
// transition and replaced the page with the error card. The copy may have been
// made before the answer was lost, so the sentence says where to look first.

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push, refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/duplicate-item', () => ({
  duplicateItemAction: vi.fn(),
}));

import { toast } from 'sonner';

import { duplicateItemAction } from '@/server/actions/duplicate-item';
import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

import { DuplicateItemDialog } from './duplicate-item-dialog';

const ITEM_ID = '33333333-3333-4333-8333-333333333333';

async function openFillAndSend(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Duplicate' }));
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Rack number/), '17');
  await user.type(within(dialog).getByLabelText(/Row/), 'B');
  await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }));
  return dialog;
}

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => vi.clearAllMocks());

describe('DuplicateItemDialog when the request gets no answer', () => {
  it('says to check the Items list before trying again, and stays open and usable', async () => {
    vi.mocked(duplicateItemAction).mockRejectedValueOnce(offline());
    render(<DuplicateItemDialog itemId={ITEM_ID} itemName="Polo" itemType="product" />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const dialog = await openFillAndSend(user);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the item was duplicated. Check the Items list before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Duplicate' })).toBeEnabled(),
    );
    expect(within(dialog).getByLabelText(/Rack number/)).toHaveValue('17');
  });

  it('says nothing when the answer is the redirect to sign-in, and nothing is left to escape', async () => {
    vi.mocked(duplicateItemAction).mockRejectedValueOnce(signInRedirect());
    render(<DuplicateItemDialog itemId={ITEM_ID} itemName="Polo" itemType="product" />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openFillAndSend(user);
    await waitFor(() => expect(duplicateItemAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
