'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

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
import { PasswordInput } from '@/components/ui/password-input';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedReloadMessage } from '@/lib/request-failure';
import {
  cancelEmailChangeAction,
  requestEmailChangeAction,
  resendEmailChangeAction,
} from '@/server/actions/email-change';

import { changeEmailSchema, type ActionResult, type ChangeEmailInput } from '@stockpilot/core';

/**
 * Settings → Profile → Email. Three states, all driven by GoTrue's own
 * pending state (passed in by the server page — the client never decides
 * what is verified):
 *
 *   Normal   current@ · Verified · [Change email]
 *   Pending  current@ (Current) → new@ (Pending) · sent … · [Resend] [Cancel]
 *   Changed  a one-time "Email updated" panel after the second confirmation
 *
 * Pending is every change the account holds, by its pending address alone. A
 * change with no request time (GoTrue clears the time and both link tokens
 * when the password is changed, and keeps the pending address) has no link
 * that still works, so it shows as Expired, with the same Resend, another
 * address and Cancel.
 *
 * A pending change the app did not start (`startedHere` false: the app has no
 * record of starting it, docket S121) shows its address, says it was not
 * started in StockPilot and will not be completed, and offers Cancel only:
 * Resend refuses it on the server anyway.
 *
 * The change dialog asks for the new address and the current password. If the
 * account has an authenticator enrolled the action answers `aal2_required`
 * and the shared step-up modal asks for a code in place, then the request is
 * retried — no sign-out.
 */

export interface EmailSettingsCardProps {
  email: string;
  pendingEmail: string | null;
  sentAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  /** The pending change is one the app started (false: Cancel only). */
  startedHere: boolean;
  justChanged: boolean;
}

interface PendingState {
  pendingEmail: string;
  /** Null for a change held without a request time: no live link (expired). */
  sentAt: string | null;
  expiresAt: string | null;
  /** False for a change the app did not start: it is shown with Cancel only. */
  startedHere: boolean;
}

/** The change the account holds, from the server page's props: none without a pending address. */
function pendingFrom(
  props: Pick<EmailSettingsCardProps, 'pendingEmail' | 'sentAt' | 'expiresAt' | 'startedHere'>,
): PendingState | null {
  if (!props.pendingEmail) return null;
  const timed = Boolean(props.sentAt && props.expiresAt);
  return {
    pendingEmail: props.pendingEmail,
    sentAt: timed ? props.sentAt : null,
    expiresAt: timed ? props.expiresAt : null,
    startedHere: props.startedHere,
  };
}

function relativeTime(iso: string, now: number): string {
  const ms = now - new Date(iso).getTime();
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hrs = Math.round(min / 60);
  return `${hrs} h ago`;
}

async function withStepUp<T>(
  ensure: () => Promise<boolean>,
  run: () => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  let res = await run();
  if (
    !res.ok &&
    (res.error.details as { reason?: string } | undefined)?.reason === 'aal2_required'
  ) {
    if (await ensure()) res = await run();
  }
  return res;
}

