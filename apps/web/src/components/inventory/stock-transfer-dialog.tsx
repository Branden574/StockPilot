'use client';

import {
  bookCrateAcknowledgementsMatch,
  bookRackAcknowledgementsMatch,
  describeNewRackPlacement,
  ELSEWHERE_UNAVAILABLE_NOTE,
  formatElsewhereSourcesNote,
  holdingsElsewhereTotal,
  type ItemElsewhere,
  parseBookCrateChangeDetail,
  parseBookRackChangeDetail,
  toBookCrateAcknowledgement,
  toBookRackAcknowledgement,
  type BookCrateAcknowledgedChange,
  type BookRackAcknowledgedChange,
  type BookStorageInfo,
} from '@stockpilot/core';
import { ArrowRightLeft, Loader2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  BookDestinationFields,
  CurrentStorageSummary,
  DestinationCrateNote,
} from '@/components/inventory/crate-fields';
import {
  keepTouchKeyboardClosed,
  LocationGridPicker,
} from '@/components/inventory/location-grid-picker';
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
import {
  crateOnRackNotice,
  crateOnRackSwitch,
  type CrateSwitch,
} from '@/lib/locations/crate-on-rack-switch';
import type { DestinationOption } from '@/lib/locations/destination-option';
import { NO_WAREHOUSE_KEY, quantitiesByLocation } from '@/lib/locations/location-grid';
import {
  destinationFromFields,
  destinationIsRecordedStorage,
  destinationLabel,
  EMPTY_DESTINATION_FIELDS,
  fieldsFromOption,
  isCrateChoice,
  newDestinationProblem,
  newDestinationReady,
  planNewDestination,
  rackOrCrateRows,
  seedDestinationFields,
  type ChosenDestination,
  type DestinationFields,
} from '@/lib/locations/placement-destination';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { transferStockAction } from '@/server/actions/inventory';
import { isWritableDestination, transferableHoldings } from '@/lib/placements';

/** NON-BOOKS only: sentinel Select value for the inline "create a new location"
 *  branch — mirrors PlaceFromStagingDialog's NEW_RACK_SENTINEL. */
const NEW_LOCATION_SENTINEL = '__new__';
/** The grid's "+ New" button, one object so the grid's memo holds (N64). */
const NEW_LOCATION_ACTION = { value: NEW_LOCATION_SENTINEL, label: '+ New location…' };

type ActionDestination = Parameters<typeof transferStockAction>[0]['destination'];

/**
 * A destination row as this dialog sees it: the put-away dialogs'
 * `DestinationOption` (the row's own rack/crate columns, camelCase, produced by
 * the ONE mapper `toDestinationOption`) plus the warehouse it belongs to.
 *
 * The columns are what let a BOOK's "To location" pick FILL the four
 * destination fields — the same rule as the put-away dialogs. They are optional
 * on the type only so callers that predate them still type-check; a caller that
 * maps them away leaves the dropdown able to name a row but not to describe it.
 * `kind` may be null here (a Site), where DestinationOption spells that ''.
 */
type LocationOption = Partial<Omit<DestinationOption, 'id' | 'name' | 'kind'>> & {
  id: string;
  name: string;
  kind: string | null;
  warehouse_id: string | null;
};

/** The same row in the put-away dialogs' shape. */
function asDestinationOption(loc: LocationOption): DestinationOption {
  return {
    id: loc.id,
    name: loc.name,
    kind: loc.kind ?? '',
    rackNumber: loc.rackNumber ?? null,
    rackRow: loc.rackRow ?? null,
    crateColor: loc.crateColor ?? null,
    crateNumber: loc.crateNumber ?? null,
  };
}

interface HoldingOption {
  locationId: string;
  name: string;
  kind: string | null;
  warehouseId: string | null;
  quantity: number;
}

