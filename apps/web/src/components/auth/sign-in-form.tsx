'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { AuthNotice } from '@/components/auth/auth-notice';
import { publishAuthState } from '@/components/auth/auth-state';
import { linkFragment, signInNotice, type LinkFragment } from '@/lib/auth/auth-page-notices';
import { safeRedirectPath } from '@/lib/auth/safe-redirect';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { signInAction } from '@/server/actions/auth';

import {
  ACCOUNT_DISABLED_PATH,
  signInSchema,
  type SignInInput,
  SignInFormInput,
} from '@stockpilot/core';

const NO_ANSWER_COPY = 'Could not reach the server. Try again.';

// What a request that got no answer says. A page older than the server (its
// Server Action is gone after a deploy) says to reload, since pressing again
// from that page fails every time; the fixed sentence of
// requestUnconfirmedMessage is used, and the two clauses it takes are not
// shown in that case. Anything else keeps the sentence this form always had.
function noAnswerMessage(e: unknown): string {
  return isActionOutOfDate(e) ? requestUnconfirmedMessage(e, '', '') : NO_ANSWER_COPY;
}

// The fragment is read, not watched: the notice is about the link the browser
// arrived from, and nothing on this page changes what the fragment says.
// SessionFragmentScrub (in the root layout) swaps a session for
// SPENT_SESSION_FRAGMENT, and both read
// as a failed link, so every render shows the same note. The server has no
// fragment, so a server render reads 'none'.
const unwatched = () => () => {};
const fragmentInBrowser = (): LinkFragment => linkFragment(window.location.hash);
const fragmentOnServer = (): LinkFragment => 'none';

export function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const redirect = safeRedirectPath(params.get('redirect'));
  // Why the person is here when a route sent them (docket B39): an emailed
  // link that did not work (app/auth/confirm, app/auth/callback, or Supabase
  // in the fragment), or this device's session ended elsewhere
  // (app/auth/session-ended). Fixed words only, never a URL value.
  const fragment = React.useSyncExternalStore(unwatched, fragmentInBrowser, fragmentOnServer);
  const notice = signInNotice(params, fragment);

  // Cosmetic only — drives the panel beside the form. Never read by any
  // authentication decision, and the flow is identical if it is ignored.
  const [succeeded, setSucceeded] = React.useState(false);

  // Cosmetic only: the panel beside the form lives in the layout and keeps its
  // last state across pages, so it is put to idle when the form opens.
  React.useEffect(() => {
    publishAuthState('idle');
  }, []);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignInFormInput, unknown, SignInInput>({
    resolver: zodResolver(signInSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { email: '', password: '', rememberMe: true },
  });

  const onSubmit = handleSubmit(async (values) => {
    publishAuthState('submitting');
    let res: Awaited<ReturnType<typeof signInAction>>;
    try {
      res = await signInAction(values);
    } catch (e) {
      // A redirect means the router is already on its way, so nothing is
      // shown and the side panel keeps its state.
      if (isControlFlow(e)) return;
      // No usable answer came back (a dropped connection, a failure on the
      // server, an answer lost on the way, a deploy that no longer has the
      // action). Only what is shown changes: the side panel goes back to idle
      // and the same press can be made again.
      publishAuthState('idle');
      toast.error(noAnswerMessage(e));
      return;
    }
    if (!res.ok) {
      publishAuthState('idle');
      // A disabled account gets the dedicated screen, not a toast: the message
      // is not something a user can act on from the form, and a toast vanishes
      // before it can be read.
      if (res.error.code === 'account_disabled') {
        router.replace(ACCOUNT_DISABLED_PATH);
        return;
      }
      toast.error(res.error.message);
      return;
    }
    // If the action returns next='/signin/mfa', the user has MFA enrolled
    // and needs to complete the second factor before reaching the dashboard.
    if (res.data.next === '/signin/mfa') {
      const params = new URLSearchParams();
      if (redirect && redirect !== '/dashboard') params.set('redirect', redirect);
      const qs = params.toString();
      router.replace(`/signin/mfa${qs ? `?${qs}` : ''}`);
      router.refresh();
      return;
    }
    // The confirmation rides the navigation that was already happening. There
    // is deliberately no await, no timeout and no "continue" step between this
    // and router.replace — a success animation must never cost the user time.
    publishAuthState('success');
    setSucceeded(true);
    toast.success('Signed in.');
    router.replace(redirect);
    router.refresh();
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {notice ? <AuthNotice notice={notice} /> : null}
      <div className="auth-field space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="you@company.com"
          className="sm:h-10"
          {...register('email')}
          onFocus={() => publishAuthState('email')}
          onBlur={(e) => {
            register('email').onBlur(e);
            publishAuthState('idle');
          }}
          aria-invalid={!!errors.email}
        />
        <p className="auth-msg text-destructive text-xs" role="alert">
          {errors.email?.message ?? ''}
        </p>
      </div>

      <div className="auth-field space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          {/* A 44 px hit area on phones and touch screens without moving
              anything (the Button's ::before pattern): the 16 px line plus
              20 px above and 8 px below. Below stops at the 8 px gap, so the
              password field under it keeps every tap on its own box. */}
          <Link
            href="/reset"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring pointer-coarse:before:content-[''] relative rounded-sm text-xs before:absolute before:-inset-x-2 before:-bottom-2 before:-top-5 before:content-none focus-visible:outline-none focus-visible:ring-2 max-sm:before:content-['']"
          >
            Forgot?
          </Link>
        </div>
        <PasswordInput
          id="password"
          autoComplete="current-password"
          className="sm:h-10"
          {...register('password')}
          onFocus={() => publishAuthState('password')}
          onBlur={(e) => {
            register('password').onBlur(e);
            publishAuthState('idle');
          }}
          aria-invalid={!!errors.password}
        />
        <p className="auth-msg text-destructive text-xs" role="alert">
          {errors.password?.message ?? ''}
        </p>
      </div>

      <label className="text-ink-2 flex min-h-11 cursor-pointer items-center gap-2.5 text-[13px] sm:min-h-0">
        <input
          type="checkbox"
          className="border-border accent-foreground h-4 w-4 cursor-pointer rounded"
          {...register('rememberMe')}
        />
        <span>Remember me on this device</span>
      </label>

      <Button
        type="submit"
        className="h-11 w-full text-[14px]"
        variant="gradient"
        size="lg"
        disabled={isSubmitting || succeeded}
      >
        {succeeded ? (
          <span className="auth-submit-done">
            <Check className="h-4 w-4" aria-hidden />
            Welcome back
          </span>
        ) : isSubmitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          'Sign in'
        )}
      </Button>
    </form>
  );
}
