'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { useStepUp } from '@/components/auth/step-up-modal';
import { ConsoleMoment } from '@/components/platform/zoned-time';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { isControlFlow } from '@/lib/control-flow';
import {
  pauseOrgApiKeyAction,
  releaseOrgApiKeyAction,
  requireOrgAuthenticatorAction,
  restoreOrgAuthenticatorRuleAction,
  revokeOrgApiKeyAction,
  type OrgToolDone,
  type PauseLength,
} from '@/server/actions/platform/organization-tools';

import {
  briefingPolicyLabel,
  type ActionResult,
  type OrganizationMfaPolicy,
} from '@stockpilot/core';

/**
 * THE CONSOLE'S ORGANIZATION TOOLS on one organization's security details
 * (security tools part 5, stage 5, release S5-R2b part 2): pressed by hand,
 * by the platform admin, never by anything automatic.
 *
 *   ApiKeyTools            on each key row: "Pause key" (an active key;
 *                          until released or for a fixed length), "Release
 *                          key" (a key the platform paused, on the key row
 *                          or the earlier way by its expiry), and "Revoke
 *                          key" (any key not revoked, with its prefix
 *                          typed).
 *   AuthenticatorRuleTools under the authenticator rule: "Require
 *                          authenticator for everyone" (the organization's
 *                          name typed), or "Restore previous rule (...)"
 *                          when the platform raised it.
 *
 * Each opens a dialog that names its target and says what happens. A typed
 * confirmation sends what the admin TYPED; the server compares it with what
 * it reads. The press goes to its Server Action
 * (server/actions/platform/organization-tools.ts), whose service asks for a
 * fresh authenticator code first: when the code is stale, the step-up dialog
 * asks for it here and the press runs once more. After a press that changed
 * something, or that found the page out of date, the page is read again
 * (router.refresh), so it shows what is true now.
 *
 * What the page holds of a key: its row id, name and display prefix (the one
 * the organization's own admins see). Never its hash.
 *
 * Every control wraps and the dialogs scroll, so nothing here makes a 390 px
 * screen scroll sideways.
 */

const NO_ANSWER = 'Could not reach the server. Reload this page to see whether anything changed.';

/** Codes after which the page on screen is out of date: it is read again. */
const STALE = new Set([
  'key_not_found',
  'key_revoked',
  'key_expired',
  'already_paused',
  'not_paused',
  'revoked_since_pause',
  'expiry_changed',
  'already_revoked',
  'already_required',
  'not_raised',
  'policy_changed',
  'changed',
]);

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

function announce(done: OrgToolDone) {
  if (done.complete) toast.success(done.message);
  else toast.error(done.message, { duration: 30_000 });
}

/** What the admin types to arm a dialog, and the rule that arms it. */
interface TypedConfirm {
  /** The words above the field, naming what to type. */
  label: React.ReactNode;
  /** The same rule the server applies to what was typed. */
  matches: (typed: string) => boolean;
}

/**
 * The confirm dialog every press shares: what happens and, for revoke and
 * the rule's raise, the typed confirmation. While a press runs, it cannot be
 * closed. A half-typed confirmation never carries over to the next opening.
 */
