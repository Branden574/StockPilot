import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  POLICY_ACK_METHOD_LABELS,
  POLICY_ADMIN_COPY,
  POLICY_KIND_LABELS,
  POLICY_PAGE_COPY,
  POLICY_STATUS_LABELS,
  policyAcknowledgedCount,
  policyAcknowledgedVersionLine,
  policyJoinedLine,
  policyPersonLabel,
  policyRemindedLine,
  policyRemindNowTooSoon,
  policyVersionLabel,
  resolveOrgTimezone,
  type PolicyCount,
} from '@stockpilot/core';

import { TryAgainButton } from '@/components/dashboard/try-again-button';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { sendAwayFromPolicyAdmin } from '@/components/policies/admin-page-gate';
import {
  DownloadRecordButton,
  RemindNowButton,
  RetirePolicyButton,
} from '@/components/policies/policy-admin-controls';
import { PolicyBlocks } from '@/components/policies/policy-blocks';
import { PolicyEditor } from '@/components/policies/policy-editor';
import { SettingsPage, SettingsPanel } from '@/components/settings/settings-nav';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { policyDay, policyWhen } from '@/lib/policies/policy-dates';
import { POLICY_ADMIN_PATH, policyAdminPath } from '@/lib/policies/policy-links';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { ServiceError, withContext } from '@/server/services/context';
import {
  assertMayManagePolicies,
  PolicyAdminService,
  type PolicyAdminDetail,
  type PolicyRead,
  type PolicyRecordRow,
  type PolicySeat,
  type PolicyStatusView,
  type PolicyTextView,
} from '@/server/services/policies';

import { IntentLink } from '@/components/ui/intent-link';
// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Policy — Settings' };

function versionOf(raw: string | string[] | undefined): number | null {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,5}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * ONE POLICY, for owners and admins (part 8 of the security tools): the
 * editor (the draft, or the current text to start a new draft from), Publish
 * as a new version or as a correction, Retire; who has acknowledged the
 * current round (when, on the website or the phone, which version, and when
 * the current text is a later correction of what they agreed to) and who has
 * not (current members only, with their reminders; invited people apart);
 * Remind now (with why it cannot be pressed when it cannot); the versions; the
 * full record and its CSV.
 *
 * The same gate as the list page, before anything is read. Another
 * organization's policy is Page not found. A part that could not be read says
 * so, never "nobody". A support (act-as) session reads everything and gets no
 * control that writes (the CSV is a read).
 */