interface StockTransferDialogProps {
  itemId: string;
  itemName: string;
  currentQuantity: number;
  currentLocationId: string | null;
  locations: LocationOption[];
  holdings: HoldingOption[];
  /** Drives the book-only crate fields on the inline new-location form. */
  itemType?: string | null;
  /**
   * A BOOK's recorded rack/crate summary, shown as CONTEXT only.
   *
   * Deliberately NOT used to predict the crate confirmation the way the Staging
   * dialog does. This is an RSC snapshot, and the only thing a snapshot can do
   * here is ask the wrong question; the server compares against the row it just
   * read and refuses with a payload naming the CURRENT crate, and that refusal
   * is the only thing this dialog ever confirms from. One extra round trip on
   * the rare crated transfer, zero chance of confirming a crate that moved.
   */
  bookStorage?: BookStorageInfo | null;
  /** Show the "New location…" destination — and, for a book, allow the four
   *  fields to name a row that does not exist yet — only when the user may MINT
   *  it (`canMintPlacementDestination`: manager-or-above, or `stock:transfer`,
   *  or `locations:manage`; the server re-asserts through the placement path's
   *  SECURITY DEFINER resolve-or-create, migration 0340, owner decision D1). */
  canMintDestination?: boolean;
  /**
   * The item's stock in warehouses the viewer cannot see (0371). `holdings`
   * lists only the viewer's own warehouses, so without this the empty state
   * said "This item's stock is in Staging/Unplaced" for stock that is in fact
   * on another warehouse's rack. Absent: treated as nothing elsewhere.
   */
  elsewhere?: ItemElsewhere;
  /**
   * Warehouses the viewer can write (owner decision Q4, 0371): destinations
   * are narrowed to these plus locations with no warehouse, because any other
   * destination can only end in the server's refusal (0365). Null or absent:
   * unrestricted (managers and above, and all-warehouse members).
   */
  writableWarehouseIds?: readonly string[] | null;
  /**
   * Warehouse id -> name, so the place grid can head each warehouse's places
   * with its name (N102). Transfer may cross warehouses, so the grid offers
   * every warehouse's places; without the names the groups read "Another
   * warehouse".
   */
  warehouseNames?: Readonly<Record<string, string>>;
  trigger?: React.ReactNode;
}

