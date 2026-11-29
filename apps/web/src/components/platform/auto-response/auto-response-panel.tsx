'use client';

import { Loader2, ShieldAlert } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { useStepUp } from '@/components/auth/step-up-modal';
import { DetailSection } from '@/components/patterns/detail-section';
import { PlatformTable } from '@/components/platform/platform-table';
import { ConsoleMoment, consoleZoneNote } from '@/components/platform/zoned-time';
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
  readAutoResponseAction,
  releaseAllOffAction,
  resumeAutoResponseKindAction,
  setAutoResponseCapAction,
  setAutoResponseModeAction,
  undoAutoResponseAction,
  undoEverythingInForceAction,
  type AutoResponsePressed,
} from '@/server/actions/platform/auto-response';
import type { AutoResponseConsoleView } from '@/server/services/platform/auto-response';

import {
  AUTO_RESPONSE_ALL_OFF_EVENT,
  AUTO_RESPONSE_ARM_WORD,
  AUTO_RESPONSE_CAP_LABEL,
  AUTO_RESPONSE_KIND_CAP_NAMES,
  AUTO_RESPONSE_KIND_NAME,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_MODE_LABEL,
  AUTO_RESPONSE_OUTCOME_LABEL,
  AUTO_RESPONSE_OUTCOMES,
  AUTO_RESPONSE_RECORD_ONLY_DAYS,
  AUTO_RESPONSE_STATE_CAP_NAMES,
  AUTO_RESPONSE_UNDO_ALL_WORD,
  AUTO_RESPONSE_WORDS,
  autoResponseCapChangeNeedsCode,
  autoResponseCapRange,
  autoResponseChangeLabel,
  autoResponseChangeValueWords,
  autoResponseEpochState,
  autoResponseModeChangeNeeds,
  autoResponseOutcomeWords,
  autoResponseRunawayState,
  autoResponseTargetWords,
  autoResponseUndoNeedsCode,
  isAutoResponseUnreadableRow,
  type ActionResult,
  type AutoResponseCapName,
  type AutoResponseKind,
  type AutoResponseListKind,
  type AutoResponseMode,
  type AutoResponseOutcome,
  type AutoResponseRecordRow,
} from '@stockpilot/core';

const W = AUTO_RESPONSE_WORDS;
const PAGE = 50;
const MOST = 200;

/** A press that asks for something first (a typed word, a value), in a dialog. */
type Ask =
  | { kind: 'release' }
  | { kind: 'undo_all' }
  | { kind: 'switch_on'; of: AutoResponseKind }
  | { kind: 'cap'; of: AutoResponseKind | null; name: AutoResponseCapName; from: number };

/** The person's name read now, else the fixed words. Never an address. */
function personName(id: string | null, names: Record<string, string>, otherwise: string): string {
  if (id === null) return otherwise;
  return names[id] ?? otherwise;
}

/** A record row's follow-ups, in plain words. */
function followUpWords(row: AutoResponseRecordRow, names: Record<string, string>): string {
  const parts: string[] = [];
  if (row.outcome !== 'acted') return '—';
  if (row.appliedAt !== null) parts.push('applied');
  if (row.applyFailures > 0) {
    parts.push(
      row.applyFailures === 1 ? 'not applied once' : `not applied ${row.applyFailures} times`,
    );
  }
  if (row.undoneAt !== null)
    parts.push(`undone by ${personName(row.undoneBy, names, 'a platform admin')}`);
  if (row.lapsedAt !== null) parts.push('ended');
  if (row.inForce) parts.push('in force');
  return parts.length === 0 ? '—' : parts.join(', ');
}

