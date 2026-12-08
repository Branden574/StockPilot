'use client';

import { KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { publishAuthState } from '@/components/auth/auth-state';
import { Button } from '@/components/ui/button';
import {
  RECOVERY_CODE_WORDS,
  recoveryCodeDoneReportsProblem,
  recoveryCodeDoneWords,
} from '@/lib/auth/recovery-code-words';
import { safeRedirectPath } from '@/lib/auth/safe-redirect';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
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
import { forgetAppearanceAccount } from '@/components/theme/appearance-cookie';
import { purgeInterruptedRuns } from '@/lib/interrupted-run';
import { challengeFactorAction } from '@/server/actions/mfa';
import { signOutAction } from '@/server/actions/auth';
import { consumeMfaRecoveryCodeAction } from '@/server/actions/mfa-recovery';

interface MfaChallengeFactor {
  id: string;
  friendlyName: string | null;
}

interface MfaChallengeFormProps {
  factors: MfaChallengeFactor[];
}

const NO_ANSWER_COPY = 'Could not reach the server. Try again.';

// What a request that got no answer says. A page older than the server (its
// Server Action is gone after a deploy) says to reload, since pressing again
// from that page fails every time; the fixed sentence of
// requestUnconfirmedMessage is used, and the two clauses it takes are not
// shown in that case. Anything else keeps the sentence this form always had.
function noAnswerMessage(e: unknown): string {
  return isActionOutOfDate(e) ? requestUnconfirmedMessage(e, '', '') : NO_ANSWER_COPY;
}

export function MfaChallengeForm({ factors }: MfaChallengeFormProps) {
  const router = useRouter();
  const params = useSearchParams();
  const redirect = safeRedirectPath(params.get('redirect'));
  const [factorId, setFactorId] = React.useState<string>(factors[0]?.id ?? '');
  const [code, setCode] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [recoveryOpen, setRecoveryOpen] = React.useState(false);
  const [recoveryCode, setRecoveryCode] = React.useState('');
  const [recoveryPassword, setRecoveryPassword] = React.useState('');
  const [recoveryPending, setRecoveryPending] = React.useState(false);

  // Cosmetic only: the sign-in form left the side panel on its in-flight
  // state when it moved here, so the panel is put back to idle on arrival.
  React.useEffect(() => {
    publishAuthState('idle');
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId) {
      toast.error('Pick an authenticator to use.');
      return;
    }
    if (code.length !== 6) {
      toast.error('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setPending(true);
    publishAuthState('submitting');
    let res: Awaited<ReturnType<typeof challengeFactorAction>>;
    try {
      res = await challengeFactorAction({ factorId, code });
    } catch (e) {
      // A redirect: the router is already on its way, so nothing is shown.
      if (isControlFlow(e)) return;
      // No usable answer came back (a dropped connection, a failure on the
      // server, an answer lost on the way, a deploy that no longer has the
      // action). The code stays in the box for another press, and the side
      // panel goes back to idle.
      publishAuthState('idle');
      toast.error(noAnswerMessage(e));
      return;
    } finally {
      setPending(false);
    }
    if (!res.ok) {
      publishAuthState('idle');
      toast.error(res.error.message);
      setCode('');
      return;
    }
    publishAuthState('success');
    router.replace(redirect);
    router.refresh();
  }

  async function recover(e: React.FormEvent) {
    e.preventDefault();
    if (!recoveryCode.trim()) {
      toast.error('Enter a recovery code.');
      return;
    }
    if (!recoveryPassword) {
      toast.error('Enter your password to confirm.');
      return;
    }
    setRecoveryPending(true);
    const res = await consumeMfaRecoveryCodeAction({
      code: recoveryCode.trim(),
      password: recoveryPassword,
    });
    setRecoveryPending(false);
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    // A used code removed the methods and ended the other sessions (Q6);
    // the words say which happened. Words that report a problem (a method
    // left, the other devices not signed out) are a warning, never a success.
    if (recoveryCodeDoneReportsProblem(res.data)) {
      toast.warning(recoveryCodeDoneWords(res.data));
    } else {
      toast.success(recoveryCodeDoneWords(res.data));
    }
    setRecoveryOpen(false);
    setRecoveryPassword('');
    router.replace('/dashboard/settings/security');
    router.refresh();
  }

  async function cancel() {
    // A sign-out on purpose leaves nothing an interrupted run kept in this tab
    // (lib/interrupted-run). Before the request, which answers with a redirect.
    purgeInterruptedRuns();
    forgetAppearanceAccount();
    try {
      await signOutAction();
    } catch (e) {
      if (isControlFlow(e)) return;
      toast.error(noAnswerMessage(e));
      return;
    }
    // signOutAction ends in a redirect, so a sign-out that worked rejects above
    // and returns there; this is only reached if a call ever resolves.
    router.replace('/signin');
    router.refresh();
  }

  const recoveryDialog = (
    <Dialog open={recoveryOpen} onOpenChange={setRecoveryOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Use a recovery code</DialogTitle>
          <DialogDescription>{RECOVERY_CODE_WORDS.dialogBody}</DialogDescription>
        </DialogHeader>
        <form onSubmit={recover} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="recovery-code">Recovery code</Label>
            <Input
              id="recovery-code"
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              className="font-mono tracking-widest"
              maxLength={32}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="recovery-password">Confirm your password</Label>
            <Input
              id="recovery-password"
              type="password"
              autoComplete="current-password"
              value={recoveryPassword}
              onChange={(e) => setRecoveryPassword(e.target.value)}
              placeholder="Your account password"
            />
            <p className="text-muted-foreground text-xs">
              Required so a stolen sign-in cookie can't strip your MFA on its own.
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRecoveryOpen(false)}
              disabled={recoveryPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={recoveryPending}>
              {recoveryPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Use recovery code'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );

  // No authenticator app to offer (an account whose only second step is a
  // passkey this page cannot take yet): no code box, so no code is sent; the
  // recovery code and sign-out stay.
  if (factors.length === 0) {
    return (
      <>
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-2 text-center text-xs focus-visible:outline-none focus-visible:ring-2 sm:min-h-8"
            onClick={() => setRecoveryOpen(true)}
          >
            <KeyRound className="h-3 w-3" aria-hidden /> Use a recovery code
          </button>
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center justify-center rounded-md px-2 text-center text-xs focus-visible:outline-none focus-visible:ring-2 sm:min-h-8"
            onClick={cancel}
          >
            Cancel and sign out
          </button>
        </div>
        {recoveryDialog}
      </>
    );
  }

  // The recovery dialog renders BESIDE the code form, never inside it: the
  // dialog is portalled, but React bubbles a portalled form's submit event up
  // the React tree, so a dialog inside the code form submitted both forms
  // (a typed code went to the factor challenge during a recovery).
  return (
    <>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="bg-sunk flex items-start gap-3 rounded-md p-3 text-[13px]">
          <ShieldCheck className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p className="text-ink-2">
            Open your authenticator app and enter the 6-digit code for StockPilot.
          </p>
        </div>

        {factors.length > 1 && (
          <div className="space-y-2">
            <Label htmlFor="mfa-factor">Authenticator</Label>
            <select
              id="mfa-factor"
              value={factorId}
              onChange={(e) => {
                setFactorId(e.target.value);
                setCode('');
              }}
              className="bg-card focus-visible:ring-ring focus-visible:ring-offset-background border-line-strong h-10 w-full rounded-md border px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base"
            >
              {factors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.friendlyName ?? `Authenticator (${f.id.slice(0, 6)})`}
                </option>
              ))}
            </select>
            <p className="text-muted-foreground text-xs">
              Multiple authenticators are enrolled — pick the one you have a code for.
            </p>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="mfa-code">Authentication code</Label>
          <Input
            id="mfa-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            placeholder="123456"
            value={code}
            // Digits only, the first six. No maxLength: a browser cuts a pasted
            // "123 456" at six characters before this runs, leaving five digits.
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="font-mono tracking-widest sm:h-10"
          />
        </div>

        <Button
          type="submit"
          className="h-11 w-full text-[14px]"
          variant="gradient"
          size="lg"
          disabled={pending || code.length !== 6}
        >
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Verify & continue'}
        </Button>

        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-2 text-center text-xs focus-visible:outline-none focus-visible:ring-2 sm:min-h-8"
            onClick={() => setRecoveryOpen(true)}
          >
            <KeyRound className="h-3 w-3" aria-hidden /> Lost your phone? Use a recovery code
          </button>

          <button
            type="button"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center justify-center rounded-md px-2 text-center text-xs focus-visible:outline-none focus-visible:ring-2 sm:min-h-8"
            onClick={cancel}
          >
            Cancel and sign out
          </button>
        </div>
      </form>

      {recoveryDialog}
    </>
  );
}
