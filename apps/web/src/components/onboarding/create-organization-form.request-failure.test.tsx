import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Docket B40, part B: a create-organization request that gets no answer used
 * to leave the button spinning with nothing said. The organization may already
 * exist, so the sentence says it could not be confirmed and points to the
 * list of organizations. Nothing sent or checked changes.
 */

const action = vi.fn();
const replace = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock('@/server/actions/organization', () => ({
  createOrganizationAction: (...a: unknown[]) => action(...a),
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace: (...a: unknown[]) => replace(...a), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  },
}));

import { outOfDate, signInRedirect } from '@/test/rejected-request';

import { CreateOrganizationForm } from './create-organization-form';

const LOST =
  "We couldn't confirm that the organization was created. Check your organizations before trying again.";
const RELOAD =
  'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.';

function press() {
  render(<CreateOrganizationForm />);
  fireEvent.change(screen.getByLabelText('Organization name'), {
    target: { value: 'Example Workspace' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create organization' }));
}

beforeEach(() => vi.clearAllMocks());

describe('CreateOrganizationForm when the request gets no answer', () => {
  it('says the organization could not be confirmed, and the button works again', async () => {
    action.mockRejectedValue(new TypeError('Failed to fetch'));
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(LOST));
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create organization' })).toBeEnabled(),
    );
  });

  it('tells a page older than the server to reload', async () => {
    action.mockRejectedValue(outOfDate());
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(RELOAD));
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when the call is answered by a redirect', async () => {
    action.mockRejectedValue(signInRedirect());
    press();
    await waitFor(() => expect(action).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create organization' })).toBeEnabled(),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it('shows an answered refusal as before', async () => {
    action.mockResolvedValue({ ok: false, error: { message: 'That name is taken.' } });
    press();
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('That name is taken.'));
  });
});