export function EmailSettingsCard(props: EmailSettingsCardProps) {
  const router = useRouter();
  const stepUp = useStepUp();
  const [pending, setPending] = React.useState<PendingState | null>(() => pendingFrom(props));
  const [busy, setBusy] = React.useState<'resend' | 'cancel' | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [showChanged, setShowChanged] = React.useState(props.justChanged);
  // Times are rendered client-side only (after mount) so the server and the
  // browser never disagree on a locale-formatted string.
  const [now, setNow] = React.useState<number | null>(null);

  // Prop resync (same idiom as ProfileNameEditor): the server page re-reads
  // GoTrue on every render, so a router.refresh() must win over local state.
  React.useEffect(() => {
    if (busy) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prop resync (same idiom as ProfileNameEditor): the server page re-reads GoTrue on every render and its answer must win over local optimistic state once a mutation has settled.
    setPending(
      pendingFrom({
        pendingEmail: props.pendingEmail,
        sentAt: props.sentAt,
        expiresAt: props.expiresAt,
        startedHere: props.startedHere,
      }),
    );
  }, [props.pendingEmail, props.sentAt, props.expiresAt, props.startedHere, busy]);

  React.useEffect(() => {
    // First tick is deferred a frame so the server-rendered markup (no time
    // text) and the first client render agree; then a slow clock.
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);

  React.useEffect(() => {
    if (!props.justChanged) return;
    toast.success('Email updated.');
    // Strip the one-time flag so a reload does not re-announce it.
    router.replace('/dashboard/settings/profile');
  }, [props.justChanged, router]);

  // A change with no expiry (no request time) has no live link: expired.
  const expired = pending
    ? pending.expiresAt === null ||
      (now !== null ? now > new Date(pending.expiresAt).getTime() : props.expired)
    : props.expired;

  const onResend = async () => {
    setBusy('resend');
    try {
      const res = await withStepUp(stepUp.ensure, () => resendEmailChangeAction());
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setPending({
        pendingEmail: res.data.pendingEmail,
        sentAt: res.data.sentAt,
        expiresAt: res.data.expiresAt,
        startedHere: true,
      });
      toast.success(`Verification re-sent to ${res.data.pendingEmail}.`);
      router.refresh();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so new links may have been sent (and the earlier
      // ones stopped working). The panel keeps the time the server last gave;
      // a reload shows when the links were last sent.
      toast.error(
        requestUnconfirmedReloadMessage(
          e,
          'the verification links were sent again',
          'when they were last sent',
        ),
      );
    } finally {
      setBusy(null);
    }
  };

  const onCancel = async () => {
    setBusy('cancel');
    try {
      const res = await cancelEmailChangeAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setPending(null);
      setCancelOpen(false);
      toast.success('Email change cancelled.');
      router.refresh();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so the change may be cancelled already. The
      // panel keeps showing it as the server last said (pending): it is not
      // taken off the screen on a guess.
      toast.error(
        requestUnconfirmedReloadMessage(
          e,
          'the email change was cancelled',
          'whether it is still pending',
        ),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {showChanged ? (
        <div
          role="status"
          className="border-success/30 bg-success-wash rounded-lg border px-3.5 py-3 text-[13px]"
        >
          <p className="font-medium">Email updated</p>
          <p className="text-ink-2">
            <span className="tabular-nums">{props.email}</span> is now your sign-in email. Use it
            next time you sign in.
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1.5"
            onClick={() => setShowChanged(false)}
          >
            Dismiss
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[13.5px] tabular-nums">{props.email}</p>
        <Badge variant="secondary">{pending ? 'Current' : 'Verified'}</Badge>
      </div>

      {pending ? (
        <div
          role="status"
          aria-live="polite"
          className="bg-sunk space-y-2 rounded-lg border px-3.5 py-3 text-[13px]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">Pending:</span>
            <span className="tabular-nums">{pending.pendingEmail}</span>
            {pending.startedHere ? (
              <Badge variant={expired ? 'destructive' : 'secondary'}>
                {expired ? 'Expired' : 'Pending'}
              </Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground">
            {!pending.startedHere
              ? 'This change was not started in StockPilot and will not be completed.'
              : expired
                ? 'The verification links have expired. Resend them to continue.'
                : `Verification links sent${now && pending.sentAt ? ` ${relativeTime(pending.sentAt, now)}` : ''} to both addresses. Your account keeps using ${props.email} until both are confirmed.`}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {pending.startedHere ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={onResend}
                >
                  {busy === 'resend' ? <Loader2 aria-hidden className="animate-spin" /> : null}
                  Resend verification
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setDialogOpen(true)}
                >
                  Use a different address
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => setCancelOpen(true)}
            >
              Cancel change
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setDialogOpen(true)}>
          Change email
        </Button>
      )}

      <ChangeEmailDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        currentEmail={props.email}
        ensureStepUp={stepUp.ensure}
        onRequested={(p) => {
          setPending({ ...p, startedHere: true });
          router.refresh();
        }}
      />

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Cancel this email change?</DialogTitle>
            <DialogDescription>
              The verification links already sent will stop working and your sign-in email stays{' '}
              <span className="tabular-nums">{props.email}</span>.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter data-glass="dialog-footer">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setCancelOpen(false)}
              disabled={busy !== null}
            >
              Keep it
            </Button>
            <Button type="button" variant="destructive" onClick={onCancel} disabled={busy !== null}>
              {busy === 'cancel' ? <Loader2 aria-hidden className="animate-spin" /> : null}
              Cancel change
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {stepUp.modal}
    </div>
  );
}

function ChangeEmailDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentEmail: string;
  ensureStepUp: () => Promise<boolean>;
  onRequested: (p: Omit<PendingState, 'startedHere'>) => void;
}) {
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ChangeEmailInput>({
    resolver: zodResolver(changeEmailSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { newEmail: '', currentPassword: '' },
  });

  const close = (open: boolean) => {
    if (!open) reset({ newEmail: '', currentPassword: '' });
    props.onOpenChange(open);
  };

  const onSubmit = handleSubmit(async (values) => {
    let res: Awaited<ReturnType<typeof requestEmailChangeAction>>;
    try {
      res = await withStepUp(props.ensureStepUp, () => requestEmailChangeAction(values));
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so the change may have been started and its
      // links sent. The card shows no change as pending on a guess; the
      // dialog stays open as typed, and a reload shows whether one is held.
      // The form library ends its own submitting state.
      toast.error(
        requestUnconfirmedReloadMessage(e, 'the email change was started', 'whether it is pending'),
      );
      return;
    }
    if (!res.ok) {
      // Field-level where it belongs; toast for everything else.
      if (res.error.code === 'validation_error' || res.error.code === 'conflict') {
        setError('newEmail', { message: res.error.message });
      } else if (res.error.message.toLowerCase().includes('password')) {
        setError('currentPassword', { message: res.error.message });
      } else {
        toast.error(res.error.message);
      }
      return;
    }
    toast.success(`Verification sent to ${res.data.pendingEmail}.`);
    props.onRequested(res.data);
    close(false);
  });

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent>
        <form data-glass="dialog-form" onSubmit={onSubmit} noValidate>
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Change your email</DialogTitle>
            <DialogDescription>
              We will send a confirmation link to the new address and an approval link to{' '}
              <span className="tabular-nums">{props.currentEmail}</span>. Your account keeps using
              the current email until both are confirmed.
            </DialogDescription>
          </DialogHeader>

          <div data-glass="dialog-body" className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="newEmail">New email</Label>
              <Input
                id="newEmail"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                {...register('newEmail')}
                aria-invalid={!!errors.newEmail}
                aria-describedby={errors.newEmail ? 'newEmail-error' : undefined}
              />
              {errors.newEmail && (
                <p id="newEmail-error" className="text-destructive text-[12.5px]">
                  {errors.newEmail.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="currentPassword">Current password</Label>
              <PasswordInput
                id="currentPassword"
                autoComplete="current-password"
                {...register('currentPassword')}
                aria-invalid={!!errors.currentPassword}
                aria-describedby={errors.currentPassword ? 'currentPassword-error' : undefined}
              />
              {errors.currentPassword && (
                <p id="currentPassword-error" className="text-destructive text-[12.5px]">
                  {errors.currentPassword.message}
                </p>
              )}
            </div>
          </div>

          <DialogFooter data-glass="dialog-footer">
            <Button
              type="button"
              variant="ghost"
              onClick={() => close(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" variant="gradient" disabled={isSubmitting}>
              {isSubmitting ? <Loader2 aria-hidden className="animate-spin" /> : null}
              Send verification
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
