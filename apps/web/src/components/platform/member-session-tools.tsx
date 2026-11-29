'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isControlFlow } from '@/lib/control-flow';
import {
  endAllMemberSessionsAction,
  endMemberSessionAction,
  forceMemberPasswordResetAction,
  type SessionToolDone,
} from '@/server/actions/platform/session-tools';

import type { ActionResult } from '@stockpilot/core';

/**
 * THE CONSOLE'S SESSION TOOLS on one member's security details (security
 * tools part 5, stage 5, release S5-R2b): pressed by hand, by the platform
 * admin, never by anything automatic.
 *
 *   EndSessionButton     "End this session" on one row of Active sessions.
 *   MemberSessionTools   "End all sessions" and "Sign out everywhere and
 *                        require a new password", under the list.
 *
 * Each opens a dialog that says what happens and that it cannot be undone;
 * the two account-wide ones also ask for the account's SIGN-IN email (the
 * address Auth has, which the allowlist check and the reset use; an older
 * account's profile email can differ), typed, and send what was typed. The press
 * goes to its Server Action (server/actions/platform/session-tools.ts), whose
 * service asks for a fresh authenticator code first: when the code is stale,
 * the step-up dialog asks for it here and the press runs once more. After a
 * press that changed something, the page is read again (router.refresh), so
 * the list shows what is true now.
 *
 * A row is named to the server by its `ref` (the session id's first 8
 * characters) and its sign-in time, both shown on the row: this page never
 * holds a session's full id.
 *
 * What the dialogs promise about an ended session (ruling M5): it can no
 * longer be renewed; a page that is open is signed out right away, and a
 * device that is not open is signed out the next time it loads a page. No time
 * is promised: how long current access keeps working is a project setting.
 *
 * Every control wraps and the dialogs scroll, so nothing here makes a 390 px
 * screen scroll sideways.
 */

/** How a row is named to the server: never the session's full id. */
export interface SessionRowHandle {
  ref: string;
  signedInAt: string | null;
}

const RENEW_AND_SIGN_OUT =
  'The session can no longer be renewed. A page that is open is signed out right away; a device that is not open is signed out the next time it loads a page.';
const UNDER_ATTACK =
  'If this account is under attack, use Sign out everywhere and require a new password, or Disable the account on the Users tab, instead.';
const CANNOT_UNDO = 'This cannot be undone.';
const NO_ANSWER = 'Could not reach the server. Reload this page to see whether anything changed.';

/** Codes after which the list on screen is out of date. */
const STALE_LIST = new Set(['session_not_listed', 'already_ended', 'other_account']);

/** A press: on a stale code, ask for it in place and press once more. */
function usePress() {
  const router = useRouter();
  const { ensure, modal } = useStepUp();
  const [pending, setPending] = React.useState(false);

  async function press<T>(run: () => Promise<ActionResult<T>>): Promise<ActionResult<T> | null> {
    setPending(true);
    try {
      const first = await run();
      if (first.ok || first.error.details?.reason !== 'aal2_required') return first;
      if (!(await ensure())) return first;
      return await run();
    } catch (e) {
      if (isControlFlow(e)) return null;
      toast.error(NO_ANSWER);
      return null;
    } finally {
      setPending(false);
    }
  }

  return { press, pending, modal, refresh: () => router.refresh() };
}

function announce(done: SessionToolDone) {
  if (done.complete) toast.success(done.message);
  else toast.error(done.message, { duration: 30_000 });
}

