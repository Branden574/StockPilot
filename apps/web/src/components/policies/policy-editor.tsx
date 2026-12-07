'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import {
  POLICY_ADMIN_COPY,
  POLICY_CHANGE_LABELS,
  POLICY_KINDS,
  POLICY_KIND_LABELS,
  POLICY_PAGE_COPY,
  POLICY_BODY_RAW_MAX,
  POLICY_TITLE_RAW_MAX,
  policyBodyCounter,
  policyBodyHasStarterNote,
  policyLineCount,
  policyPublishOutcomeLine,
  policyPublishWho,
  policyRawTooLongCounter,
  policyTextLength,
  policyTextProblemWords,
  policyTitleCounter,
  preparePolicyBody,
  preparePolicyTitle,
  type ActionResult,
  type PolicyChange,
  type PolicyCount,
  type PolicyKind,
} from '@stockpilot/core';

import { useStepUp } from '@/components/auth/step-up-modal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { POLICY_ADMIN_PATH, policyAdminPath } from '@/lib/policies/policy-links';
import {
  discardPolicyDraftAction,
  publishPolicyAction,
  savePolicyDraftAction,
} from '@/server/actions/policies';

import { PolicyBlocks } from './policy-blocks';

type Fields = { kind: PolicyKind; title: string; body: string };

const sameFields = (a: Fields, b: Fields) => a.kind === b.kind && a.title === b.title && a.body === b.body;

/**
 * The policy editor for owners and admins (part 8 of the security tools): the
 * kind, the title and the body as plain text, with a live preview drawn by the
 * same block renderer members read (PolicyBlocks), a counter against core's
 * limits, and core's plain words for anything the database would refuse.
 *
 * SAVE writes the draft (a new policy the first time). PUBLISH publishes the
 * SAVED draft, by the hash the save answered, so what is published is what the
 * admin reviewed: with unsaved changes it is not offered. A published policy
 * offers "Publish as a new version" (everyone is asked again) and "Publish as
 * a correction" (nobody is asked again), each explained in one sentence; the
 * confirm step says who will be asked, and warns when the draft still holds
 * the starter note. DISCARD removes the saved draft (a policy never published
 * goes with it).
 *
 * Every refusal is the server's words; aal2_required opens the step-up prompt
 * in place and the same request is sent again. Never rendered for a support
 * session (the page decides).
 */
