import * as ImagePicker from 'expo-image-picker';
import { useNetworkState } from 'expo-network';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Boxes,
  Camera,
  ChevronLeft,
  ClipboardCheck,
  Edit3,
  History,
  Minus,
  PackageMinus,
  Plus,
  RotateCcw,
  Wrench,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  can,
  checkManualStockReason,
  collectLegacyRefIdsByKind,
  COUNT_THIS_ITEM_LABEL,
  countStartAllowed,
  DISPLAY_GROUP_FALLBACK_NAME,
  formatCycleCountNumber,
  isCountableItem,
  isUuid,
  formatOrderNumber,
  GROUP_COPY,
  GROUPING_ERROR_WORDS,
  legacyOrderRefId,
  purchaseOrderIdsShown,
  randomRequestUuid,
  readDisplayStorage,
  reasonWithoutRefLabel,
  removeBodyFor,
  resolveMovementRefReason,
  sharedSkuNoteCopy,
  UNGROUP_COPY,
  type DisplayGroupRef,
  type ItemElsewhere,
  type RackHoldingLike,
  type Role,
} from '@stockpilot/core';

import { ExceptionRecountSheet } from '@/components/exception-recount-sheet';
import {
  ItemVerificationCard,
  MIN_TAP,
  useItemVerification,
} from '@/components/item-verification-card';
import { MoveStockModal } from '@/components/move-stock-modal';
import { PhotoViewer } from '@/components/photo-viewer';
import { RemoveFromRackModal } from '@/components/remove-from-rack-modal';
import {
  chosenStockReason,
  EMPTY_STOCK_REASON,
  OpenPurchaseOrderNotice,
  StockReasonFields,
  type StockReasonDraft,
} from '@/components/stock-reason-fields';
import { AdjustSheetFrame } from '@/components/adjust-sheet-frame';
import { Button } from '@/components/ui/button';
import { CachedImage } from '@/components/ui/cached-image';
import { Card, Hair } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import {
  GLASS_SHEET_CARD,
  GLASS_SHEET_PADDING,
  glassFieldBox,
  glassFieldInput,
  glassFieldLabel,
  glassScrim,
  glassSegLabel,
  glassSegment,
  glassSegTrack,
  glassTintedStep,
  glassTintedStepLabel,
} from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GLASS_ITEM,
  GlassItemFigures,
  glassItemStyles,
  sentenceCase,
} from '@/components/ui/glass/screens/item';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { PHOTO_BACKGROUND, pillTone, type PillStatus } from '@/components/ui/tones';
import { api } from '@/lib/api';
import { ARCHIVE_COPY, archiveItemRequest, stockGuardRefused } from '@/lib/item-archive-action';
import { useAuth } from '@/lib/auth-context';
import { showWriteCta, showWriteCtaForRole } from '@/lib/cta-gating';
import { canMintPlacementDestination } from '@/lib/move-stock-form';
import { useEnabledModules } from '@/lib/enabled-modules';
import { isOfflineState } from '@/lib/exceptions-api';
import { canOpenCountScreen } from '@/lib/verification-api';
import { useOrg } from '@/lib/use-org';
import { waitForWorkspace } from '@/lib/item-workspace-wait';
import { workspaceLoadingNow } from '@/lib/use-workspace';
import { signItemImage } from '@/lib/image-cache';
import { uploadItemPhoto, type ItemPhotoPlacement } from '@/lib/item-photo-upload';
import { ADJUST_STOCK_KIND, describeQueuedChanges } from '@/lib/adjust-outbox';
import { cycleCountSync, useSyncStatus } from '@/lib/cycle-count-sync';
import {
  submitItemAdjust,
  type ItemAdjustOutcome,
  type StockReasonChoice,
} from '@/lib/item-adjust';
import { enqueue, pendingAdjustFor } from '@/lib/queue';
import { isOnline, syncNow } from '@/lib/sync';
import {
  describeGroupingError,
  notifyDisplayGroupsChanged,
  onDisplayGroupsChanged,
  postGrouping,
  readItemDisplayGroup,
} from '@/lib/display-groups';
import {
  confirmOneMessage,
  describeUngroupError,
  doneOneMessage,
  postUngroup,
  readSkuSiblingCount,
  singleUngroupBody,
} from '@/lib/ungroup';
import {
  unconfirmedStock,
  useUnconfirmedStock,
  type UnconfirmedStock,
} from '@/lib/unconfirmed-stock';
import {
  MOVEMENT_SHADOWED_AUDIT_EVENTS,
  auditCapFor,
  formatRelativeTime,
  humanizeFieldName,
  mergeItemActivity,
  type ActivityEntry,
  type AuditCardModel,
} from '@/lib/item-activity';
import {
  collectReceiptLineIds,
  formatMovementRoute,
  movementAmount,
  movementNoteEditable,
  movementNotesForDisplay,
  movementReasonLabel,
  receiptLineSummary,
} from '@/lib/movement-display';
import {
  attachReferenceLabels,
  collectReferenceIdsByType,
  mergeReferenceLabelMaps,
  referenceRoute,
  referenceTypeLabel,
} from '@/lib/movement-references';
import {
  MOVEMENT_NOTE_MAX,
  applyNoteToMovements,
  normalizeMovementNote,
} from '@/lib/movement-note';
import { readItemElsewhere } from '@/lib/holdings-elsewhere';
import { buildPlacementRows, elsewhereUnavailableNote } from '@/lib/placement-rows';
import {
  SERIAL_STATUSES,
  SERIAL_STATUS_LABELS,
  type SerialStatus,
  canDeleteSerial,
  formatSerialDate,
  isSerialStatus,
  serialSourceLabel,
  validateSerialInput,
} from '@/lib/serials';
import { addItemSerials, changeSerialStatus, deleteSerial } from '@/lib/serials-api';
import { fontScaleKey, shouldStackItemTabs, shouldStackRow } from '@/lib/dynamic-type-layout';
import { actorText, isRowPersonDeleted } from '@/lib/deleted-user-labels';
import { supabase } from '@/lib/supabase';
import { FONT, SHADOW, TYPE_CEILING, capTo } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useRole } from '@/lib/use-role';
import { useTheme } from '@/lib/use-theme';
import { useHoldUpdatePrompt, whileUpdatePromptHeld } from '@/lib/update-prompt-holds';
import { webLink } from '@/lib/web-links';

interface Item {
  id: string;
  organization_id: string;
  warehouse_id: string | null;
  tracking_type: string;
  name: string;
  sku: string;
  barcode: string | null;
  description: string | null;
  quantity_on_hand: number;
  reorder_point: number;
  reorder_quantity: number;
  unit_cost: number;
  retail_price: number;
  unit_of_measure: string;
  status: string;
  /** True only when the SYSTEM auto-archived this item on zero stock
   *  (migration 0266), as opposed to a human archiving it — drives the
   *  "Auto-archived" badge shown alongside the Archived badge. */
  auto_archived: boolean;
  /** True while a PO-created item is awaiting its FIRST receipt (migration
   *  0277; a DB trigger clears it the moment any stock arrives). Such items
   *  are hidden from the default Items/Books lists — this detail screen is
   *  reachable via the Expected filter, scan, or search, so it shows an
   *  "Expected — awaiting first receipt" badge for instant context. */
  awaiting_first_receipt: boolean;
  category_id: string | null;
  category_name: string | null;
  supplier_name: string | null;
  location_name: string | null;
  warehouse_name: string | null;
  bin_location: string | null;
  charter_name: string | null;
  item_type: string | null;
  /**
   * The rack SUMMARY as the PAIR it is stored as, never as a rendered label.
   * The location card needs it in two different alphabets — "38 · A" for a
   * human, "38-A" to compare against a `locations.name` — and holding only the
   * rendered one is what made the RACK row vanish for almost every item
   * (see src/lib/placement-rows.ts). Carrying the pair lets each spelling be
   * derived from the source instead of from the other.
   */
  rack_number: string | null;
  rack_row: string | null;
  /** Legacy single free-text rack label; used only when the pair is empty. */
  legacy_rack_label: string | null;
  crate_color: string | null;
  crate_number: string | null;
  grade: string | null;
  imageUrl: string | null;
  /** Rack/crate HOLDINGS (item_stock_levels, qty > 0) — WHERE THE STOCK IS,
   *  as opposed to `rack_label` above, which is what the item's custom_fields
   *  REMEMBER. The two diverge after a put-away into a position-less crate
   *  (mig 0335 preserves the rack keys on purpose), and this screen used to
   *  show only the remembered one — and to SUPPRESS `bin_location` behind it,
   *  so it hid the correct label to print the stale one. Carries
   *  `locations.kind`, without which the crate rule cannot fire. */
  rackHoldings: RackHoldingLike[];
  /** Rental equipment and kits are never counted (0369 D8): "Count this
   *  item" is not offered for them (F1-2). */
  is_rental: boolean;
  is_bundle: boolean;
  /** A product-family member (sports group_id set): it keeps its SKU on an
   *  Ungroup (family_member_sku, 0399). */
  group_id: string | null;
  /** Since 0371 `rackHoldings` are only the holdings this member can SEE (a
   *  staff member or viewer: their own warehouses, plus locations with no
   *  warehouse). This is the rest, as totals from item_holdings_elsewhere:
   *  'none' for a manager (no call is made), 'unavailable' when the read
   *  failed, which the location card says rather than hiding. */
  elsewhere: ItemElsewhere;
}

interface MovementRow {
  id: string;
  movement_type: string;
  quantity_change: number;
  previous_quantity: number;
  new_quantity: number;
  /** Physical qty moved by a net-zero transfer (mig 0231). quantity_change is
      ALWAYS 0 for transfers (ledger sums to on-hand) — render THIS for them.
      null on pre-0231 rows and non-transfer movements. */
  moved_quantity: number | null;
  /** Movement/Activity P5: pre-0231 'receipt_line' rows are pre-resolved here
   *  (in `fetchMovementsPage`, via the receipt→PO batched lookup) to
   *  'PO {number}' when resolvable, else the masked 'PO receipt' fallback —
   *  the raw 'receipt_line' sentinel and the receipt uuid never reach this
   *  field. Every other row carries its raw `stock_movements.reason`
   *  verbatim (new receipt rows already write 'PO {number}' directly). */
  reason: string | null;
  /** User-entered free-text notes (web parity: rendered as its OWN line,
   *  never silently dropped in favor of `reason`). Pre-0231 'receipt_line'
   *  rows stash an internal receipt uuid here — not real user text — but
   *  those rows are historical only; see movement-display.ts. */
  notes: string | null;
  /**
   * Whether this row's note is user-editable. false for pre-0231
   * 'receipt_line' rows — their `notes` holds a machine receipt reference the
   * RPC refuses to overwrite (errcode 22023). Computed from the RAW reason in
   * `fetchMovementsPage` before it's resolved to a 'PO {number}' display
   * string; mirrors the web's per-event `noteEditable`.
   */
  note_editable: boolean;
  created_at: string;
  actor: { full_name: string | null; email: string | null } | null;
  /** The actor deleted their account (0393: user_id null and stamped). */
  actor_deleted?: boolean;
  /**
   * The kind of record that CAUSED this movement (order_request |
   * cycle_count | return | bundle — the only values any writer ever sets on
   * stock_movements, per Unit 1's verification). null for movements with no
   * source record (manual adjust/remove/transfer). Feeds the
   * reference_type → route/label resolver in `@/lib/movement-references`.
   */
  reference_type: string | null;
  reference_id: string | null;
  from_location_id: string | null;
  to_location_id: string | null;
  /**
   * Server-resolved human label for `reference_id` (order number, return
   * number, bundle name) — resolved in loadMovements via one batched query
   * per type, mirroring the web's ActivityService.forItem resolvers. null
   * when there's no cheap number for the type (cycle_count has none) or the
   * lookup found nothing — the card then falls back to referenceTypeLabel().
   */
  reference_label: string | null;
  /**
   * Movement/Activity P1 review follow-up (web parity): display names for
   * `from_location_id`/`to_location_id`, resolved in `fetchMovementsPage` via
   * one batched `.in()` query on `locations` (same pattern as the other
   * reference resolvers below). null whenever the row has no location on
   * that side, OR the id didn't resolve (location since deleted/unknown) —
   * `formatMovementRoute` (movement-display.ts) turns these into the "A → B"
   * / "→ B" / "A →" route line and MovementCard omits the line entirely when
   * both are null, mirroring the web's `ActivityFeed` route logic exactly.
   */
  from_location_name: string | null;
  to_location_name: string | null;
}

/**
 * Raw `audit_logs` row for the Activity tab (Movement/Activity P4). Actor is
 * embedded via the same `user_profiles!user_id` FK join used everywhere else
 * in this screen (stock_movements' actor, admin/audit.tsx) rather than a
 * separate profile-batch lookup — audit_logs.user_id points at the same
 * table, so one query gets both the event and its actor.
 */
interface AuditRow {
  id: string;
  event: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
  actor: { full_name: string | null; email: string | null } | null;
  /** The actor deleted their account (0393: user_id null and stamped). */
  actor_deleted?: boolean;
}

const TYPE_LABEL: Record<string, string> = {
  add: 'Added',
  remove: 'Removed',
  adjust: 'Adjusted',
  transfer: 'Transferred',
  receive_po: 'Received',
  return: 'Returned',
  damage: 'Damaged',
  loss: 'Lost',
  correction: 'Corrected',
  initial: 'Initialized',
};

type TabId = 'overview' | 'movements' | 'activity';

/** Page size for the Movements tab's own paginated `stock_movements` query
 *  (SerialsCard "Load more" pattern) — preserves the tab's original
 *  first-load size of 50 rows. */
const MOVEMENTS_PAGE_SIZE = 50;

/** Page size for the Activity tab's movements half — mirrors forItem's
 *  default `limit=30`. The audits half uses `auditCapFor(30)` (=15), the
 *  SAME ratio ActivityService.forItem derives server-side, so accumulating
 *  pages via "Load more" preserves the "movements never starved by audits"
 *  guarantee even as a fetch window rather than a one-shot limit. */
const ACTIVITY_MOVEMENTS_PAGE_SIZE = 30;
const ACTIVITY_AUDITS_PAGE_SIZE = auditCapFor(ACTIVITY_MOVEMENTS_PAGE_SIZE);

// Reference-label batch resolvers (Unit 3, mirrors web's
// ActivityService.forItem: resolveOrderNumbers / resolveReturnNumbers /
// resolveBundleNames). Mobile has no server "service" layer — these run
// directly against the Supabase client, same convention as every other read
// in this screen. cycle_count joined them once counts had a display number
// (server 0358, CC-000042); a count whose number cannot be read keeps the
// generic `referenceTypeLabel('cycle_count')` and stays tappable via
// `referenceRoute`.
//
// The merge (combine the 3 maps below into one) and attach (stitch the
// merged map onto each movement row) steps are deliberately NOT done here —
// they're pure and dependency-injected in `@/lib/movement-references`
// (`mergeReferenceLabelMaps` / `attachReferenceLabels`) so they're unit
// tested without mocking Supabase. Only the actual `.in()` network calls
// stay in this screen.

async function resolveOrderNumbers(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data } = await supabase
    .from('order_requests')
    .select('id, order_number')
    .eq('organization_id', orgId)
    // in-list-bound: reference ids from ONE page of movements (50) or activity (30 + 15)
    .in('id', ids);
  for (const r of (data ?? []) as { id: string; order_number: number | null }[]) {
    const n = formatOrderNumber(r.order_number);
    if (n) map.set(r.id, n);
  }
  return map;
}

async function resolveReturnNumbers(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data } = await supabase
    .from('returns')
    .select('id, return_number')
    .eq('organization_id', orgId)
    // in-list-bound: reference ids from ONE page of movements (50) or activity (30 + 15)
    .in('id', ids);
  for (const r of (data ?? []) as { id: string; return_number: string | null }[]) {
    if (r.return_number) map.set(r.id, r.return_number);
  }
  return map;
}

async function resolveCycleCountNumbers(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data } = await supabase
    .from('cycle_counts')
    .select('id, count_number')
    .eq('organization_id', orgId)
    // in-list-bound: reference ids from ONE page of movements (50) or activity (30 + 15)
    .in('id', ids);
  for (const r of (data ?? []) as { id: string; count_number: number | null }[]) {
    const n = formatCycleCountNumber(r.count_number);
    if (n) map.set(r.id, n);
  }
  return map;
}

async function resolveBundleNames(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data } = await supabase
    .from('bundles')
    .select('id, name')
    .eq('organization_id', orgId)
    // in-list-bound: reference ids from ONE page of movements (50) or activity (30 + 15)
    .in('id', ids);
  for (const r of (data ?? []) as { id: string; name: string | null }[]) {
    if (r.name) map.set(r.id, r.name);
  }
  return map;
}

/**
 * Movement/Activity P1 review follow-up (web parity): batch-resolves
 * `from_location_id`/`to_location_id` → the location's display name, one
 * org-scoped `.in('id', ids)` query per fetched page — same shape as
 * `resolveOrderNumbers`/`resolveReturnNumbers`/`resolveBundleNames` above.
 * Mirrors the web's `LocationsService.list()`-backed `locationNames` map in
 * `item-detail.tsx`, just scoped to this page's ids instead of the whole org
 * (same narrowing the web's own "Load older" server action does — see
 * `loadOlderItemActivityAction` in `server/actions/activity.ts`). Not
 * filtered by `deleted_at`: a movement can reference a location that's since
 * been archived, and the historical row should still show its name. Errors/
 * missing rows degrade to an empty map, same as every other resolver here —
 * `formatMovementRoute` then omits the line rather than showing a raw uuid.
 */
async function resolveLocationNames(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data, error } = await supabase
    .from('locations')
    .select('id, name')
    .eq('organization_id', orgId)
    // in-list-bound: from/to locations of ONE page of movements, at most 2 x 50 = 100
    .in('id', ids);
  if (error) return map;
  for (const r of (data ?? []) as { id: string; name: string | null }[]) {
    if (r.name) map.set(r.id, r.name);
  }
  return map;
}

/**
 * Movement/Activity P5 (mobile web-parity gap): batch-resolves pre-0231
 * 'receipt_line' rows' receipt ids → their PO's `po_number`, mirroring the
 * web's `resolveReceiptPoNumbers` in activity.ts EXACTLY — same table join
 * (`receipts` → embedded `purchase_orders(po_number)`), same org scope, same
 * one-batched-`.in()`-query shape as the other resolvers above.
 *
 * RLS verified: `receipts_select` (mig 0012) and `purchase_orders_select`
 * (mig 0003/0140) both grant SELECT to any accepted org member — NOT
 * manager+-gated like `audit_logs` — so this runs for every role including
 * staff/viewer under their own JWT (this file's plain `supabase` client,
 * never the service role). Errors (network, unexpected RLS change, etc.)
 * degrade to an empty map exactly like every other resolver in this file —
 * `receiptLineSummary` then falls back to the masked 'PO receipt' label,
 * never the raw uuid.
 */
async function resolveReceiptPoNumbers(
  orgId: string,
  receiptIds: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (receiptIds.length === 0) return map;
  const { data, error } = await supabase
    .from('receipts')
    .select('id, purchase_orders(po_number)')
    .eq('organization_id', orgId)
    // in-list-bound: receipt ids from ONE page of movements (50) or activity (30 + 15)
    .in('id', receiptIds);
  if (error) return map;
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const poField = r.purchase_orders as
      | { po_number?: string | null }
      | { po_number?: string | null }[]
      | null;
    const po = Array.isArray(poField) ? poField[0] : poField;
    if (po?.po_number) map.set(r.id as string, po.po_number);
  }
  return map;
}

/**
 * Why there is no item to show (core verificationRefusalCopy('not_found',
 * 'item')). True for an item this member's warehouse, charter or category
 * access hides, one that is gone, and a link whose id is not a uuid; "This
 * item no longer exists." was not.
 */
const ITEM_NOT_FOUND_COPY = 'This item is not available to you, or it no longer exists.';

/**
 * Why a record of ANOTHER workspace is not shown (docket B127): one this
 * member can read, opened from a row or a notification of that workspace while
 * this one is shown. ITEM_NOT_FOUND_COPY is not true of it.
 */
const ITEM_NOT_IN_WORKSPACE_COPY = 'This item is not in this workspace.';

type Router = ReturnType<typeof useRouter>;

/**
 * Leave the item screen: back when there is a screen behind it, else Home.
 * Opened from a link on a cold start there is nothing behind it, and a bare
 * router.back() left the person on the spinner with no way out (B65). Not a
 * hook, so `load` keeps its dependency list.
 */