/**
 * The confirm dialog the three presses share: what happens, that it cannot be
 * undone, and, for the account-wide ones, the member's email typed exactly.
 * While a press runs, it cannot be closed.
 */
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  typedEmail,
  confirmLabel,
  pendingLabel,
  pending,
  onConfirm,
  inputId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
  /** The address to type, or null for no typed confirmation. */
  typedEmail: string | null;
  confirmLabel: string;
  pendingLabel: string;
  pending: boolean;
  /** Called with what was TYPED (never the address shown), or '' with no typed confirmation. */
  onConfirm: (typed: string) => void;
  inputId: string;
}) {
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => {
    // Reset on close so a half-typed address never carries over.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on close
    if (!open) setTyped('');
  }, [open]);

  const armed =
    !pending && (typedEmail === null || (typedEmail.length > 0 && typed === typedEmail));

  function handleOpenChange(next: boolean) {
    if (pending && !next) return;
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader data-glass="dialog-header">
          <DialogTitle className="text-destructive [overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2 [overflow-wrap:anywhere]">{children}</div>
          </DialogDescription>
        </DialogHeader>

        {typedEmail !== null ? (
          <div data-glass="dialog-body" className="space-y-2">
            <Label htmlFor={inputId} className="[overflow-wrap:anywhere]">
              Type the sign-in email <span className="font-mono">{typedEmail}</span> to confirm
            </Label>
            <Input
              id={inputId}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
        ) : null}

        <DialogFooter data-glass="dialog-footer">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="h-auto min-h-8 whitespace-normal"
            disabled={!armed}
            onClick={() => {
              if (armed) onConfirm(typed);
            }}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "End this session" on one row (T2a): a confirm dialog, no typed address. */
export function EndSessionButton({
  organizationId,
  userId,
  session,
  device,
  who,
}: {
  organizationId: string;
  userId: string;
  session: SessionRowHandle;
  /** The row's device words, as shown on it. */
  device: string;
  /** The member, as the view names them. */
  who: string;
}) {
  const { press, pending, modal, refresh } = usePress();
  const [open, setOpen] = React.useState(false);

  async function onConfirm() {
    const res = await press(() => endMemberSessionAction({ organizationId, userId, session }));
    if (res === null) return;
    if (res.ok) {
      setOpen(false);
      announce(res.data);
      refresh();
      return;
    }
    toast.error(res.error.message);
    if (STALE_LIST.has(String(res.error.details?.code))) {
      setOpen(false);
      refresh();
    }
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-auto min-h-7 whitespace-normal"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        End this session
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="End this session?"
        typedEmail={null}
        confirmLabel="End session"
        pendingLabel="Ending..."
        pending={pending}
        onConfirm={() => void onConfirm()}
        inputId={`end-session-${session.ref}`}
      >
        <p>
          This ends one session of {who}: {device}, session{' '}
          <span className="font-mono">{session.ref}</span>. {CANNOT_UNDO}
        </p>
        <p>
          {RENEW_AND_SIGN_OUT} Their other sessions and their password are not changed, so they can sign
          in again.
        </p>
        <p>{UNDER_ATTACK}</p>
      </ConfirmDialog>
      {modal}
    </>
  );
}

/** Whether the account has a session to end, as the list read it. */
export type SessionsKnown = 'none' | 'some' | 'unknown';

/**
 * The account-wide tools under the list (T2b and T3), each with the typed
 * email. Disabled, with the reason shown, when there is nothing they could do
 * here: no email to type, a platform administrator's account, or (End all
 * sessions only) no active session. The last press's sentence stays shown.
 */
export function MemberSessionTools({
  organizationId,
  userId,
  signInEmail,
  who,
  sessions,
  protectedAdmin,
}: {
  organizationId: string;
  userId: string;
  /**
   * The account's sign-in email as Auth has it, as the view shows it: null
   * when the account has none, undefined when Auth could not be read.
   */
  signInEmail: string | null | undefined;
  who: string;
  sessions: SessionsKnown;
  /** The member's email is on the platform allowlist (a courtesy: the server refuses on its own). */
  protectedAdmin: boolean;
}) {
  const { press, pending, modal, refresh } = usePress();
  const [which, setWhich] = React.useState<'all' | 'reset' | null>(null);
  const [last, setLast] = React.useState<string | null>(null);

  const typed =
    signInEmail !== null && signInEmail !== undefined && signInEmail.length > 0
      ? signInEmail
      : null;
  const blocked = protectedAdmin
    ? "Not offered for a platform administrator's account."
    : signInEmail === undefined
      ? "The account's sign-in email could not be read, so these cannot be confirmed here. Reload this page. Disable is on the Users tab."
      : typed === null
        ? 'The account has no sign-in email to type, so these cannot be confirmed here. Disable is on the Users tab.'
        : null;
  const endAllReason = blocked ?? (sessions === 'none' ? 'No active sessions to end.' : null);

  async function run(kind: 'all' | 'reset', typedText: string) {
    // What the admin typed goes to the server, which compares it with Auth's email.
    const input = { organizationId, userId, confirmEmail: typedText };
    const res =
      kind === 'all'
        ? await press(() => endAllMemberSessionsAction(input))
        : await press(() => forceMemberPasswordResetAction(input));
    if (res === null) return;
    if (res.ok) {
      setWhich(null);
      setLast(res.data.message);
      announce(res.data);
      refresh();
      return;
    }
    setLast(res.error.message);
    toast.error(res.error.message);
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-7 whitespace-normal text-left"
          disabled={pending || endAllReason !== null}
          onClick={() => setWhich('all')}
        >
          End all sessions
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive h-auto min-h-7 whitespace-normal text-left"
          disabled={pending || blocked !== null}
          onClick={() => setWhich('reset')}
        >
          Sign out everywhere and require a new password
        </Button>
      </div>
      {blocked !== null ? (
        <p className="text-muted-foreground text-[12.5px]">{blocked}</p>
      ) : endAllReason !== null ? (
        <p className="text-muted-foreground text-[12.5px]">{endAllReason}</p>
      ) : null}
      <p role="status" className="text-foreground text-[12.5px] empty:hidden">
        {last ?? ''}
      </p>

      {typed !== null ? (
        <>
          <ConfirmDialog
            open={which === 'all'}
            onOpenChange={(o) => setWhich(o ? 'all' : null)}
            title="End all of this member's sessions?"
            typedEmail={typed}
            confirmLabel="End all sessions"
            pendingLabel="Ending..."
            pending={pending}
            onConfirm={(t) => void run('all', t)}
            inputId="end-all-sessions-confirm"
          >
            <p>
              This ends every session of {who}, on every device and in every organization they
              belong to, not just this one. {CANNOT_UNDO}
            </p>
            <p>
              The sessions can no longer be renewed. Pages that are open are signed out right away;
              devices that are not open are signed out the next time they load a page. Their password is not changed: anyone who
              knows it can sign in again.
            </p>
            <p>{UNDER_ATTACK}</p>
          </ConfirmDialog>
          <ConfirmDialog
            open={which === 'reset'}
            onOpenChange={(o) => setWhich(o ? 'reset' : null)}
            title="Sign out everywhere and require a new password?"
            typedEmail={typed}
            confirmLabel="Sign out and require a new password"
            pendingLabel="Working..."
            pending={pending}
            onConfirm={(t) => void run('reset', t)}
            inputId="force-new-password-confirm"
          >
            <p>
              For {who}, in every organization they belong to, in this order. {CANNOT_UNDO}
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-left">
              <li>
                Their password is replaced with a random one nobody knows, so the old password stops
                working at once.
              </li>
              <li>
                Every session is ended: the sessions can no longer be renewed. Pages that are open are
                signed out right away; devices that are not open are signed out the next time they
                load a page.
              </li>
              <li>
                A password-reset email is sent to {typed}, the sign-in email. They set a new
                password from its link.
              </li>
            </ol>
            <p>
              Their authenticator, passkeys and recovery codes are not changed; the reset asks for
              their second step as usual. This emails a real person. If their email account itself
              may be in the wrong hands, Disable the account on the Users tab instead.
            </p>
          </ConfirmDialog>
        </>
      ) : null}
      {modal}
    </div>
  );
}
