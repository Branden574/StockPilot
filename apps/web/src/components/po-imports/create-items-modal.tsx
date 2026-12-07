'use client';

import { AlertTriangle, Loader2, Plus, RotateCcw } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  BLOCKING_LINE_RESULTS,
  LINE_RESULT_LABELS,
  SIZE_SYSTEMS,
  asSizeSystem,
  isAttributeRequired,
  requiredAttributeProblems,
  resolveSubcategoryProfile,
  sizePlaceholder,
  type SubcategoryTrackingProfile,
} from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { cn, formatCurrency, formatNumber } from '@/lib/utils';
import {
  createItemsFromPoLinesAction,
  findDuplicatesForPoLinesAction,
  resolvePoImportLineResultsAction,
} from '@/server/actions/po-imports';
// Import the TYPE from the service (not re-exported through the 'use server'
// actions file): Turbopack miscompiles a `export type { X }` re-export in a
// 'use server' module into a runtime value reference, which crashes the whole
// module on evaluation (ReferenceError: DuplicateCandidate is not defined).
import type { DuplicateCandidate } from '@/server/services/po-imports-lines';

import type { PoImportLineRow } from '@/server/services/po-imports';
import type { LineResolution } from '@/server/services/po-imports-variants';

interface CreateItemsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poImportId: string;
  vendorId: string;
  warehouseId: string | null;
  /** Optional charter the new items belong to. */
  charterId?: string | null;
  /** Optional specific location within the warehouse for the new items. */
  locationId?: string | null;
  /** Create the new items as products (default) or books. */
  itemType?: 'product' | 'book';
  /** PO lines the user is creating internal items from. */
  lines: PoImportLineRow[];
  /**
   * Categories the items may be filed under. The chosen one decides the
   * tracking profile server-side, which is what turns a size run into one
   * product group instead of N unrelated items.
   */
  categories: Array<{
    id: string;
    name: string;
    sportsSubcategoryKey: string | null;
    /** `categories.tracking_profile`: a custom subcategory's own profile. */
    trackingProfile?: unknown;
  }>;
  /** Server-resolved verdicts, keyed by line id (Task 14). */
  resolutions?: Record<string, LineResolution>;
  /** Called after a successful create so the parent can refresh data. */
  onSuccess: (counts: { created: number; mapped: number; linked: number; skipped: number }) => void;
}

/**
 * Radix Select forbids an empty-string item value, so the "nothing chosen"
 * options need real sentinels.
 */
const NO_CATEGORY = '__none';
const NO_SIZE_SYSTEM = '__none';

type Decision = { mode: 'create' } | { mode: 'use_existing'; itemId: string } | { mode: 'skip' };

/**
 * Strip the trailing "(SOMETHING)" off a PO line description. The
 * manufacturer's part number already lives in the barcode field, so
 * keeping it in the name is just clutter.
 *
 *   "Duracell Coppertop AA Alkaline Batteries, 24/Pack (MN1500B240001)"
 *   → "Duracell Coppertop AA Alkaline Batteries, 24/Pack"
 */