function leaveItemScreen(router: Router): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export default function ItemDetail() {
  const { id, tab: tabParam } = useLocalSearchParams<{ id: string; tab?: string }>();
  // `addPhoto`: New item sends a person here to add a photo that was not
  // saved (stage 6c-1a); the add sheet opens once the item is shown.
  const { addPhoto: addPhotoParam } = useLocalSearchParams<{ addPhoto?: string }>();
  const router = useRouter();
  const { c } = useTheme();
  const lg = useGlass();
  const { orgId, loading: workspaceLoading } = useOrg();
  const { role } = useRole();
  // The three tabs stack, one per line, when Movements at the user's text size
  // is wider than its segment (docket B10), rather than being cut or shrunk.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const stackTabs = shouldStackItemTabs(windowWidth, fontScale);
  // A live text-size change left the hero, Replace and the tab labels laid out
  // at the old size, cut ('Movem…', 'REPLAC') until a tab changed state or the
  // item was opened again (docket B60): the stale measurement B10 fixed in the
  // shared list chrome. Those remount at a new size, with Tap to add photo on
  // an item with no photo (the same words' type as Replace), so each is
  // measured at it; none holds state. The scroll view is never keyed (it would
  // lose its place) nor the photo (it would load again). The tab contents are
  // keyed too (docket B61 part 3): the movement note sheet lives on this
  // screen, the Overview is keyed around SerialsCard, which keys its own card.
  const scaleKey = fontScaleKey(fontScale);
  const [item, setItem] = React.useState<Item | null>(null);
  // Ungroup (0399): other records this member can read with the same SKU.
  const [skuSiblings, setSkuSiblings] = React.useState<number | null>(null);
  const [ungroupBusy, setUngroupBusy] = React.useState(false);
  // Group selected (0400): the record's display group (null: none, or the
  // read failed, and the screen says nothing), and Remove from group in flight.
  const [displayGroup, setDisplayGroup] = React.useState<DisplayGroupRef | null>(null);
  const [groupBusy, setGroupBusy] = React.useState(false);
  const { user } = useAuth();
  const [movements, setMovements] = React.useState<MovementRow[]>([]);
  const [movementsTotal, setMovementsTotal] = React.useState(0);
  const [movementsLoading, setMovementsLoading] = React.useState(true);
  const [movementsLoadingMore, setMovementsLoadingMore] = React.useState(false);
  const [movementsError, setMovementsError] = React.useState<string | null>(null);
  // Movement/Activity P4 Task 1 — merged Activity tab state. Movements and
  // audits are fetched (and paginated) as TWO independent queries, exactly
  // like ActivityService.forItem — see mergeItemActivity's doc-comment for
  // why they're never combined before capping.
  const [activityMovements, setActivityMovements] = React.useState<MovementRow[]>([]);
  const [activityMovementsTotal, setActivityMovementsTotal] = React.useState(0);
  const [activityAudits, setActivityAudits] = React.useState<AuditRow[]>([]);
  const [activityAuditsTotal, setActivityAuditsTotal] = React.useState(0);
  const [activityLoading, setActivityLoading] = React.useState(true);
  const [activityLoadingMore, setActivityLoadingMore] = React.useState(false);
  const [activityError, setActivityError] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  // The doubt an adjustment leaves over the ON HAND number when its answer
  // never came back (the write may have landed, or may still be running).
  // App-wide and keyed by item (src/lib/unconfirmed-stock.ts), so it survives
  // leaving this screen and covers a write sent from the scan tab. While set,
  // the number is labelled, so a total the server may be about to change is
  // never presented as current. Only a read that SHOWS the write, or one sent
  // after the write can no longer land, clears it: an immediate re-read can
  // beat a slow write to the database, and used to clear the label with the
  // pre-write total on screen.
  const unconfirmed = useUnconfirmedStock(id);
  // Adjustments made on this screen with NO connection, saved in the outbox and
  // not sent yet (adjust-outbox.ts). ON HAND cannot include them until the
  // drain sends them, so the card says so beside the number.
  const [queuedAdjust, setQueuedAdjust] = React.useState({ count: 0, net: 0 });
  // Web parity: /dashboard/inventory/[id]?tab=movements|activity deep-links
  // straight to a tab — mobile honors the same param (notification links,
  // in-app pushes, and tests can land directly on a tab). Unknown values
  // fall back to overview.
  const [tab, setTab] = React.useState<TabId>(() =>
    tabParam === 'movements' || tabParam === 'activity' ? tabParam : 'overview',
  );
  const [adjustOpen, setAdjustOpen] = React.useState(false);
  // The change a quick button (-5/-1/+1/+5) fills the sheet with; null for
  // "Adjust with reason", which starts blank. Every change needs a reason, so
  // a quick button opens the sheet instead of saving at once.
  const [adjustDelta, setAdjustDelta] = React.useState<number | null>(null);
  // Set from the tap to the answer: a second tap in the same frame, before
  // `busy` has disabled the button, must not send the change twice.
  const adjustInFlight = React.useRef(false);
  const [moveOpen, setMoveOpen] = React.useState(false);
  const [removeOpen, setRemoveOpen] = React.useState(false);
  const [photoBusy, setPhotoBusy] = React.useState(false);
  // A photo going up holds the phone update pop-up until it is saved
  // (update-prompt-holds.ts): a restart would cut the upload.
  useHoldUpdatePrompt(photoBusy, 'photo');
  const [photoViewerOpen, setPhotoViewerOpen] = React.useState(false);
  const [restoring, setRestoring] = React.useState(false);
  const [archiving, setArchiving] = React.useState(false);
  const [serialCount, setSerialCount] = React.useState(0);
  const permissions = useEffectivePermissions();
  // Staff+ may manage serials — mirrors the serial_registry write RLS
  // (has_org_role(org,'staff') + warehouse-in-org, mig 0203). Cosmetic
  // gate only; RLS independently enforces on every write.
  const canWriteSerials = role !== null && role !== 'viewer';
  // Transfer / put-away gate — mirrors the web dialog's 'stock:transfer'
  // requirement. Cosmetic only; the /api/v1/items/[id]/transfer route
  // re-asserts stock:transfer inside InventoryService.transferStock, and
  // since 0395 the database refuses a direct call too. The permission alone
  // decides, as for stock:adjust below: a manager whose stock:transfer was
  // revoked was offered it by role and refused (small fixes slice 2 review).
  const isManager = role !== null && ['owner', 'admin', 'manager'].includes(role);
  const canTransfer = showWriteCtaForRole(role, permissions, 'stock:transfer');
  // THE 'stock:adjust' gate for this screen: the quick adjust, "Adjust with
  // reason" and "Remove from rack" all derive from it (each adds its own
  // item-state condition below). It used to be two rules that disagreed; see
  // showWriteCtaForRole. Cosmetic only: /api/v1/items/[id]/adjust and
  // /remove-stock both re-assert stock:adjust in InventoryService.adjustStock.
  const canAdjustStock = showWriteCtaForRole(role, permissions, 'stock:adjust');
  // Gates the move sheet's inline "+ New rack" (non-book) and, for a book, its
  // DEFAULT path: placing into the crate the label names, which for a
  // label-only crate means minting the row. The server does that under
  // 'stock:transfer' (or 'locations:manage') through the placement path only
  // (mint_placement_location, 0340; owner decision D1), and re-checks it
  // independently. ONE derivation, shared with the staging worklist.
  const canCreateLocation = canMintPlacementDestination({
    role: role as Role | null,
    permissions,
  });
  // Restore gate — mirrors the web archive/restore actions' 'items:update'
  // requirement. Cosmetic only; /api/v1/items/[id]/restore re-asserts
  // items:update inside InventoryService.bulkUpdate.
  const canRestore =
    isManager || (role !== null && can({ role: role as Role, permissions }, 'items:update'));
  // "Make this its own item" (Ungroup, 0399): the permission alone decides, as
  // for stock:adjust. Cosmetic only; POST /api/v1/items/ungroup and
  // split_item_sku both re-check items:update and the warehouse.
  const canMakeOwnItem = showWriteCtaForRole(role, permissions, 'items:update');
  // Movement-note edit gate — mirrors the additive RLS/RPC gate exactly:
  // manager-or-above OR the grantable 'movements:edit_notes' permission
  // (mig 0274). Cosmetic only; PATCH /api/v1/movements/[id]/note re-asserts
  // the same gate (and the SECURITY DEFINER RPC asserts it a third time), so a
  // briefly over-shown control just 403s on save rather than leaking anything.
  const canEditNotes =
    isManager || (role !== null && can({ role: role as Role, permissions }, 'movements:edit_notes'));
  // "Report a problem" launch point (Task 20, master brief §8/§25) — the
  // SAME two-part gate web's ReportProblemButton uses on this exact page's
  // web twin (item-detail.tsx: `moduleEnabled && canReportProblem`), so a
  // viewer who cannot submit never sees a button that only dead-ends on the
  // destination screen's own re-gate.
  const enabledModules = useEnabledModules();
  const canReportProblem =
    enabledModules.has('maintenance_requests') &&
    showWriteCta(permissions, 'maintenance_requests:submit');
  // "Count this item" (F1-2): a manager who can start counts (core
  // countStartAllowed, the server's floors as a yes/no: the cycle_counts
  // module, cycle_counts:assign, stock:adjust and the manager role). Cosmetic;
  // the recount service and the database re-check. The sheet needs a
  // connection and says so offline.
  const canStartCounts = countStartAllowed({
    role: role as Role | null,
    permissions,
    cycleCountsEnabled: enabledModules.has('cycle_counts'),
  });
  const offline = isOfflineState(useNetworkState());
  const [countOpen, setCountOpen] = React.useState(false);
  // "LAST PHYSICAL COUNT" (F1-3): its own read, OFF this screen's critical
  // path. It starts alongside the item read (under the active workspace until
  // the item's own organization is known; the same workspace for every item
  // opened from it, so no second read), never holds the screen, and its
  // failure is the card's alone. Read again after anything that changes what
  // it says: a pull, an adjustment, a move or removal, a started count.
  const [verificationNonce, setVerificationNonce] = React.useState(0);
  const refreshVerification = React.useCallback(() => setVerificationNonce((n) => n + 1), []);
  // Counts the pulls, for the serial numbers card to read its list again.
  const [serialsPulls, setSerialsPulls] = React.useState(0);
  const verification = useItemVerification(id, item?.organization_id ?? orgId, verificationNonce);
  // Counts are linked only for a reader who can open them (the web's rule).
  const canOpenCounts = canOpenCountScreen(role, permissions);

  // Optimistic reflect of a saved note edit across BOTH movement lists (the
  // Movements tab and the Activity tab keep independent arrays, and the same
  // row can appear in either). Pure helper is unit-tested in movement-note.ts.
  const handleNoteSaved = React.useCallback((movementId: string, note: string | null) => {
    setMovements((prev) => applyNoteToMovements(prev, movementId, note));
    setActivityMovements((prev) => applyNoteToMovements(prev, movementId, note));
  }, []);
  // The movement whose note is being edited: ONE sheet on the screen, opened
  // from either tab's cards, so the tab contents can be remounted on a text
  // size change without losing a note being typed (docket B61 part 3).
  const [noteMovement, setNoteMovement] = React.useState<MovementRow | null>(null);

  // ═══ ONLY THE NEWEST READ MAY PAINT THE ITEM ═══
  //
  // load() now runs after every adjustment (it is the one reader of the rack
  // holdings the adjustment just changed), so reads overlap: tap +1, tap +1
  // again, and the first read can land AFTER the second write's answer. Without
  // this counter that older read repaints the on-hand total the second tap
  // already replaced — stale stock shown as current. Every load() takes a
  // number; a read that is no longer the newest when it resolves is dropped.
  const loadSeq = React.useRef(0);
  // The item id this screen has already painted. A failed REFRESH keeps what
  // is on screen; only a failed FIRST read has nothing to keep.
  const paintedItemId = React.useRef<string | null>(null);
  // The malformed link id whose "Not found" alert is up: `load` runs again
  // whenever `role` changes, and nothing awaits before the alert, so without
  // this a second alert would stack on the first.
  const notFoundAlertedFor = React.useRef<string | null>(null);
  // The workspace and item whose "not in this workspace" alert is up: `load`
  // runs again when the role or the workspace changes, after the alert.
  const notInWorkspaceAlertedFor = React.useRef<string | null>(null);
  // Whether a "Could not load this item" alert is up. Two things raise it, a
  // first item read that failed and a workspace that never came, and at a
  // cold start offline both happen, seconds apart: it is raised once, and OK
  // leaves the screen.
  const couldNotLoadAlerted = React.useRef(false);

  // NO ENDLESS SPINNER (review of docket B170). Nothing of the item is drawn
  // until the workspace is known (load), and the spinner shows the screen's
  // back control meanwhile. When the account turns out to have no workspace,
  // or none is known within 20 seconds (item-workspace-wait.ts), the screen
  // says it could not load the item, and OK leaves it: back, or Home at a
  // cold start from a notification, where nothing is behind it. Nobody signed
  // in yet (a cold start from a link, the session still being read) and a
  // load just started in this commit (workspaceLoadingNow) are still waiting.
  const signedIn = user !== null;
  React.useEffect(
    () =>
      waitForWorkspace(
        { orgId, loading: workspaceLoading || workspaceLoadingNow(), signedIn },
        () => {
          if (couldNotLoadAlerted.current) return;
          couldNotLoadAlerted.current = true;
          Alert.alert('Could not load this item', 'Check your connection and try again.', [
            { text: 'OK', onPress: () => leaveItemScreen(router) },
          ]);
        },
      ),
    [orgId, workspaceLoading, signedIn, router],
  );

  const load = React.useCallback(async () => {
    if (!id) return;
    // A link id that is not a uuid (mistyped or cut off; B65) names no item,
    // so nothing is read: Postgres refuses it, and the failed read said
    // "Check your connection and try again." Sets no state.
    if (!isUuid(id)) {
      if (notFoundAlertedFor.current === id) return;
      notFoundAlertedFor.current = id;
      Alert.alert('Not found', ITEM_NOT_FOUND_COPY, [
        { text: 'OK', onPress: () => leaveItemScreen(router) },
      ]);
      return;
    }
    const seq = ++loadSeq.current;
    // STOCK IN WAREHOUSES THIS MEMBER CANNOT SEE (0371). It needs only the id,
    // so it starts NOW, alongside the item read and well before the holdings
    // read it completes: never a request chained after another. It never
    // rejects; a failure resolves 'unavailable', and the card says so.
    //
    // The role decides whether it is needed at all (managers and above skip
    // it). It is normally known at mount (useRole serves a shared cache and
    // re-reads it in the background once it is due, so a demotion reaches
    // this screen: `role` is a dependency of this load, which then re-runs);
    // a load that runs before it is known makes the call, and a manager's
    // answer is simply empty.
    const elsewhereRead = readItemElsewhere(supabase, id, role);
    // Marks when this read was SENT: a write still in flight can commit after
    // this moment however late the answer arrives, so the doubt is judged on it.
    const reportRead = unconfirmedStock.beginRead(id);
    const { data, error } = await supabase
      .from('inventory_items')
      .select(
        `id, organization_id, name, sku, barcode, description, quantity_on_hand,
         reorder_point, reorder_quantity, unit_cost, retail_price,
         unit_of_measure, status, auto_archived, awaiting_first_receipt,
         category_id, item_type, bin_location, is_rental, is_bundle, group_id,
         warehouse_id, charter_id, custom_fields, tracking_type,
         category:categories!category_id (name),
         supplier:suppliers!supplier_id (name),
         primary_location:locations!primary_location_id (name)`,
      )
      .eq('id', id)
      .maybeSingle();
    if (seq !== loadSeq.current) return;
    if (error) {
      // A failed READ is not a missing item. This used to fall into the
      // not-found branch below, so a refresh on a dropped connection — the
      // exact moment the adjust path re-reads after an unconfirmed write —
      // told the operator the item no longer existed and navigated away.
      if (paintedItemId.current === id) return;
      if (couldNotLoadAlerted.current) return;
      couldNotLoadAlerted.current = true;
      Alert.alert('Could not load this item', 'Check your connection and try again.', [
        { text: 'OK', onPress: () => leaveItemScreen(router) },
      ]);
      return;
    }
    if (!data) {
      Alert.alert('Not found', ITEM_NOT_FOUND_COPY, [
        { text: 'OK', onPress: () => leaveItemScreen(router) },
      ]);
      return;
    }
    const r = data as Record<string, unknown>;
    // ONLY A RECORD OF THE WORKSPACE SHOWN (docket B127). The read is by id,
    // and a member of two workspaces reads both, so a row or a notification of
    // the other one opened this screen over this one: the record was drawn
    // here, and every write from it went to the other workspace. Nothing of it
    // is drawn, so nothing can be written from it. With no workspace known yet
    // (a cold start from a notification) nothing is drawn until one is: this
    // load runs again then, as it does whenever the workspace changes.
    if (orgId === null) return;
    if (r.organization_id !== orgId) {
      paintedItemId.current = null;
      const alertKey = `${orgId} ${id}`;
      if (notInWorkspaceAlertedFor.current === alertKey) return;
      notInWorkspaceAlertedFor.current = alertKey;
      Alert.alert('Not found', ITEM_NOT_IN_WORKSPACE_COPY, [
        { text: 'OK', onPress: () => leaveItemScreen(router) },
      ]);
      return;
    }
    const cat = r.category as { name?: string } | { name?: string }[] | null;
    const sup = r.supplier as { name?: string } | { name?: string }[] | null;
    const loc = r.primary_location as { name?: string } | { name?: string }[] | null;

    // Rack stamp keys differ by item_type so books and products don't
    // clobber each other in custom_fields:
    //   • products:  rack_number + rack_row
    //   • books:     book_rack_number + book_rack_row
    // Crate info (color + number) and grade are book-only — products
    // are just on a rack.
    const cf = (r.custom_fields as Record<string, unknown> | null) ?? null;
    const itemTypeStr = (r.item_type as string | null) ?? 'product';
    // ONE reader, shared with the scan sheet and owned by @stockpilot/core.
    // This screen used to hand-roll the canonical/legacy/cross-family fallback
    // chain itself, which meant the rules for "which key names this book's
    // rack" lived in three places and could disagree.
    //
    // `readDisplayStorage` and NOT `readBookStorage`: only the display reader
    // knows the legacy spellings older imports still carry, and the canonical
    // one must never learn them — it feeds the acknowledgement fingerprints.
    // See its header for the full reason.
    const display = readDisplayStorage(cf, itemTypeStr);
    const crateColor = display.crateColor;
    const crateNumber = display.crateNumber;
    const grade = display.grade;

    // Warehouse is resolved in a second pass to avoid a multi-FK embed
    // (`warehouses` has two relations into other tables that confuse
    // PostgREST). Cheap because we filter to one row.
    //
    // Charter comes from the ITEM's own charter_id — never from the
    // warehouse. warehouse_charters is many-to-many (one warehouse hosts
    // inventory for many charters), so deriving it from the warehouse
    // stamped an arbitrary charter (whichever row came first) on every
    // item in the building. charter_id IS NULL = "Generic" (any charter
    // the warehouse services can use) — same sentinel the web table uses.
    let warehouseName: string | null = null;
    let charterName: string | null = null;
    const whId = r.warehouse_id as string | null | undefined;
    const charterId = r.charter_id as string | null | undefined;
    // Serial count rides the same round trip — a cheap head-only count so
    // the Serials card can show for items that hold registry rows even
    // when tracking_type isn't 'serial' (e.g. tracking switched off later).
    const [whResp, chResp, serialResp, holdingResp, elsewhere, skuSiblingCount, itemGroup] = await Promise.all([
      whId
        ? supabase.from('warehouses').select('name').eq('id', whId).maybeSingle()
        : Promise.resolve(null),
      charterId
        ? supabase.from('charters').select('name').eq('id', charterId).maybeSingle()
        : Promise.resolve(null),
      supabase
        .from('serial_registry')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', r.organization_id as string)
        .eq('item_id', r.id as string),
      // Rack/crate holdings ride the same round trip. No warehouse scope: this
      // screen has no single-warehouse context, same as the scan sheet and the
      // web lookup API.
      supabase
        .from('item_stock_levels')
        .select('quantity, locations!inner(name, kind)')
        .eq('organization_id', r.organization_id as string)
        .eq('item_id', r.id as string)
        .in('locations.kind', ['rack', 'crate'])
        .gt('quantity', 0),
      elsewhereRead,
      // Ungroup (0399): how many OTHER records this member can read carry
      // this SKU, for the note and "Make this its own item". A failed read
      // says nothing (null).
      readSkuSiblingCount(
        supabase as never,
        r.organization_id as string,
        r.id as string,
        (r.sku as string | null) ?? null,
      ).catch(() => null),
      // Group selected (0400): the record's display group, read as the
      // member (RLS). A failed read says nothing (null).
      readItemDisplayGroup(supabase as never, r.organization_id as string, r.id as string),
    ]);
    if (seq !== loadSeq.current) return;
    const rackHoldings: RackHoldingLike[] = ((holdingResp?.data ?? []) as unknown as {
      quantity: number;
      locations: { name: string; kind: string } | { name: string; kind: string }[] | null;
    }[])
      .map((h): RackHoldingLike | null => {
        const l = Array.isArray(h.locations) ? h.locations[0] : h.locations;
        return l?.name
          ? { name: l.name, quantity: Number(h.quantity) || 0, kind: l.kind ?? null }
          : null;
      })
      .filter((h): h is RackHoldingLike => h !== null);
    setSerialCount(serialResp.count ?? 0);
    warehouseName = (whResp?.data?.name as string | undefined) ?? null;
    charterName = charterId ? ((chResp?.data?.name as string | undefined) ?? null) : 'Generic';

    // Primary image — cached signed URL (reused across screens).
    const { data: imgRow } = await supabase
      .from('item_images')
      .select('storage_path')
      .eq('item_id', r.id as string)
      .order('is_primary', { ascending: false })
      .order('sort_order', { ascending: true })
      .limit(1)
      .maybeSingle();
    let imageUrl: string | null = null;
    if (imgRow?.storage_path) {
      imageUrl = await signItemImage(imgRow.storage_path as string);
    }
    if (seq !== loadSeq.current) return;

    paintedItemId.current = r.id as string;
    // NOT "a fresh read is the confirmed total": a read can beat a write that
    // is still running. The store decides whether this read settles the doubt.
    reportRead(Number(r.quantity_on_hand) || 0);
    setItem({
      id: r.id as string,
      organization_id: r.organization_id as string,
      warehouse_id: (r.warehouse_id as string | null) ?? null,
      tracking_type: (r.tracking_type as string | null) ?? 'none',
      name: r.name as string,
      sku: r.sku as string,
      barcode: (r.barcode as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      quantity_on_hand: Number(r.quantity_on_hand) || 0,
      reorder_point: Number(r.reorder_point) || 0,
      reorder_quantity: Number(r.reorder_quantity) || 0,
      unit_cost: Number(r.unit_cost) || 0,
      retail_price: Number(r.retail_price) || 0,
      unit_of_measure: (r.unit_of_measure as string) ?? 'EA',
      status: r.status as string,
      auto_archived: Boolean(r.auto_archived),
      awaiting_first_receipt: Boolean(r.awaiting_first_receipt),
      category_id: (r.category_id as string | null) ?? null,
      category_name: Array.isArray(cat) ? (cat[0]?.name ?? null) : (cat?.name ?? null),
      supplier_name: Array.isArray(sup) ? (sup[0]?.name ?? null) : (sup?.name ?? null),
      location_name: Array.isArray(loc) ? (loc[0]?.name ?? null) : (loc?.name ?? null),
      warehouse_name: warehouseName,
      bin_location: (r.bin_location as string | null) ?? null,
      charter_name: charterName,
      item_type: (r.item_type as string | null) ?? null,
      rack_number: display.rackNumber,
      rack_row: display.rackRow,
      legacy_rack_label: display.legacyRackLabel,
      crate_color: crateColor,
      crate_number: crateNumber,
      grade,
      imageUrl,
      rackHoldings,
      is_rental: r.is_rental === true,
      is_bundle: r.is_bundle === true,
      group_id: (r.group_id as string | null) ?? null,
      elsewhere,
    });
    setSkuSiblings(skuSiblingCount);
    setDisplayGroup(itemGroup);
  }, [id, router, role, orgId]);

  // ═══ MAKE THIS ITS OWN ITEM (Ungroup, 0399) ═══
  // One record, ONLINE ONLY (never queued: the answer is the point). One key
  // per attempt, kept with its body for "Try again" after a busy or lost
  // answer: the server replays the first outcome instead of splitting twice.
  async function sendUngroup(
    body: ReturnType<typeof singleUngroupBody>,
    barcode: string | null | undefined,
  ) {
    setUngroupBusy(true);
    try {
      const answer = await postUngroup(body);
      Alert.alert(UNGROUP_COPY.done(1), doneOneMessage(answer.newSku, barcode));
      void load();
    } catch (e) {
      const { message, retrySame } = describeUngroupError(e);
      if (retrySame) {
        Alert.alert(UNGROUP_COPY.makeOwnItem, message, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Try again', onPress: () => void sendUngroup(body, barcode) },
        ]);
      } else {
        Alert.alert(UNGROUP_COPY.makeOwnItem, message);
        void load();
      }
    } finally {
      setUngroupBusy(false);
    }
  }

  function onMakeOwnItem() {
    if (!item || !user?.id) return;
    if (offline) {
      Alert.alert(UNGROUP_COPY.makeOwnItem, UNGROUP_COPY.offline);
      return;
    }
    const target = item;
    const actorUserId = user.id;
    Alert.alert(UNGROUP_COPY.makeOwnItem, confirmOneMessage(target.barcode), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: UNGROUP_COPY.makeOwnItem,
        onPress: () =>
          void sendUngroup(
            singleUngroupBody({
              itemId: target.id,
              sku: target.sku,
              organizationId: target.organization_id,
              actorUserId,
              key: randomRequestUuid(),
            }),
            target.barcode,
          ),
      },
    ]);
  }

  // ═══ REMOVE FROM GROUP (Group selected, 0400) ═══
  // Deletes only the membership: the record, its SKU, stock, charter and rack
  // stay, and records that share its SKU still show together automatically.
  // ONLINE ONLY (never queued). One key per attempt, kept with its body for
  // "Try again" after a busy or lost answer: the server replays the first
  // outcome instead of applying twice.
  async function sendRemoveFromGroup(body: ReturnType<typeof removeBodyFor>) {
    setGroupBusy(true);
    try {
      const outcome = await postGrouping(body);
      if (outcome.outcome === 'applied') {
        notifyDisplayGroupsChanged();
        Alert.alert(GROUP_COPY.removeAction, GROUP_COPY.removeDone(outcome.changes.length));
      }
      void load();
    } catch (e) {
      const { message, retrySame } = describeGroupingError(e);
      if (retrySame) {
        Alert.alert(GROUP_COPY.removeAction, message, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Try again', onPress: () => void sendRemoveFromGroup(body) },
        ]);
      } else {
        Alert.alert(GROUP_COPY.removeAction, message);
        void load();
      }
    } finally {
      setGroupBusy(false);
    }
  }

  function onRemoveFromGroup() {
    if (!item || !user?.id || !displayGroup) return;
    if (offline) {
      Alert.alert(GROUP_COPY.removeAction, GROUP_COPY.offline);
      return;
    }
    const body = removeBodyFor([{ id: item.id, displayGroupId: displayGroup.id }], {
      idempotencyKey: randomRequestUuid(),
      organizationId: item.organization_id,
      actorUserId: user.id,
    });
    Alert.alert(GROUP_COPY.removeTitle(1), GROUP_COPY.removeIntro, [
      { text: GROUP_COPY.cancel, style: 'cancel' },
      { text: GROUP_COPY.removeConfirm(1), onPress: () => void sendRemoveFromGroup(body) },
    ]);
  }

  // A grouping saved elsewhere (the review screen, a list): re-read this
  // record's group only.
  React.useEffect(() => {
    const itemId = item?.id;
    const org = item?.organization_id;
    if (!itemId || !org) return;
    let live = true;
    const off = onDisplayGroupsChanged(() => {
      void readItemDisplayGroup(supabase as never, org, itemId).then((g) => {
        if (live) setDisplayGroup(g);
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [item?.id, item?.organization_id]);

  // The outbox count this screen last saw for the item, so a DROP (a queued
  // adjustment was sent, or parked as refused or not confirmed) re-reads the
  // item: the number on screen does not include that change yet.
  const queuedCountSeen = React.useRef(0);
  const refreshQueuedAdjust = React.useCallback(async () => {
    if (!id) return null;
    let next: { count: number; net: number };
    try {
      next = await pendingAdjustFor(id);
    } catch (e) {
      console.warn('[item] could not read queued adjustments', e);
      return null;
    }
    const drained = next.count < queuedCountSeen.current;
    queuedCountSeen.current = next.count;
    setQueuedAdjust(next);
    if (drained) load().catch((e: unknown) => console.warn('[item] re-read after drain failed', e));
    return next;
  }, [id, load]);

  /**
   * Fetches ONE page of `stock_movements` (SerialsCard "Load more" pattern:
   * `{count:'exact'}` + stable `.order(created_at desc).order(id)` tiebreak +
   * `.range()`), resolving and attaching this page's reference labels fresh
   * — the batched order/return/bundle resolvers run on EVERY page, initial
   * or "load more", exactly like ActivityService.forItem's per-call
   * resolvers; nothing is cached/skipped across pages. Shared by the
   * Movements tab and the Activity tab's movements half so both stay in
   * lockstep with the web merge semantics. Returns a discriminated result so
   * callers can surface a real error INLINE instead of silently defaulting
   * to `data ?? []`.
   *
   * `.range()` offset pagination can skip a row if one is deleted between
   * page fetches — accepted, since stock_movements is an append-only ledger
   * in normal operation (no UPDATE/DELETE path).
   */
  const fetchMovementsPage = React.useCallback(
    async (
      offset: number,
      pageSize: number,
    ): Promise<
      { ok: true; rows: MovementRow[]; count: number } | { ok: false; error: string }
    > => {
      // A link id that is not a uuid reads nothing (B65): a ?tab=movements
      // link runs this beside the load that says "Not found".
      if (!id || !orgId || !isUuid(id)) return { ok: true, rows: [], count: 0 };
      const {
        data,
        count,
        error,
      } = await supabase
        .from('stock_movements')
        .select(
          `id, movement_type, quantity_change, previous_quantity, new_quantity,
           moved_quantity, reason, notes, created_at,
           reference_type, reference_id, from_location_id, to_location_id,
           user_id, deleted_users,
           actor:user_profiles!user_id (full_name, email)`,
          { count: 'exact' },
        )
        .eq('organization_id', orgId)
        .eq('item_id', id)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) return { ok: false, error: error.message };
      const rows = data ?? [];

      // Clickable/labeled source references (Unit 3): group THIS PAGE's
      // reference ids by type so each resolver below runs ONE batched query
      // rather than N+1, same pattern as the web's ActivityService.forItem.
      const idsByType = collectReferenceIdsByType(
        rows.map((row) => {
          const r = row as Record<string, unknown>;
          return {
            reference_type: (r.reference_type as string | null) ?? null,
            reference_id: (r.reference_id as string | null) ?? null,
          };
        }),
      );
      // Pre-0306 pick/cancel rows have NULL reference columns and carry the
      // ORDER'S UUID inside the reason instead (order_number only arrived in
      // 0254; the ledger is append-only, so they're resolved at read time —
      // see packages/core movement-order-ref.ts). Folding those ids into the
      // bucket their kind already has resolves them at NO extra query cost,
      // and gives the legacy rows the clickable source the new ones get. The
      // return kind is folded the same way (its reference columns are normally
      // already set, so it is usually a no-op).
      const legacyRefIds = collectLegacyRefIdsByKind(
        rows.map((row) => ({ reason: (row as Record<string, unknown>).reason as string | null })),
      );
      for (const [kind, ids] of Object.entries(legacyRefIds)) {
        if (ids.length > 0) idsByType[kind] = [...new Set([...(idsByType[kind] ?? []), ...ids])];
      }
      // Pre-0231 receipt rows (reason='receipt_line', notes=receipt uuid):
      // collect THIS PAGE's receipt ids so they can be resolved to PO
      // numbers in one extra batched query (Movement/Activity P5) — mirrors
      // the web's ActivityService.forItem, which runs `receiptIdsPromise`
      // alongside its reference-label resolvers. Runs in the same
      // Promise.all as the 3 resolvers below.
      const receiptLineIds = collectReceiptLineIds(
        rows.map((row) => {
          const r = row as Record<string, unknown>;
          return {
            reason: (r.reason as string | null) ?? null,
            notes: (r.notes as string | null) ?? null,
          };
        }),
      );
      // Web parity (Movement/Activity P1 review follow-up): collect THIS
      // PAGE's from/to location ids so they resolve in one extra batched
      // query, same convention as the resolvers above/below — never N+1.
      const locationIds = [
        ...new Set(
          rows.flatMap((row) => {
            const r = row as Record<string, unknown>;
            return [r.from_location_id, r.to_location_id].filter(
              (v): v is string => typeof v === 'string',
            );
          }),
        ),
      ];

      // Each resolver runs its own batched `.in()` query (or no-ops on an
      // empty id list); errors degrade to `data ?? []` → an empty map, so a
      // failed lookup falls back to the generic type label rather than
      // breaking the page. mergeReferenceLabelMaps merges this page's 3
      // reference-label maps into one before attach — no network I/O beyond
      // the 5 awaits. locationNameById is kept separate (not merged into
      // pageLabelMap) since a location id could theoretically collide with a
      // reference id in that shared map's key space.
      const [
        orderLabels,
        returnLabels,
        bundleLabels,
        cycleCountLabels,
        poNumberByReceipt,
        locationNameById,
      ] = await Promise.all([
        resolveOrderNumbers(orgId, idsByType.order_request ?? []),
        resolveReturnNumbers(orgId, idsByType.return ?? []),
        resolveBundleNames(orgId, idsByType.bundle ?? []),
        resolveCycleCountNumbers(orgId, idsByType.cycle_count ?? []),
        resolveReceiptPoNumbers(orgId, receiptLineIds),
        resolveLocationNames(orgId, locationIds),
      ]);
      const pageLabelMap = mergeReferenceLabelMaps([
        orderLabels,
        returnLabels,
        bundleLabels,
        cycleCountLabels,
      ]);

      const mapped = rows.map((row) => {
        const r = row as Record<string, unknown>;
        const actor = r.actor as MovementRow['actor'] | MovementRow['actor'][] | null;
        const rawReason = (r.reason as string | null) ?? null;
        const rawNotes = (r.notes as string | null) ?? null;
        // Issue 3/P5 parity: `reason` resolves pre-0231 'receipt_line' rows
        // to 'PO {number}' (or the masked 'PO receipt' fallback) HERE, before
        // `notes` is masked below — mirrors activity.ts's movementEvents
        // mapping exactly (reason computed from the raw notes uuid, then
        // notes itself masked to null for the same row).
        const isReceiptLine = rawReason === 'receipt_line';
        const fromLocationId = (r.from_location_id as string | null) ?? null;
        const toLocationId = (r.to_location_id as string | null) ?? null;
        return {
          id: r.id as string,
          movement_type: r.movement_type as string,
          quantity_change: Number(r.quantity_change) || 0,
          previous_quantity: Number(r.previous_quantity) || 0,
          new_quantity: Number(r.new_quantity) || 0,
          moved_quantity: r.moved_quantity == null ? null : Number(r.moved_quantity),
          reason: isReceiptLine
            ? receiptLineSummary(rawNotes, poNumberByReceipt)
            : resolveMovementRefReason(rawReason, pageLabelMap),
          notes: movementNotesForDisplay(rawNotes),
          // Both computed from the RAW columns, BEFORE the reason is resolved
          // to a 'PO {number}' display string above. The note is system-managed
          // whenever it IS the receipt sentinel (0231+ rows keep the sentinel
          // but changed their reason, so the reason alone no longer detects
          // them) or whenever the reason is the pre-0231 'receipt_line' the RPC
          // rejects outright (errcode 22023).
          note_editable: movementNoteEditable(rawReason, rawNotes),
          created_at: r.created_at as string,
          actor: Array.isArray(actor) ? (actor[0] ?? null) : actor,
          actor_deleted: isRowPersonDeleted(r),
          // Legacy pick/cancel rows get the type/id they have always MEANT, so
          // the card links to the order like every other referenced movement.
          reference_type:
            (r.reference_type as string | null) ??
            (legacyOrderRefId(rawReason) ? 'order_request' : null),
          reference_id: (r.reference_id as string | null) ?? legacyOrderRefId(rawReason),
          from_location_id: fromLocationId,
          to_location_id: toLocationId,
          from_location_name: fromLocationId ? (locationNameById.get(fromLocationId) ?? null) : null,
          to_location_name: toLocationId ? (locationNameById.get(toLocationId) ?? null) : null,
        };
      });
      // Attach step (pure, unit-tested) — stitches pageLabelMap onto each
      // row, degrading to null for rows with no reference_id or whose
      // reference_id has no entry in the merged map.
      return { ok: true, rows: attachReferenceLabels(mapped, pageLabelMap), count: count ?? 0 };
    },
    [id, orgId],
  );

  const loadMovements = React.useCallback(async () => {
    setMovementsLoading(true);
    setMovementsError(null);
    const res = await fetchMovementsPage(0, MOVEMENTS_PAGE_SIZE);
    if (!res.ok) {
      setMovementsError(res.error);
      setMovements([]);
      setMovementsTotal(0);
      setMovementsLoading(false);
      return;
    }
    setMovements(res.rows);
    setMovementsTotal(res.count);
    setMovementsLoading(false);
  }, [fetchMovementsPage]);

  async function loadMoreMovements() {
    if (movementsLoadingMore || movementsLoading) return;
    setMovementsLoadingMore(true);
    setMovementsError(null);
    const res = await fetchMovementsPage(movements.length, MOVEMENTS_PAGE_SIZE);
    if (!res.ok) {
      setMovementsError(res.error);
      setMovementsLoadingMore(false);
      return;
    }
    setMovements((prev) => {
      // Dedupe by id — concurrent inserts can shift offset pages (same
      // rationale as SerialsCard's loadMore).
      const known = new Set(prev.map((m) => m.id));
      return [...prev, ...res.rows.filter((m) => !known.has(m.id))];
    });
    setMovementsTotal(res.count);
    setMovementsLoadingMore(false);
  }

  /**
   * Fetches ONE page of `audit_logs` scoped to this item via
   * `metadata->>entity_id` (expr index mig 0135 — extracted-text equality so
   * the index applies, same as web's forItem). Actor is embedded via the
   * `user_profiles!user_id` FK join (same convention as admin/audit.tsx and
   * the movements query above), so no separate profile-batch lookup is
   * needed. RLS scopes this to manager+ — staff/viewer legitimately get zero
   * rows here, matching web parity exactly (NOT worked around).
   *
   * Movement-shadowing stock.* events (see `MOVEMENT_SHADOWED_AUDIT_EVENTS`)
   * are excluded HERE, at the query layer, mirroring web's `forItem`
   * (activity.ts) — safe here because `audit_logs.event` is NOT NULL, so
   * `.not('event','in',…)` is always TRUE/FALSE, never the NULL-swallows-the-
   * row trap that keeps the equivalent `stock_movements.reason` filter
   * JS-only (see `mergeItemActivity`'s doc-comment / LIFECYCLE_REASON_
   * MOVEMENTS). Filtering here (not just in `mergeItemActivity`, which stays
   * as a belt-and-suspenders safety net) means `count: 'exact'` — and the
   * "Load more (N remaining)" footer it drives — reflects only rows that
   * actually render, instead of counting shadowed rows the UI throws away.
   *
   * `.range()` offset pagination can skip a row if one is deleted between
   * page fetches — accepted, since audit_logs/stock_movements are
   * append-only ledgers in normal operation (no UPDATE/DELETE path).
   */
  const fetchAuditsPage = React.useCallback(
    async (
      offset: number,
      pageSize: number,
    ): Promise<{ ok: true; rows: AuditRow[]; count: number } | { ok: false; error: string }> => {
      // A link id that is not a uuid reads nothing (B65), as above.
      if (!id || !orgId || !isUuid(id)) return { ok: true, rows: [], count: 0 };
      const {
        data,
        count,
        error,
      } = await supabase
        .from('audit_logs')
        .select(
          `id, event, metadata, created_at, user_id, deleted_users,
           actor:user_profiles!user_id (full_name, email)`,
          { count: 'exact' },
        )
        .eq('organization_id', orgId)
        .eq('metadata->>entity_id', id)
        // in-list-bound: MOVEMENT_SHADOWED_AUDIT_EVENTS, a constant list of event names
        .not('event', 'in', `(${MOVEMENT_SHADOWED_AUDIT_EVENTS.join(',')})`)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) return { ok: false, error: error.message };
      const mapped = (data ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        const actor = r.actor as AuditRow['actor'] | AuditRow['actor'][] | null;
        return {
          id: r.id as string,
          event: r.event as string,
          metadata: (r.metadata as Record<string, unknown> | null) ?? null,
          created_at: r.created_at as string,
          actor: Array.isArray(actor) ? (actor[0] ?? null) : actor,
          actor_deleted: isRowPersonDeleted(r),
        };
      });
      return { ok: true, rows: mapped, count: count ?? 0 };
    },
    [id, orgId],
  );

  const loadActivity = React.useCallback(async () => {
    setActivityLoading(true);
    setActivityError(null);
    const [movRes, audRes] = await Promise.all([
      fetchMovementsPage(0, ACTIVITY_MOVEMENTS_PAGE_SIZE),
      fetchAuditsPage(0, ACTIVITY_AUDITS_PAGE_SIZE),
    ]);
    if (!movRes.ok) {
      setActivityError(movRes.error);
      setActivityLoading(false);
      return;
    }
    if (!audRes.ok) {
      setActivityError(audRes.error);
      setActivityLoading(false);
      return;
    }
    setActivityMovements(movRes.rows);
    setActivityMovementsTotal(movRes.count);
    setActivityAudits(audRes.rows);
    setActivityAuditsTotal(audRes.count);
    setActivityLoading(false);
  }, [fetchMovementsPage, fetchAuditsPage]);

  async function loadMoreActivity() {
    if (activityLoadingMore || activityLoading) return;
    setActivityLoadingMore(true);
    setActivityError(null);
    const [movRes, audRes] = await Promise.all([
      fetchMovementsPage(activityMovements.length, ACTIVITY_MOVEMENTS_PAGE_SIZE),
      fetchAuditsPage(activityAudits.length, ACTIVITY_AUDITS_PAGE_SIZE),
    ]);
    if (!movRes.ok) {
      setActivityError(movRes.error);
      setActivityLoadingMore(false);
      return;
    }
    if (!audRes.ok) {
      setActivityError(audRes.error);
      setActivityLoadingMore(false);
      return;
    }
    setActivityMovements((prev) => {
      const known = new Set(prev.map((m) => m.id));
      return [...prev, ...movRes.rows.filter((m) => !known.has(m.id))];
    });
    setActivityMovementsTotal(movRes.count);
    setActivityAudits((prev) => {
      const known = new Set(prev.map((a) => a.id));
      return [...prev, ...audRes.rows.filter((a) => !known.has(a.id))];
    });
    setActivityAuditsTotal(audRes.count);
    setActivityLoadingMore(false);
  }

  // Pure merge (Movement/Activity P4): separate per-kind caps derived from
  // whatever's been paginated so far (movementLimit/auditLimit = current
  // array lengths — the "cap" protection lives in the FIXED per-page ratio
  // ACTIVITY_MOVEMENTS_PAGE_SIZE : ACTIVITY_AUDITS_PAGE_SIZE, never in a
  // combined-then-sliced merge here). Applies the JS-only shadowed-event and
  // lifecycle-reason filters, then sorts desc.
  const activityEntries: ActivityEntry[] = React.useMemo(
    () =>
      mergeItemActivity({
        movements: activityMovements,
        audits: activityAudits,
        movementLimit: activityMovements.length,
        auditLimit: activityAudits.length,
      }),
    [activityMovements, activityAudits],
  );
  const activityMovementsRemaining = Math.max(0, activityMovementsTotal - activityMovements.length);
  const activityAuditsRemaining = Math.max(0, activityAuditsTotal - activityAudits.length);
  const activityRemaining = activityMovementsRemaining + activityAuditsRemaining;
  const movementsRemaining = Math.max(0, movementsTotal - movements.length);

  React.useEffect(() => {
    // Fetch-on-mount: every set inside load() is post-await. The
    // set-state-in-effect suppression that sat here became unused once load()
    // gained its sequence guard (the rule no longer traces a set through the
    // early returns), and an unused directive is itself a lint warning.
    void load();
  }, [load]);

  // When an unconfirmed adjustment's bound passes, read once more: that read is
  // sent after nothing can still land, so it settles the label either way. The
  // only read the doubt adds, and only an unconfirmed outcome creates one.
  React.useEffect(() => {
    if (!id) return;
    return unconfirmedStock.onBoundPassed(id, () => {
      load().catch((e: unknown) => console.warn('[item] re-read after unconfirmed bound failed', e));
    });
  }, [id, load]);

  // QUEUED OFFLINE ADJUSTMENTS. Re-read this item's outbox rows whenever the
  // sync badge's state changes (a row queued, sent or parked; the phone going
  // on or offline). While some are queued and the phone reports a connection,
  // send them now instead of at the next 60 s tick, so reconnecting shows the
  // new total within seconds; refreshQueuedAdjust re-reads the item once they
  // leave the outbox. syncNow is single-flight, and this runs only while this
  // item has queued rows.
  const syncStatus = useSyncStatus();
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next = await refreshQueuedAdjust();
      if (cancelled || !next || next.count === 0 || syncStatus.status === 'offline') return;
      await syncNow();
      if (cancelled) return;
      await refreshQueuedAdjust();
      void cycleCountSync.refreshPendingCount();
    })();
    return () => {
      cancelled = true;
    };
  }, [syncStatus.pendingCount, syncStatus.status, refreshQueuedAdjust]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tab-change fetch: the sync sets inside the loaders are their loading/error flags (also used by pull-to-refresh); every data set is post-await
    if (tab === 'movements') void loadMovements();
    if (tab === 'activity') void loadActivity();
  }, [tab, loadMovements, loadActivity]);

  /** Pull-to-refresh: re-runs the item load plus whichever tab is active. */
  async function onRefresh() {
    setRefreshing(true);
    try {
      // Adjustments queued offline for this item: try to send them first, so
      // the read below can include them (a no-op while still offline).
      if (queuedAdjust.count > 0) {
        await syncNow();
        await refreshQueuedAdjust();
        void cycleCountSync.refreshPendingCount();
      }
      refreshVerification();
      setSerialsPulls((n) => n + 1);
      await load();
      if (tab === 'movements') await loadMovements();
      if (tab === 'activity') await loadActivity();
    } finally {
      setRefreshing(false);
    }
  }

  /**
   * Manual adjust: the -5/-1/+1/+5 buttons and the "Adjust with reason" sheet.
   *
   * Goes through POST /api/v1/items/<id>/adjust (src/lib/item-adjust.ts has
   * the full why: permission + MFA gate, warehouse scope, audit, webhook, the
   * no-Staging rule for a manual add, and the web Items cache invalidation the
   * direct RPC call skipped). With NO connection at the tap it is not sent:
   * it is saved in the outbox and the drain sends it later, at most once,
   * through the same route (src/lib/adjust-outbox.ts). A request that was
   * sent and failed is never queued (it may have landed).
   *
   * NO OPTIMISTIC STOCK. Nothing moves on screen until the server answers,
   * and what moves is the total the server returned, never the old total plus
   * the delta: that arithmetic is wrong the moment anyone else adjusts the
   * same item, and it is how a failed write used to look like a saved one.
   *
   * Never rejects (submitItemAdjust returns every failure as a value), so the
   * bare onPress callers below cannot leak an unobserved rejection. Returns
   * the outcome's kind so the sheet can stay open on a refusal.
   *
   * submitItemAdjust records what each outcome means for the ON HAND number in
   * src/lib/unconfirmed-stock.ts (unconfirmed, committed without a total, or
   * confirmed); this function only paints and re-reads.
   *
   * RELOAD COST PER SAVED TAP, unchanged by the unconfirmed handling: the POST,
   * then one load() (the item row; then warehouse, charter, serial count and
   * rack holdings in parallel; then the primary image row, whose signed URL is
   * cached) and the open history tab's first page. The holdings are why it
   * re-reads at all: a manual add lands on a rack or Unplaced, a removal draws
   * one down.
   */
  async function adjust(
    delta: number,
    reason: StockReasonChoice,
    acknowledgedPurchaseOrderIds: readonly string[] = [],
  ): Promise<ItemAdjustOutcome | null> {
    if (!item || adjustInFlight.current) return null;
    adjustInFlight.current = true;
    const itemId = item.id;
    setBusy(true);
    const outcome = await submitItemAdjust(itemId, delta, {
      reason,
      acknowledgedPurchaseOrderIds,
      shownTotal: item.quantity_on_hand,
      offline: {
        isOnline,
        // Stamped with this workspace and account (queue.ts, S4).
        enqueue: (payload) => enqueue(ADJUST_STOCK_KIND, payload),
        itemLabel: `${item.name} (${item.sku})`,
      },
    });
    adjustInFlight.current = false;
    setBusy(false);

    if (outcome.kind === 'open_po') {
      // Nothing was written: the sheet shows the orders and waits.
      return outcome;
    }

    if (outcome.kind === 'queued') {
      // Nothing was sent, so nothing changes on screen but the queued note.
      Alert.alert(outcome.alert.title, outcome.alert.message);
      void refreshQueuedAdjust();
      // The header badge counts outbox rows; show this one now.
      void cycleCountSync.refreshPendingCount();
      return outcome;
    }
    if (outcome.kind === 'refused') {
      // Nothing was written, so the total on screen is still the last one the
      // server gave us.
      Alert.alert(outcome.alert.title, outcome.alert.message);
      return outcome;
    }
    if (outcome.kind === 'unconfirmed') {
      // The number stays labelled (the store now holds the doubt); this read
      // clears it only if it already shows the write.
      Alert.alert(outcome.alert.title, outcome.alert.message);
      refreshAfterAdjust();
      return outcome;
    }
    const q = outcome.quantityOnHand;
    if (q !== null) {
      setItem((prev) => (prev && prev.id === itemId ? { ...prev, quantity_on_hand: q } : prev));
    }
    // q === null: written, but the answer carried no total. The store marks
    // the number as old until the re-read below replaces it.
    refreshAfterAdjust();
    return outcome;
  }

  /** Open the adjust sheet, filled with a quick button's change (or blank). */
  function openAdjust(delta: number | null) {
    setAdjustDelta(delta);
    setAdjustOpen(true);
  }

  /**
   * After any adjustment that was (or may have been) written: re-read the item
   * — the adjustment also re-sliced the rack holdings shown under ON HAND
   * (a manual add now lands on the item's rack or Unplaced, a removal draws a
   * rack down) — and the open history tab. Same refresh the move and
   * remove-from-rack sheets do. load() is sequence-guarded, so a read that
   * started before this write can no longer repaint over its answer.
   */
  function refreshAfterAdjust() {
    load().catch((e: unknown) => console.warn('[item] refresh after adjust failed', e));
    refreshVerification();
    if (tab === 'movements') void loadMovements();
    if (tab === 'activity') void loadActivity();
  }

  // T12 — REST parity for web's restore action. Goes through the Bearer
  // api() client to POST /api/v1/items/[id]/restore (InventoryService.
  // bulkUpdate({op:{kind:'unarchive'}}) under the hood) rather than a
  // direct Supabase `.update()` — the service is what asserts
  // 'items:update', clears auto_archived, and writes the audit event; a
  // raw client mutation would silently skip all three.
  async function restoreItem() {
    if (!item || restoring) return;
    const itemId = item.id;
    setRestoring(true);
    try {
      await api(`/api/v1/items/${itemId}/restore`, { method: 'POST' });
      // Optimistic flip — clears both the Archived and Auto-archived
      // badges immediately rather than waiting on a refetch. Merged into the
      // CURRENT item, not the copy this call started with: a read that
      // landed while the request was out (the bound re-read, a pull) carries
      // a newer on-hand total, which a spread of the old copy would repaint.
      setItem((prev) =>
        prev && prev.id === itemId ? { ...prev, status: 'active', auto_archived: false } : prev,
      );
    } catch (e) {
      Alert.alert('Could not restore', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setRestoring(false);
    }
  }

  // F5-6: Archive, the web's archive (POST /api/v1/items/[id]/archive ->
  // InventoryService.bulkUpdate and its stock guard). The confirm and the
  // stock-guard question read as the web's dialogs; "Archive anyway" re-sends
  // with the acknowledgement, exactly as the web's button does.
  async function archiveItem(acknowledgeStock: boolean) {
    if (!item || archiving) return;
    const itemId = item.id;
    setArchiving(true);
    try {
      await archiveItemRequest(api, itemId, acknowledgeStock);
      setItem((prev) => (prev && prev.id === itemId ? { ...prev, status: 'archived' } : prev));
    } catch (e) {
      if (!acknowledgeStock && stockGuardRefused(e)) {
        Alert.alert(ARCHIVE_COPY.stockTitle, e instanceof Error ? e.message : '', [
          { text: 'Cancel', style: 'cancel' },
          { text: ARCHIVE_COPY.stockLabel, style: 'destructive', onPress: () => void archiveItem(true) },
        ]);
      } else {
        Alert.alert(ARCHIVE_COPY.failTitle, e instanceof Error ? e.message : 'Please try again.');
      }
    } finally {
      setArchiving(false);
    }
  }

  function confirmArchive() {
    Alert.alert(ARCHIVE_COPY.confirmTitle, ARCHIVE_COPY.confirmMessage, [
      { text: 'Cancel', style: 'cancel' },
      { text: ARCHIVE_COPY.confirmLabel, style: 'destructive', onPress: () => void archiveItem(false) },
    ]);
  }

  function openEdit() {
    if (!item) return;
    Linking.openURL(webLink(`/dashboard/inventory/${item.id}/edit`)).catch(
      () => undefined,
    );
  }

  async function pickFromCamera(placement: ItemPhotoPlacement) {
    let perm = await ImagePicker.getCameraPermissionsAsync();
    if (!perm.granted) perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(
        'Camera access needed',
        perm.canAskAgain
          ? 'Allow camera in the prompt to take photos.'
          : 'Enable camera in Settings → StockPilot.',
      );
      return;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({
        quality: 0.7,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        cameraType: ImagePicker.CameraType.back,
      });
      if (result.canceled || !result.assets[0]) return;
      await uploadAndReplace(result.assets[0], placement);
    } catch (e) {
      Alert.alert('Camera unavailable', e instanceof Error ? e.message : 'Use Library instead.');
    }
  }

  async function pickFromLibrary(placement: ItemPhotoPlacement) {
    let perm = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (!perm.granted) perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Photo access needed', 'Allow photo library to attach images.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      quality: 0.7,
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: false,
    });
    if (result.canceled || !result.assets[0]) return;
    await uploadAndReplace(result.assets[0], placement);
  }

  /**
   * The photo sheet. `mode` 'add' (New item's Add photo, for a photo it could
   * not save) adds a photo without replacing the main one: it becomes the
   * main photo only when the item has none.
   */
  function openPhotoActions(mode: 'auto' | 'add' = 'auto') {
    if (!item || photoBusy) return;
    const hasPhoto = !!item.imageUrl;
    const placement: ItemPhotoPlacement =
      mode === 'add' || !hasPhoto
        ? { kind: 'add', primary: !hasPhoto }
        : { kind: 'replace_primary' };
    Alert.alert(placement.kind === 'replace_primary' ? 'Replace photo' : 'Add photo', undefined, [
      // Held from the tap through the picker, the upload and the save.
      {
        text: 'Take photo',
        onPress: () => void whileUpdatePromptHeld(() => pickFromCamera(placement)),
      },
      {
        text: 'Choose from library',
        onPress: () => void whileUpdatePromptHeld(() => pickFromLibrary(placement)),
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  // New item's Add photo (stage 6c-1a): the sheet once, when this item is shown.
  const addPhotoAsked = React.useRef(false);
  React.useEffect(() => {
    if (addPhotoParam !== '1' || addPhotoAsked.current || !item || item.id !== id) return;
    addPhotoAsked.current = true;
    openPhotoActions('add');
    // Once per arrival (the ref); openPhotoActions is this render's own function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addPhotoParam, item, id]);

  async function uploadAndReplace(asset: { uri: string }, placement: ItemPhotoPlacement) {
    if (!item || !orgId) return;
    const itemId = item.id;
    setPhotoBusy(true);
    try {
      // Through the server (lib/item-photo-upload.ts): resized on the device,
      // then mint, upload and finalize, where the server checks the photo,
      // makes its thumbnail and writes its row. "Replace photo" is the
      // server's too (stage 6c-1a): it writes the new main photo FIRST and
      // only then removes the earlier one, so a failure leaves the item with
      // the photo it had (the order SP-078 set on the phone).
      const upload = await uploadItemPhoto({ itemId, uri: asset.uri, placement });
      if (!upload.ok) {
        Alert.alert('Upload failed', upload.error);
        return;
      }
      // An added photo that is not the main one leaves the shown photo as it
      // is, so the person is told it was saved.
      if (placement.kind === 'add' && !placement.primary) {
        Alert.alert('Photo added', 'The photo was added to this item.');
        return;
      }
      const path = upload.path;
      const signedUrl = await signItemImage(path);
      // ONLY the photo changes, merged into the item as it is NOW. This used
      // to spread the copy of the item taken when the upload started, and an
      // upload takes seconds on a warehouse link: an adjustment saved in the
      // meantime (the quick buttons stay live during a photo replace) was
      // painted back to the on-hand total from before it, with no label.
      // Merging keeps the quick buttons usable while a slow upload runs,
      // rather than disabling them on photoBusy.
      setItem((prev) => (prev && prev.id === itemId ? { ...prev, imageUrl: signedUrl } : prev));
    } catch (e) {
      Alert.alert('Photo error', e instanceof Error ? e.message : 'Upload failed.');
    } finally {
      setPhotoBusy(false);
    }
  }

  // Nothing of a record of another workspace, or of one shown before the
  // workspace changed and not yet read again for it (load, docket B127). The
  // back control is there while it waits (review of docket B170).
  if (!item || item.organization_id !== orgId) {
    return (
      <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
        {lg ? <SceneBackground /> : null}
        <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
          <View style={lg ? GLASS_ITEM.nav : styles.topbar}>
            <IconChip
              icon={ChevronLeft}
              onPress={() => leaveItemScreen(router)}
              accessibilityLabel="Back"
              minTap
            />
          </View>
        </SafeAreaView>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator color={c.ink} />
        </View>
      </View>
    );
  }

  const lowStock = item.reorder_point > 0 && item.quantity_on_hand <= item.reorder_point;
  // The manual-adjust controls: this screen's one stock:adjust gate, and not
  // archived (the service refuses an archived item, "Unarchive it first").
  // Before the screen went through the /adjust route the direct RPC call
  // honoured neither, so these buttons showed for everyone; now they would
  // only ever fail. Once the permission set has loaded this is the scan tab's
  // rule exactly (showWriteCta); before that, the role decides here, since
  // this screen knows it.
  const canQuickAdjust = canAdjustStock && item.status !== 'archived';
  const status: 'ok' | 'warn' | 'crit' =
    item.quantity_on_hand <= 0 ? 'crit' : lowStock ? 'warn' : 'ok';
  const inventoryValue = item.unit_cost * item.quantity_on_hand;

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_ITEM.nav : styles.topbar}>
          <IconChip
            icon={ChevronLeft}
            onPress={() => leaveItemScreen(router)}
            accessibilityLabel="Back"
            minTap
          />
          {/* Liquid Glass: the item's name as the nav title (.ios-nav .ttl);
              the name under it is the one VoiceOver reads. */}
          {lg ? (
            <Text
              style={glassItemStyles(lg).navTitle}
              numberOfLines={1}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              {item.name}
            </Text>
          ) : null}
          <IconChip icon={Edit3} onPress={openEdit} accessibilityLabel="Edit item" minTap />
        </View>
      </SafeAreaView>

      <ScrollView
        contentContainerStyle={{ paddingBottom: 40 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={c.ink} />
        }
      >
        {/* Hero: the reference's item header (DESIGN-SPEC 6.1) on the phone:
            the SKU in mono over the 26pt name, then category and barcode. The
            SKU and the meta line are information, so they read in the muted
            ink (ink4 held them at 3.2-3.6:1, under AA). */}
        <View key={`hero-${scaleKey}`} style={lg ? GLASS_ITEM.hero : styles.hero}>
          {lg ? null : (
            <Mono size={11.5} tracking={0.12} upper color={c.ink3}>
              — {item.sku}
            </Mono>
          )}
          <Display size={26} style={lg ? GLASS_ITEM.name : { marginTop: 6 }}>
            {item.name}
          </Display>
          {/* Liquid Glass: the SKU, category and barcode on the board's one
              mono line under the name. */}
          {lg ? (
            <Mono size={12.5} tracking={0.04} color={c.ink3} style={glassItemStyles(lg).metaLine}>
              {[item.sku, item.category_name, item.barcode].filter(Boolean).join(' · ')}
            </Mono>
          ) : item.category_name || item.barcode ? (
            <Mono size={12.5} tracking={0.04} color={c.ink3} style={{ marginTop: 6 }}>
              {[item.category_name, item.barcode].filter(Boolean).join(' · ')}
            </Mono>
          ) : null}
          {/* Archived / Auto-archived / Expected badges — mirrors the web
              detail's stock-status-badge.tsx. Auto-archived is meaningless on
              an active item, so it only ever renders alongside Archived.
              Expected (mig 0277) marks a PO-created item awaiting its FIRST
              receipt — hidden from the default lists, so when someone lands
              here via the Expected filter, scan, or search the badge makes
              the "why is this at zero" context instant. */}
          {item.status === 'archived' || item.awaiting_first_receipt ? (
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                marginTop: 10,
              }}
            >
              {item.status === 'archived' ? (
                <Pill status="default" dot={false}>
                  ARCHIVED
                </Pill>
              ) : null}
              {item.status === 'archived' && item.auto_archived ? (
                <Pill status="warn" dot={false}>
                  AUTO-ARCHIVED
                </Pill>
              ) : null}
              {item.awaiting_first_receipt ? (
                <Pill status="warn" dot={false}>
                  EXPECTED — AWAITING FIRST RECEIPT
                </Pill>
              ) : null}
            </View>
          ) : null}
          {item.status === 'archived' && item.auto_archived ? (
            <Body muted size={12.5} style={{ marginTop: 8 }}>
              The system archived this item automatically after it sat at zero stock past the
              configured dwell window.
            </Body>
          ) : null}
          {item.awaiting_first_receipt ? (
            <Body muted size={12.5} style={{ marginTop: 8 }}>
              Created from a purchase order — hidden from the default Items list until the first
              units are received. It appears automatically the moment any stock arrives.
            </Body>
          ) : null}
          {/* T12: restore action, now wired to POST /api/v1/items/[id]/restore
              (created for this task — see the route's doc-comment for why
              mobile must go through InventoryService.bulkUpdate rather than a
              raw client update). Cosmetic canRestore gate mirrors the route's
              'items:update' assertion; hidden entirely for viewers/staff who
              would just get a 403. */}
          {item.status === 'archived' && canRestore ? (
            <Button
              variant="outline"
              size="sm"
              onPress={() => void restoreItem()}
              disabled={restoring}
              leading={
                restoring ? (
                  <ActivityIndicator size="small" color={c.ink} />
                ) : (
                  <RotateCcw size={14} color={c.ink} strokeWidth={1.6} />
                )
              }
              // 44pt, not the small Button's 36.
              style={{ marginTop: 12, alignSelf: 'flex-start', minHeight: MIN_TAP }}
            >
              {restoring ? 'Restoring…' : 'Restore'}
            </Button>
          ) : null}
          {item.status === 'active' && canRestore ? (
            <Button
              variant="outline"
              size="sm"
              onPress={confirmArchive}
              disabled={archiving}
              style={{ marginTop: 12, alignSelf: 'flex-start', minHeight: MIN_TAP }}
            >
              {archiving ? ARCHIVE_COPY.busyLabel : ARCHIVE_COPY.confirmLabel}
            </Button>
          ) : null}
        </View>

        {/* Image — with a photo, tapping it VIEWS full-screen (PhotoViewer);
            the REPLACE pill is its own sibling Pressable stacked above, so
            replace never hijacks the view tap. With no photo the whole tile
            keeps opening the add sheet. photoBusy disables both paths. */}
        <View style={lg ? GLASS_ITEM.photoBlock : { paddingHorizontal: 20, marginTop: 10 }}>
          <View>
            <Pressable
              onPress={item.imageUrl ? () => setPhotoViewerOpen(true) : () => openPhotoActions()}
              disabled={photoBusy}
              style={({ pressed }) => ({ opacity: pressed && !photoBusy ? 0.85 : 1 })}
              accessibilityRole="button"
              accessibilityLabel={item.imageUrl ? 'View photo' : 'Add photo'}
            >
              <View
                style={[
                  {
                    aspectRatio: 4 / 3,
                    borderRadius: 14,
                    overflow: 'hidden',
                    borderWidth: 1,
                    borderColor: c.hair,
                    // A photo sits on white in both modes (DESIGN-SPEC 6.14), so a
                    // photo shot on white reads the same in light and dark; the
                    // empty tile is the recessed fill (paper2 is the card colour
                    // in dark, so it showed nothing there).
                    backgroundColor: item.imageUrl ? PHOTO_BACKGROUND : c.sunk,
                    justifyContent: 'center',
                    alignItems: 'center',
                  },
                  // Liquid Glass: the grouped tile's corner and line; an empty
                  // tile is the content glass.
                  lg && glassItemStyles(lg).photoTile,
                  lg && (item.imageUrl ? null : glassItemStyles(lg).photoEmpty),
                ]}
              >
                {item.imageUrl ? (
                  <CachedImage
                    uri={item.imageUrl}
                    style={{ width: '100%', height: '100%' }}
                    recyclingKey={`${item.id}-${item.imageUrl}`}
                  />
                ) : (
                  // Keyed like Replace (the same words' type): no image here
                  // to load again.
                  <View key={`add-photo-${scaleKey}`} style={{ alignItems: 'center', gap: 8 }}>
                    <Camera size={28} color={c.ink3} strokeWidth={1.4} />
                    <Mono size={11} tracking={0.12} upper color={c.ink3}>
                      Tap to add photo
                    </Mono>
                  </View>
                )}
                {photoBusy ? (
                  <View
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      bottom: 0,
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    {/* The busy mark on its own card chip, so it reads over any
                        photo in both modes (it was white on a fixed dark wash). */}
                    <View
                      style={{
                        width: MIN_TAP,
                        height: MIN_TAP,
                        borderRadius: MIN_TAP / 2,
                        borderWidth: 1,
                        borderColor: c.hair2,
                        backgroundColor: c.card,
                        // The chip's glass fill and edge (a code palette, never a stored colour).
                        ...(lg && glassItemStyles(lg).photoChip),
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <ActivityIndicator color={c.ink} />
                    </View>
                  </View>
                ) : null}
              </View>
            </Pressable>
            {item.imageUrl && !photoBusy ? (
              // Replace sits over the photo as a card chip with the control
              // border, in the device's mode (it was white words on a fixed dark
              // wash), and is a real 44pt frame rather than a 26pt pill with
              // hitSlop.
              <Pressable
                key={`replace-${scaleKey}`}
                onPress={() => openPhotoActions()}
                disabled={photoBusy}
                accessibilityRole="button"
                accessibilityLabel="Replace photo"
                style={({ pressed }) => ({
                  position: 'absolute',
                  bottom: 10,
                  right: 10,
                  minHeight: MIN_TAP,
                  backgroundColor: c.card,
                  borderWidth: 1,
                  borderColor: c.hair2,
                  // The chip's glass fill and edge (a code palette, never a stored colour).
                  ...(lg && glassItemStyles(lg).photoChip),
                  paddingHorizontal: lg ? 14 : 12,
                  borderRadius: lg ? MIN_TAP / 2 : 10,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  opacity: pressed ? 0.8 : 1,
                })}
              >
                <Camera size={13} color={c.ink} strokeWidth={1.6} />
                <Mono size={11} tracking={0.12} upper color={c.ink}>
                  Replace
                </Mono>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Tab bar: the reference's segmented switch (DESIGN-SPEC 6.5), a
            recessed track with the chosen tab on the card. Stacked one per
            line when the widest label is wider than its segment. */}
        <View
          key={`tabs-${scaleKey}`}
          accessibilityRole="tablist"
          style={[
            styles.tabsRow,
            stackTabs ? styles.tabsStacked : null,
            { backgroundColor: c.sunk, borderColor: c.hair },
            // Liquid Glass: the iOS segmented track (.ios-seg).
            lg && glassSegTrack(lg),
            lg && GLASS_ITEM.tabsTrack,
          ]}
        >
          <TabButton
            label="Overview"
            active={tab === 'overview'}
            stacked={stackTabs}
            onPress={() => setTab('overview')}
          />
          <TabButton
            label="Movements"
            active={tab === 'movements'}
            stacked={stackTabs}
            onPress={() => setTab('movements')}
          />
          <TabButton
            label="Activity"
            active={tab === 'activity'}
            stacked={stackTabs}
            onPress={() => setTab('activity')}
          />
        </View>

        {tab === 'overview' ? (
          <View style={lg ? GLASS_ITEM.column : { paddingHorizontal: 20, gap: 14 }}>
            {/* A live text-size change lays the open Overview out again (docket
                B61 part 3): everything but SerialsCard is remounted on a new
                size, in two fragments, so SerialsCard keeps its rows and
                sheets and keys its own card inside. */}
            <React.Fragment key={`overview-top-${scaleKey}`}>
            {/* Liquid Glass: the board's figure tiles over the stock card,
                which then holds the doubts, the steps and the actions. */}
            {lg ? (
              <GlassItemFigures
                lg={lg}
                onHand={item.quantity_on_hand}
                unit={item.unit_of_measure}
                status={status}
                reorderPoint={item.reorder_point}
                reorderQuantity={item.reorder_quantity}
              />
            ) : null}
            {/* Stock card */}
            {/* Liquid Glass: the figures sit over the card, so it opens 4pt
                under its edge (the steps' own 16 above them, or a doubt's 6). */}
            <Card hero style={{ padding: lg ? 16 : 20, paddingTop: lg ? 4 : undefined }}>
              {lg ? null : <Eyebrow>ON HAND</Eyebrow>}
              {lg ? null : (
                <View
                  style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 8 }}
                >
                  {/* capTo(56, 48) resolves to exactly 1 — no growth, by design.
                      56pt is already ~4x body; doubling it evicts the unit of
                      measure and the status pill from the hero card entirely. */}
                  <Mono
                    size={56}
                    tracking={-0.025}
                    color={c.ink}
                    maxFontSizeMultiplier={capTo(56, TYPE_CEILING.display)}
                    style={{ fontFamily: FONT.display }}
                  >
                    {item.quantity_on_hand}
                  </Mono>
                  <Body size={16} color={c.ink3}>
                    {item.unit_of_measure}
                  </Body>
                  <View style={{ marginLeft: 'auto' }}>
                    {status === 'ok' ? <Pill status="ok">OK</Pill> : null}
                    {status === 'warn' ? <Pill status="warn">LOW</Pill> : null}
                    {status === 'crit' ? <Pill status="crit">OUT</Pill> : null}
                  </View>
                </View>
              )}
              {/* The doubt over the number, and what waits in the outbox, in the
                  mode's warning ink (5.40:1 on the light card, 9.33:1 on the
                  dark one; the single-mode amber was 3.58:1 on the light card). */}
              {unconfirmed ? (
                <Mono size={11.5} tracking={0.04} color={c.warnText} style={{ marginTop: 6 }}>
                  {unconfirmedOnHandLabel(unconfirmed)}
                </Mono>
              ) : null}
              {queuedAdjust.count > 0 ? (
                <Mono size={11.5} tracking={0.04} color={c.warnText} style={{ marginTop: 6 }}>
                  {queuedOnHandLabel(queuedAdjust)}
                </Mono>
              ) : null}
              {lg ? null : (
                <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ marginTop: 6 }}>
                  Reorder at {item.reorder_point} · suggested reorder {item.reorder_quantity}
                </Mono>
              )}

              {canQuickAdjust ? (
                <>
                  <View style={styles.quickAdjust}>
                    <QuickBtn label="−5" onPress={() => openAdjust(-5)} disabled={busy} />
                    <QuickBtn label="−1" onPress={() => openAdjust(-1)} disabled={busy} />
                    <QuickBtn label="+1" onPress={() => openAdjust(1)} disabled={busy} />
                    <QuickBtn label="+5" onPress={() => openAdjust(5)} disabled={busy} />
                  </View>

                  <Button
                    block
                    variant="outline"
                    onPress={() => openAdjust(null)}
                    leading={<ArrowLeftRight size={16} color={c.ink} strokeWidth={1.5} />}
                    style={{ marginTop: 12 }}
                  >
                    Adjust with reason
                  </Button>
                </>
              ) : null}
              {canTransfer ? (
                <Button
                  block
                  variant="outline"
                  onPress={() => setMoveOpen(true)}
                  leading={<Boxes size={16} color={c.ink} strokeWidth={1.5} />}
                  style={{ marginTop: 10 }}
                >
                  Transfer / put away
                </Button>
              ) : null}
              {/* Remove-from-rack write-off (2026-07-23): draws down ONE rack,
                  leaving stock in every other rack alone — the tool a DC4
                  manager reached for when they archived a whole book to clear
                  one rack.
                  Only meaningful on an active item that still holds stock. */}
              {canAdjustStock && item.status !== 'archived' && item.quantity_on_hand > 0 ? (
                <Button
                  block
                  variant="outline"
                  onPress={() => setRemoveOpen(true)}
                  leading={<PackageMinus size={16} color={c.ink} strokeWidth={1.5} />}
                  style={{ marginTop: 10 }}
                >
                  Remove from rack
                </Button>
              ) : null}
              {canStartCounts &&
              isCountableItem({ status: item.status, is_rental: item.is_rental, is_bundle: item.is_bundle }) ? (
                <Button
                  block
                  variant="outline"
                  onPress={() => setCountOpen(true)}
                  leading={<ClipboardCheck size={16} color={c.ink} strokeWidth={1.5} />}
                  style={{ marginTop: 10 }}
                >
                  {COUNT_THIS_ITEM_LABEL}
                </Button>
              ) : null}
              {canReportProblem ? (
                <Button
                  block
                  variant="outline"
                  onPress={() =>
                    router.push({
                      pathname: '/maintenance/new',
                      // Deep-link HINT only — MaintenanceRequestsService.create()
                      // re-derives and validates this id server-side (uuid shape
                      // + THIS org) before it is ever attached to a request
                      // (binding constraint 6, mirrors web's ReportProblemButton
                      // doc comment for this identical launch point).
                      params: { itemId: item.id },
                      // .expo/types/router.d.ts is stale (regenerated only by
                      // the Expo dev server) and predates Task 19's route —
                      // same cast maintenance.tsx's own 'New' button needs.
                      // The double cast (TS's own suggested escape hatch) is
                      // required because an unregistered pathname doesn't
                      // structurally overlap any registered route's object
                      // shape, unlike the plain-string form.
                    } as unknown as Href)
                  }
                  leading={<Wrench size={16} color={c.ink} strokeWidth={1.5} />}
                  style={{ marginTop: 10 }}
                >
                  Report a problem
                </Button>
              ) : null}
              {/* Task 4 (Model B / SKU grouping clarity): quantity is a
                  PER-PLACEMENT field — adjusting it here only changes
                  on-hand at this item's specific rack/charter, never other
                  placements sharing the same SKU. Copy/UX only, no logic
                  change. */}
              <Body muted size={12} style={{ marginTop: 10, textAlign: 'center' }}>
                This placement only — on-hand adjustments here apply just to this rack/charter, not
                other placements of this SKU.
              </Body>
            </Card>

            {/* Last physical count (F1-3). "Count this item" stays in the
                stock card above, so the card is not given onCount. */}
            <ItemVerificationCard
              view={verification.view}
              onRetry={verification.reload}
              canOpenCounts={canOpenCounts}
              onOpenCount={(cycleCountId) => router.push(`/cycle-count/${cycleCountId}` as Href)}
              onOpenMovements={() => setTab('movements')}
              onOpenIssue={(occurrenceId) => router.push(`/exceptions/${occurrenceId}` as Href)}
            />

            {/* Meta card */}
            <Card padding={0}>
              <MetaRow label="UNIT COST" value={`$${item.unit_cost.toFixed(2)}`} />
              <Hair inset={20} />
              <MetaRow label="RETAIL PRICE" value={`$${item.retail_price.toFixed(2)}`} />
              <Hair inset={20} />
              <MetaRow label="INVENTORY VALUE" value={`$${inventoryValue.toFixed(2)}`} />
              {item.supplier_name ? (
                <>
                  <Hair inset={20} />
                  <MetaRow label="SUPPLIER" value={item.supplier_name} />
                </>
              ) : null}
            </Card>
            {/* Task 4: name, SKU, cost, price, category, etc. are SHARED
                across every placement of this SKU (see InventoryService.update,
                Task 3) — none of them are editable in-app, so this just tells
                the user what "Edit on web" (below) will affect. */}
            {displayGroup ? (
              // Group selected (0400): the record's display group, and Remove
              // from group for someone who can edit items (the permission alone
              // decides, as for Ungroup; cosmetic, the route refuses on its own).
              <View style={{ gap: 8, alignItems: 'center' }}>
                <Body muted size={12.5} style={{ textAlign: 'center' }}>
                  {GROUP_COPY.itemPageInGroup(displayGroup.name ?? DISPLAY_GROUP_FALLBACK_NAME)}
                </Body>
                {canMakeOwnItem ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={onRemoveFromGroup}
                    disabled={groupBusy}
                    leading={groupBusy ? <ActivityIndicator size="small" color={c.ink} /> : undefined}
                    // 44pt, not the small Button's 36.
                    style={{ minHeight: MIN_TAP }}
                  >
                    {GROUP_COPY.removeAction}
                  </Button>
                ) : null}
              </View>
            ) : null}
            {skuSiblings && skuSiblings > 0 ? (
              // Ungroup (0399): other records this member can read share the
              // SKU. Say how many, and offer the way to change this one alone.
              <View style={{ gap: 8, alignItems: 'center' }}>
                <Body muted size={12.5} style={{ textAlign: 'center' }}>
                  {sharedSkuNoteCopy(skuSiblings, item.sku)}
                </Body>
                {canMakeOwnItem ? (
                  item.is_bundle ? (
                    <Body muted size={12.5} style={{ textAlign: 'center' }}>
                      {GROUPING_ERROR_WORDS.kit}
                    </Body>
                  ) : item.group_id ? (
                    <Body muted size={12.5} style={{ textAlign: 'center' }}>
                      {GROUPING_ERROR_WORDS.family}
                    </Body>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onPress={onMakeOwnItem}
                      disabled={ungroupBusy}
                      leading={ungroupBusy ? <ActivityIndicator size="small" color={c.ink} /> : undefined}
                      // 44pt, not the small Button's 36.
                      style={{ minHeight: MIN_TAP }}
                    >
                      {UNGROUP_COPY.makeOwnItem}
                    </Button>
                  )
                ) : null}
              </View>
            ) : (
              <Body muted size={12.5} style={{ textAlign: 'center' }}>
                Shared across all placements of this SKU — name, SKU, cost, price, and category update
                everywhere this item lives when edited on web.
              </Body>
            )}

            {/* Location block — only render when at least one field is
                populated. Mirrors what the web detail page shows under
                its "Location & storage" section. */}
            {(() => {
              // WHICH ROWS, and why, lives in src/lib/placement-rows.ts — a
              // pure module so the answers can be TESTED. While this logic was
              // inline the only available test was a source-text pin, and a
              // source-text pin cannot tell a true row from a hidden one: it
              // happily pinned the wiring that fed the DISPLAY label ("38 · A")
              // into a comparison against a `locations.name` ("38-A"), which
              // hid the RACK row for essentially every item with a holding.
              const rows = buildPlacementRows({
                itemType: item.item_type,
                warehouseName: item.warehouse_name,
                charterName: item.charter_name,
                locationName: item.location_name,
                rackNumber: item.rack_number,
                rackRow: item.rack_row,
                legacyRackLabel: item.legacy_rack_label,
                crateColor: item.crate_color,
                crateNumber: item.crate_number,
                grade: item.grade,
                binLocation: item.bin_location,
                holdings: item.rackHoldings,
                elsewhere: item.elsewhere,
              });
              // 0371: a failed stock-in-other-warehouses read is SAID, never
              // left for the rows to present a partial view as the whole.
              const unavailableNote = elsewhereUnavailableNote(item.elsewhere);
              if (rows.length === 0 && !unavailableNote) return null;
              return (
                <>
                  {rows.length > 0 ? (
                    <Card padding={0}>
                      {rows.map((row, i) => (
                        <React.Fragment key={row.label}>
                          {i > 0 ? <Hair inset={20} /> : null}
                          <MetaRow label={row.label} value={row.value} dot={row.dot} />
                        </React.Fragment>
                      ))}
                    </Card>
                  ) : null}
                  {unavailableNote ? (
                    <Body muted size={12.5} style={{ textAlign: 'center' }}>
                      {unavailableNote}
                    </Body>
                  ) : null}
                  {/* Task 4: warehouse/charter/location/rack are PER-PLACEMENT —
                      they describe just this row, not the whole SKU. */}
                  {rows.length > 0 ? (
                    <Body muted size={12} style={{ textAlign: 'center' }}>
                      This placement only — describes just this rack/charter, not other placements
                      of this SKU.
                    </Body>
                  ) : null}
                </>
              );
            })()}

            </React.Fragment>

            {/* Serials — shown for either serial mode ('serial_optional' from
                migration 0295 carries serials for only part of its quantity)
                OR any item that already holds registry rows (tracking may have
                been switched off after receipts stamped serials). */}
            {item.tracking_type === 'serial' ||
            item.tracking_type === 'serial_optional' ||
            serialCount > 0 ? (
              <SerialsCard
                itemId={item.id}
                organizationId={item.organization_id}
                userId={user?.id ?? null}
                defaultWarehouseId={item.warehouse_id}
                canWrite={canWriteSerials}
                onCountChange={setSerialCount}
                refreshNonce={serialsPulls}
              />
            ) : null}

            <React.Fragment key={`overview-bottom-${scaleKey}`}>
            {item.description ? (
              <Card padding={16}>
                <Eyebrow>DESCRIPTION</Eyebrow>
                <Body style={{ marginTop: 8 }}>{item.description}</Body>
              </Card>
            ) : null}

            {/* Opens the web edit page in the browser: a link to VoiceOver (it
                had no role), in a frame at least 44pt tall. */}
            <Pressable
              onPress={openEdit}
              accessibilityRole="link"
              style={({ pressed }) => ({
                marginTop: 4,
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: MIN_TAP,
                paddingVertical: 10,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Mono size={11} tracking={0.12} upper color={c.ink}>
                  Edit on web
                </Mono>
                <ArrowUpRight size={12} color={c.ink} strokeWidth={1.6} />
              </View>
            </Pressable>
            </React.Fragment>
          </View>
        ) : null}

        {tab === 'movements' ? (
          <View key={`movements-${scaleKey}`} style={{ paddingHorizontal: lg ? 16 : 20 }}>
            {movementsError ? (
              <Body
                size={12.5}
                color={c.critText}
                accessibilityRole="alert"
                style={{ marginBottom: 12 }}
              >
                {movementsError}
              </Body>
            ) : null}
            {movementsLoading ? (
              <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
            ) : movements.length === 0 ? (
              movementsError ? null : (
                <View style={{ padding: 32, alignItems: 'center' }}>
                  <ArrowLeftRight size={32} color={c.ink4} strokeWidth={1.3} />
                  <Display size={18} style={{ marginTop: 12 }}>
                    No movements <Em>yet.</Em>
                  </Display>
                  <Body muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 280 }}>
                    Adjustments, receipts, and counts will appear here as you work.
                  </Body>
                </View>
              )
            ) : (
              <View style={{ gap: 8 }}>
                {movements.map((m) => (
                  <MovementCard
                    key={m.id}
                    movement={m}
                    canEditNotes={canEditNotes}
                    onEditNote={setNoteMovement}
                  />
                ))}
                <LoadMoreFooter
                  remaining={movementsRemaining}
                  loading={movementsLoadingMore}
                  onPress={() => void loadMoreMovements()}
                />
              </View>
            )}
          </View>
        ) : null}

        {tab === 'activity' ? (
          <View key={`activity-${scaleKey}`} style={{ paddingHorizontal: lg ? 16 : 20 }}>
            {activityError ? (
              <Body
                size={12.5}
                color={c.critText}
                accessibilityRole="alert"
                style={{ marginBottom: 12 }}
              >
                {activityError}
              </Body>
            ) : null}
            {activityLoading ? (
              <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
            ) : activityEntries.length === 0 ? (
              activityError ? null : (
                <View style={{ padding: 32, alignItems: 'center' }}>
                  <History size={32} color={c.ink4} strokeWidth={1.3} />
                  <Display size={18} style={{ marginTop: 12 }}>
                    No activity <Em>yet.</Em>
                  </Display>
                  <Body muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 280 }}>
                    Edits, archive/restore, serials, tags, and stock changes will appear here as
                    you work.
                  </Body>
                </View>
              )
            ) : (
              <View style={{ gap: 8 }}>
                {activityEntries.map((entry) =>
                  entry.kind === 'movement' ? (
                    <MovementCard
                      key={entry.id}
                      movement={entry.movement}
                      canEditNotes={canEditNotes}
                      onEditNote={setNoteMovement}
                    />
                  ) : (
                    <AuditCard key={entry.id} audit={entry.audit} />
                  ),
                )}
                <LoadMoreFooter
                  remaining={activityRemaining}
                  loading={activityLoadingMore}
                  onPress={() => void loadMoreActivity()}
                />
              </View>
            )}
          </View>
        ) : null}
      </ScrollView>

      <MovementNoteModal
        visible={noteMovement !== null}
        movementId={noteMovement?.id ?? ''}
        initialNote={noteMovement?.notes ?? null}
        onClose={() => setNoteMovement(null)}
        onSaved={(note) => {
          if (noteMovement) handleNoteSaved(noteMovement.id, note);
          setNoteMovement(null);
        }}
      />

      <AdjustModal
        visible={adjustOpen}
        item={item}
        initialDelta={adjustDelta}
        unconfirmed={unconfirmed}
        queued={queuedAdjust.count > 0 ? queuedAdjust : null}
        busy={busy}
        onClose={() => setAdjustOpen(false)}
        onConfirm={async (delta, reason, acknowledgedPurchaseOrderIds) => {
          const outcome = await adjust(delta, reason, acknowledgedPurchaseOrderIds);
          // A REFUSAL keeps the sheet open with the typed change and reason, so
          // the operator can fix what the server objected to instead of typing
          // both again; so does the open purchase order warning, which the
          // sheet shows. Saved and unconfirmed close it: after an unconfirmed
          // write, a sheet still holding the same change is one tap from
          // applying it twice.
          if (outcome && outcome.kind !== 'refused' && outcome.kind !== 'open_po') {
            setAdjustOpen(false);
          }
          return outcome;
        }}
        onOpenOrder={(purchaseOrderId) => {
          setAdjustOpen(false);
          router.push({ pathname: '/po/[id]', params: { id: purchaseOrderId } } as never);
        }}
      />

      <MoveStockModal
        visible={moveOpen}
        itemId={item.id}
        itemName={item.name}
        itemType={item.item_type}
        organizationId={item.organization_id}
        canCreateLocation={canCreateLocation}
        onClose={() => setMoveOpen(false)}
        onMoved={() => {
          void load();
          refreshVerification();
          if (tab === 'movements') void loadMovements();
          if (tab === 'activity') void loadActivity();
        }}
      />

      <ExceptionRecountSheet
        visible={countOpen}
        title={COUNT_THIS_ITEM_LABEL}
        itemId={item.id}
        orgId={orgId ?? null}
        online={!offline}
        onClose={() => setCountOpen(false)}
        onDone={() => {
          setCountOpen(false);
          // The card now says which open count holds the item.
          refreshVerification();
        }}
        onOpenCount={(cycleCountId) => {
          setCountOpen(false);
          router.push(`/cycle-count/${cycleCountId}` as Href);
        }}
      />

      <RemoveFromRackModal
        visible={removeOpen}
        itemId={item.id}
        itemName={item.name}
        organizationId={item.organization_id}
        onClose={() => setRemoveOpen(false)}
        onRemoved={() => {
          void load();
          refreshVerification();
          if (tab === 'movements') void loadMovements();
          if (tab === 'activity') void loadActivity();
        }}
      />

      {item.imageUrl ? (
        <PhotoViewer
          uri={item.imageUrl}
          visible={photoViewerOpen}
          onClose={() => setPhotoViewerOpen(false)}
          label={item.name}
        />
      ) : null}
    </View>
  );
}

