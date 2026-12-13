import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/patterns/page-header';
import { EmailRoutingPanel } from '@/components/settings/email-routing-panel';
import { SettingsPage } from '@/components/settings/settings-nav';
import { getOrgEmailRouting } from '@/lib/dashboard/cached-org';
import { withContext } from '@/server/services/context';

import { canEditOrganizationSetup } from '@stockpilot/core';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const metadata: Metadata = { title: 'Email routing' };

/**
 * Per-org compose-email routing (organizations.email_routing, migration
 * 0337): where the delivery-request and maintenance-request email actions
 * address their drafts, configured per organization.
 *
 * Gate: the owner or admin role AND `organization:update` — the pair the RLS
 * floor asks (organizations_update = admin role), so this page can never show
 * a form its viewer's role could not save. The server action re-gates on the
 * same pair plus the org MFA policy; this redirect is the discoverability
 * gate, not the security boundary.
 *
 * The two features resolve independently (an org may configure one, both,
 * or neither), so the page reads both states and the panel renders a card
 * per feature. The read is the SAME resolver every compose surface uses
 * (getOrgEmailRouting -> core's parseOrgEmailRouting -> the branded
 * factories), so the status shown here can never disagree with what the
 * surfaces actually do.
 */
export default async function EmailRoutingSettingsPage() {
  const ctx = await withContext();
  if (!canEditOrganizationSetup(ctx)) redirect('/dashboard/settings');

  const [deliveryRouting, maintenanceRouting] = await Promise.all([
    getOrgEmailRouting(ctx.organizationId, 'delivery_request'),
    getOrgEmailRouting(ctx.organizationId, 'maintenance_request'),
  ]);

  return (
    <SettingsPage>
      <PageHeader
        title="Email routing"
        subline={
          <>
            Where the delivery-request and maintenance-request email actions address their drafts.
            Each feature routes independently: members see the email action only for features with a
            valid To and CC configured here. StockPilot opens drafts in the sender&apos;s own mail
            app — it never sends anything itself.
          </>
        }
      />
      <EmailRoutingPanel
        initialDelivery={deliveryRouting}
        initialMaintenance={maintenanceRouting}
      />
    </SettingsPage>
  );
}
