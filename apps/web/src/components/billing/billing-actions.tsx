'use client';

import { ExternalLink, Loader2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { createCheckoutSessionAction, createPortalSessionAction } from '@/server/actions/billing';

import type { PlanId } from '@stockpilot/core';

/**
 * The plan's buttons. Starting a checkout and opening the subscription portal
 * both ask for billing:manage on the server, so the buttons show only to
 * someone who holds it (`canManage`); someone who can only read Billing sees
 * the plan above and no button they would be refused on (B11 part 4c). The
 * Enterprise line offers nothing to press, so everyone reads it.
 */
export function BillingActions({
  currentPlan,
  hasStripeCustomer,
  canManage,
}: {
  currentPlan: PlanId;
  hasStripeCustomer: boolean;
  /** The caller holds billing:manage (overrides applied), worked out on the server. */
  canManage: boolean;
}) {
  const [loading, setLoading] = React.useState<string | null>(null);

  async function startCheckout(plan: 'pro' | 'business', interval: 'monthly' | 'yearly') {
    setLoading(`${plan}-${interval}`);
    let res: Awaited<ReturnType<typeof createCheckoutSessionAction>>;
    try {
      res = await createCheckoutSessionAction({ plan, interval });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The action only asks the payment provider for
      // a checkout page to open (server/services/billing.ts
      // createCheckoutSession): the plan changes, and a card is charged, only
      // when the person finishes that page. A lost answer opened no page, so
      // pressing again is safe.
      toast.error(
        requestFailedMessage(e, `start the upgrade to ${plan === 'pro' ? 'Pro' : 'Business'}`),
      );
      return;
    } finally {
      setLoading(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    window.location.href = res.data.url;
  }

  async function openPortal() {
    setLoading('portal');
    let res: Awaited<ReturnType<typeof createPortalSessionAction>>;
    try {
      res = await createPortalSessionAction();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The action only asks the payment provider for
      // a link to the subscription page (server/services/billing.ts
      // createPortalSession) and changes nothing, so pressing again is safe.
      toast.error(requestFailedMessage(e, 'open Manage subscription'));
      return;
    } finally {
      setLoading(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    window.location.href = res.data.url;
  }

  if (currentPlan === 'enterprise') {
    return (
      <p className="text-muted-foreground pt-1 text-[13px]">
        Enterprise billing is managed manually. Contact your account manager for changes.
      </p>
    );
  }

  if (!canManage) return null;

  if (currentPlan === 'free') {
    return (
      <div className="flex flex-wrap gap-2 pt-2">
        <Button
          variant="gradient"
          onClick={() => startCheckout('pro', 'monthly')}
          disabled={loading === 'pro-monthly'}
        >
          {loading === 'pro-monthly' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Upgrade to Pro
        </Button>
        <Button
          variant="outline"
          onClick={() => startCheckout('business', 'monthly')}
          disabled={loading === 'business-monthly'}
        >
          {loading === 'business-monthly' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Upgrade to Business
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2 pt-2">
      {hasStripeCustomer && (
        <Button variant="default" onClick={openPortal} disabled={loading === 'portal'}>
          {loading === 'portal' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Manage subscription
          {loading === 'portal' ? null : <ExternalLink aria-hidden className="h-3.5 w-3.5" />}
        </Button>
      )}
      {currentPlan === 'pro' && (
        <Button
          variant="outline"
          onClick={() => startCheckout('business', 'monthly')}
          disabled={loading === 'business-monthly'}
        >
          {loading === 'business-monthly' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Upgrade to Business
        </Button>
      )}
    </div>
  );
}
