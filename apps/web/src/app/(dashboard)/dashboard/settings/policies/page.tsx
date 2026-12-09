import type { Metadata } from 'next';
import Link from 'next/link';

import {
  POLICY_ADMIN_COPY,
  POLICY_KIND_LABELS,
  POLICY_PAGE_COPY,
  POLICY_STARTERS,
  POLICY_STATUS_LABELS,
  policyAcknowledgedCount,
  policyVersionLabel,
  resolveOrgTimezone,
} from '@stockpilot/core';

import { TryAgainButton } from '@/components/dashboard/try-again-button';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { sendAwayFromPolicyAdmin } from '@/components/policies/admin-page-gate';
import { SettingsPage, SettingsPanel } from '@/components/settings/settings-nav';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { policyDay } from '@/lib/policies/policy-dates';
import { POLICY_ADMIN_NEW_PATH, POLICY_ADMIN_PATH, policyAdminPath } from '@/lib/policies/policy-links';
import { withContext } from '@/server/services/context';
import {
  assertMayManagePolicies,
  PolicyAdminService,
  type AdminPolicyRow,
  type PolicyRead,
  type PolicySeat,
} from '@/server/services/policies';
import { IntentLink } from '@/components/ui/intent-link';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Policies — Settings' };

/**
 * POLICIES, for owners and admins (part 8 of the security tools): every
 * policy of the organization with the count of the current round ("N of M
 * members have acknowledged it", with its correction part), and the way to
 * start a new one from a blank page or from one of core's two examples
 * (marked "a starting point, not legal advice").
 *
 * Asked in the sign-in alerts page's order before anything is read: the
 * authenticator step, then the role (assertMayManagePolicies). A member who is
 * not an owner or admin is sent to Settings and never sees this page. A
 * support (act-as) session reads it and gets no control that writes.
 */
export default async function PoliciesSettingsPage() {
  const ctx = await withContext();
  try {
    assertMayManagePolicies(ctx);
  } catch (e) {
    sendAwayFromPolicyAdmin(e, POLICY_ADMIN_PATH, '/dashboard/settings');
  }

  const svc = new PolicyAdminService(ctx);
  let list: PolicyRead<AdminPolicyRow[]>;
  let seat: PolicySeat;
  let timeZone: string;
  try {
    [list, seat, timeZone] = await Promise.all([
      svc.list(),
      svc.seat(),
      getOrgRowForRequest(ctx.organizationId)
        .then((org) => resolveOrgTimezone(org?.timezone))
        .catch(() => resolveOrgTimezone(null)),
    ]);
  } catch (e) {
    sendAwayFromPolicyAdmin(e, POLICY_ADMIN_PATH, '/dashboard/settings/security');
  }

  const mayWrite = seat === 'member';

  return (
    <SettingsPage width="wide">
      <PageHeader
        title={POLICY_ADMIN_COPY.pageTitle}
        subline={POLICY_ADMIN_COPY.pageIntro}
        back={<PageHeaderBackLink href="/dashboard/settings/security">← Back to security</PageHeaderBackLink>}
      />

      <p className="text-muted-foreground text-[13px]">{POLICY_ADMIN_COPY.whatItRecords}</p>

      {seat === 'support' && (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {POLICY_ADMIN_COPY.actAsReadOnly}
        </p>
      )}
      {seat === 'unknown' && (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {POLICY_PAGE_COPY.seatUnknown}
        </p>
      )}

      {mayWrite && (
        <SettingsPanel title={POLICY_ADMIN_COPY.newPolicy} description={POLICY_PAGE_COPY.adminLinkDescription}>
          <div className="flex flex-wrap items-start gap-3">
            <Button asChild size="sm">
              <Link href={POLICY_ADMIN_NEW_PATH}>{POLICY_PAGE_COPY.blank}</Link>
            </Button>
            {POLICY_STARTERS.map((s) => (
              <div key={s.kind} className="space-y-1">
                <Button asChild size="sm" variant="outline">
                  <IntentLink href={`${POLICY_ADMIN_NEW_PATH}?starter=${s.kind}`}>
                    {POLICY_PAGE_COPY.starterPick}: {s.title}
                  </IntentLink>
                </Button>
                <p className="text-muted-foreground text-[12px]">{POLICY_PAGE_COPY.starterBadge}</p>
              </div>
            ))}
          </div>
        </SettingsPanel>
      )}

      <SettingsPanel
        headingId="policies-heading"
        landmark={list.state !== 'ok' || list.value.length === 0}
        title={POLICY_ADMIN_COPY.pageTitle}
        description={POLICY_ADMIN_COPY.automaticReminders}
        flush
      >
        {list.state !== 'ok' ? (
          <div role="alert" className="space-y-3 px-[18px] py-4 text-[13.5px]">
            <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
            <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
          </div>
        ) : list.value.length === 0 ? (
          <p className="text-muted-foreground px-[18px] py-4 text-[13px]">{POLICY_PAGE_COPY.noPoliciesAdmin}</p>
        ) : (
          <Table scrollLabelledBy="policies-heading" className="min-w-[720px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Policy</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Acknowledged</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.value.map((row) => (
                <TableRow key={row.policyId}>
                  <TableCell className="max-w-[22rem] whitespace-normal [overflow-wrap:anywhere]">
                    <Link
                      href={policyAdminPath(row.policyId)}
                      prefetch={false}
                      className="text-foreground font-medium underline-offset-2 hover:underline"
                    >
                      <bdi>{row.title}</bdi>
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{POLICY_KIND_LABELS[row.kind]}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={row.status === 'published' ? 'success' : 'secondary'}>
                        {POLICY_STATUS_LABELS[row.status]}
                      </Badge>
                      {row.hasDraft && row.status !== 'draft' && (
                        <Badge variant="outline">{POLICY_PAGE_COPY.draftBadge}</Badge>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-[12.5px]">
                    {row.currentVersionNumber !== null ? (
                      <>
                        {policyVersionLabel(row.currentVersionNumber, row.currentNeedsAcknowledgement !== false)}
                        <span className="block">{policyDay(row.currentPublishedAt, timeZone)}</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell className="text-[12.5px]">
                    {row.currentVersionNumber === null ? (
                      <span className="text-muted-foreground">{POLICY_ADMIN_COPY.notPublished}</span>
                    ) : (
                      <>
                        <span>
                          {policyAcknowledgedCount(row.acknowledged, row.members, row.acknowledgedBeforeCorrection)}
                        </span>
                        {row.acknowledgedBeforeCorrection > 0 && (
                          <span className="text-muted-foreground block">
                            {POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain}
                          </span>
                        )}
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SettingsPanel>
    </SettingsPage>
  );
}
