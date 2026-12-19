'use client';

import {
  Archive,
  ClipboardCheck,
  ClipboardList,
  Download,
  FolderTree,
  Globe,
  Group,
  Layers,
  Loader2,
  MapPin,
  Printer,
  ShoppingCart,
  Tags as TagsIcon,
  Truck,
  Undo2,
  Ungroup,
  X,
} from 'lucide-react';
import { formatCount } from '@/lib/exports/export-limits';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import {
  GROUP_COPY,
  GROUPING_ERROR_WORDS,
  GROUPING_MAX_ITEMS,
  UNGROUP_COPY,
  type UngroupKind,
} from '@stockpilot/core';

import {
  newRackConfirmContent,
  newRackQuestion,
  rackFieldsFromLabel,
} from '@/components/inventory/new-rack-question';
import { PlacementConfirmDialog } from '@/components/inventory/placement-confirm-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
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
import { tagColor } from '@/components/tags/tag-color';
import { isControlFlow } from '@/lib/control-flow';
import {
  LABELS_URL_FALLBACK_MAX,
  labelsItemsHref,
  labelsSelectionHref,
  writeLabelsSelection,
} from '@/lib/inventory/labels-selection';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import {
  bulkUpdateInventoryAction,
  type BulkInventoryOp,
} from '@/server/actions/inventory';
import {
  bulkSetItemPublicVisibilityAction,
  type ItemPublicVisibility,
} from '@/server/actions/item-visibility';
import { createDraftPosFromItemsAction } from '@/server/actions/purchase-orders';
import { cn } from '@/lib/utils';
import {
  ExportBuilderDialog,
  type ExportBuilderDialogProps,
} from './export-builder/export-builder-dialog';
import { GroupSelectedDialog } from './display-group-dialogs';
import { UngroupSelectedDialog } from './ungroup-selected-dialog';

export interface BulkActionsCategory {
  id: string;
  name: string;
}

export interface BulkActionsSupplier {
  id: string;
  name: string;
}

export interface BulkActionsLocation {
  id: string;
  name: string;
}

export interface BulkActionsTag {
  id: string;
  name: string;
  color: string | null;
}

interface BulkActionsProps {
  selectedIds: string[];
  /** Manager/requester shortcut: drop the checked items into a new order draft
   *  (opens the storefront pre-filled). Rendered only when `canStartOrder`. The
   *  table owns the warehouse resolution + sessionStorage handoff. */
  onStartOrder?: () => void;
  /** Gate for the "Start an order" button: viewer holds orders:request AND the
   *  orders module is enabled. Default false → button hidden. */
  canStartOrder?: boolean;
  categories: BulkActionsCategory[];
  suppliers: BulkActionsSupplier[];
  locations: BulkActionsLocation[];
  /** Org tag list — drives the Add tags / Remove tags dialogs. Optional
      for callers that haven't loaded tags yet (defaults to []). When the
      list is empty both tag entries are still shown but the dialog
      surfaces an empty-state hint pointing at /dashboard/tags. */
  tags?: BulkActionsTag[];
  onClear: () => void;
  /** Whether any of the selected rows is currently archived. Drives the
      "Restore" vs "Archive" affordance. */
  hasArchivedSelection?: boolean;
  /** Whether any selected item's stock is split across >1 rack/crate
      holding (placed_racks.length > 1). Bulk Set rack PHYSICALLY MOVES a
      single-placement item's stock onto the new rack, but a split item is
      left label-only (moving it would be a guess — the op carries no
      fromLocationId). Drives an inline warning in the Set rack dialog
      pointing at Transfer. */
  hasSplitRackSelection?: boolean;
  /** Whether any selected item has stock in warehouses the viewer cannot see
      (0371: `elsewhere_quantity` > 0). Set rack never moves that stock, so
      the dialog says so before the run. */
  hasElsewhereSelection?: boolean;
  /** Push the selected rows into the cycle-count selection and navigate to
      the New cycle count screen. Wired by InventoryTable. */
  onCycleCount: () => void;
  /** Shows the Cycle count action (B42). Pages pass core countStartAllowed
      (the server's assertCountStartFloors as a yes/no), so it is offered only
      to someone who can start a count. Default false → hidden for callers
      that never start counts (rental equipment is never counted). */
  canStartCount?: boolean;
  /** Public-catalog visibility (P3): shows the "Set public visibility" bulk
      action. Pages pass can(ctx, 'public_links:manage'); the server action
      re-asserts. Default false → hidden for older callers. */
  canSetPublicVisibility?: boolean;
  /** Shows Export (B68): the viewer holds items:export, the permission the
      export and its sample answer. Pages pass can(ctx, 'items:export')
      through InventoryTable. Default false → hidden: the export would be
      refused. */
  canExport?: boolean;
  /** Shows Set category, Set supplier, Add tags, Remove tags, Set location,
      Set rack, Archive and Restore (B11 part 4): the viewer holds
      items:update, the one permission the bulk update asks before any of
      them. Pages pass can(ctx, 'items:update') through InventoryTable.
      Default false → hidden: each would be refused. */
  canEditItems?: boolean;
  /** Shows Create draft POs (B11 part 4): the purchase orders module is on
      and the viewer holds purchase_orders:manage and purchase_orders:read,
      which drafting asks. Pages pass it through InventoryTable. Default
      false → hidden: it would be refused. */
  canDraftPos?: boolean;
  /** Threaded straight to ExportBuilderDialog's itemType. inventory-table.tsx
      (the only caller with a Books tab) passes 'book' when showBookFields is
      true; every other caller defaults to 'all'. Without this the Books page's
      bulk export always ran the generic "items" experience — no ISBN/Author/
      Grade/Rack/Crate fields, no catalog layout, "Name" instead of "Title",
      covers off, and an `inventory-` filename slug. */
  itemType?: ExportBuilderDialogProps['itemType'];
  /** Ungroup (owner 2026-10-12, Ungroup anything): the selected records that
      have something to leave this viewer may undo, from the loaded rows (core
      ungroupableItemIds: a display group, a shared SKU, or a size family for
      a viewer who may unlink one). Empty or absent: no Ungroup button. The
      review takes EVERY selected record and says what happens to each,
      including the ones left out and why. */
  ungroupItemIds?: string[];
  /** The grouping each record is shown under on the list (core
      shownUnderByRecord): a record with more than one leaves this one. */
  ungroupShownUnder?: ReadonlyMap<string, UngroupKind>;
  /** Group selected (0400): the selected records (distinct ids) when two or
      more of one item type are selected by a viewer who can edit items (core
      groupingSelectionFacts). Empty or absent: no Group selected button. The
      server decides again on what the viewer can read and edit. */
  groupItemIds?: string[];
  /** Items or Books: the review shows a book's ISBN and never a size. */
  groupingView?: 'items' | 'books';
  /** Add records (same-SKU siblings the review found) to the selection. */
  onAddToSelection?: (ids: string[]) => void;
  /** Called when the review closes after a grouping applied, with the group
   *  the records are in, so the list opens it (design 5; completeness review
   *  C3), and the records the grouping put in it: a list holding every record
   *  turns to the page that draws the header once its rows carry them (B5). */
  onGrouped?: (groupId: string, changedItemIds: readonly string[]) => void;
  /** B5: the address of the list page that draws a group's header, for the
   *  review's "Show it" link (a list paged on the server only). */
  showGroupHref?: (groupId: string) => string;
}