function TabButton({
  label,
  active,
  stacked,
  onPress,
}: {
  label: string;
  active: boolean;
  /** One tab per line: the tab takes the track's width, not a third of it. */
  stacked: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  return (
    // A tab that says which one is open (it was a bare Pressable with no role
    // or state, so VoiceOver read three plain words). The open tab sits on the
    // card colour with a muted-ink ring, at 3:1 or more against the track in
    // both modes, and its words in full ink and semibold, so which tab is open
    // never rests on a faint fill or a colour alone.
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.tab,
        stacked ? styles.tabStacked : null,
        {
          borderColor: active ? c.ink3 : 'transparent',
          backgroundColor: active ? c.card : 'transparent',
          opacity: pressed ? 0.7 : 1,
        },
        // Liquid Glass: the iOS segment, its ring kept on the open one.
        lg && glassSegment(lg, active),
      ]}
    >
      {/* Chrome cap: three equal `flex: 1` columns with no break opportunity
          inside a word — uncapped, Movements breaks mid-word at 2x. The
          control ceiling is the segmented-control policy from lib/theme.
          The segmented track takes about 23pt from each column, so at the
          larger sizes on a narrow screen Movements can still outgrow its
          segment: the screen then stacks the tabs (shouldStackItemTabs), so
          the label is never cut to "Moveme…" nor shrunk below the size the
          user chose. */}
      <Body
        size={13}
        numberOfLines={1}
        maxFontSizeMultiplier={TAB_CAP}
        color={active ? c.ink : c.ink3}
        style={lg ? glassSegLabel(lg) : { fontFamily: active ? FONT.displaySemi : FONT.display }}
      >
        {label}
      </Body>
    </Pressable>
  );
}

