'use client';

import { Loader2, ShieldAlert } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { useStepUp } from '@/components/auth/step-up-modal';
import { DetailSection } from '@/components/patterns/detail-section';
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
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { isControlFlow } from '@/lib/control-flow';
import {
  readHeldUploadHistoryAction,
  readHeldUploadsAction,
  releaseHeldUploadAction,
  removeHeldUploadAction,
} from '@/server/actions/platform/held-uploads';
import type { HeldUploadsView } from '@/server/services/platform/held-uploads';

import {
  HELD_KIND_LABEL,
  HELD_PURGE_WHY_LABEL,
  HELD_RELEASE_CONFIRM_WORD,
  HELD_REMOVE_CONFIRM_WORD,
  HELD_STATE_LABEL,
  HELD_SURFACE_LABEL,
  HELD_UPLOAD_LIST_STATES,
  HELD_UPLOADS_WORDS,
  HELD_VERDICT_LABEL,
  heldDaysLeft,
  heldHistoryLine,
  heldPersonName,
  heldSizeLabel,
  heldUploadReleaseOffered,
  type HeldUploadItem,
  type HeldUploadListState,
} from '@stockpilot/core';

import { PlatformTable } from './platform-table';
import { ConsoleMoment, consoleZoneNote } from './zoned-time';

const W = HELD_UPLOADS_WORDS;

/** A press the dialog is open for. */
type Press = { kind: 'remove' | 'release'; item: HeldUploadItem };

/** One line of a held file's history: fixed words, the person (or none), the time. */
type HistoryLine = { text: string; who: string | null; at: string };

/**
 * HELD FILES (part 6, stage 6b), the console's client half: the summary, the
 * list by state (newest first, a page at a time by the cursor the database
 * gave), and per file its history, Remove and, for a PO import file only,
 * Release. Each press asks for its typed word in a dialog, then presses the
 * action, which wants a fresh authenticator code: when that has lapsed the
 * code is asked for in place (useStepUp) and the same press is sent again.
 * After every press the list is read again. Never a preview, a download or
 * a link: nothing on this page can open a held file.
 */
