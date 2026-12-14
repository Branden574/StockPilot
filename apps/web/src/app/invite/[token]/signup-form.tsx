'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import { acceptInviteWithSignupAction, sendInviteSignupCodeAction } from '@/server/actions/team';

import { PASSWORD_RULE_MESSAGES, passwordSchema } from '@stockpilot/core';

import {
  INVITE_CODE_EXPIRED_COPY,
  INVITE_CODE_INVALID_COPY,
  INVITE_CODE_LIMIT_COPY,
} from './invite-copy';

/**
 * The shared password rule, in the schema's own words (packages/core
 * schemas/common.ts): the same rule the reset and change forms check.
 */
const PASSWORD_RULE_TEXT = [
  PASSWORD_RULE_MESSAGES.min,
  PASSWORD_RULE_MESSAGES.lowercase,
  PASSWORD_RULE_MESSAGES.uppercase,
  PASSWORD_RULE_MESSAGES.digit,
]
  .map((m) => `${m}.`)
  .join(' ');

/**
 * What a sign-up that got no answer says (docket OWNER-LIST-2026-12-08.md:275).
 * The account may already exist, so the person is told to try signing in
 * first. A page older than the server (its Server Action is gone after a
 * deploy) says to reload, since nothing ran: the fixed sentence of
 * requestUnconfirmedMessage, whose two clauses are not shown in that case.
 */
const SIGNUP_UNCONFIRMED =
  "We couldn't confirm that your account was created. Try signing in before trying again.";

function noAnswerMessage(e: unknown): string {
  return isActionOutOfDate(e) ? requestUnconfirmedMessage(e, '', '') : SIGNUP_UNCONFIRMED;
}

/** The server's answers about the code itself: shown at the field, not as a toast. */
const CODE_SENTENCES: readonly string[] = [
  INVITE_CODE_INVALID_COPY,
  INVITE_CODE_EXPIRED_COPY,
  INVITE_CODE_LIMIT_COPY,
];

/**
 * What a send of the code that got no answer says. Nothing was made: the
 * request may not have reached the server, or the mail may be slow, so the
 * person is told to try again.
 */
const CODE_NOT_SENT = "We couldn't send the code. Check your connection and try again.";

function codeNoAnswerMessage(e: unknown): string {
  return isActionOutOfDate(e) ? requestUnconfirmedMessage(e, '', '') : CODE_NOT_SENT;
}

interface InviteSignupFormProps {
  token: string;
  email: string;
}

