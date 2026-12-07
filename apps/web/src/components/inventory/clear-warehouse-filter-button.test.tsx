import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the button awaited the action inside a transition with no catch. A call
// that got no answer (offline, a server error, a deploy) threw out of the
// transition and replaced the page with the error card.

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));

// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), refresh }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/warehouse-filter', () => ({ setWarehouseFilterAction: vi.fn() }));

import { toast } from 'sonner';

import { setWarehouseFilterAction } from '@/server/actions/warehouse-filter';
import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

import { ClearWarehouseFilterButton } from './clear-warehouse-filter-button';

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => vi.clearAllMocks());

describe('ClearWarehouseFilterButton when the request gets no answer', () => {
  it('says the filter was not cleared, and the button works again', async () => {
    vi.mocked(setWarehouseFilterAction).mockRejectedValueOnce(offline());
    render(<ClearWarehouseFilterButton label="Show all warehouses" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show all warehouses' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't clear the warehouse filter. Check your connection and try again.",
      ),
    );
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Show all warehouses' })).toBeEnabled(),
    );
  });

  it('says nothing when the answer is the redirect to sign-in, and nothing is left to escape', async () => {
    vi.mocked(setWarehouseFilterAction).mockRejectedValueOnce(signInRedirect());
    render(<ClearWarehouseFilterButton label="Show all warehouses" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show all warehouses' }));
    await waitFor(() => expect(setWarehouseFilterAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
