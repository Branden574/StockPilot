'use client';

import {
  Box,
  Check,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Hand,
  CalendarClock,
  Loader2,
  PackageCheck,
  PackageX,
  PenLine,
  Printer,
  RotateCcw,
  Save,
  ScanLine,
  Sparkles,
  Truck,
  Unlock,
  User,
  UserCog,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import {
  AssignDeliveryDialog,
  type DriverOption,
} from '@/components/orders/assign-delivery-dialog';
import { AssignPickerDialog } from '@/components/orders/assign-picker-dialog';
import { DetailSection, DetailSectionMeta } from '@/components/patterns/detail-section';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  approveOrderRequestAction,
  claimPickingAction,
  closePartialAction,
  confirmPhysicalSignatureAction,
  completePickingAction,
  denyOrderRequestAction,
  generatePackingSlipsAction,
  generatePickSlipAction,
  markInTransitAction,
  releasePickingAction,
  reopenPickingAction,
  setOrderInternalNotesAction,
  setOrderNeededByAction,
  stageOrderAction,
  suggestNeededByAction,
} from '@/server/actions/order-requests';
import {
  availableOrderActions,
  deletedDriverHandOverLine,
  derivePickingStatus,
  describeDepartureRisk,
  isManagerOrAbove,
  orderStatusLabelForFulfillment,
  previewPartialFulfilment,
  releaseOutcomeLine,
  returnCancelledReplacementLine,
  RETURNS_COPY,
  waitingForReturnLine,
  type CompletionConfirmCopy,
  type DepartureAction,
  type DepartureLine,
  type DepartureRisk,
  type LocalPickShortItem,
  type OrderStockGates,
  type PartialAction,
  type PartialPreview,
  type Role,
} from '@stockpilot/core';

import { ApprovePartialDialog } from '@/components/orders/approve-partial-dialog';
import { focusOrderLine } from '@/components/orders/focus-order-line';
import { useOrderStatusMeta } from '@/components/orders/order-status-config-provider';
import { ReleaseEarlyDialog } from '@/components/returns/exchange-panel';
import { releaseReturnReplacementAction } from '@/server/actions/returns';
import { isControlFlow } from '@/lib/control-flow';
import { DOWNSTREAM_PACKING_STATUSES } from '@/lib/orders/actions-panel-reads';
import { formatNeededBy } from '@/lib/orders/needed-by-format';
import { physicalSignatureRecordedMessage } from '@/lib/orders/sign-outcome';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import type { OrderRequestStatus } from '@/server/services/order-requests';

interface Props {
  orderId: string;
  status: OrderRequestStatus;
  internalNotes: string | null;
  /** Order's needed-by deadline (null = unset). Drives the AI suggest chip. */
  neededBy: string | null;
  /** The org's time zone (the page's one zone, from the readiness facts):
   *  the needed-by chip and the AI's suggested deadline print in it, so the
   *  server's HTML and the browser's hydration say the same time. */
  orgTimeZone: string;
  /** Whether the requester wrote a free-text note the AI could parse. */
  hasRequesterNote: boolean;
  fulfillmentType: 'pickup' | 'delivery';
  assignedDeliveryUserId: string | null;
  /** B23: the delivery went out and its driver deleted their account (core
   *  isDeliveryDriverDeleted, from the order's own columns). In transit, an
   *  approver who may hand it over reads who is left to do it. Omitted: false. */
  driverDeleted?: boolean;
  /** May this viewer hand the order over: the page's handOverAllowed, the
   *  rule the Collect signature link and the sign route apply (below manager
   *  rank, write access to the order's warehouse too). Only the
   *  deleted-driver line reads it. Omitted: false. */
  viewerMayHandOver?: boolean;
  signatureToken: string | null;
  /** Set when the Collect signature link is held back because the viewer
   *  owes an MFA step-up (migration 0389, desk check F2): the button stays
   *  enabled and says this instead of opening the sign page. */
  handOverMfaMessage?: string | null;
  /** Whether a signature exists — drives the "View signature" button. The
   *  actual data-URL blob is fetched lazily on dialog-open (see the sig
   *  dialog) instead of shipped in the RSC payload. */
  hasSignature: boolean;
  /** Whether to offer "Print warehouse slip". Its QR completes the hand-over
   *  with no sign-in, so its route asks the hand-over rule (mayHandOverOrder:
   *  the assigned driver, an approver of manager rank, or an approver with
   *  write access to the order's warehouse; never a viewer) and the page
   *  passes that rule's answer (handOverAllowed). Required, so no caller can
   *  offer it by leaving it out (slice E review: a viewer granted
   *  orders:approve, and an approver outside the warehouse who keeps the
   *  panel's reads, were offered it and refused). */
  canPrintWarehouseSlip: boolean;
  signedByName: string | null;
  signedAt: string | null;
  drivers: DriverOption[];
  /** Whether the viewer has orders:approve. Drives which manage-only
   *  sections render. False = staff driver assigned to this delivery
   *  who sees the panel ONLY for in-transit actions; they shouldn't
   *  see Approve / Deny / Reassign / Internal-Notes. Since security slice E
   *  (0416) the order page passes it only for an approver who may write to
   *  this order's warehouse (approverWritesHere): every step it gates asks
   *  that in the service and the database, so an approver outside the
   *  warehouse is offered none of them. */
  canApprove: boolean;
  /** Whether the viewer holds orders:assign_delivery, the permission
   *  assignDelivery and assign_order_delivery ask besides orders:approve
   *  (0390). Assign delivery shows only with both, as on the phone.
   *  Omitted: false (the button stays hidden). */
  canAssignDelivery?: boolean;
  /** The stock-dependent actions (core orderStockGates, fed by readiness on
   *  the server): "Approve partial" at pending_approval and "Resume
   *  fulfillment" at backordered, each hidden, enabled or DISABLED with the
   *  reason in `notice`. A failed readiness read disables them and says why;
   *  it never hides them as if stock were fine (pattern #1). Omitted: both
   *  hidden or waiting, no notice. */
  stockGates?: OrderStockGates;
  /** The note under Approve when a strict Approve would be refused (core
   *  approveShortNotice): "2 lines ask for more than is available now, so
   *  Approve will be refused. Use Approve partial or change the lines." */
  approveNotice?: string | null;
  /**
   * 0496: the items this order's own warehouse cannot pick in full, one line
   * each under Approve (core localPickShortItems: readiness's `pickable`,
   * exactly what a pick draws, against what Approve holds). A warning only:
   * Approve is offered and commits as before. Omitted: none.
   */
  approveLocalShort?: readonly LocalPickShortItem[];
  /**
   * What "Approve partial" (pending_approval) or "Resume fulfillment"
   * (backordered) would hold now, per item (F2-3, core
   * previewPartialFulfilment), built by the page from the same readiness read
   * as the strip and the stock gates. Both buttons open the approve-partial
   * dialog with it instead of committing on the first click. Null (or for the
   * other action): the dialog says stock could not be checked and offers no
   * confirm.
   */
  partialPreview?: PartialPreview | null;
  /**
   * 0496: the same warning for the step `partialPreview` is for (Approve
   * partial or Resume fulfillment), shown in its dialog before Confirm.
   * Omitted: none.
   */
  partialLocalShort?: readonly LocalPickShortItem[];
  /**
   * The confirm before "Mark picking complete" (F2-2, the SO-000100 button):
   * core describeCompletionConfirm over projectCompletePicking, built by the
   * page from the same readiness read as the strip. Null only when nothing
   * needs saying: a failed or missing read is a confirm too ("Stock couldn't
   * be checked"), so the confirm is never skipped for want of facts.
   * Required, so no caller can skip it by leaving it out.
   */
  completionConfirm: CompletionConfirmCopy | null;
  /**
   * The order's lines as the departure confirm reads them (core
   * DepartureLine): staging, "Mark in transit" and both signatures stop for a
   * confirm when a line is not fully picked (core describeDepartureRisk).
   * UI only: the server stays permissive, because shipping short is legitimate
   * (the backorder model).
   */
  departureLines: DepartureLine[];
  /** Picking claim/lock context. The shared state machine
   *  (`availableOrderActions`) reads these to decide which of
   *  claim / reassign / release / pick / complete render for THIS
   *  viewer at the picking statuses. */
  viewerRole: Role;
  viewerUserId: string;
  assignedPickerId: string | null;
  /** Resolved display name for `assignedPickerId`, or null. Drives the
   *  "Being picked by {name}" chip. */
  assignedPickerName: string | null;
  /** True when the assigned picker is no longer a member of the organization.
   *  Reopen picking releases that picker (migration 0521), so its dialog says so. */
  assignedPickerLeft?: boolean;
  /** Candidate pickers for the AssignPickerDialog (manager+ only; empty
   *  otherwise). Same active-members shape as `drivers`. */
  pickers: DriverOption[];
  /** Whether THIS viewer can actually pick this order — i.e. holds the pick
   *  permission (manager+ or items:update) AND has write access to the order's
   *  warehouse. The server computes it and the shared state machine reads it so
   *  the picking phase offers only view/print (never Claim/Pick/Complete/
   *  Release) to a viewer the backend would reject. */
  viewerCanPick: boolean;
  /**
   * Returns RX-2: this order is the live exchange replacement of an RMA.
   * While its RMA waits for the returned item (the return-first gate),
   * "Generate pick slip" and "Resume fulfillment" give way to the gate's
   * words and, for holders of returns:manage and orders:approve, "Release
   * before return is received". The driver's line is the banner's (review
   * fix P10). Null for an ordinary order.
   */
  replacement?: {
    returnId: string;
    returnNumber: string | null;
    waitingForReturn: boolean;
    /** The RMA was cancelled or denied: never picked again (desk check F3). */
    returnClosed?: boolean;
    canReleaseEarly: boolean;
    /** Kept for callers; the banner shows the driver's line (review fix P10). */
    driverLine: string | null;
    /** The view's exchange status and what this order holds now: the gate
     *  line says "Replacement reserved" only when something is held (review
     *  fix P5, core's waitingForReturnLine). */
    exchangeStatus?: string | null;
    held?: number | null;
  } | null;
  /**
   * Returns RX-2 review fix (counter taps): the RMA's Hand over arrived
   * (?sign=physical): open the Physical signature dialog once, when the order
   * is ready for the hand-over and this viewer may confirm it (and nothing
   * is short to confirm first); otherwise the panel as today.
   */
  openPhysicalSignature?: boolean;
  /** "SO-000123": the physical signature dialog names the order it records (fix round 1, verification V-2). */
  orderLabel?: string | null;
}

