'use client';

import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';
import { toast } from 'sonner';

import {
  COUNT_FILTER_PREVIEW_MAX_OFFSET,
  COUNT_FILTER_PREVIEW_PAGE_SIZE,
  COUNT_FILTER_THRESHOLD_DEFAULT,
  countFilterDescription,
  countFilterLabel,
  countFilterMatchSentence,
  countFilterThresholdError,
  countFilterZeroPreview,
  formatCycleCountNumber,
  parseCountFilterThreshold,
  type CountFilterCriteria,
  type CountFilterTypes,
} from '@stockpilot/core';

import { useStepUp } from '@/components/auth/step-up-modal';
import {
  COUNT_UNASSIGNED,
  CountAssigneeField,
  type CountMember,
} from '@/components/cycle-counts/count-assignee-select';
import { CountSheetPrintButton } from '@/components/cycle-counts/count-sheet-print-button';
import { StatePanel } from '@/components/patterns/state-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import {
  assignCycleCountAction,
  cycleCountAssigneeAction,
  startCycleCountAction,
} from '@/server/actions/cycle-counts';

/**
 * The "Filter inventory" scope of Start a count (F14-5, design F14 sections
 * 5.2 and 5.3): one warehouse, a type choice and "fewer than N on hand",
 * checked for each record on its own. The preview reads
 * GET /api/v1/cycle-counts/filter-preview (the same predicate the start
 * snapshots); the start sends only the filter, never item ids.
 *
 * THE PREVIEW'S STATES ARE DISTINCT, each with its own words: no warehouse,
 * invalid threshold (no request is sent), loading (the earlier table is
 * removed), step-up owed, failed, zero, and results. Start is on only in
 * results for the current filters.
 *
 * THE RETRY KEY. A start carries a key made for the current filters and
 * notes. A lost answer, a "still starting" answer and a step-up keep it, so
 * starting again returns the same count rather than a second one; changing a
 * filter or the notes makes a new key; Start another count opens a fresh form
 * with a new key.
 *
 * After a start the panel replaces the form, with the start's own figures
 * (the starter is a manager, who reads every line): the count number, the
 * filter, how many records were saved, who holds it, and the count sheet.
 */

interface PreviewRow {
  id: string;
  name: string;
  sku: string | null;
  itemType: string;
  quantityOnHand: number | string;
  location: string | null;
}

interface PreviewPage {
  total: number;
  books: number;
  items: number;
  offset: number;
  pageSize: number;
  maxOffset: number;
  rows: PreviewRow[];
}

type PreviewAnswer =
  | { kind: 'results'; page: PreviewPage }
  | { kind: 'zero' }
  | { kind: 'step-up'; reason: 'aal2_required' | 'mfa_required' }
  | { kind: 'failed'; message: string | null };

type StartResult = Extract<
  Awaited<ReturnType<typeof startCycleCountAction>>,
  { ok: true }
>['data'];

type Holding =
  | { kind: 'assigned'; who: string }
  | { kind: 'unassigned' }
  | { kind: 'failed'; who: string | null; reason: string }
  | { kind: 'unknown' };

interface Started {
  result: StartResult;
  previewTotal: number;
  askedAssignee: string | null;
  warehouseId: string;
  types: CountFilterTypes;
  below: number | null;
}

const PREVIEW_PATH = '/api/v1/cycle-counts/filter-preview';
/** Typing a threshold sends one request once the typing pauses. */
const PREVIEW_DELAY_MS = 250;

const NO_WAREHOUSE_COPY = 'Choose a warehouse to see what will be counted.';
const INVALID_PREVIEW_COPY = 'Fix the quantity above to see what will be counted.';
const LOADING_COPY = 'Finding matching records…';
const STEP_UP_COPY = "Confirm it's you to see what will be counted.";
const ENROLL_COPY = 'Set up two-step verification to see what will be counted.';
const FAILED_COPY = 'Could not load the preview.';
const FAILED_HINT = 'Check your connection and try again.';
const ZERO_TITLE = 'Nothing to count';
const FOOTNOTE_COPY =
  'Quantities can change before you start. The count uses the quantities at the moment you select Start count.';
const QUANTITY_HELP =
  'Each record is checked on its own. A record at exactly this number is left out. Archived items are left out, including items archived automatically after they ran out. Items still waiting for their first delivery are left out too; Whole warehouse includes them.';
