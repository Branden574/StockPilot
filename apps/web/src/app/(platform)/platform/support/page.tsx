import type { Metadata } from 'next';

import { SupportTriage } from '@/components/admin/support-triage';
import { PageHeader } from '@/components/patterns/page-header';
import { PlatformPage } from '@/components/platform/platform-page';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import {
  SUPPORT_TICKETS_LIMIT,
  countSupportTickets,
  createAttachmentSignedUrls,
  listSupportTickets,
} from '@/server/services/support-tickets';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css), then the console's own frame (pages/platform.css): every
// rule is scoped to this area's [data-glass-page] root and to glass, so Classic
// never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';
import '@/styles/liquid-glass/pages/platform.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Support tickets · Platform' };

/**
 * Support-ticket triage, folded into the platform console. Gate is the
 * (platform) layout; the ticket service is service-role behind that gate.
 */
export default async function PlatformSupportPage() {
  // In-page gate — the layout renders in parallel and can't stop this body's
  // service-role read of EVERY tenant's support tickets.
  await requirePlatformAdmin();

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

  // Screenshots live in a PRIVATE bucket with no read policy — mint 1-hour
  // signed URLs server-side (service-role) behind the platform-admin gate,
  // in one batched storage call.
  const paths = tickets.flatMap((t) => (t.attachmentPath ? [t.attachmentPath] : []));
  const urlByPath = await createAttachmentSignedUrls(paths);
  const attachmentUrls: Record<string, string> = {};
  for (const t of tickets) {
    const url = t.attachmentPath ? urlByPath[t.attachmentPath] : undefined;
    if (url) attachmentUrls[t.id] = url;
  }

  return (
    <PlatformPage>
      <PageHeader
        title="Support tickets"
        subline={`${totals.open} open · ${totals.total} total — submitted from the public support page.`}
      />
      <SupportTriage tickets={tickets} attachmentUrls={attachmentUrls} />

      {reachedLimit ? (
        <p className="text-muted-foreground text-[12.5px]">
          Showing the first {SUPPORT_TICKETS_LIMIT} support tickets.
        </p>
      ) : null}
    </PlatformPage>
  );
}