type ActiveDialog =
  | { kind: 'archive' }
  | { kind: 'unarchive' }
  | { kind: 'set_category' }
  | { kind: 'set_supplier' }
  | { kind: 'set_location' }
  | { kind: 'set_rack' }
  | { kind: 'add_tags' }
  | { kind: 'remove_tags' }
  | { kind: 'set_public_visibility' }
  | null;

/** The labels page with no selection; the Print labels link's href until the
 *  selection is stored (pointer down or focus). */
const LABELS_PAGE_HREF = '/dashboard/inventory/labels';

/** A bar action (DESIGN-SPEC 6.21): a 28 px ghost button with 13 px ink-2
 *  words and a 14 px icon; the neutral hover turns it ink. */
const ACTION = 'h-7 px-2 text-[13px] font-normal text-[var(--ed-ink-2)] [&_svg]:size-3.5';

/** "Start an order": the 28 px ink button that leads the bar. */
const START_ORDER = 'h-7 px-2.5 text-[13px] [&_svg]:size-3.5';

/** A caution note inside a bulk dialog: the warning tone on its wash, in both
 *  themes (it was a fixed amber palette with dark-mode overrides). */
const CAUTION_NOTE = 'bg-warning-wash text-warning rounded-md px-3 py-2 text-[12.5px]';

