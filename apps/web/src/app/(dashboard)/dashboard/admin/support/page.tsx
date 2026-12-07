import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { SupportTriage } from '@/components/admin/support-triage';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { currentUserIsPlatformAdmin } from '@/lib/auth/platform-admin';
import { requireOrgContext } from '@/lib/auth/session';
import {
  SUPPORT_TICKETS_LIMIT,
  countSupportTickets,
  listSupportTickets,
} from '@/server/services/support-tickets';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Support tickets · Admin' };

export default async function AdminSupportPage() {
  // The member's context first, as on every dashboard page: no session, no
  // organization and an authenticator code still owed are answered here, by
  // the page itself, before the gate below or any ticket is read.
  await requireOrgContext();
  // Platform-admin only — support tickets are StockPilot's own inbox, not
  // per-org data. Non-admins bounce to the dashboard. Gated on the VERIFIED
  // auth email, never the user-writable profile column.
  if (!(await currentUserIsPlatformAdmin())) redirect('/dashboard');

  // The list reads one ticket past its limit: more than the limit means the
  // list was cut. Only the first SUPPORT_TICKETS_LIMIT are shown.
  const read = await listSupportTickets();
  const reachedLimit = read.length > SUPPORT_TICKETS_LIMIT;
  const tickets = reachedLimit ? read.slice(0, SUPPORT_TICKETS_LIMIT) : read;
  // The header's numbers: a list that was not cut counts its own tickets. A
  // cut list holds only the newest SUPPORT_TICKETS_LIMIT, so its header asks
  // for the real totals instead of counting what is shown.
  const totals = reachedLimit
    ? await countSupportTickets()
    : {
        total: tickets.length,
        open: tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
      };

  return (
    <div
      data-glass-page="admin"
      data-glass-view="support"
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
    >
      <PageHeader
        back={<PageHeaderBackLink href="/dashboard/admin">← Admin</PageHeaderBackLink>}
        title="Support tickets"
        subline={`${totals.open} open · ${totals.total} total — submitted from the public support page.`}
      />

      <SupportTriage tickets={tickets} />

      {reachedLimit ? (
        <p className="text-muted-foreground text-[12.5px]">
          Showing the first {SUPPORT_TICKETS_LIMIT} support tickets.
        </p>
      ) : null}
    </div>
  );
}
