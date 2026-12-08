'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { LocalDateTime } from '@/components/ui/local-datetime';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedReloadMessage } from '@/lib/request-failure';
import {
  NOT_ME_WORDS,
  signInAlertBadges,
  signInAlertPlaceWords,
} from '@/lib/auth/sign-in-alert-words';
import {
  confirmSignInAlertAction,
  reportSignInAlertAction,
} from '@/server/actions/sign-in-alerts';
import type { MySignInAlert } from '@/server/services/sign-in-alerts';

/**
 * A member's own sign-in alerts on Settings > Security (part 3 of the
 * security tools), shown by Active sessions: on the session the sign-in made,
 * and, for alerts whose session has ended, in "Recent sign-in alerts" under
 * the list (the last 30 days, my_sign_in_alerts()).
 *
 * While an alert is open the member can say "This was me" or "This was not
 * me". After "This was me" the alert can still be reported. "This was not me"
 * asks once more, because it ends every session of the account, this one
 * too; then the browser goes to reset the password (a full page load: this
 * session's cookies are gone).
 *
 * The question's words are the shared ones (NOT_ME_WORDS): they promise what
 * happens and no more (a device already open keeps its pass until it
 * expires), and they say nothing about who is told, which is not known
 * before the press (review 1, findings 1 and 8).
 *
 * ONE ALERT, ONE SIGN-OUT: a reported alert cannot be reported again. It
 * shows that it was reported and that the sessions were ended then, with
 * Active sessions' own "Sign out all other devices" control next to it for a
 * member who sees the account in use again.
 */

/** Active sessions' own "sign out all other devices", handed down; null when no other device is signed in. */
export interface SignOutOthersControl {
  run: () => void;
  busy: boolean;
}

const REPORTED_WORDS =
  'You reported this sign-in. Every session of your account was ended then. If someone is using your account again, sign out all other devices and reset your password.';
const REPORTED_WORDS_ALONE = 'You reported this sign-in. Every session of your account was ended then.';

/** Where the page goes after a report. A seam for tests; a full load in the browser. */
export const leaveAfterReport: { go: (path: string) => void } = {
  go: (path) => window.location.assign(path),
};

function AlertBadges({ alert }: { alert: MySignInAlert }) {
  return (
    <>
      {signInAlertBadges({
        newDevice: alert.newDevice,
        newCountry: alert.newCountry,
        country: alert.country,
        anonymizingNetwork: alert.anonymizingNetwork,
      }).map((words) => (
        <Badge key={words} variant="warning" className="shrink-0">
          {words}
        </Badge>
      ))}
    </>
  );
}

function AnswerButtons({ alert }: { alert: MySignInAlert }) {
  const router = useRouter();
  const [confirming, setConfirming] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const [reporting, setReporting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function wasMe() {
    setConfirming(true);
    let res: Awaited<ReturnType<typeof confirmSignInAlertAction>>;
    try {
      res = await confirmSignInAlertAction({ alertId: alert.id });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so the alert may be marked already. It stays
      // open here, with both answers, as the server last said.
      toast.error(
        requestUnconfirmedReloadMessage(e, 'this sign-in was marked as yours', 'the alert'),
      );
      return;
    } finally {
      setConfirming(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Thanks. We marked this sign-in as yours.');
    router.refresh();
  }

  async function notMe() {
    setError(null);
    setReporting(true);
    // True once the browser is on its way to the password reset: the question
    // then stays held until the page is gone, as before.
    let leaving = false;
    try {
      const res = await reportSignInAlertAction({ alertId: alert.id });
      if (!res.ok) {
        setError(res.error.message);
        // Reported already, from the email's link or another tab: show it so.
        if (res.error.code === 'conflict') router.refresh();
        return;
      }
      leaving = true;
      leaveAfterReport.go('/reset');
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so every session may have been ended, this one
      // too. The question stays open and says so inside itself: it does not
      // say the sessions are ended, nor that they are not, and the browser is
      // not sent to the reset page on a guess.
      setError(
        requestUnconfirmedReloadMessage(
          e,
          'every session was ended',
          'whether you are still signed in',
        ),
      );
    } finally {
      if (!leaving) setReporting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {alert.status === 'open' && (
        <Button variant="outline" size="sm" disabled={confirming || reporting} onClick={() => void wasMe()}>
          {confirming ? <Loader2 aria-hidden className="animate-spin" /> : null}
          This was me
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        className="text-destructive"
        disabled={confirming || reporting}
        onClick={() => {
          setError(null);
          setAsking(true);
        }}
      >
        This was not me
      </Button>
      <DestructiveConfirm
        open={asking}
        onOpenChange={(open) => {
          if (!reporting) setAsking(open);
        }}
        title="End every session?"
        description={`This ends every session of your account, this one too. ${NOT_ME_WORDS.openDevice} ${NOT_ME_WORDS.thenReset}`}
        confirmLabel="End every session"
        pending={reporting}
        error={error}
        onConfirm={() => void notMe()}
      />
    </div>
  );
}

/** The alert of one active session: what was new and, while it is open, the two answers. */
export function SignInAlertOnSession({ alert }: { alert: MySignInAlert }) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <AlertBadges alert={alert} />
      </div>
      {alert.status === 'open' ? (
        <AnswerButtons alert={alert} />
      ) : (
        <p className="text-muted-foreground text-[12.5px]">You said this was you.</p>
      )}
    </div>
  );
}

/** Alerts whose session has ended (or was never known), last 30 days, newest first. */
export function RecentSignInAlerts({
  alerts,
  signOutOthers = null,
}: {
  alerts: MySignInAlert[];
  signOutOthers?: SignOutOthersControl | null;
}) {
  if (alerts.length === 0) return null;
  return (
    <section aria-labelledby="recent-sign-in-alerts-heading" className="space-y-2 pt-2">
      <h3 id="recent-sign-in-alerts-heading" className="text-[13.5px] font-medium">
        Recent sign-in alerts
      </h3>
      <p className="text-muted-foreground text-[12.5px]">
        The last 30 days. These sign-ins no longer have an active session.
      </p>
      <ul className="divide-border divide-y rounded-lg border">
        {alerts.map((alert) => {
          const place = signInAlertPlaceWords(alert.country, alert.city);
          return (
            <li key={alert.id} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
                <span>{alert.deviceLabel}</span>
                <AlertBadges alert={alert} />
              </div>
              <div className="text-muted-foreground text-[12.5px]">
                {place ? `${place} (approximate) · ` : ''}
                <LocalDateTime iso={alert.createdAt} />
              </div>
              {alert.status === 'not_me' ? (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-muted-foreground text-[12.5px]">
                    {signOutOthers ? REPORTED_WORDS : REPORTED_WORDS_ALONE}
                  </p>
                  {signOutOthers && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={signOutOthers.busy}
                      onClick={signOutOthers.run}
                    >
                      {signOutOthers.busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
                      Sign out all other devices
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {alert.status === 'was_me' && (
                    <p className="text-muted-foreground text-[12.5px]">You said this was you.</p>
                  )}
                  <AnswerButtons alert={alert} />
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