type BusyKey =
  | 'approve'
  | 'deny'
  | 'generate-pick-slip'
  | 'claim-picking'
  | 'release-picking'
  | 'complete-picking'
  | 'generate-packing-slips'
  | 'stage-pickup'
  | 'stage-delivery'
  | 'mark-in-transit'
  | 'close-partial'
  | 'physical-signature'
  | 'reopen-picking'
  | 'notes'
  | 'release-early'
  | null;

/** No item this warehouse cannot pick: nothing to warn about. */
const NO_LOCAL_SHORT: readonly LocalPickShortItem[] = [];

/** No stock check: nothing to offer, nothing to say. */
const NO_STOCK_GATES: OrderStockGates = {
  approvePartial: 'hidden',
  resume: 'waiting',
  notice: null,
  canRetry: false,
};

export function ManagerActionsPanel({
  orderId,
  status,
  internalNotes,
  neededBy,
  orgTimeZone,
  hasRequesterNote,
  fulfillmentType,
  assignedDeliveryUserId,
  driverDeleted = false,
  viewerMayHandOver = false,
  signatureToken,
  handOverMfaMessage = null,
  hasSignature,
  canPrintWarehouseSlip,
  signedByName,
  signedAt,
  drivers,
  canApprove,
  canAssignDelivery = false,
  stockGates = NO_STOCK_GATES,
  approveNotice = null,
  approveLocalShort = NO_LOCAL_SHORT,
  partialPreview = null,
  partialLocalShort = NO_LOCAL_SHORT,
  completionConfirm,
  departureLines,
  viewerRole,
  viewerUserId,
  assignedPickerId,
  assignedPickerName,
  assignedPickerLeft = false,
  pickers,
  viewerCanPick,
  replacement = null,
  openPhysicalSignature = false,
  orderLabel = null,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<BusyKey>(null);
  const [releaseOpen, setReleaseOpen] = React.useState(false);
  // The status as the page head's badge names it (OrderStatusBadge: the
  // org's label, a completed pickup "Handed over"). Liquid Glass's phone
  // next-step bar reads it from the button row's data-glass-status, an inert
  // hook (no Classic CSS reads it; the classic proof drops it).
  const statusMeta = useOrderStatusMeta(status);
  const statusLabel = orderStatusLabelForFulfillment(status, statusMeta.label, fulfillmentType);
  const gated = replacement?.waitingForReturn === true;
  // Desk check F3: a replacement whose RMA was cancelled or denied is never
  // picked again (the gate refuses it), so the pick slip and Resume go too.
  const returnClosed = replacement?.returnClosed === true;
  const pickBlocked = gated || returnClosed;
  async function releaseEarly(reason: string) {
    if (!replacement) return;
    setBusy('release-early');
    // This order is the replacement the page shows (desk check F7: a stale
    // page never releases a newer replacement).
    let res: Awaited<ReturnType<typeof releaseReturnReplacementAction>>;
    try {
      res = await releaseReturnReplacementAction({ id: replacement.returnId, orderId, reason });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the replacement may have been released.
      toast.error(requestUnconfirmedMessage(e, 'the replacement was released', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      router.refresh();
      return;
    }
    toast.success(releaseOutcomeLine(res.data.answer));
    setReleaseOpen(false);
    router.refresh();
  }
  const [rechecking, startRecheck] = React.useTransition();

  // Approval-class actions (approve, deny, the pick slip, packing slips,
  // staging, the picker and the driver, in transit, reopen, resume, close,
  // and handing the order over as an approver) all ask warehouse write, which
  // the app never gives a viewer (assertWarehouseAccess refuses it with
  // VIEW_ONLY_WRITE_REFUSED; the sign route's handOverAllowed
  // refuses a viewer who is not the driver). So a viewer granted
  // orders:approve is offered none of them, as on the phone
  // (orderManagerActions isViewerRole). Internal notes too: since 0395 (L129a)
  // setInternalNotes asks warehouse write, as the order update policy does,
  // so every save by a viewer would be refused (small fixes slice 2 review).
  const approves = canApprove && viewerRole !== 'viewer';
  const isDriverHere = assignedDeliveryUserId !== null && assignedDeliveryUserId === viewerUserId;
  // confirm_physical_signature (0248) admits a manager by role or the assigned
  // driver, not every approver (L125); the phone offers it the same way
  // (orderManagerActions physicalSignature).
  const offersPhysicalSignature = isManagerOrAbove(viewerRole) || isDriverHere;

  // Single source of truth for which picking affordances THIS viewer gets.
  // Never branch on status/role for picking here — read the shared machine.
  const actions = availableOrderActions({
    status,
    fulfillmentType,
    hasAssignedDelivery: assignedDeliveryUserId !== null,
    viewerRole,
    viewerUserId,
    assignedPickerId,
    assignedDeliveryUserId,
    viewerCanPick,
    // Offered (enabled, or disabled with the reason) unless the gates hide it.
    isShortStock: stockGates.approvePartial !== 'hidden',
    // 0390: Reassign picker and Reopen picking follow the effective
    // orders:approve, as assign_picking and reopen_picking decide them (a
    // granted staff member is offered both, a manager whose orders:approve
    // was revoked neither); the picker override stays manager rank. Never a
    // viewer (approves, above).
    canApproveOrders: approves,
    // RX-2: an exchange replacement and its return-first gate.
    isReplacement: replacement !== null,
    replacementGate: replacement ? (gated ? 'waiting' : returnClosed ? 'closed' : 'open') : null,
    canReleaseReplacement: replacement?.canReleaseEarly === true && approves,
  });
  // The stock notice belongs to the two stock-dependent statuses only.
  const stockNotice =
    approves && (status === 'pending_approval' || status === 'backordered')
      ? stockGates.notice
      : null;
  const shortNotice = approves && status === 'pending_approval' ? approveNotice : null;
  const localShort = approves && status === 'pending_approval' ? approveLocalShort : NO_LOCAL_SHORT;
  const isPickingPhase = status === 'pick_slip_generated' || status === 'picking_in_progress';
  const pickingStatus = derivePickingStatus(status, assignedPickerId);
  const [sigOpen, setSigOpen] = React.useState(false);
  // Signature blob is fetched on first dialog-open, then cached for the mount.
  const [sigUrl, setSigUrl] = React.useState<string | null>(null);
  const [sigLoading, setSigLoading] = React.useState(false);

  React.useEffect(() => {
    // NOTE: `sigLoading` must NOT be a dependency here — setting it below
    // would re-run the effect, whose cleanup cancels the in-flight fetch, so
    // the spinner would hang forever. The `sigUrl` guard prevents a re-fetch
    // after success.
    if (!sigOpen || sigUrl) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch lifecycle
    setSigLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}/signature`, {
          credentials: 'same-origin',
        });
        const data = (await res.json()) as { signatureDataUrl?: string | null };
        if (!cancelled) setSigUrl(data.signatureDataUrl ?? null);
      } catch {
        /* leave null — dialog shows the "no signature" fallback */
      } finally {
        if (!cancelled) setSigLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sigOpen, sigUrl, orderId]);
  const [notes, setNotes] = React.useState(internalNotes ?? '');
  const initialNotes = React.useRef(internalNotes ?? '');

  // Replaces the native window.prompt() that used to collect the
  // denial reason. Native prompt is blocked in iOS Safari webviews,
  // can't be styled, and doesn't handle cancel cleanly. The dialog
  // also captures focus so screen readers announce the action.
  const [denyOpen, setDenyOpen] = React.useState(false);
  // Opened at once when the RMA's Hand over asked for it and the button would
  // be offered now with no departure confirm owed (counter taps).
  const [physicalSigOpen, setPhysicalSigOpen] = React.useState(
    () =>
      openPhysicalSignature &&
      offersPhysicalSignature &&
      (status === 'staged_for_pickup' || status === 'in_transit') &&
      (approves || isDriverHere) &&
      describeDepartureRisk({ lines: departureLines, status, action: 'signature' }) === null,
  );
  // Honoured once: the request leaves the address, so a reload is the page as today.
  // `null` state, never window.history.state: Next skips its router sync for
  // its own state (`__NA`), so the router would keep ?sign=physical and the
  // next refresh would push it back (lib/updates/safe-reload.ts, the same trap).
  React.useEffect(() => {
    if (!openPhysicalSignature || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('sign') !== 'physical') return;
    url.searchParams.delete('sign');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [openPhysicalSignature]);
  const [physicalSignerName, setPhysicalSignerName] = React.useState('');
  const [denyReason, setDenyReason] = React.useState('');
  const [closePartialOpen, setClosePartialOpen] = React.useState(false);
  const [reopenOpen, setReopenOpen] = React.useState(false);
  const [reopenReason, setReopenReason] = React.useState('');

  // F2-2: the two confirms that catch a short order before it moves on. Both
  // are UI only (decision D17); the fixes live on the lines (D18), so their
  // "go back" buttons close the dialog and land on the first short line.
  const [completionOpen, setCompletionOpen] = React.useState(false);
  const completeConfirmRef = React.useRef<HTMLButtonElement>(null);
  const [departure, setDeparture] = React.useState<{
    risk: DepartureRisk;
    proceed: () => void;
  } | null>(null);
  // Set by a "go back" button, read when the dialog has closed: the dialog
  // hands focus back to the button that opened it unless told otherwise.
  const focusLineAfterClose = React.useRef<string | null>(null);

  // F2-3: the approve-partial / resume dialog. The preview is SNAPSHOT when
  // the dialog opens: the commit revalidates the page, and the fresh render's
  // preview (another status by then) must not change what the result is
  // compared with. `session` remounts the dialog per opening, so a new one
  // never starts on the last one's result.
  const [partial, setPartial] = React.useState<{
    preview: PartialPreview;
    localShort: readonly LocalPickShortItem[];
    open: boolean;
    session: number;
  } | null>(null);

  /**
   * "Approve partial" and "Resume fulfillment" open the preview instead of
   * committing: what each item would hold now and what ships when it
   * arrives. Only the dialog's Confirm calls the action.
   */
  function openPartial(action: PartialAction) {
    const own = partialPreview !== null && partialPreview.action === action;
    const preview = own ? partialPreview : previewPartialFulfilment(null, action);
    const localShort = own ? partialLocalShort : NO_LOCAL_SHORT;
    setPartial((p) => ({ preview, localShort, open: true, session: (p?.session ?? 0) + 1 }));
  }

  function landOnLineAfterClose(e: Event) {
    const lineId = focusLineAfterClose.current;
    focusLineAfterClose.current = null;
    if (lineId && focusOrderLine(lineId)) e.preventDefault();
  }

  /**
   * Before a step that takes the order further from the shelf (staging it,
   * sending it out, recording the signature): when a line is not fully
   * picked, say which, and go ahead only on "Send it anyway" (or its
   * staging and signature twins). Core describeDepartureRisk decides, on the
   * lines alone, exactly where the order's "Not everything is picked" notice
   * shows; with nothing short the step runs at once, as before.
   */
  function guardDeparture(action: DepartureAction, proceed: () => void) {
    const risk = describeDepartureRisk({ lines: departureLines, status, action });
    if (risk) {
      setDeparture({ risk, proceed });
      return;
    }
    proceed();
  }

  async function approve() {
    setBusy('approve');
    let res: Awaited<ReturnType<typeof approveOrderRequestAction>>;
    try {
      res = await approveOrderRequestAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the request may have been approved.
      toast.error(requestUnconfirmedMessage(e, 'the request was approved', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Request approved. Stock reserved.');
    router.refresh();
  }

  // Single place that closes the deny dialog: routed to by the Cancel
  // button, by Escape/backdrop (via Dialog's onOpenChange), and by a
  // successful submit below. Whichever path closes it, the typed reason is
  // wiped so it can never resurface pre-filled against a different order —
  // it's an audit-logged field. A failed submit does NOT go through this
  // (the dialog stays open and the reason is deliberately kept).
  function closeDenyDialog(open: boolean) {
    if (busy === 'deny') return;
    setDenyOpen(open);
    if (!open) setDenyReason('');
  }

  async function deny() {
    const reason = denyReason.trim();
    if (!reason) {
      toast.error('Enter a reason before denying.');
      return;
    }
    setBusy('deny');
    let res: Awaited<ReturnType<typeof denyOrderRequestAction>>;
    try {
      res = await denyOrderRequestAction({ id: orderId, reason });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the request may have been denied. The
      // dialog stays open with the reason.
      toast.error(requestUnconfirmedMessage(e, 'the request was denied', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    closeDenyDialog(false);
    toast.success('Request denied.');
    router.refresh();
  }

  async function generatePickSlip() {
    setBusy('generate-pick-slip');
    let res: Awaited<ReturnType<typeof generatePickSlipAction>>;
    try {
      res = await generatePickSlipAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have moved on.
      toast.error(requestUnconfirmedMessage(e, 'the pick slip was generated', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Pick slip generated.');
    router.refresh();
  }

  async function claimPicking() {
    setBusy('claim-picking');
    let res: Awaited<ReturnType<typeof claimPickingAction>>;
    try {
      res = await claimPickingAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the claim may have been made.
      toast.error(requestUnconfirmedMessage(e, 'picking was claimed', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('You claimed picking for this order.');
    router.refresh();
  }

  async function releasePicking() {
    setBusy('release-picking');
    let res: Awaited<ReturnType<typeof releasePickingAction>>;
    try {
      res = await releasePickingAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the claim may have been released.
      toast.error(requestUnconfirmedMessage(e, 'picking was released', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Picking released.');
    router.refresh();
  }

  async function completePicking() {
    setBusy('complete-picking');
    let res: Awaited<ReturnType<typeof completePickingAction>>;
    try {
      res = await completePickingAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the pick may have taken its stock.
      toast.error(requestUnconfirmedMessage(e, 'picking was completed', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Picking complete.');
    router.refresh();
  }

  /**
   * "Mark picking complete" (the SO-000100 button: it zeroed a short line and
   * nobody was told). When the page's projection of complete_picking says a
   * line will come up short, the pick would fail, or stock could not be
   * checked, the confirm says so first; for someone who can open the digital
   * pick it also says where each line will be taken from. Otherwise picking
   * completes at once.
   */
  function requestCompletePicking() {
    if (completionConfirm) {
      setCompletionOpen(true);
      return;
    }
    void completePicking();
  }

  async function generatePackingSlips() {
    setBusy('generate-packing-slips');
    let res: Awaited<ReturnType<typeof generatePackingSlipsAction>>;
    try {
      res = await generatePackingSlipsAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have moved on.
      toast.error(requestUnconfirmedMessage(e, 'the packing slips were generated', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Packing slips ready.');
    router.refresh();
  }

  async function stagePickup() {
    setBusy('stage-pickup');
    let res: Awaited<ReturnType<typeof stageOrderAction>>;
    try {
      res = await stageOrderAction({ id: orderId, target: 'staged_for_pickup' });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have moved on.
      toast.error(requestUnconfirmedMessage(e, 'the order was staged for pickup', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Order staged for pickup.');
    router.refresh();
  }

  async function stageDelivery() {
    setBusy('stage-delivery');
    let res: Awaited<ReturnType<typeof stageOrderAction>>;
    try {
      res = await stageOrderAction({ id: orderId, target: 'staged_for_delivery' });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have moved on.
      toast.error(requestUnconfirmedMessage(e, 'the order was staged for delivery', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Order staged for delivery.');
    router.refresh();
  }

  async function markInTransit() {
    setBusy('mark-in-transit');
    let res: Awaited<ReturnType<typeof markInTransitAction>>;
    try {
      res = await markInTransitAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have moved on.
      toast.error(requestUnconfirmedMessage(e, 'the order was marked in transit', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Order is on the way.');
    router.refresh();
  }

  // Same single-close-point pattern as closeDenyDialog above: Cancel,
  // Escape/backdrop, and a successful submit all route here so the reason
  // is cleared on every dismissal-without-submit and on success, but never
  // on a failed submit (dialog stays open, reason stays put).
  function closeReopenDialog(open: boolean) {
    if (busy === 'reopen-picking') return;
    setReopenOpen(open);
    if (!open) setReopenReason('');
  }

  async function reopenPicking() {
    const reason = reopenReason.trim();
    if (!reason) {
      toast.error('Enter a reason before reopening.');
      return;
    }
    setBusy('reopen-picking');
    let res: Awaited<ReturnType<typeof reopenPickingAction>>;
    try {
      res = await reopenPickingAction({ id: orderId, reason });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and picking may have been reopened. The
      // dialog stays open with the reason.
      toast.error(requestUnconfirmedMessage(e, 'picking was reopened', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    closeReopenDialog(false);
    toast.success('Picking reopened — the pick is editable again.');
    router.refresh();
  }

  async function closePartial() {
    setBusy('close-partial');
    let res: Awaited<ReturnType<typeof closePartialAction>>;
    try {
      res = await closePartialAction({ id: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have been closed.
      toast.error(requestUnconfirmedMessage(e, 'the order was closed', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setClosePartialOpen(false);
    toast.success('Order closed as delivered-partial.');
    router.refresh();
  }

  async function confirmPhysicalSignature() {
    const signer = physicalSignerName.trim();
    if (!signer) return;
    setBusy('physical-signature');
    let res: Awaited<ReturnType<typeof confirmPhysicalSignatureAction>>;
    try {
      res = await confirmPhysicalSignatureAction({ id: orderId, signerName: signer });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the hand-over may have been recorded.
      toast.error(requestUnconfirmedMessage(e, 'the signature was recorded', 'the order'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setPhysicalSigOpen(false);
    // What the hand-over left: completed, or the rest on backorder (review).
    toast.success(physicalSignatureRecordedMessage(res.data.status));
    router.refresh();
  }

  function collectSignature() {
    if (!signatureToken) {
      toast.error(
        handOverMfaMessage ?? 'No signature token on this order — regenerate the packing slip.',
      );
      return;
    }
    window.open(`/orders/sign/${signatureToken}`, '_blank', 'noopener,noreferrer');
  }

  function printPickSlip() {
    window.open(`/api/orders/${orderId}/pick-slip.pdf`, '_blank', 'noopener,noreferrer');
  }

  function printCustomerSlip() {
    window.open(
      `/api/orders/${orderId}/packing-slip-customer.pdf`,
      '_blank',
      'noopener,noreferrer',
    );
  }

  function printWarehouseSlip() {
    window.open(
      `/api/orders/${orderId}/packing-slip-warehouse.pdf`,
      '_blank',
      'noopener,noreferrer',
    );
  }

  async function saveNotes() {
    setBusy('notes');
    let res: Awaited<ReturnType<typeof setOrderInternalNotesAction>>;
    try {
      res = await setOrderInternalNotesAction({
        id: orderId,
        notes: notes.trim() ? notes : null,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Saving again is safe: the notes are set to
      // what the box holds, and nobody is notified.
      toast.error(requestFailedMessage(e, 'save the notes'));
      return;
    } finally {
      setBusy(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    initialNotes.current = notes;
    toast.success('Internal notes saved.');
    router.refresh();
  }

  // eslint-disable-next-line react-hooks/refs -- ref init, not setState
  const dirty = notes !== initialNotes.current;

  return (
    // The record's action card (DESIGN-SPEC 6.7): the titled card with the
    // pipeline's buttons. Button hierarchy (6.2): the step that moves the
    // order on is the ink primary (Approve, Generate pick slip, Claim
    // picking, Open digital pick, Generate packing slips, Mark staged, Assign
    // delivery, Mark in transit, Collect signature, Resume fulfillment);
    // everything beside it is secondary. Which buttons show is unchanged
    // (core availableOrderActions and the page's gates).
    <DetailSection
      data-tour="manager-actions"
      data-glass-role="order-manager-actions"
      title="Manager actions"
      aside={
        <DetailSectionMeta>Move this request through the fulfillment pipeline.</DetailSectionMeta>
      }
      bodyClassName="space-y-3"
    >
      <div
        className="flex flex-wrap items-center gap-2"
        data-testid="manager-actions-buttons"
        data-glass-status={statusLabel}
      >
        {status === 'pending_approval' && approves && (
          <>
            <NeededBySuggest
              orderId={orderId}
              neededBy={neededBy}
              timeZone={orgTimeZone}
              hasRequesterNote={hasRequesterNote}
            />
            <Button
              variant="default"
              onClick={approve}
              disabled={busy !== null}
              aria-describedby={localShort.length > 0 ? 'approve-local-short' : undefined}
              data-glass-role="order-primary"
            >
              {busy === 'approve' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              Approve
            </Button>
            {actions.includes('approve_partial') && (
              <Button
                variant="outline"
                onClick={() => openPartial('approve_partial')}
                disabled={busy !== null || stockGates.approvePartial === 'disabled'}
                aria-describedby={stockNotice ? 'order-stock-notice' : undefined}
                aria-haspopup="dialog"
              >
                <PackageCheck className="h-3.5 w-3.5" />
                Approve partial
              </Button>
            )}
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => setDenyOpen(true)}
              disabled={busy !== null}
              data-glass-role="order-deny"
            >
              <X className="h-3.5 w-3.5" />
              Deny
            </Button>
          </>
        )}

        {status === 'approved' && approves && !pickBlocked && (
          <Button
            variant="default"
            onClick={generatePickSlip}
            disabled={busy !== null}
            data-glass-role="order-primary"
          >
            {busy === 'generate-pick-slip' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ClipboardList className="h-3.5 w-3.5" />
            )}
            Generate pick slip
          </Button>
        )}

        {/* RX-2: the return-first gate (0396) holds the pick slip of an
              exchange replacement until the returned item is received. */}
        {(status === 'approved' || status === 'backordered') && gated && (
          <>
            <span
              className="text-muted-foreground inline-flex w-full items-center gap-1.5 text-[12.5px]"
              role="status"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              {waitingForReturnLine(replacement?.returnNumber ?? null, {
                exchangeStatus: replacement?.exchangeStatus ?? null,
                held: replacement?.held ?? null,
              })}
            </span>
            {status === 'approved' && approves && replacement?.canReleaseEarly ? (
              <Button
                variant="outline"
                onClick={() => setReleaseOpen(true)}
                disabled={busy !== null}
              >
                <Unlock className="h-3.5 w-3.5" />
                {RETURNS_COPY.releaseBeforeReturn}
              </Button>
            ) : null}
          </>
        )}
        {(status === 'approved' || status === 'backordered') && returnClosed && !gated && (
          <span
            className="text-muted-foreground inline-flex w-full items-center gap-1.5 text-[12.5px]"
            role="status"
          >
            <ClipboardList className="h-3.5 w-3.5" />
            {returnCancelledReplacementLine(replacement?.returnNumber ?? null)}
          </span>
        )}

        {isPickingPhase && (
          <>
            {/* Picker lock chip — full-row so it sits above the buttons. */}
            <span
              className="text-muted-foreground inline-flex w-full items-center gap-1.5 text-[12.5px]"
              data-testid="picker-chip"
            >
              <User className="h-3.5 w-3.5" />
              {pickingStatus === 'unassigned'
                ? 'Unassigned'
                : `Being picked by ${assignedPickerName ?? 'someone'}`}
            </span>

            {actions.includes('claim_picking') && (
              <Button variant="default" onClick={claimPicking} disabled={busy !== null}>
                {busy === 'claim-picking' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Hand className="h-3.5 w-3.5" />
                )}
                Claim picking
              </Button>
            )}

            {actions.includes('open_digital_pick') && (
              <Button variant="default" asChild disabled={busy !== null}>
                <Link href={`/dashboard/orders/${orderId}/pick`}>
                  <ScanLine className="h-3.5 w-3.5" />
                  Open digital pick
                </Link>
              </Button>
            )}

            <Button variant="outline" onClick={printPickSlip} disabled={busy !== null}>
              <Printer className="h-3.5 w-3.5" />
              Print pick slip
            </Button>

            {actions.includes('mark_picking_complete') && (
              <Button variant="outline" onClick={requestCompletePicking} disabled={busy !== null}>
                {busy === 'complete-picking' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ClipboardCheck className="h-3.5 w-3.5" />
                )}
                Mark picking complete
              </Button>
            )}

            {actions.includes('reassign_picker') && (
              <AssignPickerDialog
                orderId={orderId}
                pickers={pickers}
                currentPickerId={assignedPickerId}
                trigger={
                  <Button variant="outline" disabled={busy !== null}>
                    <UserCog className="h-3.5 w-3.5" />
                    {assignedPickerId ? 'Reassign picker' : 'Assign picker'}
                  </Button>
                }
              />
            )}

            {actions.includes('release_picking') && (
              <Button variant="outline" onClick={releasePicking} disabled={busy !== null}>
                {busy === 'release-picking' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Unlock className="h-3.5 w-3.5" />
                )}
                Release
              </Button>
            )}
          </>
        )}

        {status === 'picking_complete' && (
          <>
            {approves && (
              <Button variant="default" onClick={generatePackingSlips} disabled={busy !== null}>
                {busy === 'generate-packing-slips' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Box className="h-3.5 w-3.5" />
                )}
                Generate packing slips
              </Button>
            )}
            <Button variant="outline" onClick={printPickSlip} disabled={busy !== null}>
              <Printer className="h-3.5 w-3.5" />
              Print pick slip
            </Button>
            {actions.includes('reopen_picking') && (
              <Button
                variant="outline"
                onClick={() => setReopenOpen(true)}
                disabled={busy !== null}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reopen picking
              </Button>
            )}
          </>
        )}

        {DOWNSTREAM_PACKING_STATUSES.includes(status) && (
          <>
            <Button variant="outline" onClick={printCustomerSlip} disabled={busy !== null}>
              <Printer className="h-3.5 w-3.5" />
              Print customer slip
            </Button>
            {canPrintWarehouseSlip && (
              <Button variant="outline" onClick={printWarehouseSlip} disabled={busy !== null}>
                <Printer className="h-3.5 w-3.5" />
                Print warehouse slip
              </Button>
            )}
            {hasSignature && (
              <Button variant="outline" onClick={() => setSigOpen(true)} disabled={busy !== null}>
                <PenLine className="h-3.5 w-3.5" />
                View signature
              </Button>
            )}
          </>
        )}

        {status === 'packing_slip_generated' && fulfillmentType === 'pickup' && approves && (
          <Button
            variant="default"
            onClick={() => guardDeparture('stage', () => void stagePickup())}
            disabled={busy !== null}
          >
            {busy === 'stage-pickup' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PackageCheck className="h-3.5 w-3.5" />
            )}
            Mark staged for pickup
          </Button>
        )}

        {status === 'packing_slip_generated' && fulfillmentType === 'delivery' && approves && (
          <Button
            variant="default"
            onClick={() => guardDeparture('stage', () => void stageDelivery())}
            disabled={busy !== null}
          >
            {busy === 'stage-delivery' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PackageCheck className="h-3.5 w-3.5" />
            )}
            Mark staged for delivery
          </Button>
        )}

        {status === 'packing_slip_generated' && actions.includes('reopen_picking') && (
          <Button variant="outline" onClick={() => setReopenOpen(true)} disabled={busy !== null}>
            <RotateCcw className="h-3.5 w-3.5" />
            Reopen picking
          </Button>
        )}

        {/* assign_order_delivery asks orders:assign_delivery AND
              orders:approve (0390); the phone shows it the same way. */}
        {status === 'staged_for_delivery' && approves && canAssignDelivery && (
          <AssignDeliveryDialog
            orderId={orderId}
            drivers={drivers}
            currentDriverId={assignedDeliveryUserId}
            trigger={
              <Button
                variant={assignedDeliveryUserId ? 'outline' : 'default'}
                disabled={busy !== null}
              >
                <Truck className="h-3.5 w-3.5" />
                {assignedDeliveryUserId ? 'Reassign delivery' : 'Assign delivery'}
              </Button>
            }
          />
        )}

        {/* Owner decision O3 (default, 0390): marking in transit needs
              orders:approve, the driver included, so an assigned staff
              driver without it is not offered a button the server refuses
              (the phone's order screen hides it the same way). */}
        {status === 'staged_for_delivery' && assignedDeliveryUserId && approves && (
          <Button
            variant="default"
            onClick={() => guardDeparture('in_transit', () => void markInTransit())}
            disabled={busy !== null}
          >
            {busy === 'mark-in-transit' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Truck className="h-3.5 w-3.5" />
            )}
            Mark in transit
          </Button>
        )}

        {/* RX-2 review fix P10: the driver's line for an exchange swap shows
              once, in the replacement banner (core's replacementDriverLine:
              an early-released delivery not yet returned, never to the
              requester), never repeated here. */}

        {/* B23: the driver deleted their account on the way (0393 cleared
              the driver). Nobody else will finish this delivery, so the
              approver reads who is left and with which buttons. The line
              sends them to Collect signature, so it is said only to a viewer
              who may hand this order over (an approver from another
              warehouse is not) while that button is enabled: a link, or the
              MFA step-up it explains (review 2026-10-31). */}
        {status === 'in_transit' &&
          driverDeleted &&
          approves &&
          viewerMayHandOver &&
          (signatureToken !== null || handOverMfaMessage !== null) && (
            <span
              className="text-muted-foreground inline-flex w-full items-center gap-1.5 text-[12.5px]"
              role="status"
              data-testid="deleted-driver-line"
            >
              <Truck className="h-3.5 w-3.5 shrink-0" />
              {deletedDriverHandOverLine({ offersPhysicalSignature })}
            </span>
          )}

        {(status === 'staged_for_pickup' || status === 'in_transit') &&
          (approves || isDriverHere) && (
            <>
              {/* The sign page opens in the "anyway" click itself, so the
                  browser still treats it as the person's own action. With no
                  link (held back for MFA) the click only says why, so the
                  departure check is not asked first. */}
              <Button
                variant="default"
                onClick={() =>
                  signatureToken
                    ? guardDeparture('signature', collectSignature)
                    : collectSignature()
                }
                disabled={busy !== null || (!signatureToken && !handOverMfaMessage)}
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                Collect signature
              </Button>
              {offersPhysicalSignature && (
                <Button
                  variant="outline"
                  onClick={() =>
                    guardDeparture('signature', () => {
                      setPhysicalSignerName('');
                      setPhysicalSigOpen(true);
                    })
                  }
                  disabled={busy !== null}
                >
                  <PenLine className="h-3.5 w-3.5" />
                  Physical signature
                </Button>
              )}
            </>
          )}

        {status === 'backordered' && approves && (
          <>
            {pickBlocked ? null : stockGates.resume !== 'waiting' ? (
              <Button
                variant="default"
                onClick={() => openPartial('resume')}
                disabled={busy !== null || stockGates.resume === 'disabled'}
                aria-describedby={stockNotice ? 'order-stock-notice' : undefined}
                aria-haspopup="dialog"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Resume fulfillment
              </Button>
            ) : (
              <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12.5px]">
                <RotateCcw className="h-3.5 w-3.5" />
                Resume unlocks when owed items are back in stock.
              </span>
            )}
            {/* Core decides (availableOrderActions): never for an exchange
                  replacement, whose close-partial the 0396 header guard
                  refuses from anywhere but its RMA (security F-1). */}
            {actions.includes('close_partial') && (
              <Button
                variant="outline"
                onClick={() => setClosePartialOpen(true)}
                disabled={busy !== null}
              >
                <PackageX className="h-3.5 w-3.5" />
                Close as delivered-partial
              </Button>
            )}
          </>
        )}

        {(status === 'completed' || status === 'denied' || status === 'cancelled') && (
          <div className="text-muted-foreground inline-flex items-center gap-1.5 text-[12.5px]">
            <CheckCircle2 className="h-3.5 w-3.5" />
            No further actions — this request is in a terminal state.
          </div>
        )}
      </div>

      {/* Under the actions: why a stock-dependent action is disabled (a
            failed readiness read, an item the viewer cannot read, a moved
            item), with Try again when a new read can help; and the note under
            Approve when a strict Approve would be refused. */}
      {stockNotice && (
        <div
          id="order-stock-notice"
          role="status"
          className="text-warning flex flex-wrap items-center gap-2 text-[12.5px]"
          data-testid="order-stock-notice"
          data-glass="order-notice"
        >
          <span>{stockNotice}</span>
          {stockGates.canRetry && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => startRecheck(() => router.refresh())}
              disabled={rechecking}
            >
              {rechecking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              Try again
            </Button>
          )}
        </div>
      )}
      {shortNotice && (
        <p
          className="text-warning text-[12.5px]"
          data-testid="approve-short-notice"
          data-glass="order-notice"
        >
          {shortNotice}
        </p>
      )}
      {/* 0496: what this warehouse cannot pick in full, one line per item,
          read before Approve (it commits on the click, so this is where the
          approver sees it). A warning only. */}
      {localShort.length > 0 && (
        <ul
          id="approve-local-short"
          className="text-warning space-y-0.5 text-[12.5px]"
          data-testid="approve-local-short"
          data-glass="order-notice"
        >
          {localShort.map((x) => (
            <li key={x.itemId} data-testid="approve-local-short-item">
              {x.message}
            </li>
          ))}
        </ul>
      )}

      {approves && (
        <div className="border-border -mx-[18px] space-y-1.5 border-t px-[18px] pt-3">
          <Label htmlFor="internal-notes">Internal notes</Label>
          <Textarea
            id="internal-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="Notes only managers can see"
            disabled={busy === 'notes'}
          />
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={saveNotes}
              disabled={!dirty || busy !== null}
            >
              {busy === 'notes' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save notes
            </Button>
          </div>
        </div>
      )}

      {/* Approve partial and Resume fulfillment (F2-3): what each item would
          hold now before the commit, and what was held after it, read again.
          Outside the status branches above: the commit revalidates the page
          (the order moves on to approved or pick_slip_generated) while the
          dialog is still showing the result. */}
      {partial && (
        <ApprovePartialDialog
          key={partial.session}
          orderId={orderId}
          orderStatus={status}
          preview={partial.preview}
          localShort={partial.localShort}
          timeZone={orgTimeZone}
          open={partial.open}
          onOpenChange={(v) => setPartial((p) => (p ? { ...p, open: v } : p))}
        />
      )}

      {/* Before "Mark picking complete" (F2-2): what will come up short, what
          would stop the pick, what could not be checked, in core's words.
          "Review short lines" closes it and lands on the first short line,
          where Lower and Remove are; "Complete picking" goes ahead (the
          server decides, as always). For someone who can open the digital
          pick it also lists where each line will be taken from (core
          completionRackTakes, the server's own split) and offers "Change
          racks", which opens the digital pick; "Review short lines" shows
          only when there is something above the list to review. */}
      <Dialog
        open={completionOpen && completionConfirm !== null}
        onOpenChange={(v) => {
          if (busy === 'complete-picking') return;
          setCompletionOpen(v);
        }}
      >
        <DialogContent
          className="max-w-md"
          data-testid="completion-confirm"
          // Focus starts on "Complete picking", the step the person asked
          // for: Enter completes, Escape closes with nothing done. "Change
          // racks" and "Review short lines" are the other ways out.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            completeConfirmRef.current?.focus();
          }}
          onCloseAutoFocus={landOnLineAfterClose}
        >
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>{completionConfirm?.title}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                {completionConfirm?.paragraphs.map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
                {completionConfirm?.racks?.heading ? (
                  <div data-testid="completion-racks">
                    <p>{completionConfirm.racks.heading}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {completionConfirm.racks.lines.map((l, i) => (
                        <li key={i}>{l}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {completionConfirm?.racks?.unavailable ? (
                  <p data-testid="completion-racks-unavailable">
                    {completionConfirm.racks.unavailable}
                  </p>
                ) : null}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter data-glass="dialog-footer">
            {/* A link, so never disabled: "Complete picking" closes this
                dialog before it starts, so it is never open while busy. */}
            {completionConfirm?.racks?.changeLabel ? (
              <Button variant="outline" asChild>
                <Link href={`/dashboard/orders/${orderId}/pick`}>
                  {completionConfirm.racks.changeLabel}
                </Link>
              </Button>
            ) : null}
            {completionConfirm && completionConfirm.paragraphs.length > 0 ? (
              <Button
                variant="outline"
                onClick={() => {
                  focusLineAfterClose.current = completionConfirm?.focusLineId ?? null;
                  setCompletionOpen(false);
                }}
                disabled={busy === 'complete-picking'}
              >
                {completionConfirm.reviewLabel}
              </Button>
            ) : null}
            <Button
              ref={completeConfirmRef}
              variant="default"
              onClick={() => {
                setCompletionOpen(false);
                void completePicking();
              }}
              disabled={busy === 'complete-picking'}
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              {completionConfirm?.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Before staging, sending out or signing for an order with lines not
          fully picked (F2-2): which lines, and what happens to the units.
          "Fix the order" lands on the first short line; the other button
          runs the step the person chose. */}
      <Dialog
        open={departure !== null}
        onOpenChange={(v) => {
          if (!v) setDeparture(null);
        }}
      >
        <DialogContent
          className="max-w-md"
          data-testid="departure-confirm"
          onCloseAutoFocus={landOnLineAfterClose}
        >
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>{departure?.risk.title}</DialogTitle>
            <DialogDescription>{departure?.risk.message}</DialogDescription>
          </DialogHeader>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => {
                focusLineAfterClose.current = departure?.risk.lines[0]?.lineId ?? null;
                setDeparture(null);
              }}
            >
              {departure?.risk.cancelLabel}
            </Button>
            <Button
              variant="default"
              onClick={() => {
                const go = departure?.proceed;
                setDeparture(null);
                go?.();
              }}
            >
              {departure?.risk.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Deny-reason dialog. Replaces the old window.prompt() which
          was blocked in iOS Safari webviews and couldn't be styled. */}
      {replacement ? (
        <ReleaseEarlyDialog
          open={releaseOpen}
          onOpenChange={setReleaseOpen}
          busy={busy === 'release-early'}
          onConfirm={(reason) => void releaseEarly(reason)}
        />
      ) : null}

      <Dialog open={denyOpen} onOpenChange={closeDenyDialog}>
        <DialogContent className="max-w-md" data-glass-role="order-deny-dialog">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Deny this request?</DialogTitle>
            <DialogDescription>
              The requester will be notified with the reason you provide. This action can&apos;t be
              undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5" data-glass="dialog-body">
            <Label htmlFor="deny-reason">Reason</Label>
            <Textarea
              id="deny-reason"
              value={denyReason}
              onChange={(e) => setDenyReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Brief explanation the requester will see"
              autoFocus
            />
          </div>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => closeDenyDialog(false)}
              disabled={busy === 'deny'}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={deny}
              disabled={busy === 'deny' || !denyReason.trim()}
            >
              {busy === 'deny' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Deny request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reopen-picking reason dialog — manager override that sends a
          picked/packed (pre-signature) order back to picking_in_progress.
          Same iOS-webview-safe pattern as the deny dialog above: no
          window.prompt(). */}
      <Dialog open={reopenOpen} onOpenChange={closeReopenDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Reopen picking?</DialogTitle>
            <DialogDescription>
              Sends this order back to picking so the count can be corrected.{' '}
              {assignedPickerLeft
                ? 'The picked quantities are kept. The assigned picker is released, because that person is no longer in this organization.'
                : 'The picked quantities and the assigned picker are kept,'}
              {assignedPickerLeft ? ' The' : ' but the'} stock that was picked returns to Unplaced —
              not necessarily its original rack — and will need to be put away again before it can
              ship.
              {status === 'packing_slip_generated'
                ? ' The already-generated packing slip will be voided; a new one must be printed after picking finishes.'
                : ''}{' '}
              A signed order can&apos;t be reopened. This is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5" data-glass="dialog-body">
            <Label htmlFor="reopen-reason">Reason</Label>
            <Textarea
              id="reopen-reason"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Why is this being reopened? (e.g. miscount on line 3)"
              autoFocus
            />
          </div>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => closeReopenDialog(false)}
              disabled={busy === 'reopen-picking'}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={reopenPicking}
              disabled={busy === 'reopen-picking' || !reopenReason.trim()}
            >
              {busy === 'reopen-picking' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Reopen picking
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Physical (paper) signature — record who signed, no image captured. */}
      <Dialog
        open={physicalSigOpen}
        onOpenChange={(v) => {
          if (busy === 'physical-signature') return;
          setPhysicalSigOpen(v);
          if (!v) setPhysicalSignerName('');
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>
              {orderLabel
                ? `Record a physical signature for ${orderLabel}`
                : 'Record a physical signature'}
            </DialogTitle>
            <DialogDescription>
              Use this when the customer signed on paper. It completes the hand-over exactly like
              the digital sign page (including backordering any still-owed items) and records the
              signature as physical — no image is stored.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5" data-glass="dialog-body">
            <Label htmlFor="physical-signer">Signer&apos;s name</Label>
            <Textarea
              id="physical-signer"
              value={physicalSignerName}
              onChange={(e) => setPhysicalSignerName(e.target.value)}
              rows={1}
              maxLength={120}
              placeholder="Who signed the paper copy"
              autoFocus
            />
          </div>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => setPhysicalSigOpen(false)}
              disabled={busy === 'physical-signature'}
            >
              Cancel
            </Button>
            <Button
              variant="default"
              onClick={confirmPhysicalSignature}
              disabled={busy === 'physical-signature' || !physicalSignerName.trim()}
            >
              {busy === 'physical-signature' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PenLine className="h-3.5 w-3.5" />
              )}
              Record signature
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Close-as-delivered-partial confirm */}
      <Dialog
        open={closePartialOpen}
        onOpenChange={(v) => {
          if (busy === 'close-partial') return;
          setClosePartialOpen(v);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Close as delivered-partial?</DialogTitle>
            <DialogDescription>
              This ends the order and keeps the record of what was already delivered. The remaining
              backordered units will NOT be fulfilled. You can&apos;t reopen the order afterward.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => setClosePartialOpen(false)}
              disabled={busy === 'close-partial'}
            >
              Cancel
            </Button>
            <Button variant="default" onClick={closePartial} disabled={busy === 'close-partial'}>
              {busy === 'close-partial' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Close order
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* View signature */}
      <Dialog open={sigOpen} onOpenChange={setSigOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>Customer signature</DialogTitle>
            <DialogDescription>
              {signedByName ? `Signed by ${signedByName}` : 'Signed'}
              {signedAt ? ` · ${new Date(signedAt).toLocaleString()}` : ''}
            </DialogDescription>
          </DialogHeader>
          {sigLoading ? (
            <div className="grid h-40 place-items-center">
              <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
            </div>
          ) : sigUrl ? (
            <div className="rounded-md border bg-white p-3">
              {/* Signatures are dark ink on a transparent background, so they
                  vanish on a dark card — always back them with white. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={sigUrl}
                alt="Customer signature"
                className="mx-auto max-h-64 w-full object-contain"
              />
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">No signature on file.</p>
          )}
          <DialogFooter data-glass="dialog-footer">
            <Button variant="outline" onClick={() => setSigOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DetailSection>
  );
}

/**
 * AI needed-by suggestion (pending orders without a deadline whose requester
 * wrote a note). Claude parses the note server-side; the manager EXPLICITLY
 * applies the suggestion — nothing is written until they click Apply. When a
 * deadline is already set, shows it as a passive chip instead.
 */
function NeededBySuggest({
  orderId,
  neededBy,
  timeZone,
  hasRequesterNote,
}: {
  orderId: string;
  neededBy: string | null;
  /** The org's zone: both times print in it (formatNeededBy), never in the
   *  runtime's, which differ between the server and the browser. */
  timeZone: string;
  hasRequesterNote: boolean;
}) {
  const router = useRouter();
  const [phase, setPhase] = React.useState<'idle' | 'loading' | 'suggested' | 'applying' | 'none'>(
    'idle',
  );
  const [iso, setIso] = React.useState<string | null>(null);

  if (neededBy) {
    return (
      <div className="text-muted-foreground -mt-1 mb-1 flex w-full flex-wrap items-center gap-1.5 text-[12.5px]">
        <CalendarClock className="size-3.5" />
        Needed by{' '}
        <span className="text-foreground font-medium">{formatNeededBy(neededBy, timeZone)}</span>
        <span>— approval adds it to the Schedule.</span>
      </div>
    );
  }
  if (!hasRequesterNote || phase === 'none') return null;

  async function suggest() {
    setPhase('loading');
    let res: Awaited<ReturnType<typeof suggestNeededByAction>>;
    try {
      res = await suggestNeededByAction(orderId);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. It only reads the note, so asking again is safe.
      toast.error(requestFailedMessage(e, 'suggest a deadline'));
      return;
    } finally {
      // Back to the button; an answer sets the next phase below.
      setPhase('idle');
    }
    if (!res.ok || !res.data.iso) {
      setPhase('none');
      if (res.ok) toast.info('No deadline found in the requester note.');
      return;
    }
    setIso(res.data.iso);
    setPhase('suggested');
  }

  async function apply() {
    if (!iso) return;
    setPhase('applying');
    let res: Awaited<ReturnType<typeof setOrderNeededByAction>>;
    try {
      res = await setOrderNeededByAction({ id: orderId, neededBy: iso });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Applying again is safe: the same time is set
      // again, which changes nothing, and nobody is notified.
      toast.error(requestFailedMessage(e, 'apply the deadline'));
      return;
    } finally {
      // Back to the suggestion; a saved time replaces this chip on refresh.
      setPhase('suggested');
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    // Saved: Apply stays busy until the refreshed page replaces this chip.
    setPhase('applying');
    toast.success('Needed-by set — approval will add it to the Schedule.');
    router.refresh();
  }

  return (
    <div className="-mt-1 mb-1 flex w-full flex-wrap items-center gap-2 text-[12.5px]">
      {phase === 'idle' || phase === 'loading' ? (
        <Button size="sm" variant="ghost" onClick={suggest} disabled={phase === 'loading'}>
          {phase === 'loading' ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          Suggest deadline from note (AI)
        </Button>
      ) : (
        <>
          <span className="text-muted-foreground inline-flex items-center gap-1.5">
            <Sparkles className="size-3.5" /> AI read the note as
            <span className="text-foreground font-medium">
              {/* The action read the note in the org's zone; it prints there too. */}
              {iso && formatNeededBy(iso, timeZone)}
            </span>
          </span>
          <Button size="sm" variant="outline" onClick={apply} disabled={phase === 'applying'}>
            {phase === 'applying' ? <Loader2 className="size-3.5 animate-spin" /> : 'Apply'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPhase('none')}>
            Dismiss
          </Button>
        </>
      )}
    </div>
  );
}
