'use client';

import {
  bookCrateAcknowledgementsMatch,
  bookRackAcknowledgementsMatch,
  describeBookCrateConflict,
  describeNewRackPlacement,
  hasRackPosition,
  parseBookCrateChangeDetail,
  parseBookRackChangeDetail,
  toBookCrateAcknowledgement,
  toBookRackAcknowledgement,
  type BookCrateAcknowledgedChange,
  type BookCrateChangeItem,
  type BookRackAcknowledgedChange,
  type BookStorageInfo,
} from '@stockpilot/core';
import { Loader2, PackageCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import {
  BookDestinationFields,
  CurrentStorageSummary,
  DestinationCrateNote,
} from '@/components/inventory/crate-fields';
import {
  PlacementConfirmDialog,
  type PlacementConfirmContent,
} from '@/components/inventory/placement-confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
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

import { isControlFlow } from '@/lib/control-flow';
import type { DestinationOption } from '@/lib/locations/destination-option';
import {
  BULK_PLACE_SEVERAL_WAREHOUSES_COPY,
  bulkPlaceJoinWarehouseNote,
  bulkPlaceWarehouseScope,
  initialPlaceWarehouse,
  PLACE_WAREHOUSE_HINT,
  placeWarehouseOptions,
  sharedItemWarehouse,
} from '@/lib/locations/place-warehouse';
import {
  destinationCrate,
  destinationFromFields,
  destinationIsRecordedStorage,
  destinationLabel,
  destinationOptionLabel,
  destinationPhrase,
  destinationPosition,
  EMPTY_DESTINATION_FIELDS,
  fieldsFromOption,
  isCrateChoice,
  isSiteOption,
  newDestinationProblem,
  newDestinationReady,
  planNewDestination,
  rackOrCrateRows,
  seedDestinationFields,
  sharedRecordedStorage,
  type ChosenDestination,
  type DestinationFields,
} from '@/lib/locations/placement-destination';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { bulkPlaceStockAction } from '@/server/actions/inventory';

/** Mixed / non-book selections only: the dropdown entry that opens the inline rack form. */
const NEW_RACK_SENTINEL = '__new__';

type ActionDestination = Parameters<typeof bulkPlaceStockAction>[0]['destination'];

export interface BulkPlaceRow {
  itemId: string;
  name: string;
  /** 'book' unlocks the crate destination — see the mixed-selection rule below. */
  itemType: string;
  sourceLocationId: string;
  quantity: number;
  /** The holding's warehouse; null for the organization-level bucket (0194). */
  warehouseId: string | null;
  /** The item's own warehouse, which the warehouse picker opens on when every
   *  selected row with no warehouse shares it (B38). */
  itemWarehouseId?: string | null;
  /** The book's recorded crate summary, for the aggregated change warning. */
  bookStorage?: BookStorageInfo | null;
}

interface BulkPlaceDialogProps {
  rows: BulkPlaceRow[];
  /** warehouseId → Place destinations: Sites, racks and crates (same map the
   *  per-item dialog uses). */
  destinationsMap: Record<string, DestinationOption[]>;
  /** warehouseId → display name, for the new-rack confirmation copy, and the
   *  warehouses a selection with no warehouse can be placed into (B38). */
  warehouseNames: Record<string, string>;
  /** Called after a successful (full or partial) place so the parent can clear selection. */
  onPlaced: () => void;
  /**
   * Whether this user may MINT the rack/crate the put-away places into
   * (`canMintPlacementDestination`: manager-or-above, or `stock:transfer`, or
   * `locations:manage` — the grants the placement path's SECURITY DEFINER
   * resolve-or-create accepts, migration 0340, owner decision D1). The
   * all-books form places INTO the recorded crate by default and mints the row
   * when none exists; a user who cannot mint is told so inline. Defaults to
   * true (today's behaviour).
   */
  canMintDestination?: boolean;
  trigger: React.ReactNode;
}

export function BulkPlaceDialog({
  rows,
  destinationsMap,
  warehouseNames,
  onPlaced,
  canMintDestination = true,
  trigger,
}: BulkPlaceDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);

  const [destId, setDestId] = React.useState<string>('');
  const [notes, setNotes] = React.useState('');
  // ═══ THE FOUR FIELDS ARE THE DESTINATION (all-books batches) — Maus I ═══
  // Same rule as the single put-away (place-from-staging-dialog.tsx): for a
  // selection that is ALL books the four boxes are the primary "To" input,
  // always visible, seeded from the ONE storage the batch shares (if it shares
  // one), and the dropdown FILLS them. A mixed selection keeps the older shape
  // — dropdown plus "+ New rack" — because a crate is a BOOK fact.
  const [fields, setFields] = React.useState<DestinationFields>(EMPTY_DESTINATION_FIELDS);
  const { rackNumber, rackRow, crateColor, crateNumber } = fields;
  const setField = (key: keyof DestinationFields) => (value: string) =>
    setFields((prev) => ({ ...prev, [key]: value }));
  const [unknownCrateColor, setUnknownCrateColor] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  // ONE confirmation for the whole batch, however many questions it raises: a
  // genuinely-new rack/crate (the 2026-07-23 guard — bulk had none, so a typed
  // name minted a rack and dumped EVERY selected row into it) and/or the crate
  // overwrite the server gates on. Never N dialogs: the crate warning is
  // aggregated by the crate each title is recorded in today.
  const [pendingConfirm, setPendingConfirm] = React.useState<{
    content: PlacementConfirmContent;
    destination: ActionDestination;
    /**
     * EXACTLY the crate changes this dialog listed — per book, with the crate
     * it named fingerprinted. A book whose row changed since the selection
     * rendered fingerprints differently, so the server refuses the batch and
     * re-asks rather than taking one click as consent for 200 unseen changes.
     */
    acknowledged: BookCrateAcknowledgedChange[];
    /**
     * The RACK erasures this batch would perform, fingerprinted per book over
     * the rack pair. Always the SERVER's lines — only a reader of the live
     * holdings can tell which books' racks actually die.
     */
    acknowledgedRacks: BookRackAcknowledgedChange[];
    describe: ChosenDestination | null;
  } | null>(null);

  // All selected rows must share ONE warehouse — a rack belongs to a single
  // warehouse, so a shared destination is only meaningful within one. A row in
  // the organization-level bucket (0194) has none of its own (B38): it joins
  // the one warehouse the other rows share, and when no row has one the person
  // picks it. Rows from two warehouses are still refused.
  const scope = React.useMemo(() => bulkPlaceWarehouseScope(rows), [rows]);
  const warehouseOptions = React.useMemo(
    () => placeWarehouseOptions(warehouseNames),
    [warehouseNames],
  );
  const [pickedWarehouseId, setPickedWarehouseId] = React.useState('');
  const warehouseId =
    scope.kind === 'one'
      ? scope.warehouseId
      : scope.kind === 'choose'
        ? pickedWarehouseId || null
        : null;
  const singleWarehouse = warehouseId !== null;
  const noWarehouseRows = rows.filter((r) => r.warehouseId === null).length;
  const destinations = warehouseId ? (destinationsMap[warehouseId] ?? []) : [];
  const warehouseName = warehouseId ? (warehouseNames[warehouseId] ?? null) : null;

  const totalUnits = rows.reduce((s, r) => s + r.quantity, 0);
  const selectedDestination = destinations.find((d) => d.id === destId) ?? null;
  // The warehouse's Site is offered beside its racks and crates (L121); the
  // copy says so only when one is in the list.
  const offersSite = destinations.some(isSiteOption);
  // EVERY NAME CHECK SEES RACKS AND CRATES ONLY (F1): a typed rack resolves on
  // the server among racks and crates, so the Site must never make a typed name
  // read as existing (minting a rack for the whole batch unasked), nor be
  // suggested as a rack to use instead.
  const rackNameRows = rackOrCrateRows(destinations);

  // MIXED SELECTIONS ARE RACK-ONLY (for inline creation).
  //
  // `book_crate_*` is a BOOK key — a non-book placed in a crate gets no crate
  // summary at all, so offering the crate form for a mixed selection would ask
  // for metadata that silently applies to some rows and not others. The two
  // honest options were "rack only" and "two clearly separated sections", and
  // rack-only wins because the crate branch is not a display variant, it is a
  // different `locations.kind`. An EXISTING crate stays selectable for a mixed
  // batch (that has always been possible, and the stock really can go there) —
  // the note below just says plainly which rows get a label out of it.
  const bookCount = rows.filter((r) => r.itemType === 'book').length;
  const allBooks = rows.length > 0 && bookCount === rows.length;
  const nonBookCount = rows.length - bookCount;
  const isNew = !allBooks && destId === NEW_RACK_SENTINEL;
  // The ONE storage every selected book records — or null. Seeds the fields
  // (the default destination is where the batch already lives) and suppresses
  // the typo guard for exactly that destination.
  const sharedStorage = React.useMemo(
    () => (allBooks ? sharedRecordedStorage(rows.map((r) => r.bookStorage ?? null)) : null),
    [allBooks, rows],
  );

  React.useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reset fields on open */
    setDestId('');
    setNotes('');
    // No selected row has a warehouse: open on the one item warehouse they all
    // share when the viewer can place there, else on the only one offered.
    setPickedWarehouseId(
      scope.kind === 'choose'
        ? initialPlaceWarehouse(warehouseOptions, sharedItemWarehouse(rows))
        : '',
    );
    const seeded = seedDestinationFields(sharedStorage);
    setFields(seeded.fields);
    setUnknownCrateColor(seeded.unknownCrateColor);
    setPendingConfirm(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale confirmation on edit
    setPendingConfirm(null);
  }, [destId, rackNumber, rackRow, crateColor, crateNumber, pickedWarehouseId]);

  /** No selected row has a warehouse: the one the batch goes to. A rack
   *  picked in the previous warehouse is not one of this one's, so it goes. */
  function pickWarehouse(id: string) {
    setPickedWarehouseId(id);
    setDestId('');
  }

  /** The dropdown, for an all-books batch, FILLS the four fields. */
  function pickExisting(id: string) {
    setDestId(id);
    if (!allBooks) return;
    const option = destinations.find((d) => d.id === id);
    if (!option) return;
    setFields(fieldsFromOption(option));
    setUnknownCrateColor(null);
  }

  /** ALL BOOKS: the four fields decide (`destinationFromFields`). MIXED: the
   *  dropdown, or the inline rack pair behind "+ New rack". */
  function chosenDestination(): ChosenDestination | null {
    if (allBooks) return destinationFromFields(fields, selectedDestination);
    if (isNew) return { mode: 'new-rack', rackNumber, rackRow };
    return selectedDestination ? { mode: 'existing', option: selectedDestination } : null;
  }

  // THE READINESS GATE IS THE PLANNER, not a hand-rolled field check that
  // drifts from it — see newDestinationReady. On BULK the drift was worst: a
  // crate number plus a "Row" with no "On rack" number armed one Continue that
  // would have taken EVERY selected row into a location the dialog could not
  // name ("Create new crate ?").
  const chosen = chosenDestination();
  const newReady = chosen !== null && newDestinationReady(chosen);
  // Would this destination have to be MINTED, and may this user do that? See
  // the single put-away for why this is said here rather than on the server.
  const plannedLabel = chosen && chosen.mode !== 'existing' ? destinationLabel(chosen) : '';
  const needsMint =
    plannedLabel.length > 0 &&
    !rackNameRows.some((d) => d.name.trim().toLowerCase() === plannedLabel.toLowerCase());
  const cannotMint = needsMint && !canMintDestination;
  const newProblem =
    chosen !== null
      ? (newDestinationProblem(chosen) ??
        (cannotMint
          ? `${plannedLabel} does not exist yet, and placing into a new rack or crate needs the Transfer stock permission. Pick an existing location, or ask a manager to create it.`
          : null))
      : null;
  const canSubmit =
    !submitting &&
    singleWarehouse &&
    rows.length > 0 &&
    !cannotMint &&
    (allBooks || isNew ? newReady : destId.length > 0);

  function toActionDestination(dest: ChosenDestination): ActionDestination {
    if (dest.mode === 'existing') return { existingLocationId: dest.option.id };
    if (dest.mode === 'new-crate') {
      return {
        newRack: {
          warehouseId: warehouseId!,
          crateNumber: dest.crateNumber.trim(),
          ...(dest.crateColor.trim() ? { crateColor: dest.crateColor.trim() } : {}),
          // The crate's POSITION when one was typed — part of its identity, and
          // of the name the server dedupes on. Omitted when blank so a crate on
          // no rack still matches the existing position-less row.
          ...(dest.rackNumber.trim() ? { rackNumber: dest.rackNumber.trim() } : {}),
          ...(dest.rackRow.trim() ? { rackRow: dest.rackRow.trim() } : {}),
        },
      };
    }
    return {
      newRack: {
        warehouseId: warehouseId!,
        rackNumber: dest.rackNumber.trim(),
        ...(dest.rackRow.trim() ? { rackRow: dest.rackRow.trim() } : {}),
      },
    };
  }

  /**
   * Which selected BOOKS would have a recorded crate overwritten, using the
   * same comparator the server gate runs. Non-books are absent by
   * construction: they carry no crate summary to destroy.
   */
  function predictCrateChanges(dest: ChosenDestination): BookCrateChangeItem[] {
    const next = destinationCrate(dest);
    // Label context only, on both sides — the comparison stays crate-only.
    const nextPosition = destinationPosition(dest);
    const changed: BookCrateChangeItem[] = [];
    for (const r of rows) {
      if (r.itemType !== 'book' || !r.bookStorage) continue;
      // ONE constructor with the server gate, so the fingerprint each line
      // carries is computed exactly the way the server will recompute it.
      // `bookStorage` is a render-time snapshot: when it has gone stale the
      // fingerprints simply disagree and the server re-asks — which is the
      // point. A prediction is a courtesy, never an authority.
      const conflict = describeBookCrateConflict({
        itemId: r.itemId,
        itemName: r.name,
        currentColor: r.bookStorage.crateColor,
        currentNumber: r.bookStorage.crateNumber,
        currentPosition: {
          rackNumber: r.bookStorage.rackNumber,
          rackRow: r.bookStorage.rackRow,
        },
        nextColor: next.color,
        nextNumber: next.number,
        nextPosition,
      });
      if (conflict) changed.push(conflict);
    }
    return changed;
  }

  /**
   * The notices that are true whatever the crate question turns out to be, and
   * therefore built OUTSIDE the branch that answers it.
   *
   * Which rows get no crate label is a fact about the SELECTION, not about any
   * book's recorded crate — it was assembled only inside the local-prediction
   * branch, so a deferred batch (where the gate's panel is the only panel)
   * silently dropped it. Same defect as the single put-away's remainder line.
   */
  function selectionNotices(dest: ChosenDestination | null): string[] {
    if (!dest || nonBookCount === 0 || !isCrateChoice(dest)) return [];
    return [
      `${nonBookCount} of the ${rows.length} selected rows ${nonBookCount === 1 ? 'is not a book' : 'are not books'}, so no crate is recorded for ${nonBookCount === 1 ? 'it' : 'them'}.`,
    ];
  }

  function submit() {
    if (!warehouseId) {
      toast.error('Select items from a single warehouse to place them together.');
      return;
    }

    const dest = chosenDestination();
    if (!dest) {
      toast.error('Select a destination location.');
      return;
    }
    // THE LAST GATE BEFORE ANY CONFIRMATION IS BUILT: `destinationLabel` is ''
    // for an invalid plan, and describeNewRackPlacement would dress that up as
    // "Create new crate ?" over the whole batch. The words are the planner's, so
    // this toast, the inline message and the server's zod issue agree.
    const plan = planNewDestination(dest);
    if (plan?.kind === 'invalid') {
      toast.error(plan.message);
      return;
    }

    const destination = toActionDestination(dest);
    const predicted = predictCrateChanges(dest);

    // ═══ THE SAME DEFERRAL AS THE SINGLE PUT-AWAY ═══
    //
    // The destination states no rack position, and at least one book whose
    // crate is being overwritten records one. What happens to those pairs is
    // decided from the LIVE HOLDINGS after the move — a full move CLEARS the
    // rack, a split leaves it — and this dialog has render-time summaries and
    // no holdings, so it can state neither. It therefore shows nothing it
    // cannot support and sends no acknowledgement; the gate refuses and its
    // payload names each rack, derived from the holdings it read.
    //
    // WHOLE-BATCH, not per-book, because the gate is already all-or-nothing: a
    // batch that half-acknowledged would be refused anyway, and the refusal
    // enumerates every conflict, so splitting the set here would only ask the
    // operator two different questions about one action.
    //
    // AND A MINT IS NOT AN EXCEPTION, for the same reason as the single
    // put-away: this condition used to carry `!creating`, which kept the
    // pre-acknowledgement — and therefore the silent rack erasure — alive on the
    // branch that types a brand-new crate. Creating the location does not teach
    // this dialog the holdings, so it still cannot state the rack outcome. The
    // creation question is asked here (only this dialog can ask it), the request
    // goes out unacknowledged, and the gate's refusal replaces the content of
    // the same confirmation with the rack sentences it derived. See
    // place-from-staging-dialog.tsx for the full reasoning and its stated cost.
    const conflicted = new Set(predicted.map((c) => c.itemId));
    const deferToServer =
      predicted.length > 0 &&
      !hasRackPosition(destinationPosition(dest)) &&
      rows.some(
        (r) =>
          conflicted.has(r.itemId) &&
          hasRackPosition({
            rackNumber: r.bookStorage?.rackNumber,
            rackRow: r.bookStorage?.rackRow,
          }),
      );
    const crateItems = deferToServer ? [] : predicted;

    // SUPPRESSED when the fields ARE the storage every selected book records —
    // the recorded truth being minted as a row for the first time is not a
    // typo. See the single put-away for the full reasoning.
    const recordedStorage = allBooks && destinationIsRecordedStorage(dest, sharedStorage);
    const creation =
      dest.mode === 'existing' || recordedStorage
        ? null
        : describeNewRackPlacement({
            label: destinationLabel(dest),
            warehouseName,
            quantity: totalUnits,
            existingLabels: rackNameRows.map((d) => d.name),
            noun: isCrateChoice(dest) ? 'crate' : 'rack',
          });
    const creating = creation !== null && !creation.exists;

    if (!creating && crateItems.length === 0) {
      void place(destination, { describe: dest });
      return;
    }

    const notices = selectionNotices(dest);

    setPendingConfirm({
      content: {
        title: creating ? creation!.title : 'Change the recorded crate?',
        message: creating
          ? creation!.message
          : `Placing this selection into ${destinationLabel(dest)} changes the crate recorded on ${crateItems.length} ${crateItems.length === 1 ? 'title' : 'titles'}.`,
        ...(creating && creation!.suggestions.length > 0
          ? { suggestions: creation!.suggestions }
          : {}),
        ...(crateItems.length > 0 ? { crateItems } : {}),
        ...(notices.length > 0 ? { notices } : {}),
        confirmLabel: creating ? `Create and place ${rows.length}` : 'Continue placement',
      },
      destination,
      // Only the books this dialog actually listed, each pinned to the crate it
      // was listed as being in.
      acknowledged: toBookCrateAcknowledgement(crateItems),
      // NEVER PRE-ACKNOWLEDGED FROM A SNAPSHOT — this dialog holds render-time
      // summaries and no holdings, so it cannot know which of 200 books lose a
      // rack. Empty still DECLARES the capability, which is what makes the gate
      // ask rather than silently preserve.
      acknowledgedRacks: [],
      describe: dest,
    });
  }

  // "Did you mean 10-A?" — place into the EXISTING rack the worker probably
  // meant. The suggestion is an existing label; map it to that destination id,
  // among racks and crates only (a rack may share a Site's name; F1).
  function placeIntoSuggestion(label: string) {
    const match = rackNameRows.find(
      (d) => d.name.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (!match) return;
    setPendingConfirm(null);
    void place(
      { existingLocationId: match.id },
      { describe: { mode: 'existing', option: match } },
    );
  }

  async function place(
    destination: ActionDestination,
    opts: {
      acknowledged?: BookCrateAcknowledgedChange[];
      acknowledgedRacks?: BookRackAcknowledgedChange[];
      describe?: ChosenDestination | null;
    } = {},
  ) {
    setSubmitting(true);
    let res: Awaited<ReturnType<typeof bulkPlaceStockAction>>;
    try {
      res = await bulkPlaceStockAction({
        placements: rows.map((r) => ({
          itemId: r.itemId,
          fromLocationId: r.sourceLocationId,
          quantity: r.quantity,
        })),
        notes: notes.trim() || undefined,
        destination,
        ...(opts.acknowledged && opts.acknowledged.length > 0
          ? { acknowledgedCrateChanges: opts.acknowledged }
          : {}),
        // ALWAYS SENT, EVEN EMPTY — the capability declaration. See the single
        // put-away dialog for why omitting it would silently stop the asking.
        acknowledgedRackChanges: opts.acknowledgedRacks ?? [],
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and some or all of the items may have been placed.
      setPendingConfirm(null);
      toast.error(requestUnconfirmedMessage(e, 'the items were placed', 'Staging'));
      return;
    } finally {
      setSubmitting(false);
    }

    if (!res.ok) {
      // The batch gate is all-or-nothing and fires BEFORE anything moves, so a
      // refusal here means nothing was placed. Re-render it from the server's
      // own payload — it names every affected book, including any our local
      // prediction missed OR got wrong — and retry with an acknowledgement
      // built from THAT payload. Re-asked only while the payload says something
      // our last acknowledgement did not cover; an identical refusal is a real
      // error, not a staleness loop.
      const detail = parseBookCrateChangeDetail(res.error.details);
      const rackDetail = parseBookRackChangeDetail(res.error.details);
      const fresh = detail ? toBookCrateAcknowledgement(detail.items) : [];
      const freshRacks = rackDetail ? toBookRackAcknowledgement(rackDetail.items) : [];
      // Re-asked while the payload says anything our last answer did not cover —
      // either half of it. An identical refusal is a real error, not a staleness
      // loop.
      const unanswered =
        !bookCrateAcknowledgementsMatch(opts.acknowledged, fresh) ||
        !bookRackAcknowledgementsMatch(opts.acknowledgedRacks, freshRacks);
      if ((detail || rackDetail) && unanswered) {
        // ON THE DEFERRED PATH THIS IS THE ONLY PANEL, so the notices that are
        // not part of the crate question ride here too — otherwise deferring
        // drops them.
        const notices = selectionNotices(opts.describe ?? null);
        setPendingConfirm({
          content: {
            title: detail ? 'Change the recorded crate?' : 'Clear the recorded rack?',
            message: res.error.message,
            ...(detail ? { crateItems: detail.items } : {}),
            ...(rackDetail ? { rackItems: rackDetail.items } : {}),
            ...(notices.length > 0 ? { notices } : {}),
            confirmLabel: 'Continue placement',
          },
          destination,
          acknowledged: fresh,
          acknowledgedRacks: freshRacks,
          describe: opts.describe ?? null,
        });
        return;
      }
      // Not a question we can ask again — close the confirmation rather than
      // leave a Continue button that can only fail the same way.
      setPendingConfirm(null);
      toast.error(res.error.message);
      return;
    }

    const { placed, failed } = res.data;
    const where = opts.describe ? ` ${destinationPhrase(opts.describe)}` : '';
    if (failed.length === 0) {
      toast.success(`Placed ${placed} ${placed === 1 ? 'item' : 'items'}${where}.`);
    } else if (placed > 0) {
      toast.warning(`Placed ${placed}, but ${failed.length} could not be placed.`);
    } else {
      toast.error('Nothing could be placed.');
    }
    // The stock genuinely moved either way; these say the crate LABEL did not
    // follow it. Reported the same way, and in the same order, as the Transfer
    // dialog and the mobile Move-stock modal report them — a bare "Placed 10
    // items" next to a summary still naming a crate those items have left is
    // the exact falsehood the gate exists to prevent, so `crateSyncStale` warns
    // here too rather than passing silently.
    if (res.data.crateSyncFailed) {
      toast.warning('Some crate labels could not be updated — check those books’ details.');
    } else if (res.data.crateSyncStale) {
      toast.warning(
        'Someone else changed some titles’ crates while they were moving — those labels were left as they set them.',
      );
    } else if (res.data.crateSyncUnplaced) {
      toast.warning(
        'Some titles have no stock in a rack or crate now, so their crate labels were left unchanged and may be wrong.',
      );
    } else if (res.data.crateSyncSkipped) {
      toast.warning(
        'Some titles now hold stock in more than one location, so their crate labels were left unchanged.',
      );
    } else if (res.data.crateSyncRackPreserved) {
      toast.warning(
        'Some titles kept a rack label this placement would have cleared — nobody was asked, so it was left as it was and may now be wrong.',
      );
    } else if (res.data.crateSyncCratePreserved) {
      // Its twin for the CRATE label (Maus I, 2026-08-17).
      toast.warning(
        'Some titles kept a crate label this placement would have cleared — nobody was asked, so it was left as it was and may now be wrong.',
      );
    }
    setPendingConfirm(null);
    setOpen(false);
    onPlaced();
    // A partial placement leaves the remainder in staging; it has to come back.
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Place {rows.length} {rows.length === 1 ? 'item' : 'items'}
          </DialogTitle>
          <DialogDescription>
            Move <span className="tabular-nums">{totalUnits}</span> total units from staging /
            unplaced into one rack or crate{offersSite ? ', or onto a site' : ''}.
          </DialogDescription>
        </DialogHeader>

        {scope.kind === 'several' ? (
          <p className="bg-destructive-wash text-destructive rounded-md px-3 py-2 text-[13px]">
            {BULK_PLACE_SEVERAL_WAREHOUSES_COPY}
          </p>
        ) : (
          <div className="space-y-3">
            {/* Rows in the organization-level bucket (B38). None of the
                selection has a warehouse: pick it first. Some do: the others
                join theirs, and the dialog says so. */}
            {scope.kind === 'choose' ? (
              <div className="space-y-1.5">
                <Label id="bulk-warehouse-label">To warehouse</Label>
                <Select value={pickedWarehouseId} onValueChange={pickWarehouse}>
                  <SelectTrigger aria-labelledby="bulk-warehouse-label">
                    <SelectValue placeholder="Select a warehouse" />
                  </SelectTrigger>
                  <SelectContent>
                    {warehouseOptions.map((w) => (
                      <SelectItem key={w.id} value={w.id}>
                        {w.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-[12px]">{PLACE_WAREHOUSE_HINT}</p>
              </div>
            ) : noWarehouseRows > 0 ? (
              <div className="space-y-1.5">
                <Label>To warehouse</Label>
                {/* Read only: the input's box on the sunk fill. */}
                <div className="border-border bg-sunk text-muted-foreground flex h-8 items-center rounded-md border px-2.5 text-[13px] max-sm:h-11 max-sm:text-base">
                  {warehouseName ?? 'The selected rows’ warehouse'}
                </div>
                <p className="text-muted-foreground text-[12px]">
                  {bulkPlaceJoinWarehouseNote(noWarehouseRows, warehouseName ?? 'that warehouse')}
                </p>
              </div>
            ) : null}

            {!singleWarehouse ? null : allBooks ? (
              <>
                {/* Where the batch is recorded today, when it is ONE place. */}
                {sharedStorage && <CurrentStorageSummary storage={sharedStorage} />}

                {/* Existing-location shortcut — FILLS the four fields below. */}
                <div className="space-y-1.5">
                  <Label id="bulk-existing-label">
                    {offersSite
                      ? 'Pick an existing rack, crate or site (optional)'
                      : 'Pick an existing rack / crate (optional)'}
                  </Label>
                  <Select value={destId} onValueChange={pickExisting}>
                    <SelectTrigger aria-labelledby="bulk-existing-label">
                      <SelectValue placeholder="Fill in from an existing location" />
                    </SelectTrigger>
                    <SelectContent>
                      {destinations.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {destinationOptionLabel(d)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {selectedDestination && (
                    <DestinationCrateNote
                      crateColor={selectedDestination.crateColor}
                      crateNumber={selectedDestination.crateNumber}
                    />
                  )}
                </div>

                <BookDestinationFields
                  idPrefix="bulk"
                  fields={fields}
                  onChange={setFields}
                  unknownCrateColor={unknownCrateColor}
                  problem={newProblem}
                />
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label id="bulk-to-label">To location</Label>
                  <Select value={destId} onValueChange={pickExisting}>
                    <SelectTrigger aria-labelledby="bulk-to-label">
                      <SelectValue placeholder="Select destination" />
                    </SelectTrigger>
                    <SelectContent>
                      {destinations.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {destinationOptionLabel(d)}
                        </SelectItem>
                      ))}
                      <SelectItem value={NEW_RACK_SENTINEL}>+ New rack</SelectItem>
                    </SelectContent>
                  </Select>
                  {selectedDestination && (
                    <DestinationCrateNote
                      crateColor={selectedDestination.crateColor}
                      crateNumber={selectedDestination.crateNumber}
                    />
                  )}
                  {selectedDestination?.kind === 'crate' && nonBookCount > 0 && (
                    <p className="text-muted-foreground text-[12px]">
                      {nonBookCount} of the {rows.length} selected rows{' '}
                      {nonBookCount === 1 ? 'is not a book' : 'are not books'} — no crate is
                      recorded for {nonBookCount === 1 ? 'it' : 'them'}.
                    </p>
                  )}
                </div>

                {isNew && (
                  <div className="border-border space-y-3 rounded-md border p-3">
                    <p className="text-muted-foreground text-[12px]">
                      The selection includes items that are not books, so a new location here is
                      a rack. Place books on their own to place them into a crate.
                    </p>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="bulk-rack-number">
                          Rack number <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="bulk-rack-number"
                          placeholder="e.g. A1"
                          value={rackNumber}
                          onChange={(e) => setField('rackNumber')(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="bulk-rack-row">Row (optional)</Label>
                        <Input
                          id="bulk-rack-row"
                          placeholder="e.g. Row 3"
                          value={rackRow}
                          onChange={(e) => setField('rackRow')(e.target.value)}
                        />
                      </div>
                    </div>

                    {/* The planner's refusal, said where the fields are — so a
                        disabled Place button always has a stated reason. */}
                    {newProblem && <p className="text-destructive text-[12px]">{newProblem}</p>}
                  </div>
                )}
              </>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="bulk-notes">Notes (optional)</Label>
              <Textarea
                id="bulk-notes"
                rows={2}
                value={notes}
                maxLength={2000}
                placeholder="Reason for placement…"
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {submitting ? (
              <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
            ) : (
              <>
                <PackageCheck aria-hidden className="h-4 w-4" /> Place {rows.length}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>

      <PlacementConfirmDialog
        open={pendingConfirm !== null}
        content={pendingConfirm?.content ?? null}
        submitting={submitting}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          if (!pendingConfirm) return;
          void place(pendingConfirm.destination, {
            acknowledged: pendingConfirm.acknowledged,
            acknowledgedRacks: pendingConfirm.acknowledgedRacks,
            describe: pendingConfirm.describe,
          });
        }}
        onUseSuggestion={placeIntoSuggestion}
      />
    </Dialog>
  );
}