const SIGNED_OUT_COPY = 'Your session has ended. Sign in again to see what will be counted.';
const ASSIGNEE_UNKNOWN_COPY =
  'The count was saved, but we could not check who it is assigned to. Open the count to see who holds it before assigning it again.';
const NO_ANSWER_COPY =
  'We could not confirm the count started. Select Start count again: it will not make a second count.';

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

function plural(n: number, one: string, many: string): string {
  return `${fmt.format(n)} ${n === 1 ? one : many}`;
}

/** A v4 UUID: the server's retry key must be one. */
function newRetryKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Ends a server sentence with a full stop when it has none. */
function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

async function readPreview(
  query: { warehouseId: string; types: CountFilterTypes; below: number | null; offset: number },
  signal: AbortSignal,
): Promise<PreviewAnswer> {
  const qs = new URLSearchParams({ warehouseId: query.warehouseId, types: query.types });
  if (query.below !== null) qs.set('below', String(query.below));
  qs.set('offset', String(query.offset));
  const res = await fetch(`${PREVIEW_PATH}?${qs.toString()}`, { signal, cache: 'no-store' });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.ok && body && typeof body === 'object') {
    const page = body as PreviewPage;
    if (!Array.isArray(page.rows) || typeof page.total !== 'number') {
      return { kind: 'failed', message: null };
    }
    return page.total === 0 ? { kind: 'zero' } : { kind: 'results', page };
  }
  const b = (body ?? {}) as { message?: unknown; details?: { reason?: unknown } | null };
  const reason = b.details?.reason;
  if (res.status === 403 && (reason === 'aal2_required' || reason === 'mfa_required')) {
    return { kind: 'step-up', reason };
  }
  if (res.status === 401) return { kind: 'failed', message: SIGNED_OUT_COPY };
  // 409: the page belongs to another workspace than the session's now; the
  // server's sentence says to reload (REVIEW-1031 finding 2).
  const message =
    [400, 403, 409, 429, 503].includes(res.status) && typeof b.message === 'string' && b.message.trim()
      ? b.message.trim()
      : null;
  return { kind: 'failed', message };
}

export function FilteredCountForm({
  warehouses,
  members,
  canAssign,
  booksEnabled,
}: {
  warehouses: Array<{ id: string; name: string }>;
  members: CountMember[];
  canAssign: boolean;
  /** The Books module is on: the type choice is offered. Off: items only. */
  booksEnabled: boolean;
}) {
  const stepUp = useStepUp();
  const [started, setStarted] = React.useState<Started | null>(null);
  // A new generation remounts the form: fresh filters, fresh retry key.
  const [generation, setGeneration] = React.useState(0);

  return (
    <>
      {started ? (
        <FilterCountStarted
          started={started}
          members={members}
          canAssign={canAssign}
          warehouses={warehouses}
          onAnother={() => {
            setStarted(null);
            setGeneration((g) => g + 1);
          }}
        />
      ) : (
        <FilterForm
          key={generation}
          warehouses={warehouses}
          members={members}
          canAssign={canAssign}
          booksEnabled={booksEnabled}
          ensureStepUp={stepUp.ensure}
          onStarted={setStarted}
        />
      )}
      {stepUp.modal}
    </>
  );
}

