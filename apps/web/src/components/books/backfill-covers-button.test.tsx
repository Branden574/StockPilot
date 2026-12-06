import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  backfill: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { error: h.toastError, success: h.toastSuccess, info: h.toastInfo },
}));
vi.mock('@/server/actions/books-backfill-covers', () => ({
  backfillBookCoversAction: (...a: unknown[]) => h.backfill(...a),
}));

import { BackfillCoversButton } from './backfill-covers-button';

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
});

// B107: a call that gets no answer says so, never the browser's or Next's
// own words; a refusal keeps the action's words.
describe('BackfillCoversButton', () => {
  function press() {
    render(<BackfillCoversButton />);
    fireEvent.click(screen.getByRole('button'));
  }

  it("says the server couldn't be reached when the call gets no answer", async () => {
    h.backfill.mockRejectedValue(new TypeError('Failed to fetch'));
    press();
    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith(
        "We couldn't reach the server. Check your connection and try again.",
      ),
    );
    expect(h.toastError).not.toHaveBeenCalledWith('Failed to fetch');
  });

  it("keeps the action's words for a refusal", async () => {
    h.backfill.mockResolvedValue({
      ok: false,
      error: { code: 'forbidden', message: 'Only an admin can backfill covers.' },
    });
    press();
    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith('Only an admin can backfill covers.'),
    );
  });
});