export function HeldUploadsPanel({
  initial,
  timeZone,
}: {
  initial: HeldUploadsView | null;
  timeZone: string | null;
}) {
  const stepUp = useStepUp();
  const [view, setView] = React.useState(initial);
  const [items, setItems] = React.useState<HeldUploadItem[]>(initial?.page.items ?? []);
  const [names, setNames] = React.useState<Record<string, string>>(initial?.names ?? {});
  const [cursor, setCursor] = React.useState<string | null>(initial?.page.nextCursor ?? null);
  const [state, setState] = React.useState<HeldUploadListState>('held');
  const [failed, setFailed] = React.useState(initial === null);
  const [loading, startLoading] = React.useTransition();
  const [press, setPress] = React.useState<Press | null>(null);
  const [typed, setTyped] = React.useState('');
  const [pending, startPress] = React.useTransition();
  const [history, setHistory] = React.useState<
    Record<string, HistoryLine[] | 'loading' | 'failed'>
  >({});
  const inputId = React.useId();

  // Days left are counted from the time the database answered, so the
  // server and the browser print the same number.
  const now = Date.parse(view?.page.generatedAt ?? '') || 0;

  function reload(next: HeldUploadListState) {
    startLoading(async () => {
      const read = await readHeldUploadsAction({ state: next, cursor: null });
      if (!read.ok) {
        setFailed(true);
        return;
      }
      setFailed(false);
      setState(next);
      setView(read.view);
      setItems(read.view.page.items);
      setNames(read.view.names);
      setCursor(read.view.page.nextCursor);
      setHistory({});
    });
  }

  function more() {
    if (cursor === null) return;
    startLoading(async () => {
      const read = await readHeldUploadsAction({ state, cursor });
      if (!read.ok) {
        toast.error(W.moreFailed);
        return;
      }
      setItems((was) => [...was, ...read.view.page.items]);
      setNames((was) => ({ ...was, ...read.view.names }));
      setCursor(read.view.page.nextCursor);
    });
  }

  function showHistory(id: string) {
    if (history[id] && history[id] !== 'failed') {
      setHistory((was) => {
        const next = { ...was };
        delete next[id];
        return next;
      });
      return;
    }
    setHistory((was) => ({ ...was, [id]: 'loading' }));
    void readHeldUploadHistoryAction({ id }).then(
      (read) => {
        setHistory((was) => ({
          ...was,
          [id]: read.ok
            ? read.history.events.map((e) => ({
                text: heldHistoryLine(e),
                // The checks and the retention job have no person; a press does.
                who:
                  e.event === 'held' || e.event === 'expired'
                    ? null
                    : heldPersonName(e.actorUserId, e.actorDeleted, read.names),
                at: e.happenedAt,
              }))
            : 'failed',
        }));
      },
      (e: unknown) => {
        // A redirect (the session ended): the router is already moving; show nothing.
        if (isControlFlow(e)) return;
        setHistory((was) => ({ ...was, [id]: 'failed' }));
      },
    );
  }

  const word = press?.kind === 'release' ? HELD_RELEASE_CONFIRM_WORD : HELD_REMOVE_CONFIRM_WORD;
  const armed = press !== null && typed === word && !pending;

  function onOpenChange(open: boolean) {
    if (pending) return;
    if (!open) {
      setPress(null);
      setTyped('');
    }
  }

  function onConfirm() {
    if (!armed || press === null) return;
    const { kind, item } = press;
    start(kind, item.id, typed);
  }

  function start(kind: 'remove' | 'release', id: string, confirm: string) {
    startPress(async () => {
      const send = () =>
        kind === 'release'
          ? releaseHeldUploadAction({ id, confirm })
          : removeHeldUploadAction({ id, confirm });
      let res = await send();
      if (!res.ok && res.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return;
        res = await send();
      }
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      const done = res.data.outcome === 'released' || res.data.outcome === 'removed';
      if (done) toast.success(res.data.message);
      else toast.warning(res.data.message);
      setPress(null);
      setTyped('');
      reload(state);
    });
  }

  const counts = view?.counts ?? null;

  return (
    <>
      {stepUp.modal}
      <DetailSection title={W.title}>
        <div className="space-y-4">
          <p className="text-muted-foreground max-w-3xl text-[12.5px]">{W.subline}</p>
          {counts ? (
            <dl
              className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-4"
              data-slot="held-uploads-counts"
            >
              <div>
                <dt className="text-muted-foreground">Held now</dt>
                <dd className="text-foreground font-mono tabular-nums">
                  {counts.held.rows.toLocaleString('en-US')} ({heldSizeLabel(counts.held.bytes)})
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Organizations</dt>
                <dd className="text-foreground font-mono tabular-nums">
                  {counts.held.organizations}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Due for removal within 7 days</dt>
                <dd className="text-foreground font-mono tabular-nums">
                  {counts.held.expiringWithin7Days}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Closed in 30 days</dt>
                <dd className="text-foreground font-mono tabular-nums">
                  {counts.closedLast30Days.released} released, {counts.closedLast30Days.removed}{' '}
                  removed, {counts.closedLast30Days.expired} expired
                </dd>
              </div>
              <div className="col-span-2 sm:col-span-4">
                <dt className="text-muted-foreground">
                  Not held in the last 7 days (deleted as before)
                </dt>
                <dd className="text-foreground">
                  {counts.refusedLast7Days.uploader_cap} at a person’s limit,{' '}
                  {counts.refusedLast7Days.organization_cap} at an organization’s limit,{' '}
                  {counts.refusedLast7Days.global_cap} at the platform’s limit,{' '}
                  {counts.refusedLast7Days.too_large} too large to hold,{' '}
                  {counts.refusedLast7Days.held_other} at a place already held
                  {counts.atLimit.global ? '. The platform is at its limit now.' : ''}
                </dd>
              </div>
            </dl>
          ) : null}

          <div role="group" aria-label="Which held files" className="flex flex-wrap gap-2">
            {HELD_UPLOAD_LIST_STATES.map((s) => (
              <Button
                key={s}
                type="button"
                size="sm"
                variant={s === state ? 'default' : 'outline'}
                aria-pressed={s === state}
                disabled={loading}
                onClick={() => reload(s)}
                className="max-sm:h-11"
              >
                {HELD_STATE_LABEL[s]}
              </Button>
            ))}
          </div>
          <p className="text-muted-foreground text-[12px]">{W.releaseOnly}</p>
        </div>
      </DetailSection>

      {failed ? (
        <p className="text-muted-foreground text-[13px]">{W.readFailed}</p>
      ) : (
        <PlatformTable label={W.title} minWidth={1180}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{W.columns.organization}</TableHead>
              <TableHead>{W.columns.what}</TableHead>
              <TableHead className="text-right">{W.columns.size}</TableHead>
              <TableHead>{W.columns.verdict}</TableHead>
              <TableHead>{W.columns.who}</TableHead>
              <TableHead title={consoleZoneNote(timeZone)}>{W.columns.when}</TableHead>
              <TableHead>{state === 'held' ? W.columns.left : W.columns.state}</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={8} className="text-muted-foreground text-[13px]">
                  {state === 'held' ? W.empty : W.emptyClosed}
                </TableCell>
              </TableRow>
            ) : (
              items.map((it) => {
                const left = heldDaysLeft(it.expiresAt, now);
                const lines = history[it.id];
                return (
                  <React.Fragment key={it.id}>
                    <TableRow>
                      <TableCell>
                        {it.organizationDeleted || it.organizationId === null ? (
                          <span className="text-muted-foreground">{W.noOrganization}</span>
                        ) : (
                          <span className="text-ink-2">
                            {it.organizationName ?? it.organizationId}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="text-foreground">{HELD_SURFACE_LABEL[it.surface]}</span>
                        <span className="text-muted-foreground block text-[12px]">
                          {HELD_KIND_LABEL[it.kind]}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {heldSizeLabel(it.sizeBytes)}
                      </TableCell>
                      <TableCell>{HELD_VERDICT_LABEL[it.reason]}</TableCell>
                      <TableCell>
                        {heldPersonName(it.uploadedBy, it.uploaderDeleted, names)}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                        <ConsoleMoment at={it.heldAt} timeZone={timeZone} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {it.state === 'held'
                          ? it.purgeDue
                            ? `Due now (${HELD_PURGE_WHY_LABEL[it.purgeDue] ?? 'retention'})`
                            : left === null
                              ? '—'
                              : `${left} ${left === 1 ? 'day' : 'days'}`
                          : `${HELD_STATE_LABEL[it.state]}${
                              it.state === 'released' || it.state === 'removed'
                                ? ` by ${heldPersonName(it.closedBy, it.closerDeleted, names)}`
                                : it.expiredWhy && HELD_PURGE_WHY_LABEL[it.expiredWhy]
                                  ? ` (${HELD_PURGE_WHY_LABEL[it.expiredWhy]})`
                                  : ''
                            }`}
                      </TableCell>
                      {/* On a phone the actions stay pinned to the box's right edge, stacked, so no sideways scroll is needed to reach them. */}
                      <TableCell className="max-sm:bg-card whitespace-nowrap text-right max-sm:sticky max-sm:right-0">
                        <span className="inline-flex gap-2 max-sm:flex-col max-sm:items-stretch">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => showHistory(it.id)}
                            className="max-sm:h-11"
                            aria-expanded={Boolean(lines && lines !== 'failed')}
                          >
                            History
                          </Button>
                          {it.state === 'held' &&
                          !it.busy &&
                          heldUploadReleaseOffered(it.surface) &&
                          it.releasable ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setPress({ kind: 'release', item: it })}
                              className="max-sm:h-11"
                            >
                              {W.release}
                            </Button>
                          ) : null}
                          {it.state === 'held' && !it.busy ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setPress({ kind: 'remove', item: it })}
                              className="max-sm:h-11"
                            >
                              {W.remove}
                            </Button>
                          ) : null}
                          {it.state === 'held' && it.busy ? (
                            <span className="text-muted-foreground text-[12px]">
                              Being changed now
                            </span>
                          ) : null}
                        </span>
                      </TableCell>
                    </TableRow>
                    {lines ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={8} className="text-muted-foreground text-[12.5px]">
                          {lines === 'loading' ? (
                            'Loading history...'
                          ) : lines === 'failed' ? (
                            'The history could not be loaded. Try again.'
                          ) : (
                            <ul className="list-disc space-y-0.5 pl-5" aria-label="History">
                              {lines.map((line, i) => (
                                <li key={i}>
                                  {line.text}
                                  {line.who ? ` by ${line.who}` : ''},{' '}
                                  <ConsoleMoment at={line.at} timeZone={timeZone} />
                                </li>
                              ))}
                            </ul>
                          )}
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </React.Fragment>
                );
              })
            )}
          </TableBody>
        </PlatformTable>
      )}
      {cursor !== null && !failed ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={more}
            disabled={loading}
            className="max-sm:h-11"
          >
            {loading ? W.loadingMore : W.more}
          </Button>
        </div>
      ) : null}

      <Dialog open={press !== null} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              {press?.kind === 'release' ? 'Release this held file?' : 'Remove this held file?'}
            </DialogTitle>
            <DialogDescription>
              {press?.kind === 'release'
                ? 'The file is checked again. Only if it now passes is it put back where it was uploaded, so its import can be read again. If it still fails, it stays held.'
                : 'The held copy is deleted for good and the file is closed. Nothing is put back.'}
            </DialogDescription>
          </DialogHeader>
          {press ? (
            <p className="text-muted-foreground text-[13px]" data-slot="held-press-row">
              {press.item.organizationDeleted || press.item.organizationId === null
                ? W.noOrganization
                : (press.item.organizationName ?? press.item.organizationId)}
              {', '}
              {HELD_SURFACE_LABEL[press.item.surface]}, {HELD_KIND_LABEL[press.item.kind]},{' '}
              {heldSizeLabel(press.item.sizeBytes)}, held{' '}
              <ConsoleMoment at={press.item.heldAt} timeZone={timeZone} />
            </p>
          ) : null}
          <div className="space-y-2.5">
            <Label htmlFor={inputId} className="block pb-0.5">
              Type {word} to confirm
            </Label>
            <Input
              id={inputId}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value.trim())}
              disabled={pending}
            />
            <p className="text-muted-foreground text-[12px]">
              {W.stepUp} {W.recorded}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant={press?.kind === 'remove' ? 'destructive' : 'default'}
              onClick={onConfirm}
              disabled={!armed}
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {press?.kind === 'release' ? W.release : W.remove}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
