import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  POLICY_KIND_LABELS,
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  policyAcknowledgedLine,
  policyAgreedVersionNote,
  policyCannotShowEveryCharacter,
  policyCorrectedOnLine,
  policyVersionLabel,
  policyYouAcknowledgedVersion,
  resolveOrgTimezone,
} from '@stockpilot/core';

import { TryAgainButton } from '@/components/dashboard/try-again-button';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { AcknowledgeButton } from '@/components/policies/acknowledge-button';
import { PolicyBlocks } from '@/components/policies/policy-blocks';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { policyDay } from '@/lib/policies/policy-dates';
import { POLICY_MEMBER_PATH, policyMemberPath } from '@/lib/policies/policy-links';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { ServiceError, withContext } from '@/server/services/context';
import {
  PolicyMemberService,
  type MemberPolicyRow,
  type PolicyRead,
  type PolicySeat,
  type PolicyTextView,
} from '@/server/services/policies';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Policy' };

/** `?version=<n>`: a whole number from 1, or null (the current text). */
function versionOf(raw: string | string[] | undefined): number | null {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,5}$/.test(raw)) return null;
  return Number(raw);
}

/**
 * ONE POLICY, as a member reads it (part 8 of the security tools). The words
 * are drawn ONLY from core's parsed blocks as text nodes (PolicyBlocks): never
 * HTML, never a link made from the text. Above them, the version and the date;
 * below, "I have read and agree" (a real button with a confirm step) when the
 * member owes it, or when and which version they acknowledged.
 *
 * A CORRECTION since the member acknowledged is never silent: a plain note,
 * the date it was corrected, and a link to the words they agreed to
 * (?version=<n>), which this same page shows, marked as that version. A
 * retired policy shows the version the member agreed to.
 *
 * WORDS THIS PAGE CANNOT SHOW IN FULL (review round 3, S2): when core's
 * reader, here on the server, would show part of the stored title or body as
 * one replacement character, the button is not offered (a plain note instead).
 *
 * A policy of another organization, a draft, or a version the member may not
 * read is Page not found (the database answers one refusal for all of them).
 * A read that failed says so, with Try again. A support (act-as) session
 * reads and is told it cannot acknowledge: no button is drawn for it.
 */
