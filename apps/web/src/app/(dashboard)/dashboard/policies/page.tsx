import Link from 'next/link';

import {
  POLICY_KIND_LABELS,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  POLICY_STATUS_LABELS,
  policyAcknowledgedLine,
  policyCorrectedOnLine,
  policyPublishedLine,
  policyYouAcknowledgedVersion,
  resolveOrgTimezone,
} from '@stockpilot/core';

import { TryAgainButton } from '@/components/dashboard/try-again-button';
import { DetailSection } from '@/components/patterns/detail-section';
import { PageHeader } from '@/components/patterns/page-header';
import { Badge } from '@/components/ui/badge';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { policyDay } from '@/lib/policies/policy-dates';
import { policyMemberPath } from '@/lib/policies/policy-links';
import { withContext } from '@/server/services/context';
import { PolicyMemberService, type MemberPolicyRow } from '@/server/services/policies';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Policies' };

/**
 * POLICIES (part 8 of the security tools): the published policies of the
 * organization the member is in, owed first, with their own state: to
 * acknowledge, acknowledged (which version, when, on the website or the
 * phone), corrected since they acknowledged it, and the retired ones they
 * acknowledged. For every member (server/services/policies.ts: the member's
 * own read; the database decides what each may see).
 *
 * A list that could not be read says so (never "no policies"). A support
 * (act-as) session reads the list and is told it cannot acknowledge.
 */
export default async function PoliciesPage() {
  const ctx = await withContext();
  const svc = new PolicyMemberService(ctx);
  const [list, seat, timeZone] = await Promise.all([
    svc.list(),
    svc.seat(),
    getOrgRowForRequest(ctx.organizationId)
      .then((org) => resolveOrgTimezone(org?.timezone))
      .catch(() => resolveOrgTimezone(null)),
  ]);

  const header = <PageHeader title={POLICY_MEMBER_COPY.pageTitle} subline={POLICY_MEMBER_COPY.pageIntro} />;

  if (list.state !== 'ok') {
    return (
      <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 pb-16 sm:px-8">
        {header}
        <div role="alert" className="border-border bg-card space-y-3 rounded-lg border p-4 text-[14px]">
          <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
          <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
        </div>
      </div>
    );
  }

  const rows = list.value;
  const owed = rows.filter((r) => r.owed);
  const acknowledged = rows.filter((r) => !r.owed && r.status === 'published' && r.acknowledged);
  // Published, neither owed nor acknowledged: a support session, or a member the database does not ask.
  const other = rows.filter((r) => !r.owed && r.status === 'published' && !r.acknowledged);
  const retired = rows.filter((r) => r.status === 'retired');

  return (
    <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 pb-16 sm:px-8">
      {header}

      {seat === 'support' && (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {POLICY_PAGE_COPY.supportCannotAcknowledge}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[14px]">{POLICY_MEMBER_COPY.noPolicies}</p>
      ) : (
        <>
          {owed.length > 0 && (
            <PolicyGroup title={POLICY_PAGE_COPY.listHeadingOwed} rows={owed} timeZone={timeZone} />
          )}
          {owed.length === 0 && seat === 'member' && acknowledged.length > 0 && other.length === 0 && (
            <p className="text-[14px]">{POLICY_MEMBER_COPY.noneOwed}</p>
          )}
          {acknowledged.length > 0 && (
            <PolicyGroup title={POLICY_PAGE_COPY.listHeadingDone} rows={acknowledged} timeZone={timeZone} />
          )}
          {other.length > 0 && (
            <PolicyGroup title={POLICY_STATUS_LABELS.published} rows={other} timeZone={timeZone} />
          )}
          {retired.length > 0 && (
            <PolicyGroup title={POLICY_PAGE_COPY.listHeadingRetired} rows={retired} timeZone={timeZone} />
          )}
        </>
      )}
    </div>
  );
}

function PolicyGroup({ title, rows, timeZone }: { title: string; rows: MemberPolicyRow[]; timeZone: string }) {
  return (
    <DetailSection title={title} flush>
      <ul className="divide-border divide-y">
        {rows.map((row) => (
          <li key={row.policyId} className="space-y-1 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={policyMemberPath(row.policyId)}
                prefetch={false}
                className="text-foreground text-[15px] font-medium underline-offset-2 hover:underline"
              >
                <bdi>{row.title}</bdi>
              </Link>
              {row.owed && <Badge variant="warning">{POLICY_MEMBER_COPY.owedBadge}</Badge>}
              {row.acknowledged && <Badge variant="success">{POLICY_PAGE_COPY.acknowledgedBadge}</Badge>}
              {row.status === 'retired' && <Badge variant="secondary">{POLICY_PAGE_COPY.retiredBadge}</Badge>}
              {row.correctedSinceAcknowledged && (
                <Badge variant="outline">{POLICY_PAGE_COPY.correctedBadge}</Badge>
              )}
            </div>
            <p className="text-muted-foreground text-[13px]">
              {POLICY_KIND_LABELS[row.kind]} · {policyPublishedLine(row.versionNumber, policyDay(row.publishedAt, timeZone))}
            </p>
            <MemberState row={row} timeZone={timeZone} />
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

function MemberState({ row, timeZone }: { row: MemberPolicyRow; timeZone: string }) {
  if (row.status === 'retired') {
    return <p className="text-muted-foreground text-[13px]">{POLICY_MEMBER_COPY.retiredNote}</p>;
  }
  if (row.acknowledged && row.acknowledgedAt && row.acknowledgedMethod) {
    return (
      <p className="text-[13px]">
        {policyAcknowledgedLine(policyDay(row.acknowledgedAt, timeZone), row.acknowledgedMethod)}
        {row.acknowledgedVersionNumber !== null && ` ${policyYouAcknowledgedVersion(row.acknowledgedVersionNumber)}`}
        {row.correctedSinceAcknowledged &&
          row.lastCorrectedAt &&
          ` ${policyCorrectedOnLine(policyDay(row.lastCorrectedAt, timeZone))}`}
      </p>
    );
  }
  if (row.owed) {
    return <p className="text-[13px]">{POLICY_PAGE_COPY.notAcknowledgedYet}</p>;
  }
  return null;
}