export function PolicyEditor({
  policyId,
  initial,
  saved,
  savedHash,
  justSaved = false,
  published,
  currentTitle,
  currentKind,
  counts,
}: {
  policyId: string | null;
  initial: Fields;
  /** What the saved draft holds (null: nothing saved yet). */
  saved: Fields | null;
  savedHash: string | null;
  /** The page was opened by a first save: say so ("Draft saved."). */
  justSaved?: boolean;
  /** The policy has a published version (corrections are possible). */
  published: boolean;
  currentTitle: string | null;
  currentKind: PolicyKind | null;
  /** The confirm step's counts; a count the page could not read is 'unknown' (said without a number). */
  counts: { members: PolicyCount; invited: PolicyCount; acknowledged: PolicyCount };
}) {
  const router = useRouter();
  const stepUp = useStepUp();
  const [fields, setFields] = React.useState<Fields>(initial);
  const [savedFields, setSavedFields] = React.useState<Fields | null>(saved);
  const [hash, setHash] = React.useState<string | null>(savedHash);
  const [busy, setBusy] = React.useState<null | 'save' | 'publish' | 'discard'>(null);
  const [fieldError, setFieldError] = React.useState<{ field: 'title' | 'body'; words: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(justSaved ? POLICY_PAGE_COPY.saved : null);
  const [publishing, setPublishing] = React.useState<PolicyChange | null>(null);
  const [discarding, setDiscarding] = React.useState(false);

  // Live, as typed: what the database would say, without sending anything. Core's
  // prepare functions check the raw size and the runs of marks first (linear).
  const titleCheck = React.useMemo(() => preparePolicyTitle(fields.title), [fields.title]);
  const bodyCheck = React.useMemo(() => preparePolicyBody(fields.body), [fields.body]);
  const titleProblem = fields.title.length > 0 && titleCheck.problem ? titleCheck.problem : null;
  const bodyProblem = fields.body.length > 0 && bodyCheck.problem ? bodyCheck.problem : null;

  const unsaved = savedFields === null || !sameFields(fields, savedFields);
  const starterLeft = policyBodyHasStarterNote(fields.body);

  /** One request, and once more after the step-up prompt when the session owes its second step. */
  async function withStepUp<D>(send: () => Promise<ActionResult<D>>): Promise<ActionResult<D> | null> {
    let r = await send();
    if (!r.ok && r.error.details?.reason === 'aal2_required') {
      if (!(await stepUp.ensure())) return null;
      r = await send();
    }
    return r;
  }

  function showError(r: { error: { message: string; details?: Record<string, unknown> } }) {
    const field = r.error.details?.field;
    if (field === 'title' || field === 'body') setFieldError({ field, words: r.error.message });
    else setError(r.error.message);
  }

  async function save() {
    setBusy('save');
    setError(null);
    setFieldError(null);
    setNotice(null);
    try {
      const sent = { ...fields };
      const r = await withStepUp(() => savePolicyDraftAction({ policyId, ...sent }));
      if (!r) return;
      if (!r.ok) {
        showError(r);
        return;
      }
      if (!policyId) {
        router.push(`${policyAdminPath(r.data.policyId)}?saved=1`);
        return;
      }
      // What was saved is the normal form; the editor keeps showing what was typed,
      // and counts it as saved when it is the same text.
      setSavedFields(sent);
      setHash(r.data.textHash);
      setNotice(POLICY_PAGE_COPY.saved);
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      // The answer never arrived: it may have been saved (review 8-web S2).
      setError(POLICY_PAGE_COPY.answerLost);
    } finally {
      setBusy(null);
    }
  }

  async function publish(change: PolicyChange) {
    if (!policyId || !hash) return;
    setBusy('publish');
    setError(null);
    try {
      const r = await withStepUp(() => publishPolicyAction({ policyId, change, textHash: hash }));
      if (!r) return;
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      setPublishing(null);
      setNotice(
        policyPublishOutcomeLine({
          asked: r.data.asked,
          sent: r.data.noticesSent,
          failed: r.data.noticesFailed,
          pending: r.data.noticesPending,
        }),
      );
      setSavedFields(null);
      setHash(null);
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      // The answer never arrived: it may have been saved (review 8-web S2).
      setError(POLICY_PAGE_COPY.answerLost);
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    if (!policyId) return;
    setBusy('discard');
    setError(null);
    try {
      const r = await withStepUp(() => discardPolicyDraftAction({ policyId }));
      if (!r) return;
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      setDiscarding(false);
      if (r.data.discarded === 'policy') {
        router.push(POLICY_ADMIN_PATH);
        return;
      }
      setSavedFields(null);
      setHash(null);
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      // The answer never arrived: it may have been saved (review 8-web S2).
      setError(POLICY_PAGE_COPY.answerLost);
    } finally {
      setBusy(null);
    }
  }

  const correctionBlocked =
    published && ((currentTitle !== null && fields.title !== currentTitle) || (currentKind !== null && fields.kind !== currentKind));
  const canPublish = policyId !== null && hash !== null && !unsaved && busy === null;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
        <div className="space-y-1.5">
          <Label htmlFor="policy-title">Title</Label>
          <Input
            id="policy-title"
            value={fields.title}
            onChange={(e) => {
              setFieldError(null);
              setFields((f) => ({ ...f, title: e.target.value }));
            }}
            aria-invalid={titleProblem !== null || fieldError?.field === 'title' || undefined}
            aria-describedby="policy-title-count policy-title-problem"
          />
          <p id="policy-title-count" className="text-muted-foreground text-[12px]">
            {/* What is saved (the normal form), unless the raw text is refused first (review 8-web S4). */}
            {fields.title.length > POLICY_TITLE_RAW_MAX
              ? policyRawTooLongCounter(fields.title.length, POLICY_TITLE_RAW_MAX)
              : policyTitleCounter(policyTextLength(titleCheck.title))}
          </p>
          <p id="policy-title-problem" className="text-destructive text-[12.5px]" role={fieldError?.field === 'title' ? 'alert' : undefined}>
            {fieldError?.field === 'title'
              ? fieldError.words
              : titleProblem
                ? policyTextProblemWords(titleProblem, 'title')
                : ''}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="policy-kind">Kind</Label>
          <select
            id="policy-kind"
            value={fields.kind}
            onChange={(e) => setFields((f) => ({ ...f, kind: e.target.value as PolicyKind }))}
            className="bg-card focus-visible:ring-ring focus-visible:ring-offset-background h-8 w-full rounded-md border border-[var(--ed-line-strong)] px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base"
          >
            {POLICY_KINDS.map((k) => (
              <option key={k} value={k}>
                {POLICY_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="policy-body">Policy text</Label>
            {starterLeft && <Badge variant="warning">{POLICY_PAGE_COPY.starterBadge}</Badge>}
          </div>
          <p id="policy-body-help" className="text-muted-foreground text-[12.5px]">
            {POLICY_PAGE_COPY.formatHelp}
          </p>
          <Textarea
            id="policy-body"
            value={fields.body}
            rows={18}
            spellCheck
            onChange={(e) => {
              setFieldError(null);
              setFields((f) => ({ ...f, body: e.target.value }));
            }}
            aria-invalid={bodyProblem !== null || fieldError?.field === 'body' || undefined}
            aria-describedby="policy-body-help policy-body-count policy-body-problem"
            className="font-mono text-[13px]"
          />
          <p id="policy-body-count" className="text-muted-foreground text-[12px]">
            {fields.body.length > POLICY_BODY_RAW_MAX
              ? policyRawTooLongCounter(fields.body.length, POLICY_BODY_RAW_MAX)
              : policyBodyCounter(policyTextLength(bodyCheck.body), policyLineCount(bodyCheck.body))}
          </p>
          <p id="policy-body-problem" className="text-destructive text-[12.5px]" role={fieldError?.field === 'body' ? 'alert' : undefined}>
            {fieldError?.field === 'body'
              ? fieldError.words
              : bodyProblem
                ? policyTextProblemWords(bodyProblem, 'body')
                : ''}
          </p>
        </div>
        <section aria-labelledby="policy-preview-heading" className="space-y-1.5">
          <h2 id="policy-preview-heading" className="text-[13px] font-medium">
            {POLICY_PAGE_COPY.previewHeading}
          </h2>
          <div className="border-border bg-card min-h-[12rem] rounded-md border p-4">
            {fields.title.length > 0 && (
              <p className="mb-3 text-[16px] font-semibold">
                <bdi>{fields.title}</bdi>
              </p>
            )}
            {fields.body.length > 0 ? (
              <PolicyBlocks body={fields.body} headingLevel={3} />
            ) : (
              <p className="text-muted-foreground text-[13px]">{POLICY_PAGE_COPY.previewEmpty}</p>
            )}
          </div>
        </section>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-[13px]">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-[13px]">
          {notice}
        </p>
      )}
      {policyId && unsaved && savedFields !== null && (
        <p className="text-muted-foreground text-[12.5px]">{POLICY_PAGE_COPY.unsavedChanges}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={() => void save()}
          disabled={busy !== null || !unsaved || titleProblem !== null || bodyProblem !== null}
          aria-busy={busy === 'save' || undefined}
        >
          {busy === 'save' && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
          {POLICY_ADMIN_COPY.saveDraft}
        </Button>
        {policyId && (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={!canPublish}
              onClick={() => setPublishing('new_version')}
            >
              {published ? POLICY_CHANGE_LABELS.new_version.label : POLICY_ADMIN_COPY.publish}
            </Button>
            {published && (
              <Button
                type="button"
                variant="outline"
                disabled={!canPublish || correctionBlocked}
                onClick={() => setPublishing('correction')}
              >
                {POLICY_CHANGE_LABELS.correction.label}
              </Button>
            )}
            {(hash !== null || !published) && (
              <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => setDiscarding(true)}>
                {published ? POLICY_ADMIN_COPY.discardDraft : POLICY_ADMIN_COPY.deletePolicy}
              </Button>
            )}
          </>
        )}
      </div>
      {policyId && published && (
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-[12.5px]">
          <li>
            {POLICY_CHANGE_LABELS.new_version.label}: {POLICY_CHANGE_LABELS.new_version.explain}
          </li>
          <li>
            {POLICY_CHANGE_LABELS.correction.label}: {POLICY_CHANGE_LABELS.correction.explain}
          </li>
          {correctionBlocked && (
            <li>
              {currentTitle !== null && fields.title !== currentTitle
                ? POLICY_ADMIN_COPY.correctionChangesTitle
                : POLICY_ADMIN_COPY.correctionChangesKind}
            </li>
          )}
        </ul>
      )}

      <Dialog open={publishing !== null} onOpenChange={(open) => (busy ? undefined : setPublishing(open ? publishing : null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {publishing === 'correction'
                ? POLICY_CHANGE_LABELS.correction.label
                : published
                  ? POLICY_CHANGE_LABELS.new_version.label
                  : POLICY_ADMIN_COPY.publish}
            </DialogTitle>
            <DialogDescription>
              {publishing
                ? policyPublishWho({
                    change: publishing,
                    members: counts.members,
                    invited: counts.invited,
                    acknowledged: counts.acknowledged,
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          {starterLeft && (
            <p role="note" className="text-warning text-[13px]">
              {POLICY_ADMIN_COPY.starterStillThere}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive text-[13px]">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setPublishing(null)}>
              {POLICY_PAGE_COPY.confirmCancel}
            </Button>
            <Button
              type="button"
              disabled={busy !== null}
              aria-busy={busy === 'publish' || undefined}
              onClick={() => publishing && void publish(publishing)}
            >
              {busy === 'publish' && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
              {POLICY_ADMIN_COPY.publish}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={discarding} onOpenChange={(open) => (busy ? undefined : setDiscarding(open))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{published ? POLICY_PAGE_COPY.discardConfirmTitle : POLICY_PAGE_COPY.deleteConfirmTitle}</DialogTitle>
            <DialogDescription>
              {published ? POLICY_PAGE_COPY.discardConfirmBody : POLICY_PAGE_COPY.deleteConfirmBody}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-destructive text-[13px]">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setDiscarding(false)}>
              {POLICY_PAGE_COPY.confirmCancel}
            </Button>
            <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void discard()}>
              {busy === 'discard' && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
              {published ? POLICY_ADMIN_COPY.discardDraft : POLICY_ADMIN_COPY.deletePolicy}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {stepUp.modal}
    </div>
  );
}