export function StockTransferDialog({
  itemId,
  itemName,
  currentQuantity,
  locations,
  holdings,
  itemType,
  bookStorage,
  canMintDestination = false,
  elsewhere,
  writableWarehouseIds = null,
  warehouseNames,
  trigger,
}: StockTransferDialogProps) {
  // Each field's label names it (its accessible name), one id set per dialog.
  const fieldId = React.useId();
  const [open, setOpen] = React.useState(false);

  const sourceHoldings = transferableHoldings(holdings);
  const defaultFrom = sourceHoldings[0]?.locationId ?? '';

  const [fromLocation, setFromLocation] = React.useState<string>(defaultFrom);
  const [toLocation, setToLocation] = React.useState<string>('');
  const [quantity, setQuantity] = React.useState('1');
  const [notes, setNotes] = React.useState('');

  // ═══ THE FOUR FIELDS ARE THE DESTINATION (books) — Maus I, 2026-08-17 ═══
  // Same rule as the two put-away dialogs (see placement-destination.ts): for
  // a BOOK the rack pair and crate pair are always visible, seeded from the
  // recorded storage, and the "To location" dropdown FILLS them. Moving loose
  // stock off a bare rack INTO the crate the book records is then the default,
  // one click — which is exactly the repair a Maus-style row needs. A crate
  // sits on a rack, so both facts are on screen at once. Non-books keep the
  // older shape: the dropdown, "+ New location…", and the rack pair inline.
  const [fields, setFields] = React.useState<DestinationFields>(EMPTY_DESTINATION_FIELDS);
  const { rackNumber, rackRow, crateColor, crateNumber } = fields;
  const setField = (key: keyof DestinationFields) => (value: string) =>
    setFields((prev) => ({ ...prev, [key]: value }));
  const [unknownCrateColor, setUnknownCrateColor] = React.useState<string | null>(null);

  const [submitting, setSubmitting] = React.useState(false);
  // Server failures render inline (persistent) as well as via toast — a toast
  // alone auto-dismisses in seconds and sits outside the modal, so a rejected
  // submit can read as "nothing happened" (bit us live with plan_limit_exceeded).
  const [serverError, setServerError] = React.useState<string | null>(null);
  // ONE confirmation, whichever question it has to ask: minting a location that
  // does not exist (the 2026-07-23 guard) or overwriting a crate a human
  // recorded (the server's gate).
  const [pendingConfirm, setPendingConfirm] = React.useState<{
    content: PlacementConfirmContent;
    destination: ActionDestination;
    /** EXACTLY the crate changes shown, fingerprinted. Empty for a pure
     *  create-this-location question — answering that must not also answer a
     *  crate question nobody asked. */
    acknowledged: BookCrateAcknowledgedChange[];
    /**
     * The RACK erasures shown, fingerprinted over the rack pair. Always the
     * SERVER's lines: this dialog holds a render-time snapshot and no live
     * holdings, so it can never tell a full move (which clears the pair) from a
     * split (which does not) and must never predict one.
     */
    acknowledgedRacks: BookRackAcknowledgedChange[];
  } | null>(null);

  const isBook = itemType === 'book';

  // ═══ A RACK PICK GOES TO THE CRATE ON THAT RACK THAT HOLDS THE ITEM ═══
  // A crate sits on a rack, so picking the bare rack when a crate on it already
  // holds this item would record one pile in two places. The pick is switched
  // to the crate once and said under the picker; picking that rack again keeps
  // the rack. `keptRackIds` is what stops it from ever switching twice.
  const [crateSwitch, setCrateSwitch] = React.useState<{
    rackId: string;
    crateId: string;
    crateName: string;
  } | null>(null);
  const [keptRackIds, setKeptRackIds] = React.useState<ReadonlySet<string>>(() => new Set());

  React.useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reset on open/close */
    setFromLocation(sourceHoldings[0]?.locationId ?? '');
    setToLocation('');
    setCrateSwitch(null);
    setKeptRackIds(new Set());
    const seeded = seedDestinationFields(isBook ? bookStorage : null);
    setFields(seeded.fields);
    setUnknownCrateColor(seeded.unknownCrateColor);
    setServerError(null);
    setPendingConfirm(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    // sourceHoldings is derived from holdings prop, which is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A pending confirmation names a specific label and quantity, so it must not
  // outlive the inputs it described. Re-deriving it costs one click.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale confirmation on edit
    setPendingConfirm(null);
  }, [toLocation, rackNumber, rackRow, crateColor, crateNumber, quantity, fromLocation]);

  const qtyNum = Number.parseFloat(quantity) || 0;

  // Max transferable = the selected source holding's qty (not total on-hand)
  const selectedHolding = sourceHoldings.find((h) => h.locationId === fromLocation);
  const maxTransferable = selectedHolding?.quantity ?? 0;

  // A new location is created inside the SOURCE holding's warehouse — without
  // a known warehouse there's nowhere to create it, so the option hides.
  const sourceWarehouseId = selectedHolding?.warehouseId ?? null;
  const canCreateHere = canMintDestination && !!sourceWarehouseId;
  // THE ROWS EVERY NAME CHECK SEES (F1): the source warehouse's racks and
  // crates, the only rows the server resolves a typed rack or crate among. This
  // list carries every location, so a Site named "Warehouse A" used to make a typed
  // "Warehouse A" read as existing (no question, while the server minted rack Warehouse A), and
  // a near-miss offered the Site as a rack to use instead.
  const rackNameRows = rackOrCrateRows(
    locations.filter((l) => l.warehouse_id === sourceWarehouseId),
  );

  const isNew = !isBook && toLocation === NEW_LOCATION_SENTINEL;

  // ═══ DESTINATIONS: STAGING IS OUT, UNPLACED IS IN — rack 100-A ═══
  //
  // This list used to filter BOTH system buckets, and that omission is what
  // made the 2026-07-23 write-off inevitable. A manager had 242 units on a test
  // rack that does not physically exist and needed them off it; the only two
  // affordances in the whole app were "move to another REAL rack" and the
  // PackageMinus beside each holding, which is a WRITE-OFF. They took the second
  // one four times and 220 real books left the system under reason "test".
  //
  // STAGING stays out: it is the RECEIVING inbox, and stock arriving there
  // reads as an unprocessed receipt. This dialog already refuses to treat it as
  // a workflow when the SOURCE is staged.
  //
  // UNPLACED goes in, FIRST, because "on hand but on no rack" is the honest
  // answer for stock coming off a bad rack and the one the operator could not
  // give. It is a move, not a deduction — reversible by a put-away, unlike the
  // write-off it exists to replace. The server allows exactly this pair
  // (transferStockAction) and reports `crateSyncUnplaced` so a book left in no
  // placement is never silent about its now-possibly-stale label.
  const destinationLocations = React.useMemo(() => {
    // Scoped members: only destinations they can write (Q4, 0371). The source
    // list needs no such filter, because a member only sees holdings in
    // warehouses they can act on.
    const eligible = locations.filter(
      (l) =>
        l.id !== fromLocation &&
        l.kind !== 'staging' &&
        isWritableDestination(l, writableWarehouseIds),
    );
    // Sorted, not merely included: an operator hunting for "get this off the
    // rack" should not have to scroll a 48-rack list to find the one option
    // that does it without destroying anything.
    const unplaced = eligible.filter((l) => l.kind === 'unplaced');
    return [...unplaced, ...eligible.filter((l) => l.kind !== 'unplaced')];
  }, [locations, fromLocation, writableWarehouseIds]);

  const fromLoc = locations.find((l) => l.id === fromLocation);

  // THE GRID (N64): the same destinations, plus the source itself shown but
  // not choosable, so the operator sees where the stock is coming from. The
  // Staging source is never shown (it is never a destination either).
  const sourceInGrid = fromLoc && fromLoc.kind !== 'staging' ? fromLoc : null;
  const gridOptions = React.useMemo(
    () =>
      (sourceInGrid ? [...destinationLocations, sourceInGrid] : destinationLocations).map((l) => ({
        ...l,
        warehouseId: l.warehouse_id,
      })),
    [destinationLocations, sourceInGrid],
  );
  const sourceGridId = sourceInGrid?.id ?? null;
  const gridDisabledIds = React.useMemo(
    () => (sourceGridId ? [sourceGridId] : undefined),
    [sourceGridId],
  );
  // This item's quantity at each place: the holdings this dialog already has.
  const quantitiesHere = React.useMemo(() => quantitiesByLocation(holdings), [holdings]);
  const toLoc = locations.find((l) => l.id === toLocation);
  const crossWarehouse =
    !isNew && !!fromLoc && !!toLoc && fromLoc.warehouse_id !== toLoc.warehouse_id;

  const hasNoSources = sourceHoldings.length === 0;
  // STOCK THE VIEWER CANNOT MOVE (0371): what the item holds in warehouses
  // they cannot see. The empty state names it instead of blaming Staging, and
  // a non-empty source list says the rest is elsewhere.
  const elsewhereTotal = elsewhere?.status === 'some' ? holdingsElsewhereTotal(elsewhere) : 0;
  const elsewhereUnavailable = elsewhere?.status === 'unavailable';
  const awaitingHere = holdings.some(
    (h) => h.quantity > 0 && (h.kind === 'staging' || h.kind === 'unplaced'),
  );

  /** The picked existing row as the put-away dialogs see one — its own columns. */
  const selectedOption: DestinationOption | null =
    toLoc && toLoc.id !== NEW_LOCATION_SENTINEL ? asDestinationOption(toLoc) : null;

  /** BOOKS: the dropdown FILLS the four fields from the row's own columns. */
  function selectDestination(id: string) {
    setToLocation(id);
    if (!isBook) return;
    const loc = locations.find((l) => l.id === id);
    if (!loc) return;
    setFields(fieldsFromOption(asDestinationOption(loc)));
    setUnknownCrateColor(null);
  }

  /**
   * The crate on this rack that already holds the item, as a destination this
   * dialog offers, or null. Only crates in the destination list count (so not
   * an archived one, not one the viewer cannot write), and when the crate with
   * the most units is the SOURCE of this move nothing is switched.
   */
  function crateOnPickedRack(rack: LocationOption): CrateSwitch | null {
    const byId = new Map(locations.map((l) => [l.id, l]));
    const candidates = holdings.flatMap((h) => {
      const loc = byId.get(h.locationId);
      if (!loc) return [];
      return [
        {
          locationId: h.locationId,
          quantity: h.quantity,
          kind: loc.kind,
          rackNumber: loc.rackNumber ?? null,
          rackRow: loc.rackRow ?? null,
          warehouseId: loc.warehouse_id,
        },
      ];
    });
    return crateOnRackSwitch({
      rack: {
        rackNumber: rack.rackNumber ?? null,
        rackRow: rack.rackRow ?? null,
        warehouseId: rack.warehouse_id,
      },
      holdings: candidates,
      offered: destinationLocations,
      excludeLocationId: fromLocation,
    });
  }

  function pickDestination(id: string) {
    const loc = locations.find((l) => l.id === id);
    if (loc?.kind === 'rack') {
      // Picked again (or picked while the notice is up): the person chose the
      // rack itself. Keep it, and never switch this rack again.
      if (keptRackIds.has(id) || crateSwitch?.rackId === id) {
        setKeptRackIds((prev) => new Set(prev).add(id));
        setCrateSwitch(null);
        selectDestination(id);
        return;
      }
      const crate = crateOnPickedRack(loc);
      if (crate) {
        setKeptRackIds((prev) => new Set(prev).add(id));
        setCrateSwitch({
          rackId: id,
          crateId: crate.crateId,
          crateName: crate.crateName,
        });
        selectDestination(crate.crateId);
        return;
      }
    }
    setCrateSwitch(null);
    selectDestination(id);
  }

  /**
   * The destination as chosen in this form.
   *
   * BOOKS: the four fields decide (`destinationFromFields`) — the picked row
   * by id while the boxes still equal its columns, otherwise a crate on the
   * typed position or a bare rack, resolved-or-created by name on the server.
   * NON-BOOKS: the dropdown, or the inline rack pair behind "+ New location…".
   * An existing destination's crate metadata is still read SERVER-SIDE from
   * the row itself before anything is written; the columns here only fill
   * boxes.
   */
  function chosenDestination(): ChosenDestination | null {
    if (isBook) return destinationFromFields(fields, selectedOption);
    if (isNew) return { mode: 'new-rack', rackNumber, rackRow };
    return selectedOption ? { mode: 'existing', option: selectedOption } : null;
  }

  // THE READINESS GATE IS THE PLANNER — see newDestinationReady. The
  // hand-rolled version here checked `crateNumber` alone on the crate branch,
  // so crate 13 plus a "Row" with no "On rack" number passed it while
  // planNewLocation refused the pair, and this dialog rendered "Create new crate
  // ? does not exist yet." A crate is still identified by its NUMBER and a rack
  // by its number; neither branch demands the other's field. That rule now lives
  // in exactly one place.
  const chosen = chosenDestination();
  const newReady = chosen !== null && newDestinationReady(chosen);
  // Would this destination have to be MINTED (no row with that name in the
  // source warehouse), and may this user do that? Minting needs the placement
  // gate (stock:transfer / locations:manage / manager) AND a warehouse to
  // create in; say so here rather than letting the default path for a
  // label-only crate die on a server refusal.
  const plannedLabel = chosen && chosen.mode !== 'existing' ? destinationLabel(chosen) : '';
  const needsMint =
    plannedLabel.length > 0 &&
    !rackNameRows.some((l) => l.name.trim().toLowerCase() === plannedLabel.toLowerCase());
  const cannotMint = needsMint && !canCreateHere;
  // A transfer INTO the place the stock is already in is a no-op the server
  // refuses; for a book whose fields were seeded from the crate it is being
  // moved OUT of, that is the opening state, so it is said inline.
  const sameAsSource =
    chosen !== null &&
    !!fromLoc &&
    (chosen.mode === 'existing'
      ? chosen.option.id === fromLocation
      : plannedLabel.length > 0 &&
        plannedLabel.toLowerCase() === fromLoc.name.trim().toLowerCase());
  const newProblem =
    chosen !== null
      ? (newDestinationProblem(chosen) ??
        (sameAsSource
          ? 'That is where this stock already is — pick a different destination.'
          : cannotMint
            ? `${plannedLabel} does not exist yet, and placing into a new rack or crate needs the Transfer stock permission. Pick an existing location, or ask a manager to create it.`
            : null))
      : null;

  function toActionDestination(dest: ChosenDestination): ActionDestination {
    if (dest.mode === 'existing') return { existingLocationId: dest.option.id };
    if (dest.mode === 'new-crate') {
      // The rack pair is the crate's POSITION and travels with it when typed —
      // the server names the row "Blue #13 on rack 38-B" from these very
      // fields. Blank means a crate on no rack, which stays a legitimate shape.
      return {
        newRack: {
          warehouseId: sourceWarehouseId!,
          crateNumber: dest.crateNumber.trim(),
          ...(dest.crateColor.trim() ? { crateColor: dest.crateColor.trim() } : {}),
          ...(dest.rackNumber.trim() ? { rackNumber: dest.rackNumber.trim() } : {}),
          ...(dest.rackRow.trim() ? { rackRow: dest.rackRow.trim() } : {}),
        },
      };
    }
    return {
      newRack: {
        warehouseId: sourceWarehouseId!,
        rackNumber: dest.rackNumber.trim(),
        ...(dest.rackRow.trim() ? { rackRow: dest.rackRow.trim() } : {}),
      },
    };
  }

  async function move(
    destination: ActionDestination,
    opts: {
      acknowledged?: BookCrateAcknowledgedChange[];
      acknowledgedRacks?: BookRackAcknowledgedChange[];
    } = {},
  ) {
    setSubmitting(true);
    setServerError(null);
    let res: Awaited<ReturnType<typeof transferStockAction>>;
    try {
      res = await transferStockAction({
        itemId,
        fromLocationId: fromLocation,
        quantity: qtyNum,
        notes: notes || undefined,
        destination,
        ...(opts.acknowledged && opts.acknowledged.length > 0
          ? { acknowledgedCrateChanges: opts.acknowledged }
          : {}),
        // ALWAYS SENT, EVEN EMPTY, and deliberately not spread conditionally like
        // the crate list above. Its presence is how this dialog declares it can
        // answer a rack question at all; omitting it tells the action "cannot
        // answer", and the reconciliation then PRESERVES the rack rather than
        // asking — correct for a client with no rack channel, wrong for this one,
        // which would silently stop being asked and warn on every rack-clearing
        // transfer instead of offering the choice. An empty array on the first
        // request is exactly right: this dialog cannot predict a rack erasure, so
        // it asks to be told.
        acknowledgedRackChanges: opts.acknowledgedRacks ?? [],
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the stock may have moved. The dialog stays
      // open with what was entered, and says it in its own error line too.
      const message = requestUnconfirmedMessage(e, 'the stock was transferred', "the item's stock");
      setPendingConfirm(null);
      setServerError(message);
      toast.error(message);
      return;
    } finally {
      setSubmitting(false);
    }

    if (!res.ok) {
      // The server refused because this move overwrites a crate a human
      // recorded. Render THAT payload — it is the server's own reading of the
      // row, taken moments ago — and retry with an acknowledgement built from
      // it. Asked at most once more: a refusal that survives an acknowledgement
      // matching the server's own labels is a real error, not a staleness loop.
      // TWO QUESTIONS, ONE PAYLOAD, ONE DIALOG. The crate half and the rack half
      // are separately fingerprinted and can arrive together or alone; a refusal
      // that says ANYTHING our last answer did not cover is re-asked, and one
      // that repeats what we already answered falls through to the plain error
      // rather than looping.
      const detail = parseBookCrateChangeDetail(res.error.details);
      const rackDetail = parseBookRackChangeDetail(res.error.details);
      const fresh = detail ? toBookCrateAcknowledgement(detail.items) : [];
      const freshRacks = rackDetail ? toBookRackAcknowledgement(rackDetail.items) : [];
      const unanswered =
        !bookCrateAcknowledgementsMatch(opts.acknowledged, fresh) ||
        !bookRackAcknowledgementsMatch(opts.acknowledgedRacks, freshRacks);
      if ((detail || rackDetail) && unanswered) {
        setPendingConfirm({
          content: {
            // A rack-ONLY refusal is the case this channel exists for: the crate
            // is IDENTICAL, so a title about changing the crate would name a
            // change that is not happening.
            title: detail ? 'Change this book’s crate?' : 'Clear this book’s rack?',
            message: res.error.message,
            ...(detail ? { crateItems: detail.items } : {}),
            ...(rackDetail ? { rackItems: rackDetail.items } : {}),
            confirmLabel: 'Continue transfer',
          },
          destination,
          acknowledged: fresh,
          acknowledgedRacks: freshRacks,
        });
        return;
      }
      // Not a question we can ask again — close the confirmation and surface the
      // error on the form behind it, rather than leaving a Continue button that
      // can only fail again with the inline error hidden underneath.
      setPendingConfirm(null);
      setServerError(res.error.message);
      toast.error(res.error.message);
      return;
    }

    toast.success(`Transferred ${qtyNum} ${qtyNum === 1 ? 'unit' : 'units'}.`);
    // The stock genuinely moved either way; these say the crate LABEL did not
    // follow it. Silence here would make a move that relabelled nothing
    // indistinguishable from one that did.
    if (res.data?.crateSyncFailed) {
      toast.warning(
        `${itemName} was moved, but its crate label could not be updated — check the book’s details.`,
      );
    } else if (res.data?.crateSyncStale) {
      toast.warning(
        `${itemName} was moved, but someone else changed its crate while it was moving — its label was left as they set it.`,
      );
    } else if (res.data?.crateSyncUnplaced) {
      toast.warning(
        `${itemName} was moved, but none of its stock is in a rack or crate now — its crate label was left unchanged and may be wrong.`,
      );
    } else if (res.data?.crateSyncSkipped) {
      toast.warning(
        `${itemName} now has stock in more than one location, so its crate label was left unchanged.`,
      );
    } else if (res.data?.crateSyncRackPreserved) {
      // The RACK label was KEPT rather than erased, because nobody was shown the
      // erasure. `transferStockAction` has emitted this since the rack channel
      // shipped and this dialog rendered nothing for it — a flag no client
      // surfaces is a silent failure by construction, and this is the one flag
      // whose entire justification is that somebody hears about it: a stale rack
      // label is recoverable only because it gets reported, a wiped one is gone.
      toast.warning(
        `${itemName} was moved, but its rack label was left as it was and may now be wrong — nobody was asked about clearing it.`,
      );
    } else if (res.data?.crateSyncCratePreserved) {
      // Its twin for the CRATE label (Maus I, 2026-08-17): a plain-rack
      // destination for a book that records a crate, with no acknowledged
      // clear — kept, not wiped, and said out loud.
      toast.warning(
        `${itemName} was moved, but its crate label was left as it was and may now be wrong — nobody was asked about clearing it.`,
      );
    }
    setPendingConfirm(null);
    setOpen(false);
    setQuantity('1');
    setNotes('');
    // No router.refresh(): transferStockAction revalidates paths, so its
    // response already carries the re-rendered page (the adjust dialog's rule).
  }

  function submit() {
    const dest = chosenDestination();
    if (!fromLocation || !dest) {
      toast.error('Pick both a source and a destination location.');
      return;
    }
    if (sameAsSource) {
      toast.error('Source and destination must be different locations.');
      return;
    }
    if (qtyNum <= 0) {
      toast.error('Enter a positive quantity to transfer.');
      return;
    }
    if (qtyNum > maxTransferable) {
      toast.error("Can't transfer more than what's in the source location.");
      return;
    }
    if (dest.mode !== 'existing' && !sourceWarehouseId) {
      toast.error('Pick a source location inside a warehouse first.');
      return;
    }

    // THE LAST GATE BEFORE ANY CONFIRMATION IS BUILT: `destinationLabel` is ''
    // for an invalid plan, and describeNewRackPlacement would dress that up as
    // "Create new crate ?". The words are the planner's, so this toast, the
    // inline message and the server's zod issue are one sentence.
    const plan = planNewDestination(dest);
    if (plan?.kind === 'invalid') {
      toast.error(plan.message);
      return;
    }

    const destination: ActionDestination = toActionDestination(dest);

    // Does this MINT a location? The label comes from the SAME derivation the
    // server names the row with, so the sentence always names what will
    // actually be created — the phone once asked "Create new rack A1?" and
    // created "Crate #9" (REPRO A'). Existence is judged inside the source
    // holding's warehouse, because that is the warehouse the server creates in.
    //
    // SUPPRESSED when the fields ARE the book's recorded storage: for a
    // label-only crate no row exists yet, and the recorded truth being minted as
    // a row for the first time is not a typo to guard against (Maus I).
    const recordedStorage = isBook && destinationIsRecordedStorage(dest, bookStorage);
    const creation =
      dest.mode !== 'existing' && !recordedStorage
        ? describeNewRackPlacement({
            label: destinationLabel(dest),
            quantity: qtyNum,
            existingLabels: rackNameRows.map((l) => l.name),
            noun: isCrateChoice(dest) ? 'crate' : 'rack',
          })
        : null;

    if (creation === null || creation.exists) {
      void move(destination);
      return;
    }

    setPendingConfirm({
      content: {
        title: creation.title,
        message: creation.message,
        ...(creation.suggestions.length > 0 ? { suggestions: creation.suggestions } : {}),
        confirmLabel: 'Create and transfer',
      },
      destination,
      // Nothing about the book's crate was asked here, so nothing about it is
      // answered. If the move then overwrites a recorded crate, the server
      // refuses and THAT question gets asked on its own. Same for the rack: an
      // answer to "create this location?" is not an answer to "erase this rack?".
      acknowledged: [],
      acknowledgedRacks: [],
    });
  }

  /** "Did you mean 10-A?" — move into the EXISTING location instead of minting
   *  the typo. Resolved among the source warehouse's racks and crates, so a
   *  same-named rack elsewhere, or a Site sharing the name, is never the
   *  target. */
  function moveIntoSuggestion(label: string) {
    const match = rackNameRows.find(
      (l) => l.name.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (!match) return;
    setPendingConfirm(null);
    void move({ existingLocationId: match.id });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          // data-glass-action: an inert hook (no classic CSS reads it); the Liquid
          // Glass item page keeps this action in its head row by it
          // (styles/liquid-glass/pages/item-detail.css).
          <Button variant="outline" data-glass-action="transfer">
            <ArrowRightLeft className="h-4 w-4" />
            Transfer
          </Button>
        )}
      </DialogTrigger>
      <DialogContent onOpenAutoFocus={keepTouchKeyboardClosed}>
        <DialogHeader>
          <DialogTitle>Transfer stock</DialogTitle>
          <DialogDescription>
            Move <span className="text-foreground font-medium">{itemName}</span> between locations.
            Current on hand: <span className="tabular-nums">{currentQuantity}</span>.
          </DialogDescription>
        </DialogHeader>

        {hasNoSources ? (
          <p className="text-muted-foreground text-sm">
            {elsewhereTotal > 0 && !awaitingHere ? (
              formatElsewhereSourcesNote(elsewhereTotal, { noneHere: true })
            ) : elsewhereUnavailable && !awaitingHere ? (
              ELSEWHERE_UNAVAILABLE_NOTE
            ) : (
              <>
                This item&apos;s stock is in Staging/Unplaced — placement is handled in the staging
                workflow.
                {elsewhereTotal > 0 &&
                  ` ${formatElsewhereSourcesNote(elsewhereTotal, { noneHere: false })}`}
                {elsewhereUnavailable && ` ${ELSEWHERE_UNAVAILABLE_NOTE}`}
              </>
            )}
          </p>
        ) : (
          <div className="space-y-3">
            {/* Where this book is recorded today — context for the decision. */}
            {isBook && bookStorage && <CurrentStorageSummary storage={bookStorage} />}

            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-from`}>From location</Label>
              <Select
                value={fromLocation}
                onValueChange={(v) => {
                  setFromLocation(v);
                  // Moving OUT of the crate the rack pick was switched to: the
                  // switch no longer applies, so the rack the person picked
                  // comes back.
                  if (crateSwitch && v === crateSwitch.crateId) {
                    selectDestination(crateSwitch.rackId);
                    setCrateSwitch(null);
                  }
                  // The inline-create branch is pinned to the SOURCE's
                  // warehouse; a new source may not have one, so drop the
                  // sentinel selection rather than creating somewhere stale.
                  if (toLocation === NEW_LOCATION_SENTINEL) setToLocation('');
                }}
              >
                <SelectTrigger id={`${fieldId}-from`}>
                  <SelectValue placeholder="Select source" />
                </SelectTrigger>
                <SelectContent>
                  {sourceHoldings.map((h) => (
                    <SelectItem key={h.locationId} value={h.locationId}>
                      {h.name} · {h.quantity} avail
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {elsewhereTotal > 0 && (
                <p className="text-muted-foreground text-[12px]">
                  {formatElsewhereSourcesNote(elsewhereTotal, { noneHere: false })}
                </p>
              )}
              {elsewhereUnavailable && (
                <p role="status" className="text-muted-foreground text-[12px]">
                  {ELSEWHERE_UNAVAILABLE_NOTE}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label id={`${fieldId}-to-label`}>
                {isBook ? 'To location (optional — fills in the fields below)' : 'To location'}
              </Label>
              <LocationGridPicker
                labelledBy={`${fieldId}-to-label`}
                options={gridOptions}
                value={toLocation}
                onChange={pickDestination}
                disabledIds={gridDisabledIds}
                quantities={quantitiesHere}
                warehouseNames={warehouseNames}
                firstWarehouseId={fromLoc ? (fromLoc.warehouse_id ?? NO_WAREHOUSE_KEY) : null}
                newAction={!isBook && canCreateHere ? NEW_LOCATION_ACTION : undefined}
              />
              {isBook && selectedOption && (
                <DestinationCrateNote
                  crateColor={selectedOption.crateColor}
                  crateNumber={selectedOption.crateNumber}
                />
              )}
              {crateSwitch && toLocation === crateSwitch.crateId && (
                <p role="status" className="text-warning text-[12px]">
                  {crateOnRackNotice(crateSwitch.crateName)}
                </p>
              )}
              {crossWarehouse && (
                <p className="text-warning text-[12px]">
                  This transfer crosses warehouses. Both warehouses must be in your access scope.
                </p>
              )}
            </div>

            {/* ═══ BOOKS: the four fields ARE the destination, always visible ═══ */}
            {isBook && (
              <BookDestinationFields
                idPrefix="transfer"
                fields={fields}
                onChange={setFields}
                unknownCrateColor={unknownCrateColor}
                problem={newProblem}
              />
            )}

            {/* Inline new rack inputs — non-books, behind "+ New location…". */}
            {isNew && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="transfer-rack-number">
                      Rack number <span className="text-destructive">*</span>
                    </Label>
                    <Input
                      id="transfer-rack-number"
                      placeholder="e.g. A1"
                      value={rackNumber}
                      onChange={(e) => setField('rackNumber')(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="transfer-rack-row">Row (optional)</Label>
                    <Input
                      id="transfer-rack-row"
                      placeholder="e.g. Row 3"
                      value={rackRow}
                      onChange={(e) => setField('rackRow')(e.target.value)}
                    />
                  </div>
                </div>

                {/* The planner's refusal, said where the fields are — so a
                    disabled Transfer button always has a stated reason. */}
                {newProblem && <p className="text-destructive text-xs">{newProblem}</p>}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-quantity`}>Quantity</Label>
              <Input
                id={`${fieldId}-quantity`}
                type="number"
                step="1"
                min="1"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-notes`}>Notes (optional)</Label>
              <Textarea
                id={`${fieldId}-notes`}
                rows={2}
                value={notes}
                maxLength={2000}
                placeholder="Why is this stock moving?"
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
        )}

        {serverError && (
          <p role="alert" className="text-destructive text-[13px]">
            {serverError}
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button
            onClick={submit}
            disabled={
              submitting ||
              hasNoSources ||
              cannotMint ||
              sameAsSource ||
              (isBook || isNew ? !newReady : false)
            }
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Transfer stock'}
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
          void move(pendingConfirm.destination, {
            acknowledged: pendingConfirm.acknowledged,
            acknowledgedRacks: pendingConfirm.acknowledgedRacks,
          });
        }}
        onUseSuggestion={moveIntoSuggestion}
      />
    </Dialog>
  );
}
