'use client';

import {
  CheckCircle2,
  FileUp,
  Loader2,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { MissingPhoto } from '@/components/patterns/missing-photo';
import { touchTargetClass } from '@/components/patterns/touch-target';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  fileNotSentMessage,
  fileReadTookTooLongMessage,
  isGatewayTimeoutStatus,
} from '@/lib/books/isbn-file-read-errors';
import { isControlFlow } from '@/lib/control-flow';
import { resolveListReturnHref } from '@/lib/last-list-url';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { isNoAnswer, SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { useUnsavedWork } from '@/lib/unsaved-work';
import { cn } from '@/lib/utils';
import { bulkCreateBooksAction } from '@/server/actions/books-bulk-import';

import { isbnSearchKeys } from '@stockpilot/core';

interface Resolved {
  isbn: string;
  status: 'pending' | 'looking_up' | 'ready' | 'failed';
  title: string | null;
  author: string | null;
  description: string | null;
  thumbnailUrl: string | null;
  publisher: string | null;
  publishedDate: string | null;
  pageCount: number | null;
  grade: string | null;
  quantity: number;
  error: string | null;
}

interface BulkIsbnImportProps {
  warehouses: Array<{ id: string; name: string }>;
  charters: Array<{ id: string; name: string }>;
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  forcedWarehouseId: string | null;
  warehouseLabel: string;
  charterLabel: string;
}

const LOOKUP_CONCURRENCY = 4;

/** What both Extract buttons accept (PDF, Word, Excel, CSV, TXT, images). */
const EXTRACT_ACCEPT =
  '.pdf,.docx,.xlsx,.xls,.csv,.txt,.png,.jpg,.jpeg,.webp,.heic,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain,image/png,image/jpeg,image/webp,image/heic';

export function BulkIsbnImport({
  warehouses,
  charters,
  warehouseCharters,
  forcedWarehouseId,
  warehouseLabel,
  charterLabel,
}: BulkIsbnImportProps) {
  const router = useRouter();
  const [raw, setRaw] = React.useState('');
  const [warehouseId, setWarehouseId] = React.useState<string>(
    forcedWarehouseId ?? warehouses[0]?.id ?? '',
  );
  const [charterId, setCharterId] = React.useState<string>('__generic__');
  const [defaultQty, setDefaultQty] = React.useState('1');
  const [resolved, setResolved] = React.useState<Resolved[]>([]);
  const [scanning, setScanning] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [extracting, setExtracting] = React.useState(false);
  const [aiExtracting, setAiExtracting] = React.useState(false);
  // CONFLICTS D20: the pasted list and the looked-up rows are work a reload
  // would lose, so "Refresh to update" asks first (lib/unsaved-work.ts, as
  // the item form and the receive dialog do). Read at click time. It saves
  // nothing; after a successful import the page leaves and unregisters.
  useUnsavedWork(
    'bulk-isbn-import',
    'Bulk ISBN import',
    () => raw.trim().length > 0 || resolved.length > 0,
  );
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const aiFileInputRef = React.useRef<HTMLInputElement | null>(null);

  async function handleFileUpload(file: File, mode: 'regex' | 'ai') {
    const setBusy = mode === 'ai' ? setAiExtracting : setExtracting;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const endpoint =
        mode === 'ai' ? '/api/books/extract-isbns-ai' : '/api/books/extract-isbns';
      let res: Response;
      try {
        res = await fetch(endpoint, { method: 'POST', body: fd });
      } catch {
        // No answer at all (a dropped connection): our sentence, not the
        // browser's "Failed to fetch".
        toast.error(fileNotSentMessage(file.name));
        return;
      }
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        isbns?: string[];
        totalFound?: number;
        kind?: string;
        notes?: string;
        message?: string;
      };
      if (!res.ok || !json.ok) {
        toast.error(
          json.message ??
            (isGatewayTimeoutStatus(res.status)
              ? fileReadTookTooLongMessage(file.name)
              : `Couldn't parse "${file.name}" (${res.status}). Try a different file.`),
        );
        return;
      }
      const found = json.isbns ?? [];
      if (found.length === 0) {
        toast.warning(`No ISBNs found in "${file.name}".`);
        return;
      }
      // Append to whatever the user already has, then dedupe at parse
      // time when they click Look up. Newline-separated so it's easy
      // for them to eyeball. Stack regex + AI passes — the parser
      // dedupes on the way to lookup.
      setRaw((prev) => {
        const trimmed = prev.trim();
        const sep = trimmed.length > 0 ? '\n' : '';
        return `${trimmed}${sep}${found.join('\n')}`;
      });
      const label = mode === 'ai' ? 'AI extracted' : 'Extracted';
      toast.success(
        `${label} ${found.length} ISBN${found.length === 1 ? '' : 's'} from "${file.name}".`,
      );
    } catch {
      // Whatever was thrown, its own words are never shown (C21 part 2). A
      // request that got no answer has its own sentence above.
      toast.error("Couldn't upload the file. Check your network and try again.");
    } finally {
      setBusy(false);
      // Reset the input so the same file can be uploaded again if needed.
      if (mode === 'ai') {
        if (aiFileInputRef.current) aiFileInputRef.current.value = '';
      } else if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const allowedCharterIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of warehouseCharters) {
      if (p.warehouse_id === warehouseId) set.add(p.charter_id);
    }
    return set;
  }, [warehouseCharters, warehouseId]);

  const charterOptions = React.useMemo(
    () => charters.filter((c) => allowedCharterIds.has(c.id)),
    [charters, allowedCharterIds],
  );

  function parseIsbns(): string[] {
    const lines = raw
      .split(/[\s,;\n\r]+/)
      .map((s) => s.replace(/[^0-9Xx]/g, '').toUpperCase())
      .filter((s) => s.length === 10 || s.length === 13);
    // Dedupe by BOOK, preserve order: an ISBN-10 and its ISBN-13 are one book
    // (isbnSearchKeys gives both forms of a checksum-valid ISBN), so a list
    // carrying both makes one row and one lookup, under the form listed first.
    // As two rows they were looked up twice and imported as two records. The
    // server applies the same rule (InventoryService.bulkCreate).
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of lines) {
      const keys = isbnSearchKeys(v) ?? [v];
      if (keys.some((k) => seen.has(k))) continue;
      for (const k of keys) seen.add(k);
      out.push(v);
    }
    return out;
  }

  async function lookupOne(isbn: string): Promise<Partial<Resolved>> {
    try {
      const res = await fetch(`/api/books/lookup?isbn=${encodeURIComponent(isbn)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        return { status: 'failed', error: `Lookup failed (${res.status})` };
      }
      const data = await res.json();
      if (!data || !data.title) {
        return { status: 'failed', error: 'No metadata found across sources' };
      }
      return {
        status: 'ready',
        title: data.title ?? null,
        author: Array.isArray(data.authors) ? data.authors.join(', ') : null,
        description: data.description ?? null,
        thumbnailUrl: data.thumbnailUrl ?? null,
        publisher: data.publisher ?? null,
        publishedDate: data.publishedDate ?? null,
        pageCount: data.pageCount ?? null,
        grade: data.grade ?? null,
        error: null,
      };
    } catch (err) {
      // Never the error's own words (C21 part 2): the browser's "Failed to
      // fetch" for a lookup that got no answer read as the row's reason.
      return {
        status: 'failed',
        error: isNoAnswer(err) ? SERVER_UNREACHABLE_COPY : 'Network error',
      };
    }
  }

  async function runLookups() {
    const isbns = parseIsbns();
    if (isbns.length === 0) {
      toast.error('Paste at least one valid ISBN-10 or ISBN-13 to look up.');
      return;
    }
    if (isbns.length > 200) {
      toast.error('Limit is 200 ISBNs per batch. Split your list into smaller groups.');
      return;
    }
    const qty = Math.max(0, Number.parseInt(defaultQty, 10) || 0);
    setScanning(true);

    const initial: Resolved[] = isbns.map((isbn) => ({
      isbn,
      status: 'pending',
      title: null,
      author: null,
      description: null,
      thumbnailUrl: null,
      publisher: null,
      publishedDate: null,
      pageCount: null,
      grade: null,
      quantity: qty,
      error: null,
    }));
    setResolved(initial);

    // Concurrency-limited fan-out so we don't hammer Google Books with
    // 200 simultaneous requests (gets us throttled).
    //
    // Each answer is written to the row with ITS ISBN (unique in a batch:
    // parseIsbns de-duplicates), never to a position. A row can be removed
    // while lookups run, which shifts every later row up one; writing by
    // position then put one book's title, author and cover on the next
    // ISBN's row, and Import created it under that ISBN. A removed row's
    // answer now finds no row and is dropped.
    let cursor = 0;
    async function worker() {
      while (cursor < isbns.length) {
        const i = cursor++;
        const isbn = isbns[i];
        if (!isbn) continue;
        setResolved((prev) =>
          prev.map((r) => (r.isbn === isbn ? { ...r, status: 'looking_up' as const } : r)),
        );
        const partial = await lookupOne(isbn);
        setResolved((prev) => prev.map((r) => (r.isbn === isbn ? { ...r, ...partial } : r)));
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(LOOKUP_CONCURRENCY, isbns.length) }, worker),
    );
    setScanning(false);
  }

  function updateRow(i: number, patch: Partial<Resolved>) {
    setResolved((prev) =>
      prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)),
    );
  }

  function removeRow(i: number) {
    setResolved((prev) => prev.filter((_, idx) => idx !== i));
  }

  async function importAll() {
    const ready = resolved.filter((r) => r.status === 'ready' && r.title);
    if (ready.length === 0) {
      toast.error('Nothing to import yet. Run the lookup first.');
      return;
    }
    if (!warehouseId) {
      toast.error(`Pick a ${warehouseLabel.toLowerCase()} before importing books.`);
      return;
    }
    setSubmitting(true);
    let r: Awaited<ReturnType<typeof bulkCreateBooksAction>>;
    try {
      r = await bulkCreateBooksAction({
        warehouseId,
        charterId: charterId === '__generic__' ? null : charterId,
        books: ready.map((b) => ({
          isbn: b.isbn,
          title: b.title!,
          author: b.author,
          description: b.description,
          thumbnailUrl: b.thumbnailUrl,
          publisher: b.publisher,
          publishedDate: b.publishedDate,
          pageCount: b.pageCount,
          grade: b.grade,
          quantityOnHand: Math.max(0, b.quantity || 0),
          unitCost: 0,
          retailPrice: 0,
        })),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the books may have been created.
      toast.error(requestUnconfirmedMessage(e, 'the books were imported', 'the Books list'));
      return;
    } finally {
      setSubmitting(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    const { created, skipped, errors } = r.data;
    if (errors.length > 0) {
      toast.error(
        `Created ${created}, skipped ${skipped}, ${errors.length} failed. Open the books page to retry the failures.`,
      );
    } else if (skipped > 0) {
      toast.success(
        `Created ${created} · ${skipped} already existed (matched by ISBN/SKU).`,
      );
      router.push(resolveListReturnHref('/dashboard/books', null));
    } else {
      toast.success(`Created ${created} book${created === 1 ? '' : 's'}.`);
      router.push(resolveListReturnHref('/dashboard/books', null));
    }
  }

  const ready = resolved.filter((r) => r.status === 'ready');
  const failed = resolved.filter((r) => r.status === 'failed');
  const inFlight = resolved.filter(
    (r) => r.status === 'pending' || r.status === 'looking_up',
  );

  const done = resolved.length - inFlight.length;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* The batch settings, the list and the two steps: one form card at a
          reading width (the shared form pattern). */}
      <div className="border-border bg-card text-card-foreground space-y-4 rounded-lg border p-[18px]">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <Label id="isbn-import-warehouse-label">{warehouseLabel}</Label>
            <Select
              value={warehouseId}
              onValueChange={setWarehouseId}
              disabled={!!forcedWarehouseId}
            >
              <SelectTrigger aria-labelledby="isbn-import-warehouse-label">
                <SelectValue placeholder={`Pick ${warehouseLabel.toLowerCase()}`} />
              </SelectTrigger>
              <SelectContent>
                {warehouses.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="isbn-import-default-qty">Default qty per book</Label>
            <Input
              id="isbn-import-default-qty"
              type="number"
              min="0"
              step="1"
              value={defaultQty}
              onChange={(e) => setDefaultQty(e.target.value)}
              className="font-mono tabular-nums"
            />
          </div>
        </div>

        {charterOptions.length > 0 && (
          <div className="space-y-1.5">
            <Label id="isbn-import-charter-label">{charterLabel}</Label>
            <Select value={charterId} onValueChange={setCharterId}>
              <SelectTrigger aria-labelledby="isbn-import-charter-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__generic__">Generic — any charter</SelectItem>
                {charterOptions.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="isbn-list">ISBNs</Label>
            {/* 8 px between the two 28 px buttons: the Button touch rule. */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={EXTRACT_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileUpload(f, 'regex');
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={extracting || aiExtracting}
                onClick={() => {
                  if (fileInputRef.current) {
                    fileInputRef.current.dataset.mode = 'regex';
                    fileInputRef.current.click();
                  }
                }}
                title="Pull ISBNs out of a PDF / Word / Excel / CSV / TXT file using regex (fast, free)."
              >
                {extracting ? (
                  <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileUp aria-hidden className="h-3.5 w-3.5" />
                )}
                Extract from file
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={extracting || aiExtracting}
                onClick={() => {
                  if (aiFileInputRef.current) aiFileInputRef.current.click();
                }}
                title="Use Gemini to find ISBNs and book references that the regex misses (slower, uses tokens)."
              >
                {aiExtracting ? (
                  <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles aria-hidden className="h-3.5 w-3.5" />
                )}
                Extract with AI
              </Button>
              <input
                ref={aiFileInputRef}
                type="file"
                accept={EXTRACT_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFileUpload(f, 'ai');
                }}
              />
            </div>
          </div>
          <Textarea
            id="isbn-list"
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            rows={6}
            placeholder="One ISBN per line, or comma-separated. ISBN-10 and ISBN-13 both work, with or without dashes. You can also upload a PDF, Word doc, Excel sheet, CSV, or TXT — extract pulls the ISBNs out for you."
            className="font-mono text-[12.5px]"
          />
          <p className="text-muted-foreground text-[12px] leading-[18px]">
            Up to 200 per batch. The system runs Google Books, Open Library,
            Open Library Search, and the Library of Congress in parallel for
            each ISBN. When all four come up empty (often the case for
            HMH / Pearson / McGraw-Hill academic ISBNs), Gemini is used as
            a fallback — only the entries it identifies with high or
            medium confidence are kept.
          </p>
        </div>

        <div className="border-border -mx-[18px] -mb-[18px] flex flex-wrap items-center gap-2 border-t px-[18px] py-3.5">
          <Button
            onClick={runLookups}
            disabled={scanning || submitting}
            variant="gradient"
          >
            {scanning ? (
              <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles aria-hidden className="h-4 w-4" />
            )}
            Look up
          </Button>
          {resolved.length > 0 && (
            // Creating the batch commits the work in front of you: the ink
            // primary (DESIGN-SPEC 6.2), beside Look up's accent.
            <Button onClick={importAll} disabled={submitting || ready.length === 0}>
              {submitting ? (
                <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 aria-hidden className="h-4 w-4" />
              )}
              Import {ready.length} book{ready.length === 1 ? '' : 's'}
            </Button>
          )}
          {resolved.length > 0 && (
            <span
              data-testid="isbn-import-status"
              className="text-muted-foreground ml-auto font-mono text-[12px] tabular-nums"
            >
              {ready.length} ready · {failed.length} failed
              {inFlight.length > 0 && ` · ${inFlight.length} pending`}
            </span>
          )}
        </div>
      </div>

      {/* Progress bar — only shown while lookups are running. Once the
          batch finishes (every row resolved or failed) the bar
          disappears and the row list below carries the final status.
          Bar position transitions smoothly so partial-batch progress
          feels alive instead of jumpy. The 4 px bar of DESIGN-SPEC 6.11. */}
      {resolved.length > 0 && inFlight.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-muted-foreground flex items-center justify-between text-[12px]">
            <span>
              Looking up books… {done} of {resolved.length}
            </span>
            <span className="font-mono tabular-nums">
              {Math.round((done / resolved.length) * 100)}%
            </span>
          </div>
          <div className="bg-line-strong h-1 w-full overflow-hidden rounded-sm">
            <div
              className="bg-accent h-full rounded-sm transition-[width] duration-300 ease-out motion-reduce:transition-none"
              style={{ width: `${(done / resolved.length) * 100}%` }}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={resolved.length}
              aria-valuenow={done}
              aria-label="Bulk ISBN lookup progress"
            />
          </div>
        </div>
      )}

      {resolved.length > 0 && (
        // The looked-up rows as list rows in one card (DESIGN-SPEC 6.7).
        <ul className="border-border bg-card divide-border divide-y overflow-hidden rounded-lg border">
          {resolved.map((r, i) => (
            <li
              // The ISBN is unique in a batch, so a row keeps its inputs
              // (and their focus) when a row above it is removed.
              key={r.isbn}
              data-status={r.status}
              className={cn(
                'flex items-start gap-3 px-4 py-3',
                r.status === 'failed' && 'bg-destructive-wash',
              )}
            >
              {/* The cover on the thumbnail's white tile (a cover shot on
                  white reads the same in both themes), or the shared
                  missing-photo hatch while there is none (DESIGN-SPEC 6.14). */}
              <div className="border-border relative h-12 w-9 shrink-0 overflow-hidden rounded-[4px] border bg-white">
                {r.thumbnailUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <MissingPhoto className="absolute inset-0" />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="text-foreground font-mono text-[12px]">{r.isbn}</span>
                  {r.status === 'looking_up' && (
                    <span className="text-muted-foreground inline-flex items-center gap-1 text-[12px]">
                      <Loader2 aria-hidden className="h-3 w-3 animate-spin" /> looking up
                    </span>
                  )}
                  {r.status === 'pending' && (
                    <span className="text-muted-foreground text-[12px]">queued</span>
                  )}
                  {r.status === 'ready' && (
                    <span className="text-success inline-flex items-center gap-1 text-[12px]">
                      <CheckCircle2 aria-hidden className="h-3 w-3" /> ready
                    </span>
                  )}
                  {r.status === 'failed' && (
                    <span className="text-destructive inline-flex items-center gap-1 text-[12px]">
                      <XCircle aria-hidden className="h-3 w-3 shrink-0" /> {r.error ?? 'failed'}
                    </span>
                  )}
                </div>
                {r.status === 'ready' && (
                  <>
                    <Input
                      value={r.title ?? ''}
                      onChange={(e) => updateRow(i, { title: e.target.value })}
                      placeholder="Title"
                      aria-label={`Title for ${r.isbn}`}
                    />
                    <div className="grid gap-2 sm:grid-cols-[1fr_120px_120px]">
                      <Input
                        value={r.author ?? ''}
                        onChange={(e) => updateRow(i, { author: e.target.value })}
                        placeholder="Author"
                        aria-label={`Author for ${r.isbn}`}
                      />
                      <Input
                        value={r.grade ?? ''}
                        onChange={(e) => updateRow(i, { grade: e.target.value })}
                        placeholder="Grade"
                        aria-label={`Grade for ${r.isbn}`}
                      />
                      <Input
                        type="number"
                        min="0"
                        step="1"
                        value={r.quantity}
                        onChange={(e) =>
                          updateRow(i, {
                            quantity: Math.max(
                              0,
                              Number.parseInt(e.target.value, 10) || 0,
                            ),
                          })
                        }
                        placeholder="Qty"
                        aria-label={`Qty for ${r.isbn}`}
                        className="font-mono tabular-nums"
                      />
                    </div>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => removeRow(i)}
                className={cn(
                  touchTargetClass,
                  'text-muted-foreground hover:bg-muted hover:text-destructive inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors',
                )}
                aria-label={`Remove ${r.isbn}`}
              >
                <Trash2 aria-hidden className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