export default async function PolicyAdminPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  notFoundUnlessUuid(id);
  const ctx = await withContext();
  const here = policyAdminPath(id);
  try {
    assertMayManagePolicies(ctx);
  } catch (e) {
    sendAwayFromPolicyAdmin(e, here, '/dashboard/settings');
  }
  const query = await searchParams;
  const version = versionOf(query.version);
  const justSaved = query.saved === '1';
  const svc = new PolicyAdminService(ctx);

  let detail: PolicyRead<PolicyAdminDetail>;
  let seat: PolicySeat;
  let timeZone: string;
  try {
    [detail, seat, timeZone] = await Promise.all([
      svc.detail(id),
      svc.seat(),
      getOrgRowForRequest(ctx.organizationId)
        .then((org) => resolveOrgTimezone(org?.timezone))
        .catch(() => resolveOrgTimezone(null)),
    ]);
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    sendAwayFromPolicyAdmin(e, here, POLICY_ADMIN_PATH);
  }

  const back = (
    <PageHeaderBackLink href={POLICY_ADMIN_PATH}>← {POLICY_PAGE_COPY.backToPolicies}</PageHeaderBackLink>
  );
  if (detail.state !== 'ok') {
    return (
      <SettingsPage width="wide">
        <PageHeader title={POLICY_ADMIN_COPY.pageTitle} back={back} />
        <div role="alert" className="border-border bg-card space-y-3 rounded-lg border p-4 text-[14px]">
          <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
          <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
        </div>
      </SettingsPage>
    );
  }

  const { draft, status, record } = detail.value;
  const current = draft.current;
  const mayWrite = seat === 'member';

  // The words to show: a version asked for, or (for the editor) the current text when no draft is saved.
  let shown: PolicyRead<PolicyTextView> | null = null;
  const wantVersion = version ?? (draft.draft === null && current ? current.versionNumber : null);
  if (wantVersion !== null) {
    try {
      shown = await svc.versionText(id, wantVersion);
    } catch (e) {
      if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'conflict')) shown = null;
      else sendAwayFromPolicyAdmin(e, here, POLICY_ADMIN_PATH);
    }
  }
  const currentText = version === null && shown?.state === 'ok' ? shown.value : null;
  const versionView = version !== null && shown?.state === 'ok' ? shown.value : null;

  // The confirm step's counts (review 8-web M2): a count that is not known is
  // 'unknown' and said without a number, never 0. For a policy never published
  // the status answers members 0 (its lists are built once a version exists),
  // so the first publish takes the admin list's count of current members (the
  // rule the publish asks by), read only when the editor is drawn.
  const statusCounts = status.state === 'ok' ? status.value.counts : null;
  const editorShown = mayWrite && draft.status !== 'retired';
  const members: PolicyCount =
    current === null
      ? editorShown
        ? await svc.membersAskedByPublish(id)
        : 'unknown'
      : statusCounts && statusCounts.members > 0
        ? statusCounts.members
        : 'unknown';
  const counts = {
    members,
    invited: statusCounts ? statusCounts.invited : ('unknown' as const),
    acknowledged: current === null ? 0 : statusCounts ? statusCounts.acknowledged : ('unknown' as const),
  };

  const editorInitial = draft.draft
    ? { kind: draft.draft.kind, title: draft.draft.title, body: draft.draft.body }
    : currentText
      ? { kind: currentText.kind, title: currentText.title, body: currentText.body }
      : null;

  return (
    <SettingsPage width="wide">
      <PageHeader
        title={<bdi>{draft.title}</bdi>}
        subline={[
          POLICY_KIND_LABELS[draft.kind],
          POLICY_STATUS_LABELS[draft.status],
          current
            ? `${policyVersionLabel(current.versionNumber, current.needsAcknowledgement)}, ${policyDay(current.publishedAt, timeZone)}`
            : POLICY_ADMIN_COPY.notPublished,
        ].join(' · ')}
        back={back}
      />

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
      {draft.status === 'retired' && (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {POLICY_PAGE_COPY.retired}
        </p>
      )}

      {versionView && (
        <SettingsPanel
          title={policyVersionLabel(versionView.versionNumber, versionView.needsAcknowledgement)}
          description={
            <>
              {policyDay(versionView.publishedAt, timeZone)} ·{' '}
              <Link href={here} className="underline underline-offset-2">
                {POLICY_PAGE_COPY.readCurrent}
              </Link>
            </>
          }
        >
          <p className="mb-3 text-[15px] font-semibold">
            <bdi>{versionView.title}</bdi>
          </p>
          <PolicyBlocks body={versionView.body} headingLevel={3} />
        </SettingsPanel>
      )}

      {editorShown && editorInitial && (
        <SettingsPanel
          title={POLICY_ADMIN_COPY.editPolicy}
          description={POLICY_ADMIN_COPY.whatItRecords}
        >
          <PolicyEditor
            policyId={draft.policyId}
            initial={editorInitial}
            saved={draft.draft ? { kind: draft.draft.kind, title: draft.draft.title, body: draft.draft.body } : null}
            savedHash={draft.draft?.textHash ?? null}
            justSaved={justSaved}
            published={current !== null}
            currentTitle={current?.title ?? null}
            currentKind={current?.kind ?? null}
            counts={counts}
          />
        </SettingsPanel>
      )}
      {editorShown && !editorInitial && (
        <div role="alert" className="border-border bg-card space-y-3 rounded-lg border p-4 text-[14px]">
          <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
          <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
        </div>
      )}
      {!mayWrite && currentText && (
        <SettingsPanel title={policyVersionLabel(currentText.versionNumber, currentText.needsAcknowledgement)}>
          <p className="mb-3 text-[15px] font-semibold">
            <bdi>{currentText.title}</bdi>
          </p>
          <PolicyBlocks body={currentText.body} headingLevel={3} />
        </SettingsPanel>
      )}

      {current && (
        <StatusPanel
          policyId={draft.policyId}
          status={status}
          retired={draft.status === 'retired'}
          mayWrite={mayWrite}
          timeZone={timeZone}
        />
      )}

      {draft.versions.length > 0 && (
        <SettingsPanel title={POLICY_PAGE_COPY.historyHeading} flush>
          <ul className="divide-border divide-y">
            {draft.versions.map((v) => (
              <li key={v.versionId} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-[18px] py-2.5 text-[13px]">
                <span className="font-medium">{policyVersionLabel(v.versionNumber, v.needsAcknowledgement)}</span>
                <span className="text-muted-foreground">
                  {policyWhen(v.publishedAt, timeZone)} · <bdi>{policyPersonLabel({ name: v.publishedByName, accountDeleted: v.publishedByDeleted })}</bdi>
                </span>
                <IntentLink href={`${here}?version=${v.versionNumber}`} className="underline underline-offset-2">
                  <bdi>{v.title}</bdi>
                </IntentLink>
              </li>
            ))}
          </ul>
        </SettingsPanel>
      )}

      {current && (
        <SettingsPanel
          headingId="policy-record-heading"
          landmark={record.state !== 'ok' || record.value.length === 0}
          title={POLICY_PAGE_COPY.recordHeading}
          description={`${POLICY_PAGE_COPY.recordExplain} ${POLICY_PAGE_COPY.whereExplain}`}
          aside={<DownloadRecordButton policyId={draft.policyId} />}
          flush
        >
          <RecordTable record={record} currentVersion={current.versionNumber} timeZone={timeZone} />
        </SettingsPanel>
      )}

      {mayWrite && draft.status === 'published' && (
        <SettingsPanel title={POLICY_ADMIN_COPY.retire} description={POLICY_ADMIN_COPY.retireExplain}>
          <RetirePolicyButton policyId={draft.policyId} />
        </SettingsPanel>
      )}
    </SettingsPage>
  );
}