function FilterForm({
  warehouses,
  members,
  canAssign,
  booksEnabled,
  ensureStepUp,
  onStarted,
}: {
  warehouses: Array<{ id: string; name: string }>;
  members: CountMember[];
  canAssign: boolean;
  booksEnabled: boolean;
  ensureStepUp: () => Promise<boolean>;
  onStarted: (s: Started) => void;
}) {
  // One warehouse to choose from is chosen already; with more, the manager picks.
  const [warehouseId, setWarehouseId] = React.useState(
    warehouses.length === 1 ? warehouses[0]!.id : '',
  );
  const [types, setTypes] = React.useState<CountFilterTypes>(booksEnabled ? 'both' : 'items');
  const [quantity, setQuantity] = React.useState<'any' | 'below'>('below');
  const [threshold, setThreshold] = React.useState(String(COUNT_FILTER_THRESHOLD_DEFAULT));
  const [notes, setNotes] = React.useState('');
  const [assignee, setAssignee] = React.useState(COUNT_UNASSIGNED);
  const [tick, setTick] = React.useState(0);
  const [paging, setPaging] = React.useState({ key: '', offset: 0 });
  const [answer, setAnswer] = React.useState<{ key: string; value: PreviewAnswer } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const inFlight = React.useRef(false);
  const retryKey = React.useRef<{ sig: string; key: string } | null>(null);

  const ids = {
    warehouse: React.useId(),
    warehouseHelp: React.useId(),
    types: React.useId(),
    quantity: React.useId(),
    units: React.useId(),
    unitsError: React.useId(),
    notes: React.useId(),
  };

  const effectiveTypes: CountFilterTypes = booksEnabled ? types : 'items';
  const thresholdError = quantity === 'below' ? countFilterThresholdError(threshold) : null;
  const below = quantity === 'below' ? parseCountFilterThreshold(threshold) : null;
  const filterKey = `${warehouseId}|${effectiveTypes}|${below ?? 'any'}`;
  const offset = paging.key === filterKey ? paging.offset : 0;
  const requestKey = `${filterKey}|${offset}|${tick}`;
  const canRequest = warehouseId !== '' && thresholdError === null;
  const warehouseName = warehouses.find((w) => w.id === warehouseId)?.name ?? 'this warehouse';

  React.useEffect(() => {
    if (!canRequest) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      readPreview({ warehouseId, types: effectiveTypes, below, offset }, ctrl.signal)
        .then((value) => {
          if (ctrl.signal.aborted) return;
          // The set shrank below the page on screen (stock moved, then the
          // preview was read again): go back to the first page rather than
          // show an empty page with a range past the total (REVIEW-1031).
          if (value.kind === 'results' && value.page.rows.length === 0 && offset > 0) {
            setPaging({ key: filterKey, offset: 0 });
            return;
          }
          setAnswer({ key: requestKey, value });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setAnswer({ key: requestKey, value: { kind: 'failed', message: null } });
        });
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [canRequest, requestKey, filterKey, warehouseId, effectiveTypes, below, offset]);

  type Shown =
    | { kind: 'no-warehouse' }
    | { kind: 'invalid' }
    | { kind: 'loading' }
    | PreviewAnswer;
  const shown: Shown =
    warehouseId === ''
      ? { kind: 'no-warehouse' }
      : thresholdError
        ? { kind: 'invalid' }
        : answer && answer.key === requestKey
          ? answer.value
          : { kind: 'loading' };

  const results = shown.kind === 'results' ? shown.page : null;
  const startable = results !== null && !busy;

  function reload() {
    setTick((t) => t + 1);
  }

  async function confirmStepUp() {
    if (await ensureStepUp()) reload();
  }

  async function start() {
    if (inFlight.current || !results) return;
    inFlight.current = true;
    setBusy(true);
    const trimmedNotes = notes.trim();
    const sig = `${filterKey}|${trimmedNotes}`;
    if (!retryKey.current || retryKey.current.sig !== sig) {
      retryKey.current = { sig, key: newRetryKey() };
    }
    const body = {
      scope: 'filter' as const,
      filter: { warehouseId, types: effectiveTypes, below },
      notes: trimmedNotes || null,
      assignedTo: assignee === COUNT_UNASSIGNED ? null : assignee,
      idempotencyKey: retryKey.current.key,
    };
    const previewTotal = results.total;
    try {
      let r = await startCycleCountAction(body);
      if (!r.ok && r.error.details?.reason === 'aal2_required') {
        if (!(await ensureStepUp())) return;
        r = await startCycleCountAction(body);
      }
      if (!r.ok) {
        toast.error(r.error.message);
        // Nothing matched at the start (stock moved): show what matches now.
        if (r.error.code === 'validation_error') reload();
        return;
      }
      retryKey.current = null;
      onStarted({
        result: r.data,
        previewTotal,
        askedAssignee: body.assignedTo,
        warehouseId,
        types: effectiveTypes,
        below,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The key is kept, so starting again returns the
      // same count if this one was made.
      toast.error(
        isActionOutOfDate(e)
          ? requestUnconfirmedMessage(e, 'the count was started', 'the list of cycle counts')
          : NO_ANSWER_COPY,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.warehouse}>Warehouse</Label>
        <Select value={warehouseId} onValueChange={setWarehouseId}>
          <SelectTrigger
            id={ids.warehouse}
            aria-describedby={ids.warehouseHelp}
            className="sm:max-w-[320px]"
          >
            <SelectValue placeholder="Choose a warehouse" />
          </SelectTrigger>
          <SelectContent>
            {warehouses.map((w) => (
              <SelectItem key={w.id} value={w.id}>
                {w.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={ids.warehouseHelp} className="text-muted-foreground text-[12px]">
          The count covers records in this warehouse only.
        </p>
      </div>

      {booksEnabled ? (
        <div className="flex flex-col gap-1.5">
          <p id={ids.types} className="text-[13.5px] font-medium leading-5">
            What do you want to count?
          </p>
          <RadioGroup
            aria-labelledby={ids.types}
            value={types}
            onValueChange={(v) => setTypes(v as CountFilterTypes)}
          >
            <RadioGroupItem value="both" label="Items and books" />
            <RadioGroupItem value="items" label="Items only" />
            <RadioGroupItem value="books" label="Books only" />
          </RadioGroup>
        </div>
      ) : (
        <p className="text-muted-foreground text-[12px]">Counts items in this warehouse.</p>
      )}

      <div className="flex flex-col gap-1.5">
        <p id={ids.quantity} className="text-[13.5px] font-medium leading-5">
          Quantity on hand
        </p>
        <RadioGroup
          aria-labelledby={ids.quantity}
          value={quantity}
          onValueChange={(v) => setQuantity(v === 'any' ? 'any' : 'below')}
        >
          <RadioGroupItem value="any" label="Any quantity" />
          <div className="flex flex-wrap items-center gap-2">
            <RadioGroupItem value="below" label="Less than" />
            <Input
              id={ids.units}
              aria-label="Units"
              inputMode="numeric"
              autoComplete="off"
              value={threshold}
              disabled={quantity !== 'below'}
              onChange={(e) => setThreshold(e.target.value)}
              aria-invalid={thresholdError ? true : undefined}
              aria-describedby={thresholdError ? ids.unitsError : undefined}
              className="h-8 w-24 tabular-nums"
            />
            <span className="text-[13.5px]">units</span>
          </div>
        </RadioGroup>
        {thresholdError && (
          <p id={ids.unitsError} className="text-destructive text-[12px]">
            {thresholdError}
          </p>
        )}
        <p className="text-muted-foreground text-[12px]">{QUANTITY_HELP}</p>
      </div>

      <div data-testid="count-filter-preview" aria-live="polite" className="flex flex-col gap-3">
        {shown.kind === 'no-warehouse' && (
          <p className="text-muted-foreground text-[13px]">{NO_WAREHOUSE_COPY}</p>
        )}
        {shown.kind === 'invalid' && (
          <p className="text-muted-foreground text-[13px]">{INVALID_PREVIEW_COPY}</p>
        )}
        {shown.kind === 'loading' && (
          <p className="text-muted-foreground flex items-center gap-2 text-[13px]">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
            {LOADING_COPY}
          </p>
        )}
        {shown.kind === 'step-up' && (
          <div className="border-warning/40 bg-warning-wash flex items-start gap-3 rounded-lg border px-[18px] py-4">
            <ShieldAlert aria-hidden className="text-warning mt-0.5 h-5 w-5 shrink-0" strokeWidth={1.75} />
            <div className="flex flex-col items-start gap-3">
              <p className="text-foreground text-[13.5px] leading-5">
                {shown.reason === 'aal2_required' ? STEP_UP_COPY : ENROLL_COPY}
              </p>
              {shown.reason === 'aal2_required' ? (
                <Button size="sm" onClick={() => void confirmStepUp()}>
                  Confirm
                </Button>
              ) : (
                <Button asChild size="sm">
                  <Link href="/dashboard/settings/security?enroll=1">Set up two-step verification</Link>
                </Button>
              )}
            </div>
          </div>
        )}
        {shown.kind === 'failed' && (
          <StatePanel
            kind="failed"
            size="sm"
            headingLevel={3}
            icon={AlertTriangle}
            title={shown.message ?? FAILED_COPY}
            description={shown.message ? undefined : FAILED_HINT}
            action={
              <Button variant="outline" size="sm" onClick={reload}>
                Try again
              </Button>
            }
          />
        )}
        {shown.kind === 'zero' && (
          <StatePanel
            kind="empty"
            size="sm"
            headingLevel={3}
            title={ZERO_TITLE}
            description={countFilterZeroPreview(warehouseName, effectiveTypes, below)}
          />
        )}
        {results && (
          <PreviewResults
            page={results}
            booksEnabled={booksEnabled}
            onPage={(next) => setPaging({ key: filterKey, offset: next })}
          />
        )}
      </div>

      {canAssign && (
        <CountAssigneeField value={assignee} onValueChange={setAssignee} members={members} />
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.notes}>
          Notes
          <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
        </Label>
        <Textarea
          id={ids.notes}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="e.g. Low-stock check · Warehouse A books"
          maxLength={2000}
        />
      </div>

      <div className="border-border bg-card sticky bottom-0 z-10 -mx-[18px] -mb-[18px] flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t px-[18px] py-3">
        <span
          data-testid="count-filter-footer-total"
          className="text-foreground text-[13px] font-medium tabular-nums"
        >
          {results ? `${plural(results.total, 'record', 'records')} to count` : ''}
        </span>
        <Button onClick={() => void start()} disabled={!startable} variant="gradient">
          {busy ? (
            <>
              <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
              <span className="sr-only">Start count</span>
            </>
          ) : (
            'Start count'
          )}
        </Button>
      </div>
    </div>
  );
}

function PreviewResults({
  page,
  booksEnabled,
  onPage,
}: {
  page: PreviewPage;
  booksEnabled: boolean;
  onPage: (offset: number) => void;
}) {
  const size = page.pageSize || COUNT_FILTER_PREVIEW_PAGE_SIZE;
  const maxOffset = page.maxOffset ?? COUNT_FILTER_PREVIEW_MAX_OFFSET;
  const next = page.offset + size;
  const hasMore = page.offset + page.rows.length < page.total;
  const canNext = next < page.total && next <= maxOffset;
  const stopped = hasMore && !canNext;
  const paged = page.total > size || page.offset > 0;
  return (
    <>
      <p className="text-foreground text-[13.5px] font-medium leading-5">
        {countFilterMatchSentence(page.total, page.books, page.items, booksEnabled)}
      </p>
      <div className="border-border overflow-hidden rounded-md border">
        <Table scrollLabel="Records to count">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead className="text-right">On hand</TableHead>
              <TableHead>Location</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="max-w-[320px] truncate">{r.name}</TableCell>
                <TableCell className="text-muted-foreground font-mono text-[12px]">
                  {r.sku || '—'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {fmt.format(Number(r.quantityOnHand) || 0)}
                </TableCell>
                <TableCell className="text-muted-foreground">{r.location?.trim() || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {paged && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <span className="text-muted-foreground tabular-nums">
            {`Showing ${fmt.format(page.offset + 1)}–${fmt.format(page.offset + page.rows.length)} of ${fmt.format(page.total)}`}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page.offset === 0}
              onClick={() => onPage(Math.max(0, page.offset - size))}
            >
              Previous
            </Button>
            <Button variant="outline" size="sm" disabled={!canNext} onClick={() => onPage(next)}>
              Next
            </Button>
          </div>
        </div>
      )}
      {stopped && (
        <p className="text-muted-foreground text-[12px]">
          {`The preview stops here. All ${fmt.format(page.total)} records will still be counted.`}
        </p>
      )}
      <p className="text-muted-foreground text-[12px]">{FOOTNOTE_COPY}</p>
    </>
  );
}

function FilterCountStarted({
  started,
  members,
  canAssign,
  warehouses,
  onAnother,
}: {
  started: Started;
  members: CountMember[];
  canAssign: boolean;
  warehouses: Array<{ id: string; name: string }>;
  onAnother: () => void;
}) {
  const { result } = started;
  // Who holds the count, as far as the panel KNOWS. "failed" (with "Nobody
  // was notified." and the retry) only once a read confirmed nobody holds it;
  // "unknown" when that could not be read (REVIEW-1031 finding 1).
  const [holding, setHolding] = React.useState<Holding>(() =>
    result.assignedTo
      ? { kind: 'assigned', who: result.assignedTo }
      : result.assignUnconfirmed
        ? { kind: 'unknown' }
        : result.assignError
          ? { kind: 'failed', who: started.askedAssignee, reason: result.assignError }
          : { kind: 'unassigned' },
  );
  const [retryAssignee, setRetryAssignee] = React.useState(
    started.askedAssignee ?? COUNT_UNASSIGNED,
  );
  const [retrying, setRetrying] = React.useState(false);
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const reference = formatCycleCountNumber(result.countNumber ?? null);
  const nameById = (id: string) => warehouses.find((w) => w.id === id)?.name ?? null;
  const criteria: CountFilterCriteria | null = result.criteria ?? null;
  const filterLine = criteria
    ? countFilterLabel(criteria, nameById)
    : `${nameById(started.warehouseId) ?? 'Warehouse unavailable'} · ${countFilterDescription(started.types, started.below, { atStart: true })}`;
  const memberName = (id: string | null) =>
    (id && members.find((m) => m.id === id)?.name) || 'a member of your organization';

  const saved = result.lineCount;
  const savedLine =
    saved === started.previewTotal
      ? `${plural(saved, 'record', 'records')} saved.`
      : `The preview showed ${fmt.format(started.previewTotal)}. Stock changed before the count started, so ${plural(saved, 'record was', 'records were')} saved.`;

  async function retryAssign() {
    if (retrying || retryAssignee === COUNT_UNASSIGNED) return;
    const triedFor = retryAssignee;
    setRetrying(true);
    try {
      // A call with no answer becomes null here: the assignment may have
      // landed, so the read below decides.
      const r = await assignCycleCountAction({
        id: result.id,
        assignedTo: triedFor,
        expectedAssignee: null,
      }).catch((e: unknown) => {
        if (isControlFlow(e)) throw e;
        return null;
      });
      if (r?.ok) {
        setHolding({ kind: 'assigned', who: r.data.assignedTo ?? triedFor });
        return;
      }
      // Refused or unanswered: someone may hold the count anyway (this try's
      // lost answer, or another manager). Read who does before saying
      // "Nobody was notified." or offering another try (REVIEW-1031).
      const reason = r ? r.error.message : 'The assignment could not be saved.';
      const read = await cycleCountAssigneeAction({ id: result.id }).catch((e: unknown) => {
        if (isControlFlow(e)) throw e;
        return null;
      });
      if (!read?.ok) setHolding({ kind: 'unknown' });
      else if (read.data.assignedTo) setHolding({ kind: 'assigned', who: read.data.assignedTo });
      else setHolding({ kind: 'failed', who: triedFor, reason });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      setHolding({ kind: 'unknown' });
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div data-testid="count-filter-started" className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <CheckCircle2 aria-hidden className="text-success mt-0.5 h-5 w-5 shrink-0" strokeWidth={1.75} />
        <div className="flex min-w-0 flex-col gap-1">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="text-[15px] font-medium leading-6 outline-none"
          >
            {reference ? `Count ${reference} started` : 'Count started'}
          </h3>
          <p className="text-muted-foreground text-[13px]">{filterLine}</p>
          <p className="text-[13.5px]">{savedLine}</p>
          {holding.kind === 'assigned' ? (
            // Not "they have been notified": the assignment trigger (0042,
            // body in 0358 _notify_cycle_count_assigned) sends one only when
            // the assignee has cycle count notifications on.
            <p className="text-[13.5px]">{`Assigned to ${memberName(holding.who)}.`}</p>
          ) : holding.kind === 'unassigned' ? (
            <p className="text-[13.5px]">Unassigned.</p>
          ) : null}
        </div>
      </div>

      {holding.kind === 'unknown' && (
        <div
          role="alert"
          className="border-warning/40 bg-warning-wash rounded-lg border px-[18px] py-4"
        >
          <p className="text-foreground text-[13.5px] leading-5">{ASSIGNEE_UNKNOWN_COPY}</p>
        </div>
      )}

      {holding.kind === 'failed' && (
        <div
          role="alert"
          className="border-warning/40 bg-warning-wash flex flex-col gap-3 rounded-lg border px-[18px] py-4"
        >
          <p className="text-foreground text-[13.5px] leading-5">
            {/* Said only after a read confirmed nobody holds the count. */}
            {`The count was saved, but it could not be assigned to ${memberName(holding.who)}. ${sentence(holding.reason)} Nobody was notified.`}
          </p>
          {canAssign && (
            <>
              <CountAssigneeField
                value={retryAssignee}
                onValueChange={setRetryAssignee}
                members={members}
                showHelp={false}
              />
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={retrying || retryAssignee === COUNT_UNASSIGNED}
                  onClick={() => void retryAssign()}
                >
                  {retrying ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
                  Try assigning again
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="border-border -mx-[18px] -mb-[18px] flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t px-[18px] py-3">
        <Button variant="ghost" onClick={onAnother}>
          Start another count
        </Button>
        <Button asChild variant="outline">
          <Link href={`/dashboard/cycle-counts/${result.id}`}>Open count</Link>
        </Button>
        <CountSheetPrintButton countId={result.id} lineCount={saved} kind="count_sheet" primary />
      </div>
    </div>
  );
}