/**
 * The tab labels are segmented-control chrome: 13pt against the control
 * ceiling. Each segment is (screen - 56) / 3 - 18pt wide, 70pt on a 320pt
 * zoomed screen, and Movements in Inter Tight semibold advances about 117.3pt
 * at the 22pt cap: past the width it needs, the tabs stack
 * (shouldStackItemTabs in lib/dynamic-type-layout).
 */
const TAB_CAP = capTo(13, TYPE_CEILING.control);

/**
 * One quick-adjust step (−5 / −1 / +1 / +5): the reference's stepper button,
 * the card fill with the control border, as the Scan tab's quick adjust draws
 * it. The four steps are one family; the sign in the label tells them apart
 * (the ink fill that marked +1 / +5 put two more ink buttons on a screen whose
 * one ink button commits the Adjust sheet). Announced as a button with its
 * words, and as dimmed while an adjustment is in flight.
 */
function QuickBtn({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.quickBtn,
        {
          backgroundColor: c.card,
          borderColor: c.hair2,
          opacity: disabled ? 0.4 : pressed ? 0.85 : 1,
        },
        // Liquid Glass: the board's tinted step (.ios-btn.tinted).
        lg && glassTintedStep(lg),
      ]}
    >
      {/* Four fixed `flex: 1` columns of pinned chrome — capped at the control
          ceiling, and allowed to ellipsize inside its own button rather than
          shove the neighbouring one off the strip. */}
      <Mono
        size={17}
        tracking={-0.012}
        numberOfLines={1}
        maxFontSizeMultiplier={capTo(17, TYPE_CEILING.control)}
        color={c.ink}
        style={lg ? glassTintedStepLabel(lg) : { fontFamily: FONT.display, flexShrink: 1 }}
      >
        {label}
      </Mono>
    </Pressable>
  );
}

