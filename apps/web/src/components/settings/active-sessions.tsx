'use client';

import { Check, Loader2, MonitorSmartphone, Pencil, ShieldCheck, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Input } from '@/components/ui/input';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import {
  renameSessionAction,
  revokeOtherSessionsAction,
  revokeSessionAction,
} from '@/server/actions/sessions';
import type { SessionInfo } from '@/server/services/sessions';
import type { MySignInAlert } from '@/server/services/sign-in-alerts';

import { RecentSignInAlerts, SignInAlertOnSession } from './sign-in-alert-answers';

function formatLastActive(iso: string | null): string {
  if (!iso) return 'unknown';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.round(hrs / 24)} d ago`;
}

const MAX_NAME = 60;

/**
 * Part 3 (sign-in alerts): `alerts` are the member's own alerts of the last 30
 * days (my_sign_in_alerts()), or null when they could not be read. An alert
 * shows on the session it made; the rest show under the list as "Recent
 * sign-in alerts" (./sign-in-alert-answers.tsx). Left out, the list is as
 * before.
 */
export function ActiveSessions({
  sessions,
  alerts,
}: {
  sessions: SessionInfo[];
  alerts?: MySignInAlert[] | null;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [savingId, setSavingId] = React.useState<string | null>(null);
  // The sign-out question (B54): one device by id, or 'others'. The answer
  // runs the same action the button ran before; a refusal shows inside it.
  // `asking` keeps the last target after the question closes, so its words
  // stay the same through the closing animation; `askOpen` opens and closes it.
  const [asking, setAsking] = React.useState<string | null>(null);
  const [askOpen, setAskOpen] = React.useState(false);
  const [askError, setAskError] = React.useState<string | null>(null);
  // Mirrors editingId so an in-flight save can tell whether the user has since
  // moved to a different row (the save closure captures a stale editingId).
  const editingIdRef = React.useRef<string | null>(null);
  const others = sessions.filter((s) => !s.isCurrent);
  // An alert belongs to the session it made while that session is active.
  const activeIds = new Set(sessions.map((s) => s.id));
  const alertBySession = new Map<string, MySignInAlert>();
  for (const a of alerts ?? []) {
    if (a.sessionId && activeIds.has(a.sessionId) && a.status !== 'not_me' && !alertBySession.has(a.sessionId)) {
      alertBySession.set(a.sessionId, a);
    }
  }
  const recentAlerts = (alerts ?? []).filter(
    (a) => !(a.sessionId && alertBySession.get(a.sessionId)?.id === a.id),
  );

  function beginEdit(id: string | null, value: string) {
    editingIdRef.current = id;
    setEditingId(id);
    setDraft(value);
  }

  function focusPencil(id: string) {
    // Return focus to the row's pencil button after the editor unmounts so a
    // keyboard user isn't dropped to the top of the page.
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-pencil="${id}"]`)?.focus();
    });
  }

  function ask(target: string) {
    setAskError(null);
    setAsking(target);
    setAskOpen(true);
  }

  /** Where a failure is said: inside the open question, or a toast without it. */
  function sayFailure(message: string, asked: boolean) {
    if (asked) setAskError(message);
    else toast.error(message);
  }

  /** `asked`: run from the question, so a refusal shows inside it (a toast
   *  would sit behind the open dialog) and success closes it. */
  async function signOut(id: string, asked = false) {
    if (asked) setAskError(null);
    setBusyId(id);
    try {
      const res = await revokeSessionAction({ sessionId: id });
      if (!res.ok) {
        sayFailure(res.error.message, asked);
        return;
      }
      if (asked) setAskOpen(false);
      toast.success('Signed out of that device.');
      router.refresh();
    } catch (e) {
      // A redirect (the session ended): the router is already navigating.
      if (isControlFlow(e)) return;
      // The action answers every refusal with a result: a rejection is no
      // answer, never words to show (B107).
      sayFailure(SERVER_UNREACHABLE_COPY, asked);
    } finally {
      // Always, so a request that got no answer cannot lock the question.
      setBusyId(null);
    }
  }

  async function signOutOthers(asked = false) {
    if (asked) setAskError(null);
    setBusyId('others');
    try {
      const res = await revokeOtherSessionsAction();
      if (!res.ok) {
        sayFailure(res.error.message, asked);
        return;
      }
      if (asked) setAskOpen(false);
      toast.success('Signed out of all other devices.');
      router.refresh();
    } catch (e) {
      // A redirect (the session ended): the router is already navigating.
      if (isControlFlow(e)) return;
      sayFailure(SERVER_UNREACHABLE_COPY, asked);
    } finally {
      setBusyId(null);
    }
  }

  function startEdit(s: SessionInfo) {
    beginEdit(s.id, s.customName ?? '');
  }

  function cancelEdit(id: string) {
    beginEdit(null, '');
    focusPencil(id);
  }

  async function saveName(id: string) {
    const sent = draft.trim();
    setSavingId(id);
    let res: Awaited<ReturnType<typeof renameSessionAction>>;
    try {
      res = await renameSessionAction({ sessionId: id, name: sent });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The name is this member's own label for the
      // device: it signs nothing in or out, and saving the same name again
      // changes nothing more. The row stays open with what was typed.
      toast.error(requestFailedMessage(e, 'rename the device'));
      return;
    } finally {
      setSavingId(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    // Only leave edit mode if the user is still on THIS row — they may have
    // switched to another row while the save was in flight.
    if (editingIdRef.current === id) {
      beginEdit(null, '');
      focusPencil(id);
    }
    toast.success(sent ? 'Device renamed.' : 'Custom name cleared.');
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <ul className="divide-border divide-y rounded-lg border">
        {sessions.map((s) => {
          const display = s.customName ?? s.label;
          const isEditing = editingId === s.id;
          return (
            <li key={s.id} className="flex min-h-[60px] items-center gap-3 px-4 py-3">
              <MonitorSmartphone
                className="text-muted-foreground h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                {isEditing ? (
                  <div className="flex items-center gap-2">
                    <Input
                      autoFocus
                      value={draft}
                      maxLength={MAX_NAME}
                      placeholder={s.label}
                      aria-label={`Rename ${display}`}
                      disabled={savingId === s.id}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void saveName(s.id);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelEdit(s.id);
                        }
                      }}
                      className="h-8"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      disabled={savingId === s.id}
                      aria-label="Save device name"
                      onClick={() => void saveName(s.id)}
                    >
                      {savingId === s.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      disabled={savingId === s.id}
                      aria-label="Cancel rename"
                      onClick={() => cancelEdit(s.id)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="flex min-w-0 items-center gap-2 text-[13.5px] font-medium">
                      <span className="truncate">{display}</span>
                      {s.isMfa && (
                        <ShieldCheck
                          className="text-accent h-3.5 w-3.5 shrink-0"
                          aria-label="MFA verified"
                        />
                      )}
                      {s.isCurrent && (
                        <Badge variant="success" className="shrink-0">
                          This device
                        </Badge>
                      )}
                      <button
                        type="button"
                        data-pencil={s.id}
                        aria-label={`Rename ${display}`}
                        title="Rename device"
                        className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background pointer-coarse:before:content-[''] relative inline-grid size-7 shrink-0 place-items-center rounded-md transition-colors before:absolute before:left-1/2 before:top-1/2 before:size-full before:min-h-11 before:min-w-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:before:content-['']"
                        onClick={() => startEdit(s)}
                      >
                        <Pencil aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {/* "active 4 min ago" is rendered on the server and
                        hydrated moments later, often after the minute rolls
                        over: tolerate it instead of React error #418. */}
                    <div
                      className="text-muted-foreground mt-0.5 text-[12.5px]"
                      suppressHydrationWarning
                    >
                      {s.customName ? `${s.label} · ` : ''}
                      {s.ip ?? 'unknown IP'} · active {formatLastActive(s.lastActiveAt)}
                    </div>
                    {alertBySession.has(s.id) && (
                      <SignInAlertOnSession alert={alertBySession.get(s.id)!} />
                    )}
                  </>
                )}
              </div>
              {!s.isCurrent && !isEditing && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyId === s.id}
                  onClick={() => ask(s.id)}
                >
                  {busyId === s.id ? <Loader2 aria-hidden className="animate-spin" /> : null}
                  Sign out
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {others.length > 0 && (
        <Button variant="outline" size="sm" disabled={busyId === 'others'} onClick={() => ask('others')}>
          {busyId === 'others' ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Sign out all other devices
        </Button>
      )}
      <DestructiveConfirm
        open={askOpen}
        onOpenChange={setAskOpen}
        title={asking === 'others' ? 'Sign out all other devices?' : 'Sign out this device?'}
        description={
          asking === 'others'
            ? 'Every device except this one will need to sign in again.'
            : 'It will need to sign in again.'
        }
        confirmLabel="Sign out"
        cancelLabel="Keep signed in"
        pending={askOpen && asking !== null && busyId === asking}
        error={askError}
        onConfirm={() => {
          if (asking === 'others') return signOutOthers(true);
          if (asking) return signOut(asking, true);
        }}
      />
      <p className="text-muted-foreground text-[12px]">
        Signing out takes effect immediately on devices that are online; a device that&apos;s
        offline is signed out within the hour.
      </p>
      {alerts === null && (
        <p className="text-muted-foreground text-[12px]">
          Your sign-in alerts could not be loaded just now.
        </p>
      )}
      <RecentSignInAlerts
        alerts={recentAlerts}
        signOutOthers={
          others.length > 0
            ? { run: () => void signOutOthers(), busy: busyId === 'others' }
            : null
        }
      />
    </div>
  );
}
