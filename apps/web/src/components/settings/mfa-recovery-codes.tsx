'use client';

import { Copy, Download, Loader2, ShieldAlert } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import { generateMfaRecoveryCodesAction } from '@/server/actions/mfa-recovery';

/**
 * What is said when making recovery codes got no answer (the owner's sentence
 * for this one place, 2026-12-08): a new set may have been made and never
 * shown, so the way forward is a new set, whatever happened. The first
 * passkey's recovery codes (passkeys-panel.tsx) say the same.
 */
export const RECOVERY_CODES_UNCONFIRMED_COPY =
  "We couldn't confirm that new recovery codes were made. Generate a new set and save it; codes you saved earlier may no longer work.";

/**
 * The sentence for a request for recovery codes that was rejected: the owner's
 * sentence after no answer; a page older than the server sent nothing, and
 * gets the shared sentence for that.
 */
export function recoveryCodesUnconfirmedMessage(e: unknown): string {
  return isActionOutOfDate(e)
    ? requestUnconfirmedMessage(e, 'new recovery codes were made', 'your recovery codes')
    : RECOVERY_CODES_UNCONFIRMED_COPY;
}

interface MfaRecoveryCodesProps {
  total: number;
  unused: number;
}

export function MfaRecoveryCodes({ total, unused }: MfaRecoveryCodesProps) {
  const [open, setOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  // D4: hold the dialog open until the user has at least copied OR
  // downloaded the codes — otherwise an accidental close throws away
  // values that are unrecoverable. The "I've saved them" button is
  // disabled until one of those actions has fired.
  const [savedOnce, setSavedOnce] = React.useState(false);
  // A Generate or Regenerate that got no answer (B40): new codes may have
  // been made, which ends the old ones, while the count above (the server's,
  // as last read) still describes the old set. The sentence stays on the
  // card until codes are shown or the page is read again. When it was the
  // Regenerate question that got no answer, the question stays open and says
  // it inside itself too (confirmError: cleared when the question opens and
  // on each try).
  const [unconfirmed, setUnconfirmed] = React.useState<string | null>(null);
  const [confirmError, setConfirmError] = React.useState<string | null>(null);

  function startGenerate() {
    if (total === 0) {
      // First-time generation: no destruction risk, skip confirm.
      void generate();
      return;
    }
    setConfirmError(null);
    setConfirmOpen(true);
  }

  async function generate() {
    setConfirmError(null);
    setBusy(true);
    let r: Awaited<ReturnType<typeof generateMfaRecoveryCodesAction>>;
    try {
      r = await generateMfaRecoveryCodesAction();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so new codes may have been made, and they were
      // in the answer that was lost. The card does not say that the old
      // codes still work.
      const sentence = recoveryCodesUnconfirmedMessage(e);
      setUnconfirmed(sentence);
      setConfirmError(sentence);
      return;
    } finally {
      setBusy(false);
    }
    setConfirmOpen(false);
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    setUnconfirmed(null);
    setCodes(r.data.codes);
    setSavedOnce(false);
    setOpen(true);
  }

  async function copyAll() {
    if (!codes) return;
    await navigator.clipboard.writeText(codes.join('\n'));
    setSavedOnce(true);
    toast.success('Recovery codes copied to clipboard.');
  }

  function download() {
    if (!codes) return;
    const blob = new Blob(
      [
        'StockPilot recovery codes\n',
        'Each code is single-use. Store in a safe place.\n\n',
        codes.join('\n'),
        '\n',
      ],
      { type: 'text/plain' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stockpilot-recovery-codes-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setSavedOnce(true);
  }

  function close() {
    if (!savedOnce) {
      toast.error('Copy or download your codes before closing — they are not retrievable.');
      return;
    }
    setOpen(false);
    // Hold the codes in memory until next mount so the user has a chance
    // to scroll back up and copy/download. Cleared on page navigation.
  }

  const lowOnCodes = total > 0 && unused <= 2;

  return (
    <div className="space-y-3">
      <div className="text-[13px]">
        {total === 0 ? (
          <p className="text-muted-foreground">
            You don't have any recovery codes yet. Generate a set of 10 codes you can use if you
            ever lose access to your authenticator.
          </p>
        ) : (
          <p className="text-muted-foreground">
            {unused} of {total} recovery codes remaining.{' '}
            {lowOnCodes && (
              <span className="text-warning font-medium">
                Generate a fresh set soon — you're running low.
              </span>
            )}
          </p>
        )}
      </div>

      <div role="alert">
        {unconfirmed ? <p className="text-destructive text-[13px]">{unconfirmed}</p> : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={startGenerate} disabled={busy} variant="outline">
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ShieldAlert className="h-4 w-4" />
          )}
          {total === 0 ? 'Generate codes' : 'Regenerate codes'}
        </Button>
      </div>

      <DestructiveConfirm
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Regenerate recovery codes?"
        description="Any existing recovery codes will stop working immediately. Make sure you have access to your authenticator app, or save the new codes before closing the next dialog."
        confirmLabel="Regenerate"
        pending={busy}
        error={confirmError}
        onConfirm={generate}
      />

      <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : close())}>
        <DialogContent>
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Save your recovery codes</DialogTitle>
            <DialogDescription>
              Each code works once. Keep them somewhere safe — a password manager works well.
              They're not retrievable after this dialog closes.
            </DialogDescription>
          </DialogHeader>

          {codes && (
            <div
              data-glass="dialog-body"
              className="border-border bg-sunk rounded-lg border p-3.5 font-mono text-[13px]"
            >
              <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 tabular-nums">
                {codes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={copyAll}>
              <Copy className="h-4 w-4" /> Copy all
            </Button>
            <Button variant="outline" onClick={download}>
              <Download className="h-4 w-4" /> Download .txt
            </Button>
          </div>

          <DialogFooter data-glass="dialog-footer">
            <Button onClick={close} disabled={!savedOnce}>
              {savedOnce ? "I've saved them" : 'Copy or download first'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
