import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * B11 part 4c: starting a checkout and opening the subscription portal both
 * ask for billing:manage (BillingService.createCheckoutSession and
 * createPortalSession). Someone who may read Billing but not manage it was
 * shown the buttons and then refused. The buttons now show only to someone
 * who can use them.
 */

vi.mock('@/server/actions/billing', () => ({
  createCheckoutSessionAction: vi.fn(),
  createPortalSessionAction: vi.fn(),
}));

import { BillingActions } from './billing-actions';

describe('Billing buttons follow billing:manage (B11 part 4c)', () => {
  it('free plan: both upgrade buttons for someone who can manage billing', () => {
    render(<BillingActions currentPlan="free" hasStripeCustomer={false} canManage />);
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Business' })).toBeInTheDocument();
  });

  it('free plan: no button for someone who can only read billing', () => {
    const { container } = render(
      <BillingActions currentPlan="free" hasStripeCustomer={false} canManage={false} />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('paid plan: Manage subscription and the upgrade for someone who can manage billing', () => {
    render(<BillingActions currentPlan="pro" hasStripeCustomer canManage />);
    expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade to Business' })).toBeInTheDocument();
  });

  it('paid plan: no button for someone who can only read billing', () => {
    for (const plan of ['pro', 'business'] as const) {
      const { container, unmount } = render(
        <BillingActions currentPlan={plan} hasStripeCustomer canManage={false} />,
      );
      expect(screen.queryByRole('button')).toBeNull();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('enterprise: the same line for everyone, since it offers nothing to press', () => {
    for (const canManage of [true, false]) {
      const { unmount } = render(
        <BillingActions currentPlan="enterprise" hasStripeCustomer canManage={canManage} />,
      );
      expect(
        screen.getByText(
          'Enterprise billing is managed manually. Contact your account manager for changes.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
  });
});