export function InviteSignupForm({ token, email }: InviteSignupFormProps) {
  const router = useRouter();
  const [fullName, setFullName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [passwordError, setPasswordError] = React.useState<string | null>(null);
  // The second step: the code emailed to the invited address. The name and
  // the password stay in this component's memory between the steps and are
  // sent only with the code.
  const [challenge, setChallenge] = React.useState<string | null>(null);
  const [code, setCode] = React.useState('');
  const [codeError, setCodeError] = React.useState<string | null>(null);
  const codeRef = React.useRef<HTMLInputElement>(null);

  // Focus moves to the code input when the second step opens.
  React.useEffect(() => {
    if (challenge !== null) codeRef.current?.focus();
  }, [challenge]);

  /** Asks for a code; answers its challenge, or null when none was sent (the person was told why). */
  async function requestCode(atField = false): Promise<string | null> {
    setSubmitting(true);
    try {
      const res = await sendInviteSignupCodeAction({ token });
      if (!res.ok) {
        if (atField && CODE_SENTENCES.includes(res.error.message)) {
          setCodeError(res.error.message);
          focusCode();
        } else {
          toast.error(res.error.message);
        }
        return null;
      }
      return res.data.challenge;
    } catch (e) {
      // A redirect: the router is already on its way, so nothing is shown.
      if (isControlFlow(e)) return null;
      toast.error(codeNoAnswerMessage(e));
      return null;
    } finally {
      setSubmitting(false);
    }
  }

  /** Focus back in the code input with its content selected, to type over it. */
  function focusCode() {
    window.setTimeout(() => {
      codeRef.current?.focus();
      codeRef.current?.select();
    }, 0);
  }

  async function sendAgain() {
    const next = await requestCode(true);
    if (next === null) return;
    setChallenge(next);
    setCode('');
    setCodeError(null);
    codeRef.current?.focus();
    toast.success('We sent a new code.');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const rule = passwordSchema.safeParse(password);
    if (!rule.success) {
      setPasswordError(rule.error.issues[0]?.message ?? PASSWORD_RULE_MESSAGES.min);
      return;
    }
    setPasswordError(null);
    if (password !== confirm) {
      toast.error('Passwords do not match.');
      return;
    }
    if (challenge === null) {
      // The first press sends the code and opens the second step.
      const first = await requestCode();
      if (first !== null) setChallenge(first);
      return;
    }
    if (!/^[0-9]{6}$/.test(code)) {
      setCodeError(INVITE_CODE_INVALID_COPY);
      return;
    }
    setCodeError(null);
    setSubmitting(true);
    let res: Awaited<ReturnType<typeof acceptInviteWithSignupAction>>;
    try {
      res = await acceptInviteWithSignupAction({
        token,
        password,
        fullName: fullName.trim() || undefined,
        code,
        challenge,
      });
    } catch (e) {
      // A redirect: the router is already on its way, so nothing is shown.
      if (isControlFlow(e)) return;
      // No usable answer came back. Nothing is sent again by this page.
      toast.error(noAnswerMessage(e));
      return;
    } finally {
      setSubmitting(false);
    }
    if (!res.ok) {
      if (CODE_SENTENCES.includes(res.error.message)) {
        setCodeError(res.error.message);
        focusCode();
      } else {
        toast.error(res.error.message);
      }
      return;
    }
    toast.success('Account created. Welcome aboard.');
    router.replace('/dashboard');
    router.refresh();
  }

  if (challenge !== null) {
    return (
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <p id="invite-code-ask" className="text-muted-foreground text-[13.5px] leading-[20.25px]">
            We emailed a 6-digit code to{' '}
            <span className="text-foreground font-medium">{email}</span>. Enter it below. It works
            for 10 minutes.
          </p>
          <Label htmlFor="invite-code">6-digit code</Label>
          <Input
            ref={codeRef}
            id="invite-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            // Digits only, the first six. No maxLength: a browser cuts a pasted
            // "123 456" at six characters before this runs, leaving five digits.
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
              setCodeError(null);
            }}
            aria-invalid={!!codeError}
            aria-describedby={codeError ? 'invite-code-ask invite-code-error' : 'invite-code-ask'}
            className="font-mono tracking-widest sm:h-10"
            required
          />
          {codeError && (
            <p id="invite-code-error" className="text-destructive text-xs" role="alert">
              {codeError}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4">
          <Button
            type="button"
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => void sendAgain()}
            disabled={submitting}
          >
            Send a new code
          </Button>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => {
              setChallenge(null);
              setCode('');
              setCodeError(null);
            }}
            disabled={submitting}
          >
            Back
          </Button>
        </div>
        <Button
          type="submit"
          className="h-11 w-full text-[14px]"
          variant="gradient"
          disabled={submitting}
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Create account'}
        </Button>
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="space-y-2">
        <Label htmlFor="invite-email">Email</Label>
        <Input id="invite-email" type="email" value={email} disabled readOnly className="sm:h-10" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="invite-name">Full name</Label>
        <Input
          id="invite-name"
          type="text"
          autoComplete="name"
          placeholder="Jane Doe"
          className="sm:h-10"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="invite-password">Choose a password</Label>
        <PasswordInput
          id="invite-password"
          autoComplete="new-password"
          minLength={8}
          className="sm:h-10"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setPasswordError(null);
          }}
          aria-invalid={!!passwordError}
          aria-describedby="invite-password-rule"
          required
        />
        <p id="invite-password-rule" className="text-muted-foreground text-xs">
          {PASSWORD_RULE_TEXT}
        </p>
        {passwordError && (
          <p className="text-destructive text-xs" role="alert">
            {passwordError}
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="invite-confirm">Confirm password</Label>
        <PasswordInput
          id="invite-confirm"
          autoComplete="new-password"
          minLength={8}
          className="sm:h-10"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          required
        />
      </div>
      <Button
        type="submit"
        className="h-11 w-full text-[14px]"
        variant="gradient"
        disabled={submitting}
      >
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Accept & create account'}
      </Button>
    </form>
  );
}