/** Same ids in the same order: a re-render with an equal selection keeps the
 *  stored key instead of writing another one. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((id, i) => id === b[i]));
}

const PUBLIC_VISIBILITY_LABELS: Record<ItemPublicVisibility, string> = {
  internal_only: 'Internal only',
  public: 'Public',
  hidden: 'Hidden',
};

export function BulkActions({
  selectedIds,
  onStartOrder,
  canStartOrder = false,
  categories,
  suppliers,
  locations,
  tags = [],
  onClear,
  hasArchivedSelection,
  hasSplitRackSelection,
  hasElsewhereSelection,
  onCycleCount,
  canStartCount = false,
  canSetPublicVisibility = false,
  canExport = false,
  canEditItems = false,
  canDraftPos = false,
  itemType = 'all',
  ungroupItemIds = [],
  ungroupShownUnder,
  groupItemIds = [],
  groupingView = 'items',
  onAddToSelection,
  onGrouped,
  showGroupHref,
}: BulkActionsProps) {
  const router = useRouter();
  // The sort the list is showing: a selection is exported in that order.
  const listSort = useSearchParams()?.get('sort') || undefined;
  // Group selected reviews the ids it was OPENED with (except when the review
  // itself adds same-SKU records to the selection), and clears the selection
  // on close after a change, like Ungroup.
  const [groupIds, setGroupIds] = React.useState<string[] | null>(null);
  const groupingDone = React.useRef(false);
  // The group a grouping put the records in, and the records it put there,
  // opened on the list on close.
  const grouped = React.useRef<{ id: string; changedItemIds: string[] } | null>(null);
  // Ungroup's dialog reviews the ids it was OPENED with (every selected
  // record, and where each was shown on the list then): a refresh after a
  // change can move the selection under it, and its result must stay on
  // screen until it is closed. The selection is cleared on that close.
  const [ungroupOpen, setUngroupOpen] = React.useState<{
    ids: string[];
    shownUnder: ReadonlyMap<string, UngroupKind>;
  } | null>(null);
  const ungroupDone = React.useRef(false);
  const [dialog, setDialog] = React.useState<ActiveDialog>(null);
  const [busy, setBusy] = React.useState(false);
  const [categoryId, setCategoryId] = React.useState<string>('__none__');
  const [supplierId, setSupplierId] = React.useState<string>('__none__');
  const [locationId, setLocationId] = React.useState<string>('__none__');
  const [rackNumber, setRackNumber] = React.useState<string>('');
  const [rackRow, setRackRow] = React.useState<string>('');
  // The server's "Create new rack 99?" for a Set rack (B16), with the op it was
  // asked about so the answer can send the same one again.
  const [rackQuestion, setRackQuestion] = React.useState<{
    detail: NonNullable<ReturnType<typeof newRackQuestion>>;
    op: BulkInventoryOp;
  } | null>(null);
  // Tag selections are independent per dialog so opening Add → cancel →
  // Remove doesn't carry the previous picks over. Both reset on dialog
  // close.
  const [addTagIds, setAddTagIds] = React.useState<Set<string>>(new Set());
  const [removeTagIds, setRemoveTagIds] = React.useState<Set<string>>(new Set());
  const [publicVisibility, setPublicVisibility] =
    React.useState<ItemPublicVisibility>('internal_only');
  // Inline error surface for the public-visibility dialog (recurring bug
  // pattern #20: modal errors must render IN the modal, not just a toast).
  const [visibilityError, setVisibilityError] = React.useState<string | null>(null);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open/close
    if (dialog?.kind !== 'add_tags') setAddTagIds(new Set());
    if (dialog?.kind !== 'remove_tags') setRemoveTagIds(new Set());
    if (dialog?.kind !== 'set_rack') {
      setRackNumber('');
      setRackRow('');
    }
    if (dialog?.kind !== 'set_public_visibility') {
      setPublicVisibility('internal_only');
      setVisibilityError(null);
    }
  }, [dialog]);

  const count = selectedIds.length;
  const [draftBusy, setDraftBusy] = React.useState(false);

  // The ids travel to the labels page through browser storage, not the URL:
  // a link carrying every selected id was 16,437 bytes for 443 items and Node
  // refused it with 431 before the app ran. The page reads them back and
  // fetches the rows in a POST body (labels-selection.ts).
  //
  // It is still a LINK, so cmd-click, middle-click and "Open in new tab" work
  // as they did when the ids rode in the URL (labels-selection.ts leaves a
  // short-lived copy a new tab can read). The selection is stored and the
  // href set when the pointer goes down on the link or it takes focus, which
  // happens before any click or context menu, so the browser opens the
  // prepared href. `null` href: storage blocked and too many ids for a URL.
  const [labelsTarget, setLabelsTarget] = React.useState<{
    ids: readonly string[];
    href: string | null;
  } | null>(null);
  const labelsReady = labelsTarget !== null && sameIds(labelsTarget.ids, selectedIds);

  function prepareLabels(): string | null {
    if (labelsReady) return labelsTarget.href;
    const key = writeLabelsSelection(selectedIds);
    const href = key
      ? labelsSelectionHref(key)
      : // Storage blocked: a small selection still fits comfortably in a URL.
        selectedIds.length <= LABELS_URL_FALLBACK_MAX
        ? labelsItemsHref(selectedIds)
        : null;
    setLabelsTarget({ ids: selectedIds, href });
    return href;
  }

  function onLabelsClick(e: React.MouseEvent<HTMLAnchorElement>) {
    const href = prepareLabels();
    if (!href) {
      e.preventDefault();
      toast.error(
        `This browser would not keep the selection for the label page. Select ${LABELS_URL_FALLBACK_MAX} items or fewer and try again.`,
      );
      return;
    }
    const plainClick = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
    if (plainClick) {
      // Same tab: client-side navigation, as before.
      e.preventDefault();
      router.push(href);
      return;
    }
    // A modified click opens a new tab or window from the href. If it was not
    // prepared yet (no pointer-down or focus came first), open it directly.
    if (e.currentTarget.getAttribute('href') !== href) {
      e.preventDefault();
      window.open(href, '_blank', 'noopener');
    }
  }
  const [exportOpen, setExportOpen] = React.useState(false);
  // A revoke while the dialog is open (PermissionsRealtime refreshes the page)
  // unmounts it below. Close it too, during render (React's "adjusting state
  // when a prop changes" pattern), or a later grant would bring it back open.
  if (!canExport && exportOpen) setExportOpen(false);
  // The same for an edit dialog (Set, tags, Archive, Restore) when
  // items:update goes. Set public visibility has its own permission.
  if (!canEditItems && dialog !== null && dialog.kind !== 'set_public_visibility') {
    setDialog(null);
  }

  async function createDraftPos() {
    setDraftBusy(true);
    let r: Awaited<ReturnType<typeof createDraftPosFromItemsAction>>;
    try {
      r = await createDraftPosFromItemsAction(selectedIds);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the drafts may have been created.
      toast.error(requestUnconfirmedMessage(e, 'the draft POs were created', 'Purchase orders'));
      return;
    } finally {
      setDraftBusy(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    const {
      createdPoIds,
      skippedNoSupplier,
      skippedNotOrderable,
      supplierFailures,
      supplierCount,
      alreadyOnOpenPo,
    } = r.data;
    const created = createdPoIds.length;
    if (created === 0) {
      toast.error(
        supplierFailures.length > 0
          ? `Couldn't create draft POs for ${supplierFailures.length} supplier${supplierFailures.length === 1 ? '' : 's'}. Try again or pick different items.`
          : "No draft POs were created. Check that the selected items have a default supplier set.",
      );
      return;
    }
    // One draft per supplier, so the suppliers drafted are the suppliers
    // attempted minus the ones that failed: `supplierCount` alone counted a
    // failed supplier as drafted ("Created 1 draft PO across 2 suppliers ·
    // failed: Beta").
    const suppliersDrafted = Math.max(0, supplierCount - supplierFailures.length);
    const parts: string[] = [
      `Created ${created} draft PO${created === 1 ? '' : 's'} across ${suppliersDrafted} supplier${suppliersDrafted === 1 ? '' : 's'}`,
    ];
    if (skippedNoSupplier > 0) {
      parts.push(`${skippedNoSupplier} skipped (no supplier)`);
    }
    // Deleted items and a kit's pre-assembled stock never go on a PO; say how
    // many of the chosen items that was rather than dropping them silently.
    if (skippedNotOrderable > 0) {
      parts.push(`${skippedNotOrderable} skipped (deleted, or a pre-assembled kit)`);
    }
    // The selection is drafted as chosen; say when some of it is already on
    // order so the buyer can remove the duplicates before sending.
    if (alreadyOnOpenPo === null) {
      parts.push("couldn't check which items are already on open POs");
    } else if (alreadyOnOpenPo > 0) {
      parts.push(
        `${alreadyOnOpenPo} ${alreadyOnOpenPo === 1 ? 'was' : 'were'} already on an open PO — review before sending`,
      );
    }
    if (supplierFailures.length > 0) {
      const names = supplierFailures.map((f) => f.supplierName).join(', ');
      parts.push(`failed: ${names}`);
    }
    toast.success(`${parts.join(' · ')}.`);
    onClear();
    router.push('/dashboard/purchase-orders?status=draft');
  }

  async function applyPublicVisibility() {
    setBusy(true);
    setVisibilityError(null);
    let r: Awaited<ReturnType<typeof bulkSetItemPublicVisibilityAction>>;
    try {
      r = await bulkSetItemPublicVisibilityAction({
        itemIds: selectedIds,
        visibility: publicVisibility,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back (offline, a dropped connection).
      setVisibilityError(requestFailedMessage(e, 'set the public visibility'));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      setVisibilityError(r.error.message);
      return;
    }
    toast.success(
      `Set ${r.data.updated} item${r.data.updated === 1 ? '' : 's'} to ${PUBLIC_VISIBILITY_LABELS[publicVisibility]}.`,
    );
    setDialog(null);
    onClear();
    router.refresh();
  }

  // The archive stock-guard block (2026-07-23): when a plain archive is refused
  // because the items still hold stock, we stash the message and offer an
  // explicit "Archive anyway" that re-runs with acknowledgeStock — the silent
  // orphan is dead, but a deliberate archive-with-stock stays one click away.
  const [pendingAckArchive, setPendingAckArchive] = React.useState<string | null>(null);

  async function run(
    op: BulkInventoryOp,
    opts: { acknowledgeStock?: boolean; confirmNewRack?: boolean } = {},
  ) {
    setBusy(true);
    let r: Awaited<ReturnType<typeof bulkUpdateInventoryAction>>;
    try {
      r = await bulkUpdateInventoryAction({
        ids: selectedIds,
        op,
        ...(opts.acknowledgeStock ? { acknowledgeStock: true } : {}),
        ...(opts.confirmNewRack ? { confirmNewRack: true } : {}),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Each of these sets a value, so trying again is safe.
      toast.error(
        requestFailedMessage(
          e,
          op.kind === 'archive'
            ? 'archive the items'
            : op.kind === 'unarchive'
              ? 'restore the items'
              : 'update the items',
        ),
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      // Set rack that would create a rack asks first (B16): nothing was changed.
      if (op.kind === 'set_rack') {
        const question = newRackQuestion(r.error);
        setRackQuestion(question ? { detail: question, op } : null);
        if (question) return;
      }
      // Archive is the only op that raises a validation error, and only the
      // stock guard does — so a validation_error here is unambiguously "still
      // has stock". Offer the override instead of a dead-end toast.
      if (op.kind === 'archive' && r.error.code === 'validation_error' && !opts.acknowledgeStock) {
        setDialog(null);
        setPendingAckArchive(r.error.message);
        return;
      }
      toast.error(r.error.message);
      return;
    }
    // ═══ WHAT SET RACK DID TO THE CRATE LABELS IS PART OF THE RESULT ═══
    // Bulk "Set rack" MOVES stock, so for a book it also reconciles the crate
    // summary — and all three outcomes are invisible in "Updated N items.":
    //   • cleared  — a crate label this op wiped. The operator typed a rack
    //     number and nothing else; they are owed the fact that a second field
    //     changed on those books.
    //   • unchanged — the label did NOT follow the stock (split holdings, a
    //     concurrent re-crate, a failed write, stock that never reached the
    //     rack). Those books still name a crate that may hold none of them,
    //     which is the picker-walks-to-an-empty-crate failure itself.
    //   • changed  — the label was rewritten to a DIFFERENT crate, because the
    //     stock never reached the rack and the summary followed it to whatever
    //     crate still holds it. A human typed that crate; the app replaced it.
    // Same voice, and the same order, as the placement dialogs report
    // crateSyncStale/crateSyncUnplaced: the success stays a success, and what
    // the label did (or didn't) do is a separate warning line.
    // ═══ AND WHETHER THE STOCK ACTUALLY GOT THERE ═══
    // The placement pass is per-holding best-effort: a refused transfer is
    // logged on the SERVER and skipped so the rest of the batch still places.
    // That left the operator with "Updated N items." for a rack their stock
    // never reached — `placed: 0` reads identically to "everything was already
    // on it". The label and the pair ARE set (they typed them; the app does not
    // quietly revert a human instruction), so the honest report is that the
    // label is now ahead of the stock.
    setRackQuestion(null);
    const placeFailed = r.data.placeFailed ?? 0;
    const placeElsewhere = r.data.placeElsewhere ?? 0;
    const cleared = r.data.crateCleared ?? 0;
    const unchanged = r.data.crateUnchanged ?? 0;
    const changed = r.data.crateChanged ?? 0;
    const preserved = r.data.cratePreserved ?? 0;
    const parts = [`Updated ${r.data.ok} item${r.data.ok === 1 ? '' : 's'}.`];
    if (r.data.skipped > 0) {
      parts.push(`Skipped ${r.data.skipped} you don't have write access to.`);
    }
    // `cleared` is now reachable only when a clear was actually performed —
    // which this op, having no way to ask, never does. Kept so a count that
    // does arrive is still spoken rather than dropped.
    if (cleared > 0) {
      parts.push(
        `Cleared the crate label on ${cleared} book${cleared === 1 ? '' : 's'} now on the rack.`,
      );
    }
    toast.success(parts.join(' '));
    if (placeFailed > 0) {
      toast.warning(
        placeFailed === 1
          ? 'One item’s stock did not move onto the rack. Its rack label was still set, so the label is ahead of the stock — move it with Transfer.'
          : `${placeFailed} items’ stock did not move onto the rack. Their rack labels were still set, so the labels are ahead of the stock — move them with Transfer.`,
      );
    }
    // ═══ AND THE STOCK THIS OPERATOR COULD NOT MOVE (0371) ═══
    // Stock in a warehouse the operator does not manage is never moved by
    // Set rack (the server would refuse it), yet the rack label was set. Said
    // on its own line, because it is not a failure and "move it with
    // Transfer" is not something this operator can do there.
    if (placeElsewhere > 0) {
      toast.warning(
        placeElsewhere === 1
          ? 'One item also has stock in warehouses you don’t manage. That stock was not moved, so its rack label is ahead of it.'
          : `${placeElsewhere} items also have stock in warehouses you don’t manage. That stock was not moved, so their rack labels are ahead of it.`,
      );
    }
    if (unchanged > 0) {
      toast.warning(
        unchanged === 1
          ? 'One book’s crate label was left unchanged and may now be wrong — check that book’s details.'
          : `${unchanged} books’ crate labels were left unchanged and may now be wrong — check those books’ details.`,
      );
    }
    if (changed > 0) {
      toast.warning(
        changed === 1
          ? 'One book’s stock did not reach the rack, so its crate label now names the crate that holds it — check that book’s details.'
          : `${changed} books’ stock did not reach the rack, so their crate labels now name the crates that hold them — check those books’ details.`,
      );
    }
    // ═══ AND THE CRATE LABELS IT DELIBERATELY DID NOT CLEAR ═══
    // Set rack has no per-book confirmation, so it never clears a crate label
    // (Maus I, 2026-08-17 — most crates here are label-only, and wiping the
    // label wiped the crate). The stock is on the rack; the label may now be
    // stale, and the operator is told rather than left to find out.
    if (preserved > 0) {
      toast.warning(
        preserved === 1
          ? 'Kept the crate label on one book — Set rack was not asked to clear it, so it may now be wrong. Check that book’s details or place it into its crate.'
          : `Kept the crate label on ${preserved} books — Set rack was not asked to clear them, so they may now be wrong. Check those books’ details or place them into their crates.`,
      );
    }
    // ═══ AND WHETHER EVERY ITEM WAS WRITTEN ═══
    // A bulk op writes 100 items at a time and stops at the first failed
    // batch; the ones before it committed. The selection is KEPT so that
    // running the same action again finishes the rest (the write is the same
    // value for every item, so repeating it on the done ones is harmless).
    const failed = r.data.failed ?? 0;
    setDialog(null);
    if (failed > 0) {
      toast.warning(
        failed === 1
          ? 'One item was not updated because of an error. Run it again on the same selection to finish.'
          : `${failed} items were not updated because of an error. Run it again on the same selection to finish.`,
      );
    } else {
      onClear();
    }
    router.refresh();
  }

  return (
    <>
      {/* The bar (DESIGN-SPEC 6.21): a card strip in the toolbar's place,
          28 px ghost actions with 14 px icons, the ink "Start an order", a
          danger-toned Archive and Clear at the far end. 4 px between actions
          on a mouse; 8 px below sm and on coarse pointers, where each action
          grows a 44 px touch area and a later one paints over its
          neighbour's edge (the Button's touch rule). */}
      <div
        className="border-border bg-card flex min-h-9 flex-wrap items-center gap-1 rounded-lg border px-3 py-1 pointer-coarse:gap-2 max-sm:gap-2 max-sm:py-2"
        data-glass="selbar"
      >
        {/* Leading checked box — the bar swaps in over the toolbar when rows
            are selected, so this sits right where the user's attention is.
            Mirrors the table's header select-all: one click unselects
            everything (same as the Clear button at the far end). The same
            shared Checkbox as the rows'. */}
        <Checkbox
          checked
          title="Unselect all"
          label={`Unselect all ${formatCount(count)} selected item${count === 1 ? '' : 's'}`}
          onCheckedChange={() => onClear()}
          className="mr-1"
        />
        <span className="text-foreground mr-1 font-mono text-[12.5px] tabular-nums">
          {formatCount(count)} selected
        </span>

        {canStartOrder && onStartOrder ? (
          // Primary workflow, so it leads the bar and carries the ink
          // treatment rather than the quiet look of the edit actions. Drops
          // the checked items into a new order draft.
          <Button type="button" size="sm" onClick={onStartOrder} className={START_ORDER}>
            <ShoppingCart aria-hidden strokeWidth={1.6} /> Start an order
          </Button>
        ) : null}

        <Button asChild variant="ghost" size="sm" className={ACTION}>
          <a
            href={labelsReady && labelsTarget.href ? labelsTarget.href : LABELS_PAGE_HREF}
            onPointerDown={() => void prepareLabels()}
            onFocus={() => void prepareLabels()}
            onClick={onLabelsClick}
          >
            <Printer aria-hidden strokeWidth={1.6} /> Print labels
          </a>
        </Button>

        {canExport ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={() => setExportOpen(true)}
          >
            <Download aria-hidden strokeWidth={1.6} /> Export
          </Button>
        ) : null}

        {canStartCount ? (
          <Button type="button" variant="ghost" size="sm" className={ACTION} onClick={onCycleCount}>
            <ClipboardCheck aria-hidden strokeWidth={1.6} /> Cycle count
          </Button>
        ) : null}

        {groupItemIds.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={() => {
              // One review takes at most 100 records, as on the phone.
              if (new Set(groupItemIds).size > GROUPING_MAX_ITEMS) {
                toast.error(GROUPING_ERROR_WORDS.groupTooMany);
                return;
              }
              groupingDone.current = false;
              grouped.current = null;
              setGroupIds([...groupItemIds]);
            }}
            title="Show the selected records together as one group (stock, charters and SKUs stay as they are)"
          >
            <Group aria-hidden strokeWidth={1.6} /> {GROUP_COPY.bulkAction}
          </Button>
        ) : null}

        {ungroupItemIds.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={() => {
              const ids = [...new Set(selectedIds)];
              // One review takes at most 100 records: said here, as on the
              // phone, never by a review that opens only to refuse.
              if (ids.length > GROUPING_MAX_ITEMS) {
                toast.error(GROUPING_ERROR_WORDS.tooMany);
                return;
              }
              ungroupDone.current = false;
              setUngroupOpen({ ids, shownUnder: new Map(ungroupShownUnder ?? []) });
            }}
            title="Take each selected record out of the grouping it shows under: its group, a shared SKU or its size family"
          >
            <Ungroup aria-hidden strokeWidth={1.6} /> {UNGROUP_COPY.bulkAction}
          </Button>
        ) : null}

        {canEditItems ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'set_category' })}
            >
              <FolderTree aria-hidden strokeWidth={1.6} /> Set category
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'set_supplier' })}
            >
              <Truck aria-hidden strokeWidth={1.6} /> Set supplier
            </Button>
          </>
        ) : null}

        {canSetPublicVisibility && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={() => setDialog({ kind: 'set_public_visibility' })}
          >
            <Globe aria-hidden strokeWidth={1.6} /> Set public visibility
          </Button>
        )}

        {canEditItems ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'add_tags' })}
            >
              <TagsIcon aria-hidden strokeWidth={1.6} /> Add tags
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'remove_tags' })}
            >
              <TagsIcon aria-hidden strokeWidth={1.6} /> Remove tags
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'set_location' })}
            >
              <MapPin aria-hidden strokeWidth={1.6} /> Set location
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={ACTION}
              onClick={() => setDialog({ kind: 'set_rack' })}
            >
              <Layers aria-hidden strokeWidth={1.6} /> Set rack
            </Button>
          </>
        ) : null}

        {canDraftPos ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={createDraftPos}
            disabled={draftBusy}
          >
            {draftBusy ? (
              <Loader2 aria-hidden className="animate-spin" />
            ) : (
              <ClipboardList aria-hidden strokeWidth={1.6} />
            )}{' '}
            Create draft POs
          </Button>
        ) : null}

        {!canEditItems ? null : hasArchivedSelection ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ACTION}
            onClick={() => setDialog({ kind: 'unarchive' })}
          >
            <Undo2 aria-hidden strokeWidth={1.6} /> Restore
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(ACTION, 'text-destructive hover:text-destructive')}
            onClick={() => setDialog({ kind: 'archive' })}
          >
            <Archive aria-hidden strokeWidth={1.6} /> Archive
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(ACTION, 'text-muted-foreground ml-auto')}
          onClick={onClear}
        >
          <X aria-hidden strokeWidth={1.6} /> Clear
        </Button>
      </div>

      {groupIds ? (
        <GroupSelectedDialog
          open
          itemIds={groupIds}
          view={groupingView}
          onAddToSelection={
            onAddToSelection
              ? (ids) => {
                  onAddToSelection(ids);
                  setGroupIds((cur) => [...new Set([...(cur ?? []), ...ids])]);
                }
              : undefined
          }
          showGroupHref={showGroupHref}
          onDone={(o) => {
            if (o.outcome === 'applied') {
              groupingDone.current = true;
              const id = o.group?.id ?? null;
              grouped.current = id
                ? {
                    id,
                    changedItemIds: o.changes
                      .filter((c) => c.toGroupId === id)
                      .map((c) => c.itemId),
                  }
                : null;
              router.refresh();
            }
          }}
          onOpenChange={(v) => {
            if (v) return;
            setGroupIds(null);
            if (groupingDone.current) {
              groupingDone.current = false;
              onClear();
              const g = grouped.current;
              if (g) onGrouped?.(g.id, g.changedItemIds);
              grouped.current = null;
            }
          }}
        />
      ) : null}

      {ungroupOpen ? (
        <UngroupSelectedDialog
          open
          itemIds={ungroupOpen.ids}
          view={groupingView}
          shownUnder={ungroupOpen.shownUnder}
          onDone={(o) => {
            // Clear the ticks on close only when something changed or a step
            // applied; after a lost answer they stay for another try.
            if (o.parts.some((p) => p.changedItemIds.length > 0 || p.status === 'applied'))
              ungroupDone.current = true;
            router.refresh();
          }}
          onOpenChange={(v) => {
            if (v) return;
            setUngroupOpen(null);
            if (ungroupDone.current) {
              ungroupDone.current = false;
              onClear();
            }
          }}
        />
      ) : null}

      {canExport ? (
        <ExportBuilderDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          scope="selected"
          itemType={itemType}
          selectedIds={selectedIds}
          filters={listSort ? { sort: listSort } : undefined}
          rowCountHint={selectedIds.length}
        />
      ) : null}

      {/* Archive confirmation */}
      <DestructiveConfirm
        open={dialog?.kind === 'archive'}
        onOpenChange={(v) => {
          if (!v) setDialog(null);
        }}
        title={`Archive ${count} item${count === 1 ? '' : 's'}?`}
        description="Archived items are hidden from the default view but keep their history. You can restore them later by switching the view to Archived."
        confirmLabel="Archive"
        pending={busy}
        onConfirm={() => run({ kind: 'archive' })}
      />

      {/* Archive-with-stock override: shown only after the guard refuses. */}
      <Dialog
        open={pendingAckArchive !== null}
        onOpenChange={(v) => (v ? null : setPendingAckArchive(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive with stock still on hand?</DialogTitle>
            <DialogDescription>{pendingAckArchive}</DialogDescription>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">
            Archiving hides {count === 1 ? 'this item' : 'these items'} from the active view but keeps
            the stock on record — it stays counted in valuation until you remove it. Remove the
            stock first if you want it off the count.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPendingAckArchive(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setPendingAckArchive(null);
                void run({ kind: 'archive' }, { acknowledgeStock: true });
              }}
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Archive anyway'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Restore confirmation */}
      <Dialog
        open={dialog?.kind === 'unarchive'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore {count} item{count === 1 ? '' : 's'}?</DialogTitle>
            <DialogDescription>
              This sets every selected item's status back to Active.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDialog(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() => run({ kind: 'unarchive' })}
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Restore'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Set category */}
      <Dialog
        open={dialog?.kind === 'set_category'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set category on {count} item{count === 1 ? '' : 's'}</DialogTitle>
            <DialogDescription>
              Choose a category to apply to every selected item, or pick
              "No category" to clear it.
            </DialogDescription>
          </DialogHeader>
          <Select value={categoryId} onValueChange={setCategoryId}>
            <SelectTrigger>
              <SelectValue placeholder="Pick category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No category</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDialog(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                run({
                  kind: 'set_category',
                  categoryId: categoryId === '__none__' ? null : categoryId,
                })
              }
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Set location (primary_location_id) */}
      <Dialog
        open={dialog?.kind === 'set_location'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set location on {count} item{count === 1 ? '' : 's'}</DialogTitle>
            <DialogDescription>
              Set the primary stocking location for every selected item, or
              pick "No location" to clear it. This does not move on-hand
              stock between warehouses.
            </DialogDescription>
          </DialogHeader>
          <Select value={locationId} onValueChange={setLocationId}>
            <SelectTrigger>
              <SelectValue placeholder="Pick location" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No location</SelectItem>
              {locations.map((l) => (
                <SelectItem key={l.id} value={l.id}>
                  {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDialog(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                run({
                  kind: 'set_location',
                  locationId: locationId === '__none__' ? null : locationId,
                })
              }
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Set rack */}
      <Dialog
        open={dialog?.kind === 'set_rack'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set rack on {count} item{count === 1 ? '' : 's'}</DialogTitle>
            <DialogDescription>
              Relabels every selected item with the same rack (e.g.{' '}
              <span className="font-mono">38-A</span>) and moves its stock
              onto that rack — for items that are staged, unplaced, or
              already on a single rack/crate. Items with stock on more than
              one rack are relabeled only; use Transfer to move those.
              Leave both fields empty to clear the rack.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-rack-number">Rack number</Label>
              <Input
                id="bulk-rack-number"
                placeholder="38"
                inputMode="numeric"
                value={rackNumber}
                onChange={(e) => setRackNumber(e.target.value.replace(/[^0-9]/g, ''))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bulk-rack-row">Rack row</Label>
              <Input
                id="bulk-rack-row"
                placeholder="A"
                maxLength={4}
                value={rackRow}
                onChange={(e) =>
                  setRackRow(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                }
              />
            </div>
          </div>
          {hasSplitRackSelection && (
            <p className={CAUTION_NOTE}>
              Some selected items have stock split across multiple racks. Set
              rack updates their label only — to physically move stock, use
              Transfer.
            </p>
          )}
          {hasElsewhereSelection && (
            <p className={CAUTION_NOTE}>
              Some selected items also have stock in warehouses you don&apos;t
              manage. Set rack does not move that stock.
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDialog(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                run({
                  kind: 'set_rack',
                  rackNumber: rackNumber.trim() || null,
                  rackRow: rackRow.trim().toUpperCase() || null,
                })
              }
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add tags */}
      <TagsDialog
        kind="add"
        open={dialog?.kind === 'add_tags'}
        onClose={() => setDialog(null)}
        tags={tags}
        selected={addTagIds}
        onChange={setAddTagIds}
        count={count}
        busy={busy}
        onApply={() =>
          run({ kind: 'add_tags', tagIds: [...addTagIds] })
        }
      />

      {/* Remove tags */}
      <TagsDialog
        kind="remove"
        open={dialog?.kind === 'remove_tags'}
        onClose={() => setDialog(null)}
        tags={tags}
        selected={removeTagIds}
        onChange={setRemoveTagIds}
        count={count}
        busy={busy}
        onApply={() =>
          run({ kind: 'remove_tags', tagIds: [...removeTagIds] })
        }
      />

      {/* Set supplier */}
      <Dialog
        open={dialog?.kind === 'set_supplier'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set supplier on {count} item{count === 1 ? '' : 's'}</DialogTitle>
            <DialogDescription>
              Choose a supplier to apply, or pick "No supplier" to clear it.
            </DialogDescription>
          </DialogHeader>
          <Select value={supplierId} onValueChange={setSupplierId}>
            <SelectTrigger>
              <SelectValue placeholder="Pick supplier" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No supplier</SelectItem>
              {suppliers.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDialog(null)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() =>
                run({
                  kind: 'set_supplier',
                  supplierId: supplierId === '__none__' ? null : supplierId,
                })
              }
              disabled={busy}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Set public visibility (P3 public-catalog controls) */}
      <Dialog
        open={dialog?.kind === 'set_public_visibility'}
        onOpenChange={(v) => (v ? null : setDialog(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Set public visibility on {count} item{count === 1 ? '' : 's'}
            </DialogTitle>
            <DialogDescription>
              Controls how these items can appear on public request links.
              &lsquo;Hidden&rsquo; beats everything — the item never appears publicly, even
              when hand-picked on a link. &lsquo;Public&rsquo; still requires the item&apos;s
              category to be public and a link that includes the public pool. Per-link
              curation lives in Settings → Public request links.
            </DialogDescription>
          </DialogHeader>
          <Select
            value={publicVisibility}
            onValueChange={(v) => setPublicVisibility(v as ItemPublicVisibility)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="internal_only">Internal only</SelectItem>
              <SelectItem value="public">Public</SelectItem>
              <SelectItem value="hidden">Hidden</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[12.5px]">
            Set {count} item{count === 1 ? '' : 's'} to{' '}
            <span className="text-foreground font-medium">
              {PUBLIC_VISIBILITY_LABELS[publicVisibility]}
            </span>
            .
          </p>
          {visibilityError && (
            <p role="alert" className="bg-destructive-wash text-destructive rounded-md px-3 py-2 text-[12.5px]">
              {visibilityError}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={applyPublicVisibility} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* "Create new rack 99?" (B16): the same dialog and words as New item. */}
      <PlacementConfirmDialog
        open={rackQuestion !== null}
        content={rackQuestion ? newRackConfirmContent(rackQuestion.detail) : null}
        submitting={busy}
        onCancel={() => setRackQuestion(null)}
        onConfirm={() => {
          if (rackQuestion) void run(rackQuestion.op, { confirmNewRack: true });
        }}
        onUseSuggestion={(label) => {
          // Set the rack boxes to the existing rack and apply it.
          const rack = rackFieldsFromLabel(label);
          setRackNumber(rack.number);
          setRackRow(rack.row);
          void run({
            kind: 'set_rack',
            rackNumber: rack.number.trim() || null,
            rackRow: rack.row.trim().toUpperCase() || null,
          });
        }}
      />
    </>
  );
}

function TagsDialog({
  kind,
  open,
  onClose,
  tags,
  selected,
  onChange,
  count,
  busy,
  onApply,
}: {
  kind: 'add' | 'remove';
  open: boolean;
  onClose: () => void;
  tags: BulkActionsTag[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  count: number;
  busy: boolean;
  onApply: () => void;
}) {
  const isAdd = kind === 'add';
  const title = isAdd ? 'Add tags' : 'Remove tags';
  const desc = isAdd
    ? `Pick one or more tags to apply to ${count} item${count === 1 ? '' : 's'}. Tags already on a row are left alone.`
    : `Pick one or more tags to remove from ${count} item${count === 1 ? '' : 's'}. Items without those tags are unaffected.`;

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (v ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {title} on {count} item{count === 1 ? '' : 's'}
          </DialogTitle>
          <DialogDescription>{desc}</DialogDescription>
        </DialogHeader>
        {tags.length === 0 ? (
          <p className="border-border bg-sunk text-muted-foreground rounded-md border px-3 py-3 text-[12.5px]">
            No tags exist yet — create some on the{' '}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full page load, as before; the rule matches every /dashboard address since app/(unmatched) has a catch-all there (B17) */}
            <a className="underline" href="/dashboard/tags">
              Tags page
            </a>
            .
          </p>
        ) : (
          <div className="-mx-1 max-h-[260px] overflow-y-auto px-1">
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => {
                const on = selected.has(t.id);
                // The stored colour only in the #rrggbb form the app writes (docket T14).
                const swatch = tagColor(t.color);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggle(t.id)}
                    aria-pressed={on}
                    className={
                      on
                        ? 'inline-flex items-center gap-1.5 rounded-full border border-transparent px-2.5 py-1 text-[12px] text-white shadow-sm transition-colors'
                        : 'inline-flex items-center gap-1.5 rounded-full border border-[var(--ed-line-strong)] bg-card px-2.5 py-1 text-[12.5px] text-foreground transition-colors hover:bg-muted'
                    }
                    style={on ? { backgroundColor: swatch } : undefined}
                  >
                    <span
                      aria-hidden
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: on ? 'rgba(255,255,255,0.85)' : swatch }}
                    />
                    {t.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={onApply} disabled={busy || selected.size === 0}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