function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  typed,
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
  typed: TypedConfirm | null;
  confirmLabel: string;
  pendingLabel: string;
  pending: boolean;
  /** Called with what was TYPED, or '' with no typed confirmation. */
  onConfirm: (typed: string) => void;
  inputId: string;
}) {
  const [text, setText] = React.useState('');
  React.useEffect(() => {
    // Reset on close so a half-typed confirmation never carries over.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on close
    if (!open) setText('');
  }, [open]);

  const armed = !pending && (typed === null || typed.matches(text));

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

        {typed !== null ? (
          <div data-glass="dialog-body" className="space-y-2">
            <Label htmlFor={inputId} className="[overflow-wrap:anywhere]">
              {typed.label}
            </Label>
            <Input
              id={inputId}
              value={text}
              onChange={(e) => setText(e.target.value)}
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
              if (armed) onConfirm(text);
            }}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One key as the row shows it: never its hash. */
export interface KeyToolTarget {
  id: string;
  name: string;
  /** The display prefix, as the organization's own admins see it. */
  prefix: string;
  status: 'active' | 'revoked' | 'expired' | 'paused';
  /** The key's own expiry now (one paused the earlier way: the pause's time). */
  expiresAt: string | null;
  /** The platform's pause on the key row (migration 0486): since when, and until when (null: until released). */
  platformHold: { since: string; until: string | null; releaseOverdue: boolean } | null;
  /** The platform's open pause made the earlier way: since when, and the expiry Release puts back. */
  platformPause: {
    since: string;
    previousExpiresAt: string | null;
    /** That expiry had already passed when the page was read. */
    previousPassed: boolean;
  } | null;
}

const WEBHOOKS_KEEP_GOING =
  'Webhook subscriptions made with this key keep receiving events; this does not stop them.';

/** The lengths a pause can have, in the order offered (the server turns each into an end from its own clock). */
const PAUSE_CHOICES: ReadonlyArray<{ value: PauseLength; label: string }> = [
  { value: 'until_released', label: 'Until released' },
  { value: '1h', label: '1 hour' },
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
];

/**
 * The key tools on one row: Pause (active), Release (paused by the
 * platform), Revoke (anything not revoked). A revoked key has none.
 */
export function ApiKeyTools({
  organizationId,
  organizationName,
  apiKey,
  timeZone,
}: {
  organizationId: string;
  organizationName: string;
  apiKey: KeyToolTarget;
  timeZone: string | null;
}) {
  const { press, pending, modal, refresh } = usePress();
  const [which, setWhich] = React.useState<'pause' | 'release' | 'revoke' | null>(null);
  const [length, setLength] = React.useState<PauseLength>('until_released');
  const k = apiKey;
  if (k.status === 'revoked') return null;
  const releasable = k.status === 'paused' && (k.platformHold !== null || k.platformPause !== null);

  const named = (
    <>
      {k.name} (<span className="font-mono">{k.prefix}…</span>) of {organizationName}
    </>
  );

  async function run(kind: 'pause' | 'release' | 'revoke', typedText: string) {
    const target = { organizationId, keyId: k.id };
    const res =
      kind === 'pause'
        ? await press(() => pauseOrgApiKeyAction({ ...target, length }))
        : kind === 'release'
          ? await press(() => releaseOrgApiKeyAction(target))
          : // What the admin typed goes to the server, which compares it with the stored prefix.
            await press(() => revokeOrgApiKeyAction({ ...target, confirmPrefix: typedText }));
    if (res === null) return;
    if (res.ok) {
      setWhich(null);
      setLength('until_released');
      announce(res.data);
      refresh();
      return;
    }
    toast.error(res.error.message);
    if (STALE.has(String(res.error.details?.code))) {
      setWhich(null);
      refresh();
    }
  }

  return (
    <span className="flex min-w-0 flex-wrap gap-2">
      {k.status === 'active' ? (
        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-7 whitespace-normal"
          disabled={pending}
          onClick={() => setWhich('pause')}
        >
          Pause key
        </Button>
      ) : null}
      {releasable ? (
        <Button
          variant="outline"
          size="sm"
          className="h-auto min-h-7 whitespace-normal"
          disabled={pending}
          onClick={() => setWhich('release')}
        >
          Release key
        </Button>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        className="text-destructive h-auto min-h-7 whitespace-normal"
        disabled={pending}
        onClick={() => setWhich('revoke')}
      >
        Revoke key
      </Button>

      <ConfirmDialog
        open={which === 'pause'}
        onOpenChange={(o) => setWhich(o ? 'pause' : null)}
        title="Pause this API key?"
        typed={null}
        confirmLabel="Pause key"
        pendingLabel="Pausing..."
        pending={pending}
        onConfirm={() => void run('pause', '')}
        inputId={`pause-key-${k.id}`}
      >
        <p>This pauses {named}.</p>
        <p>
          The public API reads the key on every request and keeps no copy, so from its next request
          it answers &quot;API key expired.&quot; A request already under way finishes.
        </p>
        <div className="space-y-1.5">
          <p className="text-foreground font-medium" id={`pause-length-${k.id}`}>
            How long
          </p>
          <RadioGroup
            aria-labelledby={`pause-length-${k.id}`}
            value={length}
            onValueChange={(v) => setLength(v as PauseLength)}
            disabled={pending}
          >
            {PAUSE_CHOICES.map((c) => (
              <RadioGroupItem key={c.value} value={c.value} label={c.label} />
            ))}
          </RadioGroup>
          <p>
            A pause with an end is released automatically within about 5 minutes after it; until
            then the key stays refused. You can release it earlier here.
          </p>
        </div>
        <p>
          {k.expiresAt ? (
            <>
              Its own expiry, <ConsoleMoment at={k.expiresAt} timeZone={timeZone} />, is not
              changed.
            </>
          ) : (
            'It has no expiry of its own, and the pause does not set one.'
          )}
        </p>
        <p>{WEBHOOKS_KEEP_GOING}</p>
        <p>
          The organization&apos;s admins are not told. Their own API keys list shows this key as
          &quot;Paused by StockPilot&quot;, with when the pause started and when it ends, but not
          who paused it. They cannot lift the pause; they can still revoke the key.
        </p>
      </ConfirmDialog>

      {k.platformHold ? (
        <ConfirmDialog
          open={which === 'release'}
          onOpenChange={(o) => setWhich(o ? 'release' : null)}
          title="Release this API key?"
          typed={null}
          confirmLabel="Release key"
          pendingLabel="Releasing..."
          pending={pending}
          onConfirm={() => void run('release', '')}
          inputId={`release-key-${k.id}`}
        >
          <p>
            {named} has been paused by the platform since{' '}
            <ConsoleMoment at={k.platformHold.since} timeZone={timeZone} />
            {k.platformHold.until ? (
              <>
                , until <ConsoleMoment at={k.platformHold.until} timeZone={timeZone} />
                {k.platformHold.releaseOverdue ? ' (that time has passed; release overdue)' : ''}
              </>
            ) : (
              ', until released'
            )}
            .
          </p>
          <p>
            Releasing clears the pause.{' '}
            {k.expiresAt ? (
              <>
                Its own expiry, <ConsoleMoment at={k.expiresAt} timeZone={timeZone} />, is not
                changed, so the key works again from its next request unless that time has passed.
              </>
            ) : (
              'The key has no expiry of its own, so it works again from its next request.'
            )}
          </p>
          <p>If the organization revoked the key, nothing is changed and you are told.</p>
        </ConfirmDialog>
      ) : k.platformPause ? (
        <ConfirmDialog
          open={which === 'release'}
          onOpenChange={(o) => setWhich(o ? 'release' : null)}
          title="Release this API key?"
          typed={null}
          confirmLabel="Release key"
          pendingLabel="Releasing..."
          pending={pending}
          onConfirm={() => void run('release', '')}
          inputId={`release-key-${k.id}`}
        >
          <p>
            {named} has been paused by the platform the earlier way (by its expiry) since{' '}
            <ConsoleMoment at={k.platformPause.since} timeZone={timeZone} />.
          </p>
          <p>
            Releasing puts back the expiry it had before the pause:{' '}
            {k.platformPause.previousExpiresAt ? (
              <ConsoleMoment at={k.platformPause.previousExpiresAt} timeZone={timeZone} />
            ) : (
              'none'
            )}
            .{' '}
            {k.platformPause.previousExpiresAt === null
              ? 'The key works again from its next request.'
              : k.platformPause.previousPassed
                ? 'That time has already passed, so the key will remain expired.'
                : 'The key works again from its next request, until then.'}
          </p>
          <p>
            If the organization revoked the key or changed its expiry after the pause, nothing is
            changed and you are told.
          </p>
        </ConfirmDialog>
      ) : null}

      <ConfirmDialog
        open={which === 'revoke'}
        onOpenChange={(o) => setWhich(o ? 'revoke' : null)}
        title="Revoke this API key?"
        typed={{
          label: (
            <>
              Type the key prefix <span className="font-mono">{k.prefix}</span> to confirm
            </>
          ),
          matches: (t) => k.prefix.length > 0 && t.trim() === k.prefix,
        }}
        confirmLabel="Revoke key"
        pendingLabel="Revoking..."
        pending={pending}
        onConfirm={(t) => void run('revoke', t)}
        inputId={`revoke-key-${k.id}`}
      >
        <p>
          This revokes {named}. This cannot be undone: the organization must make a new key for
          anything that uses this one.
        </p>
        <p>
          The public API reads the key on every request, so from its next request it answers
          &quot;API key revoked.&quot; A request already under way finishes.
        </p>
        <p>{WEBHOOKS_KEEP_GOING}</p>
        <p>
          The organization&apos;s admins are not told, and nothing is added to their audit log;
          their own API keys list shows the key as Revoked.
        </p>
      </ConfirmDialog>
      {modal}
    </span>
  );
}

/** The rule in the words the organization's own settings page uses. */
function ruleWords(policy: OrganizationMfaPolicy): string {
  return briefingPolicyLabel(policy) ?? policy;
}

export type RuleRaise =
  | { state: 'none' }
  | { state: 'open' | 'changed_by_org'; since: string; previousPolicy: OrganizationMfaPolicy };

/**
 * The rule's tools: "Require authenticator for everyone" while the rule is
 * anything else, with the organization's name typed; "Restore previous rule
 * (...)" while the platform's raise is open and untouched.
 */
export function AuthenticatorRuleTools({
  organizationId,
  organizationName,
  policy,
  raise,
  timeZone,
}: {
  organizationId: string;
  organizationName: string;
  policy: OrganizationMfaPolicy;
  raise: RuleRaise;
  timeZone: string | null;
}) {
  const { press, pending, modal, refresh } = usePress();
  const [which, setWhich] = React.useState<'require' | 'restore' | null>(null);
  const [last, setLast] = React.useState<string | null>(null);

  async function run(kind: 'require' | 'restore', typedText: string) {
    const res =
      kind === 'require'
        ? // What the admin typed goes to the server, which compares it with the name.
          await press(() =>
            requireOrgAuthenticatorAction({ organizationId, confirmName: typedText }),
          )
        : await press(() => restoreOrgAuthenticatorRuleAction({ organizationId }));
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
    if (STALE.has(String(res.error.details?.code))) {
      setWhich(null);
      refresh();
    }
  }

  const restore = raise.state === 'open' ? raise : null;

  return (
    <div className="flex w-full min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      <div className="flex min-w-0 flex-wrap gap-2">
        {policy !== 'all_required' ? (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive h-auto min-h-7 whitespace-normal text-left"
            disabled={pending}
            onClick={() => setWhich('require')}
          >
            Require authenticator for everyone
          </Button>
        ) : null}
        {restore ? (
          <Button
            variant="outline"
            size="sm"
            className="h-auto min-h-7 whitespace-normal text-left"
            disabled={pending}
            onClick={() => setWhich('restore')}
          >
            Restore previous rule ({ruleWords(restore.previousPolicy)})
          </Button>
        ) : null}
      </div>
      <p role="status" className="text-foreground text-[12.5px] empty:hidden">
        {last ?? ''}
      </p>

      <ConfirmDialog
        open={which === 'require'}
        onOpenChange={(o) => setWhich(o ? 'require' : null)}
        title={`Require an authenticator for everyone in ${organizationName}?`}
        typed={{
          label: (
            <>
              Type the organization&apos;s name{' '}
              <span className="font-mono">{organizationName}</span> to confirm
            </>
          ),
          matches: (t) =>
            organizationName.trim().length > 0 &&
            t.trim().toLowerCase() === organizationName.trim().toLowerCase(),
        }}
        confirmLabel="Require authenticator"
        pendingLabel="Working..."
        pending={pending}
        onConfirm={(t) => void run('require', t)}
        inputId="require-authenticator-confirm"
      >
        <p>
          The organization&apos;s own sign-in rule, the one its admins set in Settings, Security,
          changes from {ruleWords(policy)} to {ruleWords('all_required')}.
        </p>
        <p>
          Members who already have an authenticator: nothing changes; they keep entering their code.
        </p>
        <p>
          Members without one are not signed out and not locked out. The next time they open a page
          or save anything in this organization, they are sent to Settings, Security to set one up
          (with their password and a code from an authenticator app) before any other page opens;
          they can still sign out, switch organization or delete their account. The phone app shows
          &quot;Set up an authenticator to continue&quot; with a button to set it up on the website;
          work waiting on the phone is sent once they have one.
        </p>
        <p>
          Once a member sets one up, every sign-in to their account asks for the code, in every
          organization they belong to. API keys are not affected.
        </p>
        <p>
          The organization&apos;s audit log records the change as made by &quot;System&quot; (no
          person is named); its admins are not otherwise told. You can restore the previous rule
          here, unless the rule is changed in the organization first.
        </p>
      </ConfirmDialog>

      {restore ? (
        <ConfirmDialog
          open={which === 'restore'}
          onOpenChange={(o) => setWhich(o ? 'restore' : null)}
          title="Restore the previous rule?"
          typed={null}
          confirmLabel="Restore rule"
          pendingLabel="Restoring..."
          pending={pending}
          onConfirm={() => void run('restore', '')}
          inputId="restore-authenticator-rule"
        >
          <p>
            The platform raised the rule of {organizationName} to {ruleWords('all_required')} on{' '}
            <ConsoleMoment at={restore.since} timeZone={timeZone} />. Restoring puts it back to{' '}
            {ruleWords(restore.previousPolicy)}, as it was before.
          </p>
          <p>
            {restore.previousPolicy === 'optional'
              ? 'Members without an authenticator are no longer sent to set one up.'
              : 'Only owners and admins must have an authenticator again; other members without one are no longer sent to set one up.'}{' '}
            Members who set one up keep it, and keep entering their code.
          </p>
          <p>
            The organization&apos;s audit log records the change as made by &quot;System&quot;; its
            admins are not otherwise told.
          </p>
        </ConfirmDialog>
      ) : null}
      {modal}
    </div>
  );
}