/**
 * AUTOMATIC RESPONSE (part 5, stage 5, release S5-R1), the console's client
 * half on /platform/security, below the off switch: the state (all-off, the
 * host setting, the database epoch), each kind with its mode, limits, flags
 * and days of record only, the record of decisions with their follow-ups, and
 * the changes.
 *
 * "Turn all automatic response off" is NOT here: it is above, outside this
 * read (auto-response-off-control.tsx, review M1), and it tells this panel
 * when it was pressed (AUTO_RESPONSE_ALL_OFF_EVENT) so the state line turns
 * at once. Everything that loosens asks first: a typed word or the kind's
 * name in a dialog, and a fresh authenticator code, asked for in place
 * (useStepUp) when the press answers that it needs one. Every press goes
 * through server/actions/platform/auto-response.ts.
 *
 * A read that fails keeps the filters (applied in the database's read, so a
 * flood of one kind can be filtered away) and a Try again. A row that could
 * not be read says so in its place; the rest of the record shows. Names stand
 * inside <bdi>, already cleaned of hidden and direction characters by the
 * service.
 */
export function AutoResponsePanel({
  initial,
  timeZone,
}: {
  initial: AutoResponseConsoleView | null;
  timeZone: string | null;
}) {
  const stepUp = useStepUp();
  const [view, setView] = React.useState(initial);
  const [failed, setFailed] = React.useState(initial === null);
  const [kindFilter, setKindFilter] = React.useState<AutoResponseKind | null>(null);
  const [outcomeFilter, setOutcomeFilter] = React.useState<AutoResponseOutcome | null>(null);
  const [limit, setLimit] = React.useState(PAGE);
  const [loading, startLoading] = React.useTransition();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState<string | null>(null);
  const [ask, setAsk] = React.useState<Ask | null>(null);
  const [typed, setTyped] = React.useState('');
  const [review, setReview] = React.useState('');
  const [value, setValue] = React.useState('');
  const typedId = React.useId();
  const reviewId = React.useId();

  const list = view?.list ?? null;
  const names = view?.names ?? {};
  const now = Date.parse(list?.generatedAt ?? '') || 0;

  /** One read, filtered by kind and outcome IN THE DATABASE'S READ (not here). */
  const reload = React.useCallback(
    (next?: {
      kind?: AutoResponseKind | null;
      outcome?: AutoResponseOutcome | null;
      limit?: number;
    }) => {
      const kind = next && 'kind' in next ? (next.kind ?? null) : kindFilter;
      const outcome = next && 'outcome' in next ? (next.outcome ?? null) : outcomeFilter;
      const lim = next?.limit ?? limit;
      // The choice shows at once, also when the read then fails.
      setKindFilter(kind);
      setOutcomeFilter(outcome);
      startLoading(async () => {
        try {
          const read = await readAutoResponseAction({ kind, outcome, limit: lim });
          if (!read.ok) {
            setFailed(true);
            return;
          }
          setFailed(false);
          setLimit(lim);
          setView(read.view);
        } catch (e) {
          if (isControlFlow(e)) throw e;
          setFailed(true);
        }
      });
    },
    [kindFilter, outcomeFilter, limit],
  );

  // The off switch above was pressed: the state line turns at once, then the
  // list is read again.
  React.useEffect(() => {
    const onAllOff = () => {
      setView((was) =>
        was === null
          ? was
          : { ...was, list: { ...was.list, state: { ...was.list.state, allOff: true } } },
      );
      reload();
    };
    window.addEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, onAllOff);
    return () => window.removeEventListener(AUTO_RESPONSE_ALL_OFF_EVENT, onAllOff);
  }, [reload]);

  /** One press: asks for a fresh code in place when the answer says so, then says the result. */
  async function press(
    label: string,
    send: () => Promise<ActionResult<AutoResponsePressed>>,
  ): Promise<boolean> {
    setBusy(label);
    try {
      let res = await send();
      if (!res.ok && res.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return false;
        res = await send();
      }
      if (!res.ok) {
        setSaid(res.error.message);
        toast.error(res.error.message);
        return false;
      }
      setSaid(res.data.message);
      if (res.data.changed) toast.success(res.data.message);
      else toast.warning(res.data.message);
      reload();
      return res.data.changed;
    } catch (e) {
      if (isControlFlow(e)) throw e;
      setSaid(W.failed);
      toast.error(W.failed);
      return false;
    } finally {
      setBusy(null);
    }
  }

  function openAsk(next: Ask) {
    setTyped('');
    setReview('');
    setValue(next.kind === 'cap' ? String(next.from) : '');
    setAsk(next);
  }

  function closeAsk(open: boolean) {
    if (busy !== null) return;
    if (!open) setAsk(null);
  }

  async function confirmAsk() {
    if (ask === null) return;
    let done = false;
    if (ask.kind === 'release') {
      done = await press('release', () => releaseAllOffAction({ confirm: typed }));
    } else if (ask.kind === 'undo_all') {
      done = await press('undo_all', () => undoEverythingInForceAction({ confirm: typed }));
    } else if (ask.kind === 'switch_on') {
      const of = ask.of;
      done = await press(`mode:${of}`, () =>
        setAutoResponseModeAction({
          kind: of,
          from: 'record_only',
          to: 'on',
          typedKind: typed,
          reviewRef: review,
        }),
      );
    } else {
      const { of, name, from } = ask;
      const to = Number(value);
      done = await press(`cap:${of ?? 'shared'}:${name}`, () =>
        setAutoResponseCapAction({ kind: of, name, from, to }),
      );
    }
    if (done) setAsk(null);
  }

  const askWord =
    ask?.kind === 'release'
      ? AUTO_RESPONSE_ARM_WORD
      : ask?.kind === 'undo_all'
        ? AUTO_RESPONSE_UNDO_ALL_WORD
        : ask?.kind === 'switch_on'
          ? ask.of
          : null;
  const capRange = ask?.kind === 'cap' ? autoResponseCapRange(ask.of, ask.name) : null;
  const capTo = Number(value);
  const capValid =
    ask?.kind === 'cap' &&
    value.trim() !== '' &&
    Number.isSafeInteger(capTo) &&
    capRange !== null &&
    capTo >= capRange[0] &&
    capTo <= capRange[1] &&
    capTo !== ask.from;
  const askReady =
    busy === null &&
    (ask?.kind === 'cap' ? capValid : askWord !== null && typed === askWord) &&
    (ask?.kind !== 'switch_on' || review.trim() !== '');

  // The record's filters: kept usable when the read fails, so a flood of one
  // kind (or a row that will not read) can be filtered away.
  const filters = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter the record">
      <select
        aria-label="Kind"
        className="border-border bg-background h-9 rounded-md border px-2 text-[13px] max-sm:h-11"
        value={kindFilter ?? ''}
        disabled={loading}
        onChange={(e) =>
          reload({ kind: (e.target.value || null) as AutoResponseKind | null, limit: PAGE })
        }
      >
        <option value="">{W.allKinds}</option>
        {AUTO_RESPONSE_KINDS.map((k) => (
          <option key={k} value={k}>
            {AUTO_RESPONSE_KIND_NAME[k]}
          </option>
        ))}
      </select>
      <select
        aria-label="Outcome"
        className="border-border bg-background h-9 rounded-md border px-2 text-[13px] max-sm:h-11"
        value={outcomeFilter ?? ''}
        disabled={loading}
        onChange={(e) =>
          reload({
            outcome: (e.target.value || null) as AutoResponseOutcome | null,
            limit: PAGE,
          })
        }
      >
        <option value="">{W.allOutcomes}</option>
        {AUTO_RESPONSE_OUTCOMES.map((o) => (
          <option key={o} value={o}>
            {AUTO_RESPONSE_OUTCOME_LABEL[o]}
          </option>
        ))}
      </select>
    </div>
  );

  if (list === null) {
    return (
      <DetailSection title={W.record}>
        <div className="space-y-3">
          {filters}
          <p className="text-muted-foreground text-[13px]">{W.readFailed}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-sm:h-11"
            disabled={loading}
            onClick={() => reload()}
          >
            {W.tryAgain}
          </Button>
        </div>
      </DetailSection>
    );
  }

  const anyOn = list.kinds.some((k) => k.mode === 'on');
  const epochWords = !anyOn
    ? W.epochNotOn
    : list.kinds
          .filter((k) => k.mode === 'on')
          .some((k) => autoResponseEpochState(k.modeEpoch, list.clusterEpoch) === 'changed')
      ? W.epochChanged
      : list.clusterEpoch === null
        ? W.epochUnreadable
        : W.epochMatch;
  const runaway = list.kinds.map((k) => autoResponseRunawayState(k.runawayAt, now));
  const inForce = list.kinds.reduce((n, k) => n + k.inForce, 0);
  const evidenceOf = (kind: AutoResponseKind) => list.evidence.find((e) => e.kind === kind) ?? null;

  function modeButtons(k: AutoResponseListKind) {
    const out: React.ReactNode[] = [];
    const add = (to: AutoResponseMode, text: string) => {
      const needs = autoResponseModeChangeNeeds(k.kind, k.mode, to);
      if (!needs.offered) return;
      if (to === 'on') {
        if (list!.clusterEpoch === null) {
          out.push(
            <span key="no-epoch" className="text-muted-foreground text-[12px]">
              {W.noEpochForOn}
            </span>,
          );
          return;
        }
        out.push(
          <Button
            key={to}
            type="button"
            size="sm"
            variant="outline"
            className="max-sm:h-11"
            disabled={busy !== null}
            onClick={() => openAsk({ kind: 'switch_on', of: k.kind })}
          >
            {text}
          </Button>,
        );
        return;
      }
      out.push(
        <Button
          key={to}
          type="button"
          size="sm"
          variant="outline"
          className="max-sm:h-11"
          disabled={busy !== null}
          title={needs.freshCode ? W.stepUp : W.noCode}
          data-needs-code={needs.freshCode ? 'yes' : 'no'}
          onClick={() =>
            void press(`mode:${k.kind}`, () =>
              setAutoResponseModeAction({ kind: k.kind, from: k.mode, to }),
            )
          }
        >
          {text}
        </Button>,
      );
    };
    add('record_only', k.mode === 'off' ? W.startRecordOnly : W.toRecordOnly);
    add('off', W.turnOff);
    add('on', W.switchOn);
    if (k.trippedAt !== null) {
      out.push(
        <Button
          key="resume"
          type="button"
          size="sm"
          variant="outline"
          className="max-sm:h-11"
          disabled={busy !== null}
          title={W.stepUp}
          data-needs-code="yes"
          onClick={() =>
            void press(`resume:${k.kind}`, () => resumeAutoResponseKindAction({ kind: k.kind }))
          }
        >
          {W.resume}
        </Button>,
      );
    }
    return out;
  }

  function capCell(of: AutoResponseKind | null, name: AutoResponseCapName, current: number) {
    return (
      <span className="inline-flex items-center gap-2">
        <span className="font-mono tabular-nums">{current.toLocaleString('en-US')}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="max-sm:h-11"
          disabled={busy !== null}
          aria-label={`${W.raise} ${AUTO_RESPONSE_CAP_LABEL[name]}${of ? ` of ${AUTO_RESPONSE_KIND_NAME[of]}` : ''}`}
          onClick={() => openAsk({ kind: 'cap', of, name, from: current })}
        >
          {W.raise}
        </Button>
      </span>
    );
  }

  return (
    <>
      {stepUp.modal}
      <DetailSection title={W.stateTitle}>
        <div className="space-y-4">
          <dl
            className="grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-2"
            data-slot="auto-response-state"
          >
            <div>
              <dt className="sr-only">All automatic response</dt>
              <dd className="text-foreground">{list.state.allOff ? W.allOffOn : W.allOffOff}</dd>
            </div>
            <div>
              <dt className="sr-only">Host setting</dt>
              <dd className="text-foreground">{view?.hostArmed ? W.hostArmed : W.hostNotArmed}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="sr-only">Database epoch</dt>
              <dd className="text-foreground">{epochWords}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground inline">{W.lastSweep}: </dt>
              <dd className="inline">
                {list.state.lastSweepAt === null ? (
                  W.never
                ) : (
                  <ConsoleMoment at={list.state.lastSweepAt} timeZone={timeZone} />
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground inline">In force now: </dt>
              <dd className="inline font-mono tabular-nums">{inForce}</dd>
            </div>
          </dl>

          {runaway.includes('future') ? (
            <p role="alert" className="text-destructive text-[13px]">
              {W.runawayFuture}
            </p>
          ) : null}
          {runaway.includes('recent') ? (
            <p role="alert" className="text-destructive text-[13px]">
              {W.runawayBanner}
            </p>
          ) : null}
          {list.kinds.some((k) => k.trippedAt !== null) ? (
            <p className="text-foreground text-[13px]">{W.trippedBanner}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {list.state.allOff ? (
              <Button
                type="button"
                variant="outline"
                className="max-sm:h-11"
                disabled={busy !== null}
                data-needs-code="yes"
                onClick={() => openAsk({ kind: 'release' })}
              >
                {W.turnBackOn}
              </Button>
            ) : null}
            {inForce > 0 ? (
              <Button
                type="button"
                variant="outline"
                className="max-sm:h-11"
                disabled={busy !== null}
                data-needs-code="yes"
                onClick={() => openAsk({ kind: 'undo_all' })}
              >
                {W.undoAll}
              </Button>
            ) : null}
          </div>
          <p
            role="status"
            aria-live="polite"
            className="text-foreground text-[13px]"
            data-slot="auto-response-said"
          >
            {said ?? ''}
          </p>
        </div>
      </DetailSection>

      <PlatformTable label="Automatic response kinds" minWidth={1180}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Kind</TableHead>
            <TableHead>Mode</TableHead>
            <TableHead>{W.recordOnlySince}</TableHead>
            <TableHead>{W.sevenDays}</TableHead>
            <TableHead>{W.caps}</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.kinds.map((k, i) => {
            const e = evidenceOf(k.kind);
            return (
              <TableRow key={k.kind} data-kind={k.kind}>
                <TableCell>
                  <span className="text-foreground">{AUTO_RESPONSE_KIND_NAME[k.kind]}</span>
                  <span className="text-muted-foreground block font-mono text-[11.5px]">
                    {k.kind}
                  </span>
                </TableCell>
                <TableCell>
                  <span className="text-foreground">{AUTO_RESPONSE_MODE_LABEL[k.mode]}</span>
                  {k.trippedAt !== null ? (
                    <span className="text-destructive block text-[12px]">Stopped at its limit</span>
                  ) : null}
                  {runaway[i] === 'recent' || runaway[i] === 'future' ? (
                    <span className="text-destructive block text-[12px]">Runaway limit met</span>
                  ) : null}
                  {k.inForce > 0 ? (
                    <span className="text-muted-foreground block text-[12px]">
                      {W.inForceCount(k.inForce)}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-[12.5px]">
                  {k.recordOnlySince === null ? (
                    '—'
                  ) : (
                    <>
                      <ConsoleMoment at={k.recordOnlySince} timeZone={timeZone} />
                      {k.recordOnlyDays !== null ? (
                        <span className="text-muted-foreground block text-[12px]">
                          {W.dayOf(Math.min(k.recordOnlyDays, AUTO_RESPONSE_RECORD_ONLY_DAYS))}
                        </span>
                      ) : null}
                    </>
                  )}
                </TableCell>
                <TableCell className="text-[12.5px]">
                  {e === null
                    ? '—'
                    : `${e.wouldHave} would have, ${e.skipped} skipped, ${e.acted} acted`}
                </TableCell>
                <TableCell className="text-[12.5px]">
                  <ul className="space-y-0.5">
                    {AUTO_RESPONSE_KIND_CAP_NAMES.map((name) => (
                      <li key={name}>
                        <span className="text-muted-foreground">
                          {AUTO_RESPONSE_CAP_LABEL[name]}:{' '}
                        </span>
                        {capCell(k.kind, name, k.caps[name])}
                      </li>
                    ))}
                  </ul>
                </TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <span className="inline-flex flex-wrap justify-end gap-2">{modeButtons(k)}</span>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </PlatformTable>

      <DetailSection title={W.poolCaps}>
        <ul className="space-y-1 text-[12.5px]">
          {AUTO_RESPONSE_STATE_CAP_NAMES.map((name) => (
            <li key={name}>
              <span className="text-muted-foreground">{AUTO_RESPONSE_CAP_LABEL[name]}: </span>
              {capCell(null, name, list.state.caps[name])}
            </li>
          ))}
        </ul>
      </DetailSection>

      <DetailSection title={W.record}>
        {filters}
        {failed ? <p className="text-muted-foreground text-[13px]">{W.readFailed}</p> : null}
      </DetailSection>

      <PlatformTable label={W.record} minWidth={1180}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead title={consoleZoneNote(timeZone)}>When</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead>About</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead>{W.followUps}</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.responses.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="text-muted-foreground text-[13px]">
                {W.recordEmpty}
              </TableCell>
            </TableRow>
          ) : (
            list.responses.map((r, i) =>
              isAutoResponseUnreadableRow(r) ? (
                <TableRow key={r.id ?? `unreadable-${i}`} data-unreadable="yes">
                  <TableCell colSpan={6} className="text-muted-foreground text-[13px]">
                    {W.rowUnreadable}
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={r.id}>
                  <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                    <ConsoleMoment at={r.decidedAt} timeZone={timeZone} />
                  </TableCell>
                  <TableCell>{AUTO_RESPONSE_KIND_NAME[r.kind]}</TableCell>
                  <TableCell>
                    <bdi>
                      {autoResponseTargetWords(
                        r,
                        r.targetUserId === null ? null : (names[r.targetUserId] ?? null),
                      )}
                    </bdi>
                  </TableCell>
                  <TableCell>{autoResponseOutcomeWords(r)}</TableCell>
                  <TableCell className="text-[12.5px]">{followUpWords(r, names)}</TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {r.outcome === 'acted' && r.inForce && r.undoneAt === null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="max-sm:h-11"
                        disabled={busy !== null}
                        title={autoResponseUndoNeedsCode(r.kind) ? W.stepUp : W.noCode}
                        data-needs-code={autoResponseUndoNeedsCode(r.kind) ? 'yes' : 'no'}
                        onClick={() =>
                          void press(`undo:${r.id}`, () =>
                            undoAutoResponseAction({ responseId: r.id, kind: r.kind }),
                          )
                        }
                      >
                        {W.undo}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ),
            )
          )}
        </TableBody>
      </PlatformTable>
      {list.responsesTruncated ? (
        limit < MOST ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              disabled={loading}
              onClick={() => reload({ limit: Math.min(MOST, limit + PAGE) })}
            >
              {W.more}
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground text-[12.5px]">{W.moreDone}</p>
        )
      ) : null}

      <DetailSection title={W.changes}>
        {list.changes.length === 0 ? (
          <p className="text-muted-foreground text-[13px]">{W.changesEmpty}</p>
        ) : (
          <ul className="space-y-1 text-[12.5px]" aria-label={W.changes}>
            {list.changes.map((c, i) =>
              isAutoResponseUnreadableRow(c) ? (
                <li key={c.id ?? `unreadable-${i}`} className="text-muted-foreground">
                  {W.changeUnreadable}
                </li>
              ) : (
                <li key={c.id} className="[overflow-wrap:anywhere]">
                  {autoResponseChangeLabel(c)}
                  {c.name === 'all_off' && typeof c.newValue === 'boolean'
                    ? ''
                    : `: ${autoResponseChangeValueWords(c.name, c.oldValue)} to ${autoResponseChangeValueWords(c.name, c.newValue)}`}
                  , by{' '}
                  {c.via === 'database' ? (
                    'the database'
                  ) : (
                    <bdi>{personName(c.actorUserId, names, 'a platform admin')}</bdi>
                  )}
                  , <ConsoleMoment at={c.changedAt} timeZone={timeZone} />
                </li>
              ),
            )}
          </ul>
        )}
      </DetailSection>

      <Dialog open={ask !== null} onOpenChange={closeAsk}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              {ask?.kind === 'release'
                ? W.turnBackOnTitle
                : ask?.kind === 'undo_all'
                  ? W.undoAllTitle
                  : ask?.kind === 'switch_on'
                    ? `Switch on: ${AUTO_RESPONSE_KIND_NAME[ask.of]}?`
                    : ask?.kind === 'cap'
                      ? `${AUTO_RESPONSE_CAP_LABEL[ask.name]}${ask.of ? ` of ${AUTO_RESPONSE_KIND_NAME[ask.of]}` : ''}`
                      : ''}
            </DialogTitle>
            <DialogDescription>
              {ask?.kind === 'release'
                ? W.turnBackOnBody
                : ask?.kind === 'undo_all'
                  ? W.undoAllBody
                  : ask?.kind === 'switch_on'
                    ? W.switchOnBody
                    : ask?.kind === 'cap' && capRange
                      ? `From ${capRange[0].toLocaleString('en-US')} to ${capRange[1].toLocaleString('en-US')}.`
                      : ''}
            </DialogDescription>
          </DialogHeader>
          {ask?.kind === 'cap' ? (
            <div className="space-y-2.5">
              <Label htmlFor={typedId} className="block pb-0.5">
                New value
              </Label>
              <Input
                id={typedId}
                inputMode="numeric"
                autoComplete="off"
                value={value}
                onChange={(e) => setValue(e.target.value.trim())}
                disabled={busy !== null}
              />
              <p className="text-muted-foreground text-[12px]">
                {capValid && autoResponseCapChangeNeedsCode(ask.of, ask.name, ask.from, capTo)
                  ? W.stepUp
                  : W.noCode}{' '}
                {W.recorded}
              </p>
            </div>
          ) : askWord !== null ? (
            <div className="space-y-2.5">
              <Label htmlFor={typedId} className="block pb-0.5">
                {ask?.kind === 'switch_on' ? `${W.typeKind}: ${askWord}` : W.typeWord(askWord)}
              </Label>
              <Input
                id={typedId}
                autoComplete="off"
                autoCapitalize={ask?.kind === 'switch_on' ? 'none' : 'characters'}
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value.trim())}
                disabled={busy !== null}
              />
              {ask?.kind === 'switch_on' ? (
                <>
                  <Label htmlFor={reviewId} className="block pb-0.5">
                    {W.reviewRef}
                  </Label>
                  <Input
                    id={reviewId}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    value={review}
                    onChange={(e) => setReview(e.target.value.trim())}
                    disabled={busy !== null}
                  />
                </>
              ) : null}
              <p className="text-muted-foreground text-[12px]">
                {W.stepUp} {W.recorded}
              </p>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => closeAsk(false)}
              disabled={busy !== null}
            >
              Cancel
            </Button>
            <Button type="button" onClick={() => void confirmAsk()} disabled={!askReady}>
              {busy !== null ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {ask?.kind === 'release'
                ? W.turnBackOn
                : ask?.kind === 'undo_all'
                  ? W.undoAll
                  : ask?.kind === 'switch_on'
                    ? W.switchOn
                    : W.raise}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
