import Link from 'next/link';

import { ExternalShell, ExternalStatusCard } from '@/components/auth/external-shell';
import { PortalShop } from '@/components/portal/portal-shop';
import { AppearanceAccountSync } from '@/components/theme/appearance-provider';
import { Button } from '@/components/ui/button';
import { exchangeCreateEnabled } from '@/lib/returns/exchange-switch';
import {
  portalCatalog,
  portalOrderCount,
  portalOrders,
  portalReturnsEnabled,
  resolvePortalContext,
} from '@/server/services/portal';
// Liquid Glass for the pages people open from a link (stage 4:
// styles/liquid-glass/pages/links.css): every rule is scoped to the inert
// data-glass-page="links" root on the external frame (ExternalShell glassPage="links") and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/links.css';

export const dynamic = 'force-dynamic';

/**
 * B2B customer portal (P2/P3): the CUSTOMER-facing storefront. Renders only
 * for signed-in users mapped through customer_users; everything is
 * server-mediated with safe projections (see services/portal.ts).
 *
 * Redesign (P5.1 step B): both states sit on the shared external frame
 * (ExternalShell: no app shell, no session reads of its own). The signed-in
 * portal is the frame's column at the portal's own width (max-w-4xl, as
 * before) under the supplier's brand: logo, name, "Ordering portal ·
 * <customer>". No new reads; the header shows what it showed.
 *
 * Appearance (Liquid Glass, plans/REVISION-DEFAULT.md R13): the signed-in
 * customer is named to the appearance layer from the context this page
 * already resolved (no new read), so their Design and Theme are saved to
 * their own account and they get the one-time notice. The sign-in prompt
 * names nobody: a choice there stays on the device.
 */
export default async function PortalPage() {
  // The pass a pressed invite left (an HttpOnly cookie set by /auth/confirm,
  // docket S84) is read by the resolver, which alone decides what it may
  // store; the portal's actions never ask for it.
  const heard: { outcome: 'invite_needed' | 'pressed_not_opened' | null } = { outcome: null };
  const ctx = await resolvePortalContext({
    readInvitePass: true,
    report: (o) => {
      heard.outcome = o;
    },
  });

  if (!ctx && heard.outcome === 'invite_needed') {
    return (
      <ExternalShell glassPage="links" width="md">
        <ExternalStatusCard
          title="Open your invite to continue"
          body={
            <>
              Open your supplier&apos;s invite email and press its button. If the link has run
              out, ask that supplier to send it again.
            </>
          }
        />
      </ExternalShell>
    );
  }

  if (!ctx) {
    // The not-a-portal-user prompt on the shared external frame (P5.1): one
    // status card with its own words and its one way in.
    return (
      <ExternalShell glassPage="links" width="md">
        <ExternalStatusCard
          title="Supplier ordering portal"
          body={
            <>
              Sign in with the email address your supplier invited, and this page becomes your
              catalog. If you believe you should have access, contact your supplier for an invite.
            </>
          }
          action={
            <Button asChild className="h-11 px-5">
              <Link href="/signin?redirect=%2Fportal">Sign in</Link>
            </Button>
          }
        />
      </ExternalShell>
    );
  }

  const [catalog, ordersRead, totalOrders, returnsEnabled] = await Promise.all([
    portalCatalog(ctx),
    portalOrders(ctx),
    portalOrderCount(ctx),
    portalReturnsEnabled(ctx),
  ]);

  return (
    <ExternalShell glassPage="links" className="max-w-4xl">
      <AppearanceAccountSync userId={ctx.userId} />
      {heard.outcome === 'pressed_not_opened' ? (
        <p
          role="status"
          className="border-border bg-muted text-foreground mb-6 rounded-lg border px-4 py-3 text-[14px] leading-[21px]"
        >
          The invite you pressed was not opened. You are already set up with {ctx.orgName}. To
          order from another supplier, ask {ctx.orgName} or that supplier to help.
        </p>
      ) : null}
      <header className="border-border mb-8 flex items-center gap-3 border-b pb-4">
        {ctx.orgLogoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- external org logo, sized fixed
          <img
            src={ctx.orgLogoUrl}
            alt=""
            className="border-border h-9 w-9 shrink-0 rounded-lg border object-cover"
          />
        ) : null}
        <div className="min-w-0">
          <h1 className="text-foreground font-display text-[22px] font-medium leading-[1.25] tracking-[-0.02em] [overflow-wrap:anywhere]">
            {ctx.orgName}
          </h1>
          <p className="text-muted-foreground text-[13.5px] leading-[20.25px]">
            Ordering portal · {ctx.customerName}
          </p>
        </div>
      </header>

      <PortalShop
        catalog={catalog}
        orders={ordersRead.orders}
        ordersFailed={ordersRead.failed}
        totalOrders={totalOrders}
        returnsEnabled={returnsEnabled}
        exchangesEnabled={exchangeCreateEnabled()}
        pricingMode={ctx.pricingMode}
      />
    </ExternalShell>
  );
}