export default async function PolicyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  notFoundUnlessUuid(id);
  const ctx = await withContext();
  const version = versionOf((await searchParams).version);
  const svc = new PolicyMemberService(ctx);

  let text: PolicyRead<PolicyTextView>;
  let list: PolicyRead<MemberPolicyRow[]>;
  let seat: PolicySeat;
  let timeZone: string;
  try {
    [text, list, seat, timeZone] = await Promise.all([
      svc.text(id, version),
      svc.list(),
      svc.seat(),
      getOrgRowForRequest(ctx.organizationId)
        .then((org) => resolveOrgTimezone(org?.timezone))
        .catch(() => resolveOrgTimezone(null)),
    ]);
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    throw e;
  }

  const back = <PageHeaderBackLink href={POLICY_MEMBER_PATH}>← {POLICY_PAGE_COPY.backToPolicies}</PageHeaderBackLink>;

  if (text.state !== 'ok') {
    return (
      <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 pb-16 sm:px-8">
        <PageHeader title={POLICY_MEMBER_COPY.pageTitle} back={back} />
        <div role="alert" className="border-border bg-card space-y-3 rounded-lg border p-4 text-[14px]">
          <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
          <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
        </div>
      </div>
    );
  }

  const t = text.value;
  const row = list.state === 'ok' ? (list.value.find((r) => r.policyId === t.policyId) ?? null) : null;
  // The version the member agreed to in the current round (a correction keeps it).
  const agreedVersion = t.acknowledgedVersionNumber ?? row?.acknowledgedVersionNumber ?? null;
  const showingAgreed = !t.isCurrent || (t.status === 'retired' && t.myAcknowledgement !== null);
  const canAcknowledge = t.owed && t.isCurrent && t.status === 'published' && seat === 'member';
  // Review round 3, S2: the words are drawn on this server (PolicyBlocks runs
  // core's parser here). When this engine's reader would show part of the
  // stored title or body as one U+FFFD, the words shown are not the words
  // hashed: no button, a plain note, and the service refuses a web
  // acknowledgement of them too.
  const cannotShowAll = policyCannotShowEveryCharacter(t.title, t.body);

  // When and where: this version's own acknowledgement, else the latest in the round (the list's).
  const when = t.myAcknowledgement?.acknowledgedAt ?? row?.acknowledgedAt ?? null;
  const method = t.myAcknowledgement?.method ?? row?.acknowledgedMethod ?? null;

  return (
    <div className="mx-auto w-full max-w-[880px] space-y-6 px-4 pb-16 sm:px-8">
      <PageHeader
        title={<bdi>{t.title}</bdi>}
        subline={`${POLICY_KIND_LABELS[t.kind]} · ${policyVersionLabel(t.versionNumber, t.needsAcknowledgement)} · ${policyDay(t.publishedAt, timeZone)}`}
        back={back}
      />

      {t.status === 'retired' && (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {POLICY_MEMBER_COPY.retiredNote}
        </p>
      )}

      {showingAgreed && t.myAcknowledgement && (
        <div role="note" className="border-border bg-muted/40 space-y-1 rounded-md border px-3 py-2 text-[13.5px]">
          <p>{policyAgreedVersionNote(t.versionNumber)}</p>
          {t.status === 'published' && (
            <p>
              <Link href={policyMemberPath(t.policyId)} className="underline underline-offset-2">
                {POLICY_PAGE_COPY.readCurrent}
              </Link>
            </p>
          )}
        </div>
      )}

      {!showingAgreed && t.correctedSinceAcknowledged && (
        <div role="note" className="border-border bg-muted/40 space-y-1 rounded-md border px-3 py-2 text-[13.5px]">
          <p>{POLICY_MEMBER_COPY.correctedSince}</p>
          {t.lastCorrectedAt && <p>{policyCorrectedOnLine(policyDay(t.lastCorrectedAt, timeZone))}</p>}
          {agreedVersion !== null && (
            <p>
              <Link
                href={`${policyMemberPath(t.policyId)}?version=${agreedVersion}`}
                className="underline underline-offset-2"
              >
                {POLICY_MEMBER_COPY.readAgain}
              </Link>
            </p>
          )}
        </div>
      )}

      <article aria-label={t.title} className="border-border bg-card rounded-lg border p-4 sm:p-6">
        <PolicyBlocks body={t.body} />
      </article>

      <section aria-label={POLICY_MEMBER_COPY.agreeButton} className="space-y-2">
        {seat === 'support' ? (
          <p className="text-[13.5px]">{POLICY_PAGE_COPY.supportCannotAcknowledge}</p>
        ) : t.acknowledgedInCurrentRound || t.myAcknowledgement ? (
          <p className="text-[14px]">
            {when && method ? `${policyAcknowledgedLine(policyDay(when, timeZone), method)} ` : ''}
            {policyYouAcknowledgedVersion(
              t.myAcknowledgement ? t.versionNumber : (agreedVersion ?? t.versionNumber),
            )}
          </p>
        ) : canAcknowledge && cannotShowAll ? (
          <p role="note" data-policy-cannot-show-all="" className="text-[13.5px]">
            {POLICY_PAGE_COPY.cannotShowAllWeb}
          </p>
        ) : canAcknowledge ? (
          <AcknowledgeButton
            policyId={t.policyId}
            versionId={t.versionId}
            versionNumber={t.versionNumber}
            textHash={t.textHash}
            title={t.title}
          />
        ) : t.owed && seat === 'unknown' ? (
          <div role="alert" className="space-y-2 text-[13.5px]">
            <p>{POLICY_PAGE_COPY.couldNotCheck}</p>
            <TryAgainButton size="sm">{POLICY_PAGE_COPY.tryAgain}</TryAgainButton>
          </div>
        ) : !t.isCurrent && t.status === 'published' ? (
          <p className="text-muted-foreground text-[13.5px]">{POLICY_MEMBER_COPY.notCurrent}</p>
        ) : null}
      </section>
    </div>
  );
}