function MetaRow({ label, value, dot }: { label: string; value: string; dot?: string | null }) {
  const { c } = useTheme();
  const lg = useGlass();
  const { fontScale } = useWindowDimensions();
  // Reflow, not a cap: label and value are both content (LOCATION / a rack
  // name, SUPPLIER / a vendor name) and `justify: space-between` gives neither
  // of them room to shrink into. Past the threshold the row becomes a
  // label-over-value stack, which is unbounded in the direction that is free.
  const stacked = shouldStackRow(fontScale);
  return (
    <View
      style={[
        {
          flexDirection: stacked ? 'column' : 'row',
          justifyContent: 'space-between',
          alignItems: stacked ? 'flex-start' : 'center',
          gap: stacked ? 4 : 0,
          paddingVertical: 14,
          paddingHorizontal: 16,
        },
        // Liquid Glass: the iOS row (56 at least, 10/16).
        lg && GLASS_ITEM.metaRow,
      ]}
    >
      {/* The label names the value beside it: muted ink, the reference's
          key colour (ink4 held it under AA). Liquid Glass: an iOS row's key
          in the ink and the system face, in sentence case. */}
      {lg ? (
        <Text style={[glassItemStyles(lg).metaLabel, { flexShrink: 1 }]}>
          {sentenceCase(label)}
        </Text>
      ) : (
        <Mono size={10.5} tracking={0.12} upper color={c.ink3} style={{ flexShrink: 1 }}>
          {label}
        </Mono>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
        {dot ? (
          // The crate colour's dot, ringed in muted ink so a white or a pale
          // crate still shows on the card (the hairline ring was 1.1-1.3:1).
          <View
            style={{
              width: 10,
              height: 10,
              borderRadius: 5,
              backgroundColor: dot,
              borderWidth: 1,
              borderColor: c.ink3,
            }}
          />
        ) : null}
        <Body
          size={15}
          color={c.ink}
          style={lg ? glassItemStyles(lg).metaValue : { fontFamily: FONT.display }}
        >
          {value}
        </Body>
      </View>
    </View>
  );
}

function MovementCard({
  movement,
  canEditNotes = false,
  onEditNote,
}: {
  movement: MovementRow;
  /** Cosmetic gate — manager+ or the granted 'movements:edit_notes' perm.
   *  The PATCH endpoint + RPC re-assert it, so this only hides the affordance. */
  canEditNotes?: boolean;
  /** Opens the screen's one note sheet for this movement (the screen saves
   *  the note and updates its movement list(s)). */
  onEditNote?: (movement: MovementRow) => void;
}) {
  const { c } = useTheme();
  const router = useRouter();
  const isAdd = movement.quantity_change > 0;
  // Display mapping lives in src/lib/movement-display.ts (unit-tested):
  //  - transfers show moved_quantity (net-zero delta is always 0); pre-0231
  //    rows have none → no number, never "0",
  //  - pre-0231 receipt rows' internal 'receipt_line' reason → 'PO receipt'
  //    (new rows already carry 'PO {number}').
  const amount = movementAmount(movement);
  const Icon = isAdd ? Plus : movement.quantity_change < 0 ? Minus : RotateCcw;
  // The pip repeats the icon's direction in the mode's tones (the icon is the
  // non-colour cue): accent for an add, refusal red for a removal, warning
  // amber for the rest.
  const pipColor = isAdd ? c.accent : movement.quantity_change < 0 ? c.critText : c.warnText;
  const verb = TYPE_LABEL[movement.movement_type] ?? movement.movement_type;
  const actor = actorText(movement.actor, movement.actor_deleted);
  // Source reference (Unit 3, web parity): what CAUSED this movement — an
  // order, cycle count, return, or bundle. referenceHref is null whenever
  // the type is unrecognized OR has no native detail screen (currently:
  // `return`) — that's the graceful-degrade signal to render a plain label
  // instead of a broken navigation, never a dead link/route.
  const referenceHref = referenceRoute(movement.reference_type, movement.reference_id);
  const referenceDisplayLabel = movement.reference_type
    ? (movement.reference_label ?? referenceTypeLabel(movement.reference_type))
    : null;
  // Web parity with the activity feed: the reason and the reference chip are
  // resolved from the SAME record, so a pick row would otherwise read
  // "Order pick (SO-000060) … SO-000060" on one card. The chip is the tappable
  // one, so the reason gives the handle up.
  const reasonLabel = reasonWithoutRefLabel(
    movementReasonLabel(movement.reason),
    referenceDisplayLabel,
  );
  // Web parity (Movement/Activity P1 review follow-up): from/to location
  // route line, e.g. "Rack A1 → Rack B2" for a transfer, "→ Rack B2" for a
  // receive, "Rack A1 →" for a removal. null whenever neither side resolved
  // to a name — formatMovementRoute (movement-display.ts) is the single
  // source of truth for this four-case logic, unit-tested there.
  const route = formatMovementRoute(movement.from_location_name, movement.to_location_name);
  return (
    <Card padding={12}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {/* The glyph well is recessed (sunk), as the reference's movement
            thumbnails sit in the row. */}
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.hair,
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            backgroundColor: c.sunk,
          }}
        >
          <Icon size={14} color={c.ink} strokeWidth={1.6} />
          <View
            style={{
              position: 'absolute',
              top: 4,
              right: 4,
              width: 5,
              height: 5,
              borderRadius: 3,
              backgroundColor: pipColor,
            }}
          />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Body size={14} color={c.ink} style={{ fontFamily: FONT.display }}>
            {verb}
            {reasonLabel ? ` · ${reasonLabel}` : ''}
          </Body>
          {/* Who, when and the source, and the route below: information, in
              the muted ink (ink4 held them under AA). */}
          <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 3 }}>
            {actor} ·{' '}
            {new Date(movement.created_at).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
            {referenceDisplayLabel ? (
              <Text
                onPress={referenceHref ? () => router.push(referenceHref as Href) : undefined}
                style={referenceHref ? { textDecorationLine: 'underline', color: c.ink } : undefined}
              >
                {' · '}
                {referenceDisplayLabel}
              </Text>
            ) : null}
          </Mono>
          {route ? (
            <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
              {route}
            </Mono>
          ) : null}
          {movement.notes ? (
            <Body
              size={12.5}
              muted
              numberOfLines={2}
              style={{ marginTop: 3, fontStyle: 'italic' }}
            >
              “{movement.notes}”
            </Body>
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          {amount.kind !== 'none' && (
            <Mono
              size={15}
              tracking={-0.012}
              // An add in the mode's accent, a removal in its refusal red: the
              // light-only mint ink was 2.7:1 on the dark card.
              color={
                amount.kind === 'moved'
                  ? c.ink
                  : amount.sign > 0
                    ? c.accent
                    : amount.sign < 0
                      ? c.critText
                      : c.ink
              }
              style={{ fontFamily: FONT.display }}
            >
              {amount.text}
            </Mono>
          )}
          <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
            {movement.previous_quantity} → {movement.new_quantity}
          </Mono>
        </View>
      </View>

      {/* Add/Edit note affordance — visible only to a caller who can edit
          notes (manager+ or granted 'movements:edit_notes') AND on a row whose
          note isn't system-managed. Pre-0231 'receipt_line' rows
          (note_editable=false) stash a machine receipt reference in notes that
          the RPC refuses to overwrite — never show the affordance for them.
          Opens the inline sheet below, which PATCHes /api/v1/movements/[id]/note. */}
      {canEditNotes && movement.note_editable ? (
        // A 44pt frame (the words alone were about 15pt tall), its words in
        // the muted ink.
        <Pressable
          onPress={() => onEditNote?.(movement)}
          accessibilityRole="button"
          accessibilityLabel={movement.notes ? 'Edit note' : 'Add note'}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            alignSelf: 'flex-start',
            minHeight: MIN_TAP,
            paddingRight: 8,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Edit3 size={12} color={c.ink3} strokeWidth={1.6} />
          <Mono size={10.5} tracking={0.12} upper color={c.ink3}>
            {movement.notes ? 'Edit note' : 'Add note'}
          </Mono>
        </Pressable>
      ) : null}
    </Card>
  );
}

/**
 * Add/edit-note bottom sheet — same sheet scaffolding as AdjustModal, no new
 * UI lib. Saves via the Bearer endpoint `PATCH /api/v1/movements/[id]/note`,
 * which drives the SECURITY DEFINER `edit_movement_note` RPC (the only
 * sanctioned write into the append-only ledger — mig 0274). Errors surface
 * INLINE and persist until the next attempt (project modal-error rule); the
 * server response's normalized `note` is echoed back so the optimistic card
 * update matches exactly what was stored (empty/whitespace → cleared).
 */
function MovementNoteModal({
  visible,
  movementId,
  initialNote,
  onClose,
  onSaved,
}: {
  visible: boolean;
  movementId: string;
  initialNote: string | null;
  onClose: () => void;
  onSaved: (note: string | null) => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Reset-by-remount: keying the content on the open/closed flip gives
          every open a fresh draft/error/busy seeded from `initialNote` — the
          reset the old visible-effect performed. */}
      <MovementNoteModalContent
        key={String(visible)}
        movementId={movementId}
        initialNote={initialNote}
        onClose={onClose}
        onSaved={onSaved}
      />
    </Modal>
  );
}