function StatusPanel({
  policyId,
  status,
  retired,
  mayWrite,
  timeZone,
}: {
  policyId: string;
  status: PolicyRead<PolicyStatusView>;
  retired: boolean;
  mayWrite: boolean;
  timeZone: string;
}) {
  if (status.state !== 'ok') {
    return (
      <SettingsPanel title={POLICY_ADMIN_COPY.acknowledgedHeading}>
        <div role="alert" className="space-y-3 text-[13.5px]">
          <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
          <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
        </div>
      </SettingsPanel>
    );
  }
  const s = status.value;
  const beforeCorrection = s.acknowledged.filter((a) => a.correctedSince).length;
  const current = s.currentVersionNumber ?? 0;
  const blockedReason =
    s.counts.notAcknowledged === 0
      ? POLICY_ADMIN_COPY.remindNowNobody
      : s.nextRemindNowAt && Date.parse(s.nextRemindNowAt) > Date.now()
        ? policyRemindNowTooSoon(policyWhen(s.nextRemindNowAt, timeZone))
        : null;

  return (
    <>
      <SettingsPanel
        title={POLICY_ADMIN_COPY.acknowledgedHeading}
        description={
          <>
            <span className="block">
              {policyAcknowledgedCount(s.counts.acknowledged, s.counts.members, beforeCorrection)}
            </span>
            {beforeCorrection > 0 && (
              <span className="block">{POLICY_ADMIN_COPY.acknowledgedBeforeCorrectionExplain}</span>
            )}
          </>
        }
        flush
      >
        {s.acknowledged.length === 0 ? (
          <p className="text-muted-foreground px-[18px] py-4 text-[13px]">{POLICY_PAGE_COPY.nobodyYet}</p>
        ) : (
          <Table className="min-w-[640px]" scrollLabel={POLICY_ADMIN_COPY.acknowledgedHeading}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Who</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Where</TableHead>
                <TableHead>Which version</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.acknowledged.map((a) => (
                <TableRow key={a.userId}>
                  <TableCell>
                    <bdi className="text-foreground">{policyPersonLabel({ name: a.name, accountDeleted: false })}</bdi>
                    {a.email && (
                      <bdi className="text-muted-foreground block text-[12px]">{a.email}</bdi>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                    {policyWhen(a.acknowledgedAt, timeZone)}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-[12.5px]">
                    {a.method ? POLICY_ACK_METHOD_LABELS[a.method] : '—'}
                  </TableCell>
                  <TableCell className="text-[12.5px]">
                    {policyAcknowledgedVersionLine(a.versionNumber, current, a.correctedSince)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SettingsPanel>

      <SettingsPanel
        title={POLICY_ADMIN_COPY.notAcknowledgedHeading}
        description={retired ? undefined : POLICY_ADMIN_COPY.automaticReminders}
        aside={mayWrite && !retired ? <RemindNowButton policyId={policyId} blockedReason={blockedReason} timeZone={timeZone} /> : undefined}
        flush
      >
        {s.notAcknowledged.length === 0 ? (
          <p className="text-muted-foreground px-[18px] py-4 text-[13px]">{POLICY_PAGE_COPY.everyoneAcknowledged}</p>
        ) : (
          <Table className="min-w-[640px]" scrollLabel={POLICY_ADMIN_COPY.notAcknowledgedHeading}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Who</TableHead>
                <TableHead>Asked since</TableHead>
                <TableHead>Reminders</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.notAcknowledged.map((n) => (
                <TableRow key={n.userId}>
                  <TableCell>
                    <bdi className="text-foreground">{policyPersonLabel({ name: n.name, accountDeleted: false })}</bdi>
                    {n.email && (
                      <bdi className="text-muted-foreground block text-[12px]">{n.email}</bdi>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                    {policyDay(n.owedSince, timeZone)}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-[12.5px]">
                    {policyRemindedLine(
                      n.remindersSent + n.remindNowCount,
                      n.lastRemindedAt ? policyDay(n.lastRemindedAt, timeZone) : null,
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SettingsPanel>

      <SettingsPanel title={POLICY_ADMIN_COPY.invitedHeading} description={POLICY_ADMIN_COPY.invitedExplain} flush>
        {s.invited.length === 0 ? (
          <p className="text-muted-foreground px-[18px] py-4 text-[13px]">{POLICY_PAGE_COPY.invitedNone}</p>
        ) : (
          <ul className="divide-border divide-y">
            {s.invited.map((i) => (
              <li key={`${i.email}:${i.invitedAt ?? ''}`} className="px-[18px] py-2.5 text-[13px]">
                <bdi>{i.email}</bdi>
                <span className="text-muted-foreground"> · {policyDay(i.invitedAt, timeZone)}</span>
              </li>
            ))}
          </ul>
        )}
      </SettingsPanel>
    </>
  );
}

function sinceWords(row: PolicyRecordRow, currentVersion: number): string {
  if (row.sinceAcknowledged === 'unchanged') return POLICY_PAGE_COPY.sinceUnchanged;
  if (row.sinceAcknowledged === 'corrected') return policyAcknowledgedVersionLine(row.versionNumber, currentVersion, true);
  return POLICY_PAGE_COPY.sinceNewVersion;
}

function RecordTable({
  record,
  currentVersion,
  timeZone,
}: {
  record: PolicyRead<PolicyRecordRow[]>;
  currentVersion: number;
  timeZone: string;
}) {
  if (record.state !== 'ok') {
    return (
      <div role="alert" className="space-y-3 px-[18px] py-4 text-[13.5px]">
        <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
        <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
      </div>
    );
  }
  if (record.value.length === 0) {
    return <p className="text-muted-foreground px-[18px] py-4 text-[13px]">{POLICY_PAGE_COPY.recordEmpty}</p>;
  }
  return (
    <Table scrollLabelledBy="policy-record-heading" className="min-w-[760px]">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Who</TableHead>
          <TableHead>Version</TableHead>
          <TableHead>When</TableHead>
          <TableHead>Where</TableHead>
          <TableHead>Now</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {record.value.map((r) => (
          <TableRow key={r.acknowledgementId}>
            <TableCell>
              <bdi className="text-foreground">{policyPersonLabel({ name: r.name, accountDeleted: r.accountDeleted })}</bdi>
              {r.email && <bdi className="text-muted-foreground block text-[12px]">{r.email}</bdi>}
              {r.accountDeleted && r.name === POLICY_ADMIN_COPY.formerMemberNoName && (
                <span className="text-muted-foreground block text-[12px]">
                  {POLICY_ADMIN_COPY.formerMemberNoNameExplain}
                  {r.memberSince ? ` ${policyJoinedLine(policyDay(r.memberSince, timeZone))}` : ''}
                </span>
              )}
              {!r.accountDeleted && !r.currentMember && (
                <Badge variant="outline" className="mt-1">
                  {POLICY_PAGE_COPY.notCurrentMember}
                </Badge>
              )}
            </TableCell>
            <TableCell className="text-[12.5px]">
              {r.versionNumber} · <bdi>{r.versionTitle}</bdi>
            </TableCell>
            <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
              {policyWhen(r.acknowledgedAt, timeZone)}
            </TableCell>
            <TableCell className="text-muted-foreground text-[12.5px]">
              {r.method ? POLICY_ACK_METHOD_LABELS[r.method] : '—'}
            </TableCell>
            <TableCell className="text-[12.5px]">{sinceWords(r, currentVersion)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
