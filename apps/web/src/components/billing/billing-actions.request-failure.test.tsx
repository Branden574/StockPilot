import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the upgrade buttons and Manage subscription set a loading state,
// awaited the action with no catch and cleared the state only when the action
// answered. A call that got no answer left the button spinning for good and
// said nothing. Neither action changes the plan: each asks the payment
// provider for a page to open, so pressing again is safe.

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/billing', () => ({
  createCheckoutSessionAction: vi.fn(),
  createPortalSessionAction: vi.fn(),
}));

import { toast } from 'sonner';

import { createCheckoutSessionAction, createPortalSessionAction } from '@/server/actions/billing';
import { offline, outOfDate } from '@/test/rejected-request';

import { BillingActions } from './billing-actions';

beforeEach(() => vi.clearAllMocks());

describe('Billing buttons when the request gets no answer', () => {
  it('Upgrade to Pro says to try again, and can be pressed again', async () => {
    vi.mocked(createCheckoutSessionAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<BillingActions currentPlan="free" hasStripeCustomer={false} canManage />);
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't start the upgrade to Pro. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeEnabled(),
    );
  });

  it('Upgrade to Business names Business', async () => {
    vi.mocked(createCheckoutSessionAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<BillingActions currentPlan="pro" hasStripeCustomer canManage />);
    await user.click(screen.getByRole('button', { name: 'Upgrade to Business' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't start the upgrade to Business. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Upgrade to Business' })).toBeEnabled(),
    );
  });

  it('Manage subscription says to try again, and can be pressed again', async () => {
    vi.mocked(createPortalSessionAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<BillingActions currentPlan="pro" hasStripeCustomer canManage />);
    await user.click(screen.getByRole('button', { name: 'Manage subscription' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't open Manage subscription. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled(),
    );
  });

  it('a page older than the server says to reload', async () => {
    vi.mocked(createPortalSessionAction).mockRejectedValueOnce(outOfDate());
    const user = userEvent.setup();
    render(<BillingActions currentPlan="pro" hasStripeCustomer canManage />);
    await user.click(screen.getByRole('button', { name: 'Manage subscription' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't open Manage subscription. Reload the page, then try again.",
      ),
    );
  });
});