function MovementNoteModalContent({
  movementId,
  initialNote,
  onClose,
  onSaved,
}: {
  movementId: string;
  initialNote: string | null;
  onClose: () => void;
  onSaved: (note: string | null) => void;
}) {
  const { c, mode } = useTheme();
  const lg = useGlass();
  const [text, setText] = React.useState(initialNote ?? '');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The box's border deepens to ink while it is typed in, as the shared
  // Field's does.
  const [focused, setFocused] = React.useState(false);

  const hadNote = normalizeMovementNote(initialNote) !== null;
  // Nothing to save when the normalized draft equals the current note (incl.
  // both being empty) — mirrors "no-op edit" so we never round-trip needlessly.
  const nextNote = normalizeMovementNote(text);
  const isDirty = nextNote !== normalizeMovementNote(initialNote);
  // An unsaved note holds the phone update pop-up (update-prompt-holds.ts).
  useHoldUpdatePrompt(isDirty, 'item-note');

  async function submit() {
    if (busy || !isDirty) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ ok: boolean; note: string | null }>(
        `/api/v1/movements/${movementId}/note`,
        { method: 'PATCH', body: { note: text } },
      );
      onSaved(res.note ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the note. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        {/* Backdrop is a SIBLING behind the card, never its parent: a
            Pressable ancestor turns the sheet into one VoiceOver element.
            See the note in AdjustModalContent below. */}
        <View
          style={{ flex: 1, justifyContent: 'flex-end' }}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
        >
          <Pressable
            onPress={onClose}
            onAccessibilityTap={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
              // Liquid Glass: the --scrim tint (it never blurs the page).
              lg && glassScrim(lg),
            ]}
          />
          <View
            style={[
              {
                backgroundColor: c.card,
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                paddingTop: 12,
                paddingBottom: 36,
                paddingHorizontal: 22,
              },
              SHADOW.sheet,
              // Liquid Glass: the glass sheet (.ios-sheet.glass-strong), 8pt in.
              lg && GLASS_SHEET_CARD,
              lg && GLASS_SHEET_PADDING,
            ]}
          >
            {lg ? <GlassSheetBackdrop /> : null}
            <View style={{ alignItems: 'center', marginBottom: lg ? 12 : 18 }}>
              <View style={[styles.grabber, { backgroundColor: lg ? lg.ios.sep : c.ink5 }]} />
            </View>
            <Eyebrow>{hadNote ? 'EDIT NOTE' : 'ADD NOTE'}</Eyebrow>
            <Body muted size={12} style={{ marginTop: 6 }}>
              Notes are the only editable field on a movement — every change is recorded in the
              audit log.
            </Body>

            <View style={{ marginTop: 16, gap: 6 }}>
              <TextInput
                value={text}
                onChangeText={setText}
                accessibilityLabel="Note"
                placeholder="Add context for this movement…"
                placeholderTextColor={c.ink3}
                multiline
                maxLength={MOVEMENT_NOTE_MAX}
                autoFocus
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                style={{
                  fontFamily: FONT.displayRegular,
                  fontSize: 15,
                  minHeight: 90,
                  maxHeight: 180,
                  paddingHorizontal: 14,
                  paddingTop: 12,
                  paddingBottom: 12,
                  borderWidth: 1,
                  borderColor: focused ? c.ink : c.hair2,
                  borderRadius: 8,
                  color: c.ink,
                  backgroundColor: c.sunk,
                  textAlignVertical: 'top',
                }}
              />
              {error ? (
                <Body size={12.5} color={c.critText} accessibilityRole="alert">
                  {error}
                </Body>
              ) : null}
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <View style={{ flex: 1 }}>
                <Button block variant="ghost" onPress={onClose}>
                  Cancel
                </Button>
              </View>
              <View style={{ flex: 1 }}>
                <Button block onPress={() => void submit()} disabled={busy || !isDirty}>
                  {busy ? 'Saving…' : 'Save'}
                </Button>
              </View>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
  );
}

/**
 * "Load more (N remaining)" footer — the SerialsCard load-more affordance
 * (see SerialsCard below), extracted so both the Movements tab and the
 * Activity tab share one implementation. Renders nothing once `remaining`
 * hits 0 (fully paginated).
 */
