'use client';

import { Download, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import {
  POLICY_ADMIN_COPY,
  POLICY_PAGE_COPY,
  policyRemindNowTooSoon,
  policyRemindOutcomeLine,
  type ActionResult,
} from '@stockpilot/core';

import { useStepUp } from '@/components/auth/step-up-modal';
import { Button } from '@/components/ui/button';
import { policyWhen } from '@/lib/policies/policy-dates';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isControlFlow } from '@/lib/control-flow';
import {
  policyRecordCsvAction,
  remindPolicyNowAction,
  retirePolicyAction,
} from '@/server/actions/policies';

/** Hand a text file to the browser as a download. */
function saveFile(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Remind now, with the reason it cannot be pressed when it cannot (the daily
 * limit is used: when the next one is allowed; nobody is owed one). The
 * server stamps first and says how many the reminder reached, how many could
 * not be sent and whether some are still going out; nothing here claims more
 * than that. Not rendered for a support session.
 */
export function RemindNowButton({
  policyId,
  blockedReason,
  timeZone,
}: {
  policyId: string;
  /** Why it cannot be pressed now (core's words), or null. */
  blockedReason: string | null;
  /** The organization's time zone, so "too soon" names the same time as the page. */
  timeZone: string;
}) {
  const router = useRouter();
  const stepUp = useStepUp();
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ words: string; error: boolean } | null>(null);

  async function remind() {
    setBusy(true);
    setMessage(null);
    try {
      let r = await remindPolicyNowAction({ policyId });
      if (!r.ok && r.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return;
        r = await remindPolicyNowAction({ policyId });
      }
      if (!r.ok) {
        setMessage({ words: r.error.message, error: true });
        return;
      }
      const a = r.data;
      setMessage({
        words: a.reminded
          ? policyRemindOutcomeLine({ recipients: a.recipients, sent: a.sent, failed: a.failed, pending: a.pending })
          : a.reason === 'nobody_owed'
            ? POLICY_ADMIN_COPY.remindNowNobody
            : policyRemindNowTooSoon(
                a.nextAllowedAt ? policyWhen(a.nextAllowedAt, timeZone) : '24 hours after the last one',
              ),
        error: false,
      });
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      // The answer never arrived: the reminders may have gone out (review 8-web S2).
      setMessage({ words: POLICY_PAGE_COPY.answerLost, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy || blockedReason !== null}
        aria-describedby={blockedReason ? 'remind-now-why' : undefined}
        aria-busy={busy || undefined}
        onClick={() => void remind()}
      >
        {busy && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
        {POLICY_ADMIN_COPY.remindNow}
      </Button>
      <p id="remind-now-why" className="text-muted-foreground text-[12.5px]">
        {blockedReason ?? POLICY_ADMIN_COPY.remindNowExplain}
      </p>
      {message && (
        <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-destructive text-[13px]' : 'text-[13px]'}>
          {message.words}
        </p>
      )}
      {stepUp.modal}
    </div>
  );
}

/** Retire, with a confirm step: final (there is no un-retire). Not rendered for a support session. */
export function RetirePolicyButton({ policyId }: { policyId: string }) {
  const router = useRouter();
  const stepUp = useStepUp();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function retire() {
    setBusy(true);
    setError(null);
    try {
      let r = await retirePolicyAction({ policyId });
      if (!r.ok && r.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return;
        r = await retirePolicyAction({ policyId });
      }
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      setOpen(false);
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      // The answer never arrived: it may have been retired (review 8-web S2).
      setError(POLICY_PAGE_COPY.answerLost);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {POLICY_ADMIN_COPY.retire}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{POLICY_PAGE_COPY.retireConfirmTitle}</DialogTitle>
            <DialogDescription>{POLICY_ADMIN_COPY.retireExplain}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-destructive text-[13px]">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {POLICY_PAGE_COPY.confirmCancel}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void retire()}>
              {busy && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
              {POLICY_PAGE_COPY.retireConfirmButton}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {stepUp.modal}
    </>
  );
}

/** Download the record as a CSV file (a read: a support session may download it too). */
export function DownloadRecordButton({ policyId }: { policyId: string }) {
  const stepUp = useStepUp();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      let r: ActionResult<{ filename: string; csv: string }> = await policyRecordCsvAction({ policyId });
      if (!r.ok && r.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return;
        r = await policyRecordCsvAction({ policyId });
      }
      if (!r.ok) {
        setError(r.error.message);
        return;
      }
      saveFile(r.data.csv, r.data.filename);
    } catch (e) {
      if (isControlFlow(e)) throw e;
      setError(POLICY_PAGE_COPY.couldNotCheck);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <Button type="button" variant="outline" size="sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void download()}>
        {busy ? <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 size-4" aria-hidden />}
        {POLICY_ADMIN_COPY.downloadRecord}
      </Button>
      {error && (
        <p role="alert" className="text-destructive text-[13px]">
          {error}
        </p>
      )}
      {stepUp.modal}
    </div>
  );
}
