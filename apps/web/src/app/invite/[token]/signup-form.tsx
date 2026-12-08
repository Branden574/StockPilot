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
import { acceptInviteWithSignupAction } from '@/server/actions/team';

import { PASSWORD_RULE_MESSAGES, passwordSchema } from '@stockpilot/core';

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
    setSubmitting(true);
    let res: Awaited<ReturnType<typeof acceptInviteWithSignupAction>>;
    try {
      res = await acceptInviteWithSignupAction({
        token,
        password,
        fullName: fullName.trim() || undefined,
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
      toast.error(res.error.message);
      return;
    }
    toast.success('Account created. Welcome aboard.');
    router.replace('/dashboard');
    router.refresh();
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