function LoadMoreFooter({
  remaining,
  loading,
  onPress,
}: {
  remaining: number;
  loading: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  if (remaining <= 0) return null;
  return (
    // A button to VoiceOver (it had no role), and dimmed while a page loads.
    <Pressable
      onPress={onPress}
      disabled={loading}
      accessibilityRole="button"
      style={({ pressed }) => ({
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: MIN_TAP,
        paddingVertical: 13,
        opacity: loading ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      {loading ? (
        <ActivityIndicator color={c.ink} size="small" />
      ) : (
        <Mono size={11} tracking={0.12} upper color={c.ink}>
          Load more ({remaining} remaining)
        </Mono>
      )}
    </Pressable>
  );
}

/**
 * Audit event card for the Activity tab (Movement/Activity P4 Task 1) —
 * same Card/Body/Mono shell as MovementCard for visual consistency, no new
 * design system. `audit` is already a fully-formed, crash-safe
 * `AuditCardModel` built by `buildAuditCardModel` (item-activity.ts) — this
 * component only renders it, no metadata parsing here.
 */
function AuditCard({ audit }: { audit: AuditCardModel }) {
  const { c } = useTheme();
  const absolute = new Date(audit.createdAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const relative = formatRelativeTime(audit.createdAt);
  return (
    <Card padding={12}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.hair,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: c.sunk,
          }}
        >
          <Edit3 size={14} color={c.ink} strokeWidth={1.6} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Body size={14} color={c.ink} style={{ fontFamily: FONT.display }}>
            {audit.eventLabel}
          </Body>
          {/* Who and when, the fields an edit touched and its before → after
              rows: information, in the muted ink (ink4 and ink5 held them at
              1.8-3.7:1). */}
          <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 3 }}>
            {audit.actorName}
            {relative ? ` · ${relative}` : ''} · {absolute}
          </Mono>
          {audit.reason ? (
            <Body
              size={12.5}
              muted
              numberOfLines={2}
              style={{ marginTop: 3, fontStyle: 'italic' }}
            >
              “{audit.reason}”
            </Body>
          ) : null}
          {/* changed_keys chip — web parity (metadata-diff.tsx): buildAuditCardModel
              already nulls this out whenever diffRows is non-empty, so this only
              ever renders for LEGACY rows written before before/after capture. */}
          {audit.changedKeys && audit.changedKeys.length > 0 ? (
            <Mono size={10.5} tracking={0.02} color={c.ink3} style={{ marginTop: 6 }}>
              Fields on the edit (exact changes not recorded for this entry):{' '}
              {audit.changedKeys.map(humanizeFieldName).join(', ')}
            </Mono>
          ) : null}
          {/* Compact before → after rows, capped at AUDIT_DIFF_ROW_CAP with a
              "+N more" tail — metadata is untrusted jsonb, but everything
              here (diffRows/diffMoreCount) was already built crash-safely by
              buildAuditCardModel, so this is pure rendering. */}
          {audit.diffRows.length > 0 ? (
            <View style={{ marginTop: 6, gap: 3 }}>
              {audit.diffRows.map((row) => (
                <Mono key={row.field} size={10.5} tracking={0.02} color={c.ink3}>
                  {humanizeFieldName(row.field)}: {row.before} → {row.after}
                </Mono>
              ))}
              {audit.diffMoreCount > 0 ? (
                <Mono size={10.5} tracking={0.04} color={c.ink3}>
                  +{audit.diffMoreCount} more
                </Mono>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

/**
 * The ON HAND note while adjustments made offline wait in the outbox. The
 * number above does not include them: the server has not seen them yet.
 */
function queuedOnHandLabel(q: { count: number; net: number }): string {
  // Two or more can net to 0 ("+1" then "-1"); describeQueuedChanges says how
  // many, or "0" reads as nothing queued. The Adjust sheet uses the same words.
  return `Queued offline · ${describeQueuedChanges(q)} · sends when online`;
}

/**
 * The ON HAND label while an adjustment is unconfirmed. Two wordings because
 * they call for different things: while the write can still land, a refresh
 * may not settle it and the operator should wait; once it cannot, the next
 * read settles it (this screen re-reads by itself at that moment, and a pull
 * is the fallback when that read fails).
 */
function unconfirmedOnHandLabel(u: UnconfirmedStock): string {
  return u.mayStillLand
    ? 'Not confirmed · may still be saving'
    : 'Not confirmed · pull down to refresh';
}

/**
 * The sheet's save: the change, the chosen reason, and the ids of the orders
 * the open purchase order warning showed (empty on a first send).
 */
type AdjustConfirm = (
  delta: number,
  reason: StockReasonChoice,
  acknowledgedPurchaseOrderIds: readonly string[],
) => Promise<ItemAdjustOutcome | null>;

function AdjustModal({
  visible,
  item,
  initialDelta,
  unconfirmed,
  queued,
  busy,
  onClose,
  onConfirm,
  onOpenOrder,
}: {
  visible: boolean;
  item: Item;
  /** A quick button's change, filled in; null starts the change blank. */
  initialDelta: number | null;
  unconfirmed: UnconfirmedStock | null;
  /** Changes queued offline for this item and not sent yet; null = none. */
  queued: { count: number; net: number } | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: AdjustConfirm;
  onOpenOrder: (purchaseOrderId: string) => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Reset-by-remount: keying the content on the open/closed flip clears
          the delta/reason draft on every open — the reset the old
          visible-effect performed. */}
      <AdjustModalContent
        key={String(visible)}
        item={item}
        initialDelta={initialDelta}
        unconfirmed={unconfirmed}
        queued={queued}
        busy={busy}
        onClose={onClose}
        onConfirm={onConfirm}
        onOpenOrder={onOpenOrder}
      />
    </Modal>
  );
}

function AdjustModalContent({
  item,
  initialDelta,
  unconfirmed,
  queued,
  busy,
  onClose,
  onConfirm,
  onOpenOrder,
}: {
  item: Item;
  initialDelta: number | null;
  unconfirmed: UnconfirmedStock | null;
  queued: { count: number; net: number } | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: AdjustConfirm;
  onOpenOrder: (purchaseOrderId: string) => void;
}) {
  const { c, mode } = useTheme();
  const lg = useGlass();
  const [delta, setDelta] = React.useState(initialDelta === null ? '' : String(initialDelta));
  const [reason, setReason] = React.useState<StockReasonDraft>(EMPTY_STOCK_REASON);
  // The open purchase order warning the server answered for this change.
  // Any edit clears it, so "Add by hand anyway" is only ever for what was shown.
  const [warning, setWarning] = React.useState<
    Extract<ItemAdjustOutcome, { kind: 'open_po' }>['warning'] | null
  >(null);
  // Which box is being typed in: its border deepens to ink, as the shared
  // Field's does.
  const [focusedBox, setFocusedBox] = React.useState<'delta' | null>(null);

  const parsedDelta = parseInt(delta, 10);
  const isValid = !Number.isNaN(parsedDelta) && parsedDelta !== 0;
  const preview = isValid ? item.quantity_on_hand + parsedDelta : item.quantity_on_hand;
  const direction = isValid && parsedDelta < 0 ? 'remove' : 'add';
  const reasonCode = chosenStockReason(reason, direction);
  const reasonOk =
    isValid &&
    checkManualStockReason({
      quantityChange: parsedDelta,
      reasonCode,
      reasonText: reason.details,
    }).ok;

  async function confirm(acknowledgedPurchaseOrderIds: readonly string[]) {
    if (!isValid || !reasonCode || !reasonOk) return;
    const outcome = await onConfirm(
      parsedDelta,
      { code: reasonCode, details: reason.details },
      acknowledgedPurchaseOrderIds,
    );
    if (outcome?.kind === 'open_po') setWarning(outcome.warning);
  }

  return (
    // The frame (adjust-sheet-frame.tsx) is the sheet's shape, shared with the
    // scan tab's: the scrim is a sibling BEHIND the card (never its parent, so
    // VoiceOver reaches every control), the body scrolls, and Cancel/Confirm
    // stay fixed at the foot, below the top safe area.
    <AdjustSheetFrame
      onClose={onClose}
      scrimStyle={[
        { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
        // Liquid Glass: the --scrim tint (it never blurs the page).
        lg && glassScrim(lg),
      ]}
      cardStyle={[
        // Liquid Glass: the glass sheet (.ios-sheet.glass-strong), 8pt in.
        lg && GLASS_SHEET_CARD,
        lg && GLASS_SHEET_PADDING,
      ]}
      top={
        <>
          {lg ? <GlassSheetBackdrop /> : null}
          <View style={{ alignItems: 'center', marginBottom: lg ? 12 : 18 }}>
            <View style={[styles.grabber, { backgroundColor: lg ? lg.ios.sep : c.ink5 }]} />
          </View>
        </>
      }
      actions={
        <>
            <View style={{ flex: 1 }}>
              <Button block variant="ghost" onPress={onClose}>
                Cancel
              </Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button
                block
                wrap
                onPress={() => void confirm(purchaseOrderIdsShown(warning))}
                disabled={!reasonOk || busy}
              >
                {busy ? 'Saving…' : warning ? 'Add by hand anyway' : 'Confirm'}
              </Button>
            </View>
        </>
      }
    >
      <Eyebrow>ADJUST STOCK</Eyebrow>
      <Display size={24} style={{ marginTop: 10 }}>
        {item.name}
      </Display>
      {/* The base the NEW TOTAL is built on: information, in the muted
          ink. Field labels below likewise (ink4 held them under AA). */}
      <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
        on hand {item.quantity_on_hand} {item.unit_of_measure}
        {/* The NEW TOTAL below is built on this number, so when the last
            adjustment's outcome is unknown the sheet says so too — the
            moment someone re-enters a change is the moment a stale base
            turns into a double count. */}
        {unconfirmed ? ' · not confirmed' : ''}
        {/* Same reason for changes still waiting in the outbox: the base
            below does not include them. Worded as the card's note, so
            two changes that net to 0 never read as nothing queued. */}
        {queued !== null ? ` · ${describeQueuedChanges(queued)} queued offline` : ''}
      </Mono>

      <View style={{ marginTop: 20, gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Mono
            size={10}
            tracking={0.12}
            upper
            color={c.ink3}
            style={lg ? glassFieldLabel(lg) : undefined}
          >
            CHANGE (+ ADDS, − REMOVES)
          </Mono>
          <TextInput
            value={delta}
            onChangeText={(next) => {
              setDelta(next);
              setWarning(null);
            }}
            placeholder="e.g. -3 or 12"
            accessibilityLabel="Change, plus adds, minus removes"
            placeholderTextColor={c.ink3}
            keyboardType="numbers-and-punctuation"
            // A quick button filled the change in: the reason is what is left.
            autoFocus={initialDelta === null}
            onFocus={() => setFocusedBox('delta')}
            onBlur={() => setFocusedBox(null)}
            // Dynamic Type: minHeight + padding, not a hard 52pt frame —
            // this is the box the user types the adjustment INTO, and a
            // clipped value or caret here is a stock error. The box is
            // the recessed fill with the control border (paper2 is the
            // card colour in dark, so the box did not show there).
            style={[
              {
                fontFamily: FONT.display,
                fontSize: 18,
                minHeight: 52,
                paddingHorizontal: 14,
                paddingVertical: 12,
                borderWidth: 1,
                borderColor: focusedBox === 'delta' ? c.ink : c.hair2,
                borderRadius: 8,
                color: c.ink,
                backgroundColor: c.sunk,
              },
              // Liquid Glass: the field with the 3:1 line, in the system face.
              lg && glassFieldBox(lg, focusedBox === 'delta'),
              lg && glassFieldInput(lg),
            ]}
          />
        </View>
        {/* The reason, from core's list for this direction (a removal is
            offered the removal reasons), with details required for
            Other: core manual-stock-reason.ts, the rule the server asks
            again. */}
        <StockReasonFields
          direction={direction}
          value={reason}
          onChange={(next) => {
            setReason(next);
            setWarning(null);
          }}
        />
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            marginTop: 4,
          }}
        >
          <Mono
            size={10.5}
            tracking={0.12}
            upper
            color={c.ink3}
            style={lg ? glassFieldLabel(lg) : undefined}
          >
            NEW TOTAL
          </Mono>
          {/* Below zero in the mode's refusal red, at zero in its warning
              amber (the single-mode values were under AA in one mode). */}
          <Mono
            size={28}
            tracking={-0.022}
            color={preview < 0 ? c.critText : preview === 0 ? c.warnText : c.ink}
            style={lg ? glassItemStyles(lg).newTotal : { fontFamily: FONT.display }}
          >
            {preview}
          </Mono>
        </View>
      </View>

      {warning ? (
        <View style={{ marginTop: 14 }}>
          <OpenPurchaseOrderNotice warning={warning} onOpenOrder={onOpenOrder} />
        </View>
      ) : null}
    </AdjustSheetFrame>
  );
}

// ─── Serials ────────────────────────────────────────────────────────

interface SerialRow {
  id: string;
  serial_number: string;
  current_status: SerialStatus;
  receipt_line_id: string | null;
  created_at: string;
}

const SERIALS_PAGE_SIZE = 25;

/**
 * Serial registry card — paginated list (25/page, Load more), tap a row
 * to change status, long-press a manually-added row to delete it.
 * Receipt-captured rows (receipt_line_id set) are never deletable from
 * mobile; they keep the PO audit trail — change status instead.
 *
 * A status change, a delete and an add are saved by the server
 * (serials-api.ts), which checks who may make them and records them. A row
 * shows a change only once it is known to be saved.
 *
 * Errors surface INLINE in the card (persistent crit-red Text), per the
 * project's modal-error rule; Alert only supplements confirmations.
 */
function SerialsCard({
  itemId,
  organizationId,
  userId,
  defaultWarehouseId,
  canWrite,
  onCountChange,
  refreshNonce,
}: {
  itemId: string;
  organizationId: string;
  userId: string | null;
  defaultWarehouseId: string | null;
  canWrite: boolean;
  onCountChange: (count: number) => void;
  /** Counts the item screen's pulls: each one reads the list again. */
  refreshNonce: number;
}) {
  const { c } = useTheme();
  // The card is measured afresh at a new text size; its rows, sheets and
  // reads are this component's state and are not remounted (docket B61).
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);
  const [rows, setRows] = React.useState<SerialRow[]>([]);
  const [total, setTotal] = React.useState(0);
  const totalRef = React.useRef(total);
  React.useLayoutEffect(() => {
    totalRef.current = total;
  });
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [mutatingId, setMutatingId] = React.useState<string | null>(null);
  const [statusTarget, setStatusTarget] = React.useState<SerialRow | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  // The account, organization and item the rows are shown for. A change is
  // sent under them, and an answer that arrives after any of them changed
  // touches nothing.
  const shownFor = `${userId ?? ''}:${organizationId}:${itemId}`;
  const shownForRef = React.useRef(shownFor);
  React.useLayoutEffect(() => {
    shownForRef.current = shownFor;
  });
  // One status change or delete at a time. Held in a ref too, so two taps in
  // one frame send one.
  const changing = React.useRef(false);
  // Counts the status changes and deletes started, so a read begun before
  // one of them is not shown over its result.
  const changes = React.useRef(0);

  // `quiet`: a read that fails says nothing and leaves what the card says.
  const fetchPage = React.useCallback(
    async (offset: number, quiet = false): Promise<{ rows: SerialRow[]; count: number } | null> => {
      const {
        data,
        count,
        error: qErr,
      } = await supabase
        .from('serial_registry')
        .select('id, serial_number, current_status, receipt_line_id, created_at', {
          count: 'exact',
        })
        .eq('organization_id', organizationId)
        .eq('item_id', itemId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + SERIALS_PAGE_SIZE - 1);
      if (qErr) {
        if (!quiet) setError(qErr.message);
        return null;
      }
      const mapped: SerialRow[] = (data ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: r.id as string,
          serial_number: r.serial_number as string,
          current_status: isSerialStatus(r.current_status) ? r.current_status : 'available',
          receipt_line_id: (r.receipt_line_id as string | null) ?? null,
          created_at: r.created_at as string,
        };
      });
      return { rows: mapped, count: count ?? 0 };
    },
    [itemId, organizationId],
  );

  // NOTE: `loading` starts true and `error` starts null, so reload() needs no
  // synchronous pre-await resets on mount; the post-add refresh below sets the
  // flags itself before re-invoking reload().
  const reload = React.useCallback(async () => {
    const res = await fetchPage(0);
    if (res) {
      setRows(res.rows);
      setTotal(res.count);
      onCountChange(res.count);
    }
    setLoading(false);
  }, [fetchPage, onCountChange]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await; the effect synchronizes with the server
    void reload();
  }, [reload]);

  // The item screen's pull: the list is read again, so a card left with no
  // rows after a change that is not known can be read without leaving the
  // item. A read that answers replaces the rows and what was said about the
  // old ones; one that fails leaves the card as it was and says nothing.
  // While a change is out nothing is read, and a read that a change started
  // during is dropped: the change's own result says what is shown.
  const readAgain = React.useCallback(async () => {
    if (changing.current) return;
    const startedFor = shownForRef.current;
    const startedAt = changes.current;
    const res = await fetchPage(0, true);
    if (!res || changing.current || changes.current !== startedAt) return;
    if (shownForRef.current !== startedFor) return;
    setRows(res.rows);
    setTotal(res.count);
    onCountChange(res.count);
    setError(null);
    setLoading(false);
  }, [fetchPage, onCountChange]);

  const pulls = React.useRef(refreshNonce);
  React.useEffect(() => {
    if (pulls.current === refreshNonce) return;
    pulls.current = refreshNonce;
    void readAgain();
  }, [refreshNonce, readAgain]);

  async function loadMore() {
    if (loadingMore || loading) return;
    setLoadingMore(true);
    const res = await fetchPage(rows.length);
    if (res) {
      setRows((prev) => {
        // Dedupe by id — concurrent inserts can shift offset pages.
        const known = new Set(prev.map((r) => r.id));
        return [...prev, ...res.rows.filter((r) => !known.has(r.id))];
      });
      setTotal(res.count);
      onCountChange(res.count);
    }
    setLoadingMore(false);
  }

  // A row that is no longer on the item leaves the list and the count.
  function removeRow(id: string) {
    setRows((prev) => prev.filter((r) => r.id !== id));
    // The latest total is read from a ref (this runs after awaits), and the
    // parent is told here, never from inside a state updater.
    const nextTotal = Math.max(0, totalRef.current - 1);
    totalRef.current = nextTotal;
    setTotal(nextTotal);
    onCountChange(nextTotal);
  }

  // After a change whose result is not known (no clear answer, and the row
  // could not be read either): the list is read again. The rows shown are the
  // ones that read gives, or none when it fails too, and `message` is said
  // either way, after the read's own words.
  async function showNotKnown(message: string, startedFor: string) {
    const res = await fetchPage(0);
    if (shownForRef.current !== startedFor) return;
    if (res) {
      setRows(res.rows);
      setTotal(res.count);
      onCountChange(res.count);
    } else {
      setRows([]);
    }
    setError(message);
  }

  async function changeStatus(row: SerialRow, next: SerialStatus) {
    if (next === row.current_status) return;
    if (!userId || changing.current) return;
    changing.current = true;
    changes.current += 1;
    const startedFor = shownForRef.current;
    setMutatingId(row.id);
    setError(null);
    try {
      const outcome = await changeSerialStatus(
        {
          serialId: row.id,
          serialNumber: row.serial_number,
          status: next,
          orgId: organizationId,
          userId,
        },
        { client: supabase, isOnline },
      );
      if (shownForRef.current !== startedFor) return;
      if (outcome.kind === 'saved') {
        const saved = outcome.status;
        setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, current_status: saved } : r)));
        return;
      }
      if (outcome.kind === 'unconfirmed') {
        await showNotKnown(outcome.message, startedFor);
        return;
      }
      setError(outcome.message);
      if (outcome.kind === 'refused') {
        if (outcome.gone) removeRow(row.id);
        return;
      }
      // No clear answer came, and the row, read again, says what it has.
      const read = outcome.status;
      if (read === null) {
        removeRow(row.id);
        return;
      }
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id ? { ...r, current_status: isSerialStatus(read) ? read : 'available' } : r,
        ),
      );
    } finally {
      changing.current = false;
      setMutatingId(null);
    }
  }

  function confirmDelete(row: SerialRow) {
    if (!canDeleteSerial(row.receipt_line_id)) {
      setError('From PO receipt — change status instead.');
      return;
    }
    setError(null);
    // The account, organization and item the question is asked under: Delete
    // pressed after any of them changed sends nothing.
    const askedFor = shownForRef.current;
    Alert.alert('Delete serial?', `${row.serial_number} will be removed from the registry.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (shownForRef.current !== askedFor) return;
          void removeSerial(row);
        },
      },
    ]);
  }

  // After Delete: the server removes the serial number.
  async function removeSerial(row: SerialRow) {
    if (!userId || changing.current) return;
    changing.current = true;
    changes.current += 1;
    const startedFor = shownForRef.current;
    setMutatingId(row.id);
    try {
      const outcome = await deleteSerial(
        { serialId: row.id, serialNumber: row.serial_number, orgId: organizationId, userId },
        { client: supabase, isOnline },
      );
      if (shownForRef.current !== startedFor) return;
      if (outcome.kind === 'saved') {
        removeRow(row.id);
        return;
      }
      if (outcome.kind === 'unconfirmed') {
        await showNotKnown(outcome.message, startedFor);
        return;
      }
      setError(outcome.message);
      // The server answered that it is not there: it leaves the list.
      if (outcome.kind === 'refused' && outcome.gone) removeRow(row.id);
    } finally {
      changing.current = false;
      setMutatingId(null);
    }
  }

  const remaining = Math.max(0, total - rows.length);

  return (
    <>
      <Card key={`serials-${scaleKey}`} padding={0}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: 10,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <Eyebrow>SERIALS</Eyebrow>
            <Mono size={11} tracking={0.04} color={c.ink3}>
              {total}
            </Mono>
          </View>
          {canWrite ? (
            <Button
              size="sm"
              variant="outline"
              onPress={() => setAddOpen(true)}
              leading={<Plus size={13} color={c.ink} strokeWidth={1.6} />}
              // 44pt, not the small Button's 36.
              style={{ minHeight: MIN_TAP }}
            >
              Add serials
            </Button>
          ) : null}
        </View>

        {error ? (
          <Body
            size={12.5}
            color={c.critText}
            accessibilityRole="alert"
            style={{ paddingHorizontal: 16, paddingBottom: 10 }}
          >
            {error}
          </Body>
        ) : null}

        {loading ? (
          <ActivityIndicator color={c.ink} style={{ paddingVertical: 24 }} />
        ) : rows.length === 0 ? (
          error ? null : (
            <Body muted size={13} style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
              No serials recorded yet.
              {canWrite ? ' Use “Add serials” to register units manually.' : ''}
            </Body>
          )
        ) : (
          <>
            {rows.map((row) => (
              <React.Fragment key={row.id}>
                <Hair inset={16} />
                <Pressable
                  onPress={canWrite && !mutatingId ? () => setStatusTarget(row) : undefined}
                  onLongPress={canWrite && !mutatingId ? () => confirmDelete(row) : undefined}
                  disabled={!canWrite}
                  accessibilityRole={canWrite ? 'button' : undefined}
                  accessibilityLabel={`Serial ${row.serial_number}, ${SERIAL_STATUS_LABELS[row.current_status]}`}
                  style={({ pressed }) => ({
                    opacity: mutatingId === row.id ? 0.4 : pressed && canWrite ? 0.7 : 1,
                  })}
                >
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Mono size={12.5} tracking={-0.012} numberOfLines={1}>
                        {row.serial_number}
                      </Mono>
                      <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 3 }}>
                        {serialSourceLabel(row.receipt_line_id)} ·{' '}
                        {formatSerialDate(row.created_at)}
                      </Mono>
                    </View>
                    <SerialStatusPill status={row.current_status} />
                  </View>
                </Pressable>
              </React.Fragment>
            ))}

            {remaining > 0 ? (
              <>
                <Hair inset={16} />
                <Pressable
                  onPress={() => void loadMore()}
                  disabled={loadingMore}
                  accessibilityRole="button"
                  style={({ pressed }) => ({
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: MIN_TAP,
                    paddingVertical: 13,
                    opacity: loadingMore ? 0.5 : pressed ? 0.7 : 1,
                  })}
                >
                  {loadingMore ? (
                    <ActivityIndicator color={c.ink} size="small" />
                  ) : (
                    <Mono size={11} tracking={0.12} upper color={c.ink}>
                      Load more ({remaining} remaining)
                    </Mono>
                  )}
                </Pressable>
              </>
            ) : null}

            {canWrite ? (
              <>
                <Hair inset={16} />
                {/* How the rows work: information, in the muted ink (ink5 held
                    it at about 2:1). */}
                <Mono
                  size={10.5}
                  tracking={0.04}
                  color={c.ink3}
                  style={{ paddingHorizontal: 16, paddingVertical: 10 }}
                >
                  Tap a serial to change status · long-press to delete manual entries
                </Mono>
              </>
            ) : null}
          </>
        )}
      </Card>

      <SerialStatusSheet
        row={statusTarget}
        onClose={() => setStatusTarget(null)}
        onSelect={(next) => {
          const target = statusTarget;
          setStatusTarget(null);
          if (target) void changeStatus(target, next);
        }}
      />

      <AddSerialsModal
        visible={addOpen}
        itemId={itemId}
        organizationId={organizationId}
        userId={userId}
        defaultWarehouseId={defaultWarehouseId}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          setAddOpen(false);
          setLoading(true);
          setError(null);
          void reload();
        }}
      />
    </>
  );
}

/**
 * Which shared pill tone each serial status takes (components/ui/tones.ts
 * pillTone; integrator decision of 2026-10-18): available on the accent wash,
 * damaged and rma on the warning wash, rejected on the refusal wash, reserved
 * and sold the neutral pill. Every pair is at AA or better in both modes
 * (tones.test.ts measures the recipes; item-screens-structure.test.ts this
 * map). The old fixed tints from lib/serials.ts serialStatusColor read under
 * AA (light: damaged 3.36, reserved 1.99, rma 2.36; dark: rejected 2.94).
 */
const SERIAL_PILL_STATUS: Record<SerialStatus, PillStatus> = {
  available: 'ok',
  reserved: 'default',
  damaged: 'warn',
  rejected: 'crit',
  sold: 'default',
  rma: 'warn',
};

/**
 * A serial's status pill, on the shared pill tones (see SERIAL_PILL_STATUS).
 *
 * Delegates to the shared `Pill` rather than re-rolling it. The hand-rolled
 * copy this replaces had the same `height: 22` frame the shared Pill was fixed
 * out of, so at larger text sizes it painted its label straight through its own
 * border; a duplicate primitive is exactly how a fix fails to reach a screen.
 */
function SerialStatusPill({ status }: { status: SerialStatus }) {
  return (
    // Uppercased at the call site: the shared Pill takes its children verbatim
    // (every other call site passes OK / LOW / OUT), and the copy this replaces
    // rendered these labels through Mono's `upper`.
    <Pill status={SERIAL_PILL_STATUS[status]}>{SERIAL_STATUS_LABELS[status].toUpperCase()}</Pill>
  );
}

/**
 * Bottom-sheet status picker — same sheet scaffolding as AdjustModal.
 * (Alert.alert caps at 3 buttons on Android, so the 6-status pick needs
 * a real sheet.)
 */
function SerialStatusSheet({
  row,
  onClose,
  onSelect,
}: {
  row: SerialRow | null;
  onClose: () => void;
  onSelect: (status: SerialStatus) => void;
}) {
  const { c, mode } = useTheme();
  const lg = useGlass();
  return (
    <Modal
      visible={!!row}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop is a SIBLING behind the card, never its parent: a
          Pressable ancestor turns the sheet into one VoiceOver element.
          See the note in AdjustModalContent above. */}
      <View
        style={{ flex: 1, justifyContent: 'flex-end' }}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
      >
        <Pressable
          onPress={onClose}
          onAccessibilityTap={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
            // Liquid Glass: the --scrim tint (it never blurs the page).
            lg && glassScrim(lg),
          ]}
        />
        <View
          style={[
            {
              backgroundColor: c.card,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              paddingTop: 12,
              paddingBottom: 36,
              paddingHorizontal: 22,
            },
            SHADOW.sheet,
            // Liquid Glass: the glass sheet (.ios-sheet.glass-strong), 8pt in.
            lg && GLASS_SHEET_CARD,
            lg && GLASS_SHEET_PADDING,
          ]}
        >
          {lg ? <GlassSheetBackdrop /> : null}
          <View style={{ alignItems: 'center', marginBottom: lg ? 12 : 18 }}>
            <View style={[styles.grabber, { backgroundColor: lg ? lg.ios.sep : c.ink5 }]} />
          </View>
          <Eyebrow>SET STATUS</Eyebrow>
          <Mono size={14} tracking={-0.012} style={{ marginTop: 8 }} numberOfLines={1}>
            {row?.serial_number ?? ''}
          </Mono>

          <View
            style={{
              marginTop: 16,
              borderWidth: 1,
              borderColor: c.hair,
              borderRadius: 10,
              overflow: 'hidden',
            }}
          >
            {SERIAL_STATUSES.map((s, i) => {
              // The dot is the status's pill colour (SERIAL_PILL_STATUS), a mark
              // at 3:1 or more on the card in both modes; the word beside it
              // is the status itself, so colour is never the only cue.
              const tone = pillTone(SERIAL_PILL_STATUS[s], c);
              const current = row?.current_status === s;
              return (
                <React.Fragment key={s}>
                  {i > 0 ? <Hair /> : null}
                  <Pressable
                    onPress={() => onSelect(s)}
                    accessibilityRole="button"
                    accessibilityLabel={`Set status ${SERIAL_STATUS_LABELS[s]}`}
                    // The name replaces the row's words, so "Current" was never
                    // read: the current status is announced as selected.
                    accessibilityState={{ selected: current }}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      minHeight: MIN_TAP,
                      paddingHorizontal: 14,
                      paddingVertical: 13,
                      // The recessed fill: paper2 is the card colour in dark.
                      backgroundColor: pressed ? c.sunk : 'transparent',
                    })}
                  >
                    <View
                      style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone.fg }}
                    />
                    <Body size={15} style={{ flex: 1 }}>
                      {SERIAL_STATUS_LABELS[s]}
                    </Body>
                    {current ? (
                      <Mono size={10.5} tracking={0.12} upper color={c.ink3}>
                        Current
                      </Mono>
                    ) : null}
                  </Pressable>
                </React.Fragment>
              );
            })}
          </View>

          <Button block variant="ghost" onPress={onClose} style={{ marginTop: 12 }}>
            Cancel
          </Button>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Add-serials sheet — multiline "one per line" input + active-warehouse
 * picker. The server adds the rows as manual ones (serials-api.ts).
 * Every refusal renders INLINE and persists until the next attempt.
 * `onAdded` closes the sheet and reads the list again.
 */
function AddSerialsModal({
  visible,
  itemId,
  organizationId,
  userId,
  defaultWarehouseId,
  onClose,
  onAdded,
}: {
  visible: boolean;
  itemId: string;
  organizationId: string;
  userId: string | null;
  defaultWarehouseId: string | null;
  onClose: () => void;
  onAdded: (added: number) => void;
}) {
  // True after an add that got no clear answer, until an add is saved. It
  // lives here, not in the keyed content, so closing the sheet can act on it.
  const [notKnown, setNotKnown] = React.useState(false);

  // Closing after such an add reads the list again: the serial numbers may
  // be on the item.
  function closeSheet() {
    if (notKnown) {
      setNotKnown(false);
      onAdded(0);
      return;
    }
    onClose();
  }

  // Whether the sheet is open now, for a result that arrives after the sheet
  // it was sent from was closed.
  const openRef = React.useRef(visible);
  React.useLayoutEffect(() => {
    openRef.current = visible;
  });

  // An add with no clear answer whose sheet was closed while it was out. With
  // the sheet closed the list is read again now, as closing after such an add
  // does. Opened again by then: it is kept, so closing reads the list.
  function lateResult() {
    if (openRef.current) {
      setNotKnown(true);
      return;
    }
    onAdded(0);
  }

  // Warehouse list + selection live on the WRAPPER so the chosen warehouse
  // deliberately persists across opens (kept when still valid, exactly as the
  // old visible-effect's functional set did); the sheet's draft fields live in
  // the keyed content below and reset by remount instead.
  const [warehouses, setWarehouses] = React.useState<{ id: string; name: string }[] | null>(null);
  const [warehouseId, setWarehouseId] = React.useState<string | null>(null);
  const [warehousesError, setWarehousesError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const { data, error: whErr } = await supabase
        .from('warehouses')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .order('name');
      if (cancelled) return;
      if (whErr) {
        setWarehouses([]);
        setWarehousesError(`Could not load warehouses: ${whErr.message}`);
        return;
      }
      setWarehousesError(null);
      const list = (data ?? []) as { id: string; name: string }[];
      setWarehouses(list);
      setWarehouseId((prev) => {
        if (prev && list.some((w) => w.id === prev)) return prev;
        if (defaultWarehouseId && list.some((w) => w.id === defaultWarehouseId)) {
          return defaultWarehouseId;
        }
        return list[0]?.id ?? null;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, organizationId, defaultWarehouseId]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={closeSheet}
      statusBarTranslucent
    >
      {/* Reset-by-remount: keying the content on the open/closed flip clears
          the serial draft / inline error / busy flag on every open — the reset
          the old visible-effect performed. */}
      <AddSerialsModalContent
        key={String(visible)}
        itemId={itemId}
        organizationId={organizationId}
        userId={userId}
        warehouses={warehouses}
        warehouseId={warehouseId}
        setWarehouseId={setWarehouseId}
        warehousesError={warehousesError}
        recheck={notKnown}
        onNotKnown={setNotKnown}
        onLate={lateResult}
        onClose={closeSheet}
        onAdded={onAdded}
      />
    </Modal>
  );
}

function AddSerialsModalContent({
  itemId,
  organizationId,
  userId,
  warehouses,
  warehouseId,
  setWarehouseId,
  warehousesError,
  recheck,
  onNotKnown,
  onLate,
  onClose,
  onAdded,
}: {
  itemId: string;
  organizationId: string;
  userId: string | null;
  warehouses: { id: string; name: string }[] | null;
  warehouseId: string | null;
  setWarehouseId: (id: string) => void;
  warehousesError: string | null;
  /** The last add's result is not known: the next one reads the item whatever its answer. */
  recheck: boolean;
  onNotKnown: (notKnown: boolean) => void;
  /** An add with no clear answer ended after this sheet was closed. */
  onLate: () => void;
  onClose: () => void;
  onAdded: (added: number) => void;
}) {
  const { c, mode } = useTheme();
  const lg = useGlass();
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  // The box's border deepens to ink while it is typed in.
  const [focused, setFocused] = React.useState(false);
  // One inline error slot, exactly as before the split: a submit error (fresh
  // per open) or the warehouse-load error from the wrapper's fetch.
  const error = submitError ?? warehousesError;
  // The account, organization and item the sheet is open for: an answer that
  // arrives after any of them changed touches nothing.
  const shownFor = `${userId ?? ''}:${organizationId}:${itemId}`;
  const shownForRef = React.useRef(shownFor);
  React.useLayoutEffect(() => {
    shownForRef.current = shownFor;
  });
  // Held in a ref too, so two taps in one frame send one request.
  const submitting = React.useRef(false);
  // False once this sheet is closed (the content is made anew on each open).
  const shown = React.useRef(true);
  React.useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const parsed = React.useMemo(() => validateSerialInput(text), [text]);
  const canSubmit =
    !busy &&
    parsed.serials.length > 0 &&
    parsed.errors.length === 0 &&
    !!warehouseId &&
    !!userId;

  // The server adds the serial numbers. The sheet closes only once they are
  // known to be on the item.
  async function addSerials() {
    if (!canSubmit || !warehouseId || !userId) return;
    if (submitting.current) return;
    submitting.current = true;
    const startedFor = shownForRef.current;
    setBusy(true);
    setSubmitError(null);
    try {
      const outcome = await addItemSerials(
        {
          itemId,
          warehouseId,
          serials: parsed.serials,
          orgId: organizationId,
          userId,
          recheck,
        },
        { client: supabase, isOnline },
      );
      if (shownForRef.current !== startedFor) return;
      // Only a saved add ends a result that is not known.
      if (outcome.kind === 'saved') {
        onNotKnown(false);
        onAdded(outcome.added);
        return;
      }
      // No clear answer came: the request may be saved yet, whatever the read
      // said, so the list is read on closing and the next try reads the item
      // whatever its answer. A refusal is about this try's list only and
      // leaves an earlier result as it was.
      if (outcome.kind !== 'refused') {
        if (shown.current) onNotKnown(true);
        else onLate();
      }
      setSubmitError(outcome.message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        {/* Backdrop is a SIBLING behind the card, never its parent: a
            Pressable ancestor turns the sheet into one VoiceOver element.
            See the note in AdjustModalContent above. */}
        <View
          style={{ flex: 1, justifyContent: 'flex-end' }}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
        >
          <Pressable
            onPress={onClose}
            onAccessibilityTap={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
              // Liquid Glass: the --scrim tint (it never blurs the page).
              lg && glassScrim(lg),
            ]}
          />
          <View
            style={[
              {
                backgroundColor: c.card,
                borderTopLeftRadius: 24,
                borderTopRightRadius: 24,
                paddingTop: 12,
                paddingBottom: 36,
                paddingHorizontal: 22,
              },
              SHADOW.sheet,
              // Liquid Glass: the glass sheet (.ios-sheet.glass-strong), 8pt in.
              lg && GLASS_SHEET_CARD,
              lg && GLASS_SHEET_PADDING,
            ]}
          >
            {lg ? <GlassSheetBackdrop /> : null}
            <View style={{ alignItems: 'center', marginBottom: lg ? 12 : 18 }}>
              <View style={[styles.grabber, { backgroundColor: lg ? lg.ios.sep : c.ink5 }]} />
            </View>
            <Eyebrow>ADD SERIALS</Eyebrow>

            <View style={{ marginTop: 16, gap: 14 }}>
              <View style={{ gap: 6 }}>
                <Mono size={10} tracking={0.12} upper color={c.ink3}>
                  SERIAL NUMBERS (ONE PER LINE)
                </Mono>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder={'SN-0001\nSN-0002'}
                  // Named for VoiceOver with the label above it; without a name
                  // it read the placeholder's sample serials.
                  accessibilityLabel="Serial numbers, one per line"
                  placeholderTextColor={c.ink3}
                  multiline
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  style={{
                    fontFamily: FONT.mono,
                    fontSize: 13,
                    minHeight: 110,
                    maxHeight: 180,
                    paddingHorizontal: 14,
                    paddingTop: 12,
                    paddingBottom: 12,
                    borderWidth: 1,
                    borderColor: focused ? c.ink : c.hair2,
                    borderRadius: 8,
                    color: c.ink,
                    backgroundColor: c.sunk,
                    textAlignVertical: 'top',
                  }}
                />
                {parsed.serials.length > 0 && parsed.errors.length === 0 ? (
                  <Mono size={10.5} tracking={0.04} color={c.ink3}>
                    {parsed.serials.length} {parsed.serials.length === 1 ? 'serial' : 'serials'}{' '}
                    ready
                  </Mono>
                ) : null}
                {parsed.errors.map((e) => (
                  <Body key={e} size={12.5} color={c.critText}>
                    {e}
                  </Body>
                ))}
              </View>

              <View style={{ gap: 6 }}>
                <Mono size={10} tracking={0.12} upper color={c.ink3}>
                  WAREHOUSE
                </Mono>
                {warehouses === null ? (
                  <ActivityIndicator color={c.ink} style={{ alignSelf: 'flex-start' }} />
                ) : warehouses.length === 0 ? (
                  <Body size={12.5} color={c.critText}>
                    No active warehouses — create one before adding serials.
                  </Body>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {warehouses.map((w) => {
                      const selected = w.id === warehouseId;
                      return (
                        // The reference's chip: the recessed fill with the
                        // control border, the chosen one in ink; a 44pt target
                        // (it was 34pt) that says which warehouse is chosen.
                        <Pressable
                          key={w.id}
                          onPress={() => setWarehouseId(w.id)}
                          accessibilityRole="button"
                          accessibilityLabel={`Warehouse ${w.name}`}
                          accessibilityState={{ selected }}
                          style={({ pressed }) => ({
                            paddingHorizontal: 12,
                            minHeight: MIN_TAP,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: selected ? c.ink : c.hair2,
                            backgroundColor: selected ? c.ink : c.sunk,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: pressed ? 0.85 : 1,
                          })}
                        >
                          <Mono
                            size={11.5}
                            tracking={-0.012}
                            color={selected ? c.paper : c.ink}
                            style={{ fontFamily: FONT.display }}
                          >
                            {w.name}
                          </Mono>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>

              {error ? (
                <Body size={12.5} color={c.critText} accessibilityRole="alert">
                  {error}
                </Body>
              ) : null}
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
              <View style={{ flex: 1 }}>
                <Button block variant="ghost" onPress={onClose}>
                  Cancel
                </Button>
              </View>
              <View style={{ flex: 1 }}>
                <Button block onPress={() => void addSerials()} disabled={!canSubmit}>
                  {busy ? 'Adding…' : 'Add serials'}
                </Button>
              </View>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8) and the hero
  // 3pt off its top: the chips and the item's name sit where they did.
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  hero: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 8,
  },
  // The segmented track: padding 3, radius 10, the tabs sharing its width
  // (DESIGN-SPEC 6.5, the phone's action segments).
  tabsRow: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 16,
    marginBottom: 16,
    marginHorizontal: 20,
  },
  // The tabs one per line (shouldStackItemTabs): the gap and padding stay.
  tabsStacked: {
    flexDirection: 'column',
  },
  // A 44pt target that grows with its label (minHeight, never height).
  tab: {
    flex: 1,
    minWidth: 0,
    minHeight: MIN_TAP,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // A stacked tab is as tall as its label and as wide as the track: flex: 1
  // in a column would share out a height the track does not have.
  tabStacked: {
    flex: 0,
  },
  quickAdjust: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 16,
  },
  // The sheets' grabber: a decorative mark, drawn in the faint ink as every
  // phone sheet's is (it was a fixed translucent ink or paper per mode).
  grabber: {
    width: 36,
    height: 5,
    borderRadius: 100,
  },
  // Dynamic Type: minHeight so the strip grows with its labels (+1 / −1 /
  // Adjust) instead of clipping them; the labels themselves are capped at the
  // control ceiling in QuickBtn. 52pt and radius 14: the reference's stepper,
  // as the Scan tab's quick adjust draws it.
  quickBtn: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
