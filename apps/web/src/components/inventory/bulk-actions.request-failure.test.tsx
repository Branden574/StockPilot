import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

import { BulkActions } from './bulk-actions';

import { bulkUpdateInventoryAction } from '@/server/actions/inventory';
import { bulkSetItemPublicVisibilityAction } from '@/server/actions/item-visibility';
import { createDraftPosFromItemsAction } from '@/server/actions/purchase-orders';

// B40: the Items toolbar's bulk writes set a busy flag, awaited the action
// with no catch and cleared the flag only when it answered. A call that got no
// answer (offline, a server error, a deploy) left the button spinning, said
// nothing, and for Archive left the confirm stuck open (it refuses to close
// while pending). Draft POs may have been created before the answer was lost,
// so that sentence says where to look; the others set a value and are safe to
// send again.

// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/inventory', () => ({ bulkUpdateInventoryAction: vi.fn() }));
vi.mock('@/server/actions/item-visibility', () => ({
  bulkSetItemPublicVisibilityAction: vi.fn(),
}));
vi.mock('@/server/actions/purchase-orders', () => ({ createDraftPosFromItemsAction: vi.fn() }));

function renderBar(onClear = vi.fn()) {
  render(
    <BulkActions
      canEditItems
      canDraftPos
      selectedIds={['a', 'b', 'c']}
      categories={[]}
      suppliers={[]}
      locations={[]}
      tags={[]}
      onClear={onClear}
      onCycleCount={() => {}}
      canSetPublicVisibility
    />,
  );
  return onClear;
}

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BulkActions when a bulk write gets no answer', () => {
  it('Create draft POs says to check Purchase orders before trying again, and works again', async () => {
    vi.mocked(createDraftPosFromItemsAction).mockRejectedValueOnce(offline());
    renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Create draft POs/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the draft POs were created. Check Purchase orders before trying again.",
      ),
    );
    expect(screen.getByRole('button', { name: /Create draft POs/i })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Set public visibility says the change was not made, in the dialog, and Apply works again', async () => {
    vi.mocked(bulkSetItemPublicVisibilityAction).mockRejectedValueOnce(offline());
    renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Set public visibility/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "We couldn't set the public visibility. Check your connection and try again.",
    );
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Archive says the items were not archived, stops spinning and keeps the selection', async () => {
    vi.mocked(bulkUpdateInventoryAction).mockRejectedValueOnce(offline());
    const onClear = renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Archive/i }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getAllByRole('button', { name: /Archive/i });
    await user.click(confirm[confirm.length - 1]!);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't archive the items. Check your connection and try again.",
      ),
    );
    const again = within(dialog).getAllByRole('button', { name: /Archive/i });
    expect(again[again.length - 1]).toBeEnabled();
    expect(onClear).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says to reload when the page is older than the server, and that nothing was changed', async () => {
    vi.mocked(createDraftPosFromItemsAction).mockRejectedValueOnce(outOfDate());
    renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Create draft POs/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
      ),
    );
  });

  it('says nothing when the answer is the redirect to sign-in, and nothing is left to escape', async () => {
    vi.mocked(createDraftPosFromItemsAction).mockRejectedValueOnce(signInRedirect());
    renderBar();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Create draft POs/i }));
    await waitFor(() => expect(createDraftPosFromItemsAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Create draft POs/i })).toBeEnabled();
  });
});
