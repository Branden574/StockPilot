'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';

import {
  POLICY_MEMBER_COPY,
  POLICY_PAGE_COPY,
  policyConfirmLine,
} from '@stockpilot/core';

import { useStepUp } from '@/components/auth/step-up-modal';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isControlFlow } from '@/lib/control-flow';
import { POLICIES_CHANGED_EVENT } from '@/lib/policies/policy-links';
import { acknowledgePolicyAction } from '@/server/actions/policies';

/**
 * "I have read and agree", with a confirm step: the button opens a dialog that
 * names the version being confirmed and what the record is, and only its own
 * "I have read and agree" sends. A real button (keyboard and screen readers),
 * busy while it sends. When the session must give its second step first
 * (aal2_required) the step-up prompt opens in place and the same request is
 * sent once more after it. When the policy changed while it was read (a new
 * version or a correction: the database refuses the hash), the dialog says so
 * and offers to load the new words. Never rendered for a support session or a
 * policy that is not owed (the page decides).
 */
export function AcknowledgeButton({
  policyId,
  versionId,
  versionNumber,
  textHash,
  title,
}: {
  policyId: string;
  versionId: string;
  versionNumber: number;
  textHash: string;
  title: string;
}) {
  const router = useRouter();
  const stepUp = useStepUp();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<{ words: string; reload: boolean } | null>(null);
  const [done, setDone] = React.useState(false);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const payload = { policyId, versionId, textHash };
      let r = await acknowledgePolicyAction(payload);
      if (!r.ok && r.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) {
          setBusy(false);
          return;
        }
        r = await acknowledgePolicyAction(payload);
      }
      if (!r.ok) {
        setError({ words: r.error.message, reload: r.error.details?.reload === true });
        setBusy(false);
        return;
      }
      setDone(true);
      setOpen(false);
      setBusy(false);
      window.dispatchEvent(new Event(POLICIES_CHANGED_EVENT));
      router.refresh();
    } catch (e) {
      if (isControlFlow(e)) throw e;
      setError({ words: POLICY_MEMBER_COPY.failed, reload: false });
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-[13px]">{POLICY_PAGE_COPY.whatItRecordsMember}</p>
      <Button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        disabled={done}
      >
        {POLICY_MEMBER_COPY.agreeButton}
      </Button>
      {done && (
        <p role="status" className="text-[13px]">
          {POLICY_PAGE_COPY.confirmDone}
        </p>
      )}
      <Dialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{POLICY_PAGE_COPY.confirmTitle}</DialogTitle>
            <DialogDescription>{policyConfirmLine(title, versionNumber)}</DialogDescription>
          </DialogHeader>
          <p className="text-[13.5px]">{POLICY_PAGE_COPY.whatItRecordsMember}</p>
          {error && (
            <div role="alert" className="text-destructive space-y-2 text-[13px]">
              <p>{error.words}</p>
              {error.reload && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOpen(false);
                    router.refresh();
                  }}
                >
                  {POLICY_PAGE_COPY.readCurrent}
                </Button>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {POLICY_PAGE_COPY.confirmCancel}
            </Button>
            <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void send()}>
              {busy && <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />}
              {busy ? POLICY_MEMBER_COPY.agreeing : POLICY_MEMBER_COPY.agreeButton}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {stepUp.modal}
    </div>
  );
}