export function autoCleanItemName(description: string): string {
  return description.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

/**
 * Whether a line's "Missing attribute" verdict is ANSWERED by what the reviewer
 * typed on it. The verdict prop is resolved on the server WITHOUT the per-line
 * inputs, so read alone it kept the line blocked however the size box was
 * filled: a dead end. This asks the same core rule the server uses, on the
 * values the create call will send (typed override, else the document's own
 * value, the size system read exactly as the resolver reads it). The server
 * re-resolves with those values and stays the authority.
 */
function missingAttributeAnswered(
  profile: SubcategoryTrackingProfile | null,
  values: { size: string | null; sizeSystem: string | null; jerseyNumber: string | null },
): boolean {
  return (
    requiredAttributeProblems(profile, {
      variantSize: values.size,
      variantSizeSystem: asSizeSystem(values.sizeSystem),
      jerseyNumber: values.jerseyNumber,
    }).length === 0
  );
}

/**
 * The values a line will be created with, by the server's own precedence: the
 * submit sends a typed value trimmed (blank becomes null), and the server's
 * `toVariantLine` takes `override ?? the document's value`. So a box the
 * reviewer cleared falls back to what the document said, here as there.
 */
function lineVariantValues(
  line: PoImportLineRow,
  typed: { size?: string; sizeSystem?: string; jerseyNumber?: string } | undefined,
): { size: string | null; sizeSystem: string | null; jerseyNumber: string | null } {
  const pick = (t: string | undefined, stored: unknown) =>
    (t?.trim() || null) ?? (((stored as string | null | undefined) ?? '').trim() || null);
  const row = line as unknown as Record<string, unknown>;
  return {
    size: pick(typed?.size, row.variant_size),
    sizeSystem: pick(typed?.sizeSystem, row.variant_size_system),
    jerseyNumber: pick(typed?.jerseyNumber, row.jersey_number),
  };
}

export function CreateItemsModal({
  open,
  onOpenChange,
  poImportId,
  vendorId,
  warehouseId,
  charterId,
  locationId,
  itemType,
  lines,
  categories,
  resolutions,
  onSuccess,
}: CreateItemsModalProps) {
  const categoryFieldId = React.useId();
  const [names, setNames] = React.useState<Record<string, string>>({});
  const [categoryId, setCategoryId] = React.useState<string>('');
  /**
   * Verdicts re-resolved for the CHOSEN category.
   *
   * The `resolutions` prop is resolved on the server before a category exists,
   * so for a create-mode line (item_id null) it can only ever say 'ready'. The
   * category is what decides the tracking profile, and therefore whether the
   * line needs a group, a size or a serial — so the moment the reviewer picks
   * one, the verdicts are recomputed against it. Read-only: nothing is written
   * or linked by asking.
   */
  const [liveResolutions, setLiveResolutions] = React.useState<Record<
    string,
    LineResolution
  > | null>(null);
  const [resolving, setResolving] = React.useState(false);
  const effectiveResolutions = liveResolutions ?? resolutions;
  // Per-line fixes for a missing required attribute, so a reviewer never has
  // to leave the screen. These never overwrite the line's stored source text.
  const [variants, setVariants] = React.useState<
    Record<string, { size?: string; sizeSystem?: string; jerseyNumber?: string }>
  >({});
  // Per-line answers to a possible_duplicate / ambiguous_variant_match verdict.
  // No default and no pre-selection: the suggestion is not a link until this
  // is set (the 0233 discipline, extended to groups).
  const [groupChoices, setGroupChoices] = React.useState<
    Record<string, { mode: 'new' | 'link'; groupId?: string }>
  >({});
  const [decisions, setDecisions] = React.useState<Record<string, Decision>>({});
  const [duplicates, setDuplicates] = React.useState<Record<string, DuplicateCandidate[]>>({});
  const [scanning, setScanning] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  // The chosen category's profile, by the server's own rule (built-in by key,
  // else the category's own jsonb profile). Drives which per-line inputs are
  // required and the example size.
  const chosenCategory = categories.find((c) => c.id === categoryId) ?? null;
  const profile = resolveSubcategoryProfile(
    chosenCategory?.sportsSubcategoryKey ?? null,
    chosenCategory?.trackingProfile ?? null,
  );
  const sizeRequired = isAttributeRequired(profile, 'size');
  const sizeSystemRequired = isAttributeRequired(profile, 'size_system');
  const numberRequired = isAttributeRequired(profile, 'jersey_number');
  const sizeExample = sizePlaceholder({ profile });

  /** A blocking verdict this line still has, after what the reviewer typed. */
  function stillBlocked(line: PoImportLineRow, res: LineResolution | undefined): boolean {
    if (!res || !BLOCKING_LINE_RESULTS.has(res.result)) return false;
    if (res.result === 'missing_required_attribute') {
      return !missingAttributeAnswered(profile, lineVariantValues(line, variants[line.id]));
    }
    return true;
  }

  // Reset the editable name map every time the modal opens with a new
  // set of lines so we don't carry stale edits between batches.
  React.useEffect(() => {
    if (!open) return;
    const seed: Record<string, string> = {};
    const seedDecisions: Record<string, Decision> = {};
    for (const l of lines) {
      const desc = (l.description ?? '').trim();
      seed[l.id] = autoCleanItemName(desc) || desc;
      seedDecisions[l.id] = { mode: 'create' };
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open/close
    setNames(seed);
    setDecisions(seedDecisions);
    setDuplicates({});
    setVariants({});
    setGroupChoices({});
    setLiveResolutions(null);

    // Scan for duplicate candidates per line. Matching is ADVISORY ONLY:
    // a barcode/name hit surfaces the yellow "possible duplicate" notice
    // below, but the per-line decision stays 'create' unless the user
    // explicitly clicks a candidate. We never auto-flip to 'use_existing'
    // — the chosen charter is the source of truth, and every order should
    // default to creating its own instance under that charter rather than
    // silently merging into whatever org happened to buy the part first.
    setScanning(true);
    findDuplicatesForPoLinesAction({
      poImportId,
      lineIds: lines.map((l) => l.id),
    })
      .then((r) => {
        if (!r.ok) {
          // Non-fatal — proceed without dedup hints.
          console.warn('duplicate scan failed', r.error.message);
          return;
        }
        setDuplicates(r.data.matches);
      })
      .catch((e: unknown) => {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back (B40). As with a refused scan: go on without
        // the duplicate hints.
        console.warn('duplicate scan got no answer');
      })
      .finally(() => setScanning(false));
  }, [open, lines, poImportId]);

  // Re-resolve whenever the chosen category changes (including back to none).
  // Group choices made against the OLD category's candidates are dropped: they
  // answered a question that no longer exists, and carrying them forward could
  // link a group the new verdict never offered.
  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    /* eslint-disable react-hooks/set-state-in-effect -- the category is an
       input to a SERVER read, and the stale answers have to be cleared the
       moment it changes; both calls are the "start of an async fetch" case,
       not derived state. */
    setResolving(true);
    setGroupChoices({});
    /* eslint-enable react-hooks/set-state-in-effect */
    resolvePoImportLineResultsAction({ poImportId, categoryId: categoryId || null })
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) {
          // Non-fatal: fall back to the server-rendered verdicts. The create
          // call re-resolves server-side regardless, so nothing slips through.
          console.warn('line verdict resolve failed', r.error.message);
          return;
        }
        setLiveResolutions(r.data);
      })
      .catch((e: unknown) => {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back (B40). As with a refused read: the verdicts the
        // page came with stay, and the create call resolves each line again
        // on the server.
        console.warn('line verdict resolve got no answer');
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, poImportId, categoryId]);

  function resetToCleaned(lineId: string) {
    const l = lines.find((x) => x.id === lineId);
    if (!l) return;
    const desc = (l.description ?? '').trim();
    setNames((m) => ({ ...m, [lineId]: autoCleanItemName(desc) || desc }));
  }

  function setDecision(lineId: string, decision: Decision) {
    setDecisions((m) => ({ ...m, [lineId]: decision }));
  }

  async function submit() {
    // Validate: every line in 'create' mode needs a non-empty name.
    const blank = lines.find(
      (l) => decisions[l.id]?.mode === 'create' && !(names[l.id] ?? '').trim(),
    );
    if (blank) {
      toast.error(`Line ${blank.line_number} needs a name before creating items.`);
      return;
    }
    // Validate: lines in 'use_existing' need an itemId.
    const unmappedLink = lines.find((l) => {
      const d = decisions[l.id];
      return d?.mode === 'use_existing' && !d.itemId;
    });
    if (unmappedLink) {
      toast.error(
        `Line ${unmappedLink.line_number} is set to use existing, but no item was picked.`,
      );
      return;
    }
    // Every blocked line needs an explicit answer. The server refuses these
    // too — this check only makes the refusal legible before a round trip.
    const unanswered = lines.find((l) => {
      // Only CREATE-mode lines are resolved server-side: a skipped line is not
      // imported, and a use_existing line points at an item whose identity a
      // human already settled.
      if (decisions[l.id]?.mode !== 'create') return false;
      const res = effectiveResolutions?.[l.id];
      if (!res || !stillBlocked(l, res)) return false;
      const settleable =
        res.result === 'possible_duplicate' || res.result === 'ambiguous_variant_match';
      return !settleable || !groupChoices[l.id];
    });
    if (unanswered) {
      const res = effectiveResolutions?.[unanswered.id];
      toast.error(
        `Line ${unanswered.line_number}: ${res?.message ?? 'this line needs review before it can be imported.'}`,
      );
      return;
    }
    setBusy(true);
    let r: Awaited<ReturnType<typeof createItemsFromPoLinesAction>>;
    try {
      r = await createItemsFromPoLinesAction({
        poImportId,
        lineIds: lines.map((l) => l.id),
        vendorId,
        warehouseId,
        charterId: charterId ?? null,
        locationId: locationId ?? null,
        itemType: itemType ?? 'product',
        categoryId: categoryId || null,
        groupDecisions: Object.keys(groupChoices).length > 0 ? groupChoices : undefined,
        variantOverrides: Object.fromEntries(
          Object.entries(variants)
            .map(([id, v]) => [
              id,
              {
                size: v.size?.trim() || null,
                sizeSystem: v.sizeSystem || null,
                jerseyNumber: v.jerseyNumber?.trim() || null,
              },
            ])
            // Only send lines the reviewer actually touched, so an untouched
            // line keeps whatever the document said.
            .filter(([, v]) => {
              const o = v as Record<string, string | null>;
              return o.size != null || o.sizeSystem != null || o.jerseyNumber != null;
            }),
        ),
        nameOverrides: Object.fromEntries(Object.entries(names).map(([id, n]) => [id, n.trim()])),
        decisions: Object.fromEntries(
          Object.entries(decisions).map(([id, d]) => [
            id,
            d.mode === 'use_existing'
              ? { mode: 'use_existing' as const, itemId: d.itemId }
              : { mode: d.mode },
          ]),
        ),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and some or all of the items may have been
      // created. A line that already has its item is passed over on a second
      // try (server/services/po-imports-lines.ts), but a first try that is
      // still running has not marked its later lines yet, so the person looks
      // at the import first. The window stays open and can be closed.
      toast.error(requestUnconfirmedMessage(e, 'the items were created', "the import's lines"));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    onSuccess(r.data);
    onOpenChange(false);
  }

  const isSingle = lines.length === 1;

  // Footer counts: tell the user what will actually happen on submit.
  let createCount = 0;
  let linkCount = 0;
  let skipCount = 0;
  for (const l of lines) {
    const d = decisions[l.id];
    if (d?.mode === 'use_existing') linkCount++;
    else if (d?.mode === 'skip') skipCount++;
    else createCount++;
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="flex h-[90vh] max-h-[90vh] w-[calc(100vw-2rem)] max-w-[1100px] flex-col overflow-hidden p-0 sm:w-[calc(100vw-3rem)]">
        {/* Header and footer at the redesign's 14 x 18 padding (DESIGN-SPEC
            6.21 reviews), the lines in one scrolling list card between them. */}
        <DialogHeader className="border-border space-y-1 border-b px-[18px] pb-3.5 pt-[18px]">
          <DialogTitle>
            Review {lines.length} {isSingle ? 'line' : 'lines'} from PO
          </DialogTitle>
          <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
            Names are pre-filled from the PO description with the trailing part number stripped
            (it's already saved in the barcode field). Every row creates a new item under the chosen
            charter by default. If a row matches an existing inventory item by barcode or name,
            you'll see a yellow notice — a match is only a suggestion, so click "Use existing" to
            explicitly link to it instead, or leave "Create anyway" selected if it's actually a
            different SKU.
            {scanning && ' (scanning for matches…)'}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1.5">
            <label htmlFor={categoryFieldId} className="text-muted-foreground text-[12.5px]">
              Category
            </label>
            <div className="w-full min-w-[240px] sm:w-auto">
              <Select
                value={categoryId || NO_CATEGORY}
                onValueChange={(v) => setCategoryId(v === NO_CATEGORY ? '' : v)}
                disabled={busy}
              >
                <SelectTrigger id={categoryFieldId}>
                  <SelectValue placeholder="No category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CATEGORY}>No category</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                      {c.sportsSubcategoryKey ? ' (sports)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <span className="text-muted-foreground min-w-0 flex-1 text-[12px]">
              A Sports category groups a size run into one product; every other category behaves
              exactly as before.
              {resolving && ' (checking what each line will do…)'}
            </span>
          </div>
        </DialogHeader>

        <div className="border-border bg-card divide-border mx-[18px] my-3.5 flex-1 divide-y overflow-y-auto rounded-lg border text-[13px]">
          {lines.map((l) => {
            const original = (l.description ?? '').trim();
            const cleaned = autoCleanItemName(original) || original;
            const current = names[l.id] ?? cleaned;
            const isCleaned = current === cleaned;
            const dupes = duplicates[l.id] ?? [];
            const decision = decisions[l.id] ?? { mode: 'create' };
            const res = effectiveResolutions?.[l.id];
            const blocked = decision.mode === 'create' && res != null && stillBlocked(l, res);
            const groupChoice = groupChoices[l.id];
            const v = variants[l.id] ?? {};
            const lineValues = lineVariantValues(l, variants[l.id]);
            const sizeMissing = sizeRequired && !lineValues.size;
            const sizeSystemMissing = sizeSystemRequired && !asSizeSystem(lineValues.sizeSystem);
            const numberMissing = numberRequired && !lineValues.jerseyNumber;

            return (
              <div key={l.id} className="space-y-2 px-4 py-3">
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                  <span className="font-mono">Line {l.line_number}</span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {l.qty_ordered_original} {l.uom_original}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {l.unit_cost != null ? formatCurrency(l.unit_cost) : '—'} unit
                  </span>
                  {l.vendor_item_number && (
                    <>
                      <span>·</span>
                      <span className="font-mono">vendor #{l.vendor_item_number}</span>
                    </>
                  )}
                </div>

                {dupes.length > 0 && (
                  <div className="bg-warning-wash space-y-2 rounded-lg px-3 py-2.5">
                    <div className="text-foreground flex items-start gap-1.5 text-[12.5px]">
                      <AlertTriangle
                        aria-hidden
                        className="text-warning mt-0.5 h-3.5 w-3.5 shrink-0"
                      />
                      <span>
                        Possible duplicate
                        {dupes.length === 1 ? '' : 's'} of an item already in inventory:
                      </span>
                    </div>
                    {dupes.map((c) => {
                      const picked = decision.mode === 'use_existing' && decision.itemId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setDecision(l.id, { mode: 'use_existing', itemId: c.id })}
                          disabled={busy}
                          aria-pressed={picked}
                          className={cn(
                            'bg-card focus-visible:ring-ring focus-visible:ring-offset-background flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-[12.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
                            picked
                              ? 'border-foreground shadow-[0_0_0_1px_hsl(var(--foreground))]'
                              : 'hover:bg-muted border-line-strong',
                          )}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{c.name}</div>
                            <div className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 font-mono text-[11.5px]">
                              <span>{c.sku}</span>
                              {c.barcode && (
                                <>
                                  <span>·</span>
                                  <span>{c.barcode}</span>
                                </>
                              )}
                              <span>·</span>
                              <span>{formatNumber(c.quantityOnHand)} on hand</span>
                              <span>·</span>
                              <span className="font-sans">
                                {c.matchType === 'barcode' ? 'barcode match' : 'name match'}
                              </span>
                            </div>
                          </div>
                          <span
                            className={cn(
                              'shrink-0 text-[12px] font-medium',
                              picked ? 'text-foreground' : 'text-muted-foreground',
                            )}
                          >
                            {picked ? 'using' : 'use'}
                          </span>
                        </button>
                      );
                    })}
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={decision.mode === 'create' ? 'default' : 'outline'}
                        aria-pressed={decision.mode === 'create'}
                        onClick={() => setDecision(l.id, { mode: 'create' })}
                        disabled={busy}
                      >
                        Create anyway
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={decision.mode === 'skip' ? 'default' : 'outline'}
                        aria-pressed={decision.mode === 'skip'}
                        onClick={() => setDecision(l.id, { mode: 'skip' })}
                        disabled={busy}
                      >
                        Skip line
                      </Button>
                    </div>
                  </div>
                )}

                {decision.mode === 'create' && (
                  <div className="flex items-center gap-2">
                    <Input
                      value={current}
                      onChange={(e) => setNames((m) => ({ ...m, [l.id]: e.target.value }))}
                      placeholder="Item name"
                      maxLength={200}
                      disabled={busy}
                    />
                    {!isCleaned && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="shrink-0"
                        onClick={() => resetToCleaned(l.id)}
                        disabled={busy}
                        title="Reset to auto-cleaned PO description"
                        aria-label="Reset to auto-cleaned PO description"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                )}
                {blocked && (
                  <div className="bg-destructive-wash text-foreground space-y-2 rounded-lg px-3 py-2.5 text-[12.5px]">
                    <div className="flex items-start gap-1.5">
                      <AlertTriangle
                        aria-hidden
                        className="text-destructive mt-0.5 h-3.5 w-3.5 shrink-0"
                      />
                      <span>
                        <strong>{LINE_RESULT_LABELS[res.result]}</strong>
                        {res.message ? ` — ${res.message}` : ''}
                      </span>
                    </div>
                    {/*
                      An ambiguous VARIANT match: the group is settled, the
                      question is which existing variant this line is. Picking
                      one switches the line to use_existing so it receives into
                      that variant rather than spawning a duplicate of it.
                    */}
                    {res.variantCandidates.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {res.variantCandidates.map((vc) => (
                          <Button
                            key={vc.id}
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                              setDecision(l.id, { mode: 'use_existing', itemId: vc.id })
                            }
                          >
                            Receive into {vc.name} · {vc.sku}
                          </Button>
                        ))}
                      </div>
                    )}
                    {res.groupCandidates.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {res.groupCandidates.map((c) => {
                          const picked =
                            groupChoice?.mode === 'link' && groupChoice.groupId === c.id;
                          return (
                            <Button
                              key={c.id}
                              type="button"
                              size="sm"
                              variant={picked ? 'default' : 'outline'}
                              aria-pressed={picked}
                              disabled={busy}
                              onClick={() =>
                                setGroupChoices((m) => ({
                                  ...m,
                                  [l.id]: { mode: 'link', groupId: c.id },
                                }))
                              }
                            >
                              Link to {c.name}
                            </Button>
                          );
                        })}
                        <Button
                          type="button"
                          size="sm"
                          variant={groupChoice?.mode === 'new' ? 'default' : 'outline'}
                          aria-pressed={groupChoice?.mode === 'new'}
                          disabled={busy}
                          onClick={() =>
                            setGroupChoices((m) => ({ ...m, [l.id]: { mode: 'new' } }))
                          }
                        >
                          {/*
                            'new' means "not one of those candidates". With a
                            group already matched exactly it keeps that group
                            and adds a variant; with only a SUGGESTED group it
                            confirms a brand-new one. Same decision, two
                            honest labels.
                          */}
                          {res.groupId ? 'Add a new variant to this group' : 'Confirm a new group'}
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {decision.mode === 'create' && (
                  // Per-line variant inputs, so a missing required attribute
                  // can be supplied here instead of after the fact. Blank means
                  // "the document said nothing" and stays that way — nothing is
                  // guessed or defaulted. Fixed widths that wrap, as before
                  // the redesign: on a phone Size takes the first row and Size
                  // system and Number the second, each wide enough to read
                  // whole at the phone's 16 px.
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={v.size ?? l.variant_size ?? ''}
                      onChange={(e) =>
                        setVariants((m) => ({
                          ...m,
                          [l.id]: { ...(m[l.id] ?? {}), size: e.target.value },
                        }))
                      }
                      // Required is SAID, not only styled: the category decides
                      // it (its profile's requiredAttributes, the server's rule).
                      aria-label={`Size for line ${l.line_number}`}
                      aria-required={sizeRequired || undefined}
                      aria-invalid={(blocked && sizeMissing) || undefined}
                      placeholder={`Size${sizeRequired ? ' (required)' : ''}, e.g. ${sizeExample}`}
                      maxLength={40}
                      disabled={busy}
                      className="w-[170px]"
                    />
                    <div className="w-[170px]">
                      <Select
                        value={v.sizeSystem ?? l.variant_size_system ?? NO_SIZE_SYSTEM}
                        onValueChange={(val) =>
                          setVariants((m) => ({
                            ...m,
                            [l.id]: {
                              ...(m[l.id] ?? {}),
                              sizeSystem: val === NO_SIZE_SYSTEM ? '' : val,
                            },
                          }))
                        }
                        disabled={busy}
                      >
                        <SelectTrigger
                          aria-label={`Size system for line ${l.line_number}`}
                          aria-required={sizeSystemRequired || undefined}
                          aria-invalid={(blocked && sizeSystemMissing) || undefined}
                        >
                          <SelectValue placeholder="Size system" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_SIZE_SYSTEM}>
                            {sizeSystemRequired ? 'Size system (required)' : 'No size system'}
                          </SelectItem>
                          {SIZE_SYSTEMS.map((sys) => (
                            <SelectItem key={sys} value={sys}>
                              {sys.replace(/_/g, ' ')}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Input
                      value={v.jerseyNumber ?? l.jersey_number ?? ''}
                      onChange={(e) =>
                        setVariants((m) => ({
                          ...m,
                          [l.id]: { ...(m[l.id] ?? {}), jerseyNumber: e.target.value },
                        }))
                      }
                      // NEVER labelled "serial": a uniform number is not one,
                      // and leading zeroes are meaningful, so this stays text.
                      aria-label={`Number for line ${l.line_number}`}
                      aria-required={numberRequired || undefined}
                      aria-invalid={(blocked && numberMissing) || undefined}
                      placeholder={numberRequired ? 'Number (required)' : 'Number'}
                      maxLength={4}
                      disabled={busy}
                      className={numberRequired ? 'w-[140px]' : 'w-[90px]'}
                    />
                  </div>
                )}

                {decision.mode === 'create' && original !== current && (
                  <p className="text-muted-foreground truncate text-[12px]">
                    PO original: {original}
                  </p>
                )}
                {decision.mode === 'skip' && (
                  <p className="text-muted-foreground text-[12px] italic">
                    This line will be skipped — handle it later by mapping or creating manually.
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <DialogFooter className="border-border bg-card border-t px-[18px] py-3.5">
          <div className="text-muted-foreground mr-auto self-center text-[12.5px] tabular-nums">
            {createCount > 0 && <span>{createCount} new</span>}
            {createCount > 0 && (linkCount > 0 || skipCount > 0) && <span> · </span>}
            {linkCount > 0 && <span>{linkCount} linked</span>}
            {linkCount > 0 && skipCount > 0 && <span> · </span>}
            {skipCount > 0 && <span>{skipCount} skipped</span>}
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {/* Apply is the ink primary (DESIGN-SPEC 6.21 reviews). */}
          <Button onClick={submit} disabled={busy || resolving}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
