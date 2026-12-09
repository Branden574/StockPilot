import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  ClipboardCheck,
  Edit3,
  History,
  PackageMinus,
  PackagePlus,
  Plus,
  RefreshCcw,
  Trash2,
  Group,
  Ungroup,
  type LucideIcon,
} from 'lucide-react';

import {
  formatMovementWhen,
  hasMovementTitle,
  isCycleCountMovement,
  movementTitle,
  reasonWithoutRefLabel,
} from '@stockpilot/core';

import { MetadataDiff } from '@/components/audit/metadata-diff';
import { EditableMovementNote } from '@/components/movements/editable-movement-note';
import { StatePanel } from '@/components/patterns/state-panel';
import { Timeline, TimelineEntry, type TimelineTone } from '@/components/patterns/timeline';
import { referenceHref, referenceTypeLabel } from '@/lib/activity-references';
import { formatAuditEvent } from '@/lib/audit/format';
import { cn, formatNumber, formatRelative } from '@/lib/utils';

import type { ActivityEvent } from '@/server/services/activity';
import { IntentLink } from '@/components/ui/intent-link';

interface ActivityFeedProps {
  events: ActivityEvent[];
  /**
   * Optional location id → display name map. When provided, transfer events
   * render their route ("A → B") in the meta line. item-detail already holds
   * the org's full location list for the transfer dialog, so the map is free.
   */
  locationNames?: Record<string, string>;
  /**
   * When true, movement rows expose an add/edit-note affordance (the
   * EditableMovementNote client island). Audit rows are never editable.
   * Gated on `movements:edit_notes`; the server action + RPC re-check.
   */
  canEditNotes?: boolean;
  /**
   * The ORGANIZATION's time zone (`organizations.timezone`), which every row's
   * date and time prints in (L7, owner decision Q1; slice 3 review F2), like
   * the Movements page, counts and orders. Movement AND audit rows, so one list
   * never mixes two zones. Absent or unusable: core's documented default zone,
   * never the viewer's.
   */
  timeZone?: string | null;
}

interface VisualSpec {
  Icon: LucideIcon;
  label: string;
  tone: 'pos' | 'neg' | 'neutral' | 'warn';
}

/** Each kind of event on the shared history tones: received stock and created
 *  or restored records in the accent, removals and deletions in the danger
 *  tone, archiving in the caution tone, the rest neutral. */
const TONE: Record<VisualSpec['tone'], TimelineTone> = {
  pos: 'accent',
  neg: 'destructive',
  warn: 'warning',
  neutral: 'neutral',
};

function specFor(e: ActivityEvent): VisualSpec {
  if (e.kind === 'movement') {
    const spec = movementSpecBySign(e);
    // A movement type the history dialog names keeps its words here too
    // (core's movementTitle); the sign of the change only picks the icon and
    // tone, and names the movement when the type is one this build has not seen.
    if (isCycleCountMovement(e.type, e.referenceType)) {
      // A posted count is stored as an 'adjust' movement that references the count.
      return {
        Icon: ClipboardCheck,
        label: movementTitle(e.type, e.referenceType),
        tone: 'neutral',
      };
    }
    return hasMovementTitle(e.type) ? { ...spec, label: movementTitle(e.type) } : spec;
  }
  return auditSpec(e);
}

function movementSpecBySign(e: ActivityEvent): VisualSpec {
  const delta = e.delta ?? 0;
  if (e.type === 'transfer') {
    return { Icon: ArrowRightLeft, label: 'Stock transferred', tone: 'neutral' };
  }
  if (e.type === 'cycle_count') {
    return { Icon: ClipboardCheck, label: 'Cycle count posted', tone: 'neutral' };
  }
  // NB: the receipt writer (post_receipt_v2 → adjust_stock) records
  // movement_type='receive_po' — 'receipt' was a dead branch.
  if (e.type === 'receive_po' || delta > 0) {
    return { Icon: PackagePlus, label: 'Stock received', tone: 'pos' };
  }
  if (delta < 0) {
    return { Icon: PackageMinus, label: 'Stock removed', tone: 'neg' };
  }
  return { Icon: RefreshCcw, label: 'Stock adjusted', tone: 'neutral' };
}

function auditSpec(e: ActivityEvent): VisualSpec {
  switch (e.type) {
    case 'inventory.item.created':
      return { Icon: Plus, label: 'Item created', tone: 'pos' };
    case 'inventory.item.updated':
      return { Icon: Edit3, label: 'Item edited', tone: 'neutral' };
    case 'inventory.item.archived':
      return { Icon: Archive, label: 'Item archived', tone: 'warn' };
    case 'inventory.item.restored':
      return { Icon: ArchiveRestore, label: 'Item restored', tone: 'pos' };
    case 'inventory.item.deleted':
      return { Icon: Trash2, label: 'Item deleted', tone: 'neg' };
    case 'item.tracking_type.changed':
      return { Icon: RefreshCcw, label: 'Tracking changed', tone: 'neutral' };
    // Ungroup (0399): this record got a SKU of its own (split_item_sku writes
    // it with before/after SKU; the diff below shows both).
    case 'inventory.item.ungrouped':
      return { Icon: Ungroup, label: 'Made its own item', tone: 'neutral' };
    // Group selected (0400): the record joined, moved to, or left a display
    // group (apply_item_grouping writes these with the group's name before and
    // after; the diff below shows both). Display only: nothing else changed.
    case 'inventory.group.members_added':
      return { Icon: Group, label: 'Added to group', tone: 'neutral' };
    case 'inventory.group.members_removed':
      return { Icon: Group, label: 'Removed from group', tone: 'neutral' };
    case 'inventory.group.created':
      return { Icon: Group, label: 'Group created', tone: 'neutral' };
    case 'inventory.group.renamed':
      return { Icon: Group, label: 'Group renamed', tone: 'neutral' };
    default:
      // Ported from the (now-removed) item-detail AuditTimeline: every
      // audit event type gets the same "Subject · Action" formatting
      // (e.g. "Category · Updated") instead of a raw dot/underscore string,
      // for every audit event type this feed doesn't have a bespoke
      // icon/label for.
      return { Icon: History, label: formatAuditEvent(e.type), tone: 'neutral' };
  }
}

export function ActivityFeed({
  events,
  locationNames,
  canEditNotes = false,
  timeZone,
}: ActivityFeedProps) {
  if (events.length === 0) {
    return (
      <StatePanel
        kind="empty"
        surface="plain"
        icon={null}
        headingLevel={null}
        title="No activity yet. Adjust stock, edit fields, or add an image to start the timeline."
      />
    );
  }

  return (
    <Timeline>
      {events.map((e) => {
        const spec = specFor(e);
        // Transfers are net-zero on hand (delta is ALWAYS 0 — the ledger
        // must sum to quantity_on_hand), so the ±delta slot is meaningless
        // for them. Show the physical qty moved instead (moved_quantity,
        // mig 0231); pre-0231 rows have none → show no number, never "0".
        const isTransfer = e.kind === 'movement' && e.type === 'transfer';
        // From/to location context isn't transfer-only: receive_po only sets
        // to_location_id, a removal only sets from_location_id, and a
        // transfer sets both. Render whichever side(s) resolve to a name
        // rather than requiring both (which used to hide the route entirely
        // for every non-transfer movement type).
        const fromName =
          e.kind === 'movement' && e.fromLocationId ? locationNames?.[e.fromLocationId] : undefined;
        const toName =
          e.kind === 'movement' && e.toLocationId ? locationNames?.[e.toLocationId] : undefined;
        const route =
          fromName && toName
            ? `${fromName} → ${toName}`
            : toName
              ? `→ ${toName}`
              : fromName
                ? `${fromName} →`
                : null;
        // Clickable source link (order_request, cycle_count, return, bundle —
        // the only reference_types any writer sets). referenceHref returns
        // null for any reference_type it doesn't recognize — that's the
        // graceful-degrade signal to render a plain label instead of a link,
        // never a broken href. referenceLabel is the server-resolved display
        // number (order #, return #, bundle name); falls back to a generic
        // type label when there's no cheap number for the type.
        const referenceLink =
          e.kind === 'movement' ? referenceHref(e.referenceType, e.referenceId) : null;
        const referenceDisplayLabel =
          e.kind === 'movement' && e.referenceType
            ? (e.referenceLabel ?? referenceTypeLabel(e.referenceType))
            : null;
        // The reason and the reference chip are resolved from the SAME record,
        // so a pick row arrives here as reason "Order pick (SO-000060)" beside
        // a chip reading "SO-000060" — the handle printed twice on one line.
        // The chip is the linked one, so the reason gives it up.
        const reasonText = reasonWithoutRefLabel(e.reason, referenceDisplayLabel);
        // The exact date and time, in the ORGANIZATION's zone (L7). The same
        // text on the server render and in the browser (formatOrgDateTime
        // spells it one way on every engine), so there is no hydration gap.
        const absolute = formatMovementWhen(e.createdAt, timeZone);
        return (
          <TimelineEntry
            key={e.id}
            tone={TONE[spec.tone]}
            icon={<spec.Icon strokeWidth={1.75} />}
            title={
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-medium">{spec.label}</span>
                {isTransfer
                  ? e.movedQuantity !== null && (
                      <span className="font-mono text-[13px] tabular-nums">
                        {formatNumber(e.movedQuantity)}
                      </span>
                    )
                  : e.delta !== null && (
                      <span
                        className={cn(
                          'font-mono text-[13px] tabular-nums',
                          e.delta > 0 && 'text-accent',
                          e.delta < 0 && 'text-destructive',
                        )}
                      >
                        {e.delta > 0 ? '+' : ''}
                        {formatNumber(e.delta)}
                      </span>
                    )}
                {/* ═══ WHERE IT WENT, NEXT TO HOW MUCH — owner report 2026-08-19 ═══
                    "Stock transferred 12 · 46 → 46 on hand" reads like a bug.
                    It is not: a transfer relocates stock, so on-hand is
                    unchanged BY CONSTRUCTION and the 12 is the physical amount
                    moved. The row was telling the truth while hiding the one
                    fact that explains it — the route used to sit fifth on the
                    metadata line below, behind actor, email, relative time and
                    absolute time, and ran off the side of a normal viewport.

                    The row this was reported from is the 2026-07-23 transfer
                    that put 12 units onto test rack 100-A. The destination was
                    recorded faithfully all along; a reader scanning this feed
                    would have seen books walking onto a rack that does not
                    exist, if the layout had not buried the field saying so.

                    The phone has rendered it as a labelled WHERE field since
                    the overhaul (item-history-sheet.tsx). This is web catching
                    up. Order is deliberate: what happened, how much, WHERE,
                    then what you now own. */}
                {route && <span className="text-muted-foreground text-[12px]">{route}</span>}
                {e.kind === 'movement' &&
                e.previousQuantity !== null &&
                e.quantityAfter !== null ? (
                  <span className="text-muted-foreground text-[12px] tabular-nums">
                    {formatNumber(e.previousQuantity)} → {formatNumber(e.quantityAfter)} on hand
                  </span>
                ) : (
                  e.quantityAfter !== null && (
                    <span className="text-muted-foreground text-[12px]">
                      → {formatNumber(e.quantityAfter)} on hand
                    </span>
                  )
                )}
              </span>
            }
            meta={
              <>
                <span>{e.actor}</span>
                {/* Ported from the (now-removed) item-detail AuditTimeline:
                    show the actor's email alongside their name, but only
                    when it's a real second fact (skip when the "name" IS
                    the email — e.g. a profile with no full_name set — so we
                    never render "jane@x.com (jane@x.com)"). */}
                {e.actorEmail && e.actorEmail !== e.actor && (
                  <span className="ml-1">({e.actorEmail})</span>
                )}
                <span aria-hidden className="mx-1.5">
                  ·
                </span>
                {/* Relative for scanability + the exact date/time always
                    visible (owner ask 2026-07-15: every movement must carry its
                    accurate date+time, not just "2 months ago"), in the
                    organization's zone since L7 (it was the viewer's). */}
                <time dateTime={e.createdAt} suppressHydrationWarning>
                  {formatRelative(e.createdAt)}
                </time>
                {/* Formatted on the server and again in the browser. A
                    browser that does not know the organization's zone falls
                    back to core's default: the server's text stays. */}
                {absolute && <span suppressHydrationWarning>{` · ${absolute}`}</span>}
                {referenceDisplayLabel && (
                  <>
                    <span aria-hidden className="mx-1.5">
                      ·
                    </span>
                    {referenceLink ? (
                      <IntentLink
                        href={referenceLink}
                        className="hover:text-foreground underline underline-offset-2"
                      >
                        {referenceDisplayLabel}
                      </IntentLink>
                    ) : (
                      <span>{referenceDisplayLabel}</span>
                    )}
                  </>
                )}
                {reasonText && (
                  <>
                    <span aria-hidden className="mx-1.5">
                      ·
                    </span>
                    <span className="italic">{reasonText}</span>
                  </>
                )}
                {e.kind === 'movement' && canEditNotes && e.noteEditable ? (
                  <>
                    <span aria-hidden className="mx-1.5">
                      ·
                    </span>
                    {/* Small client island — the ONLY editable surface on a
                        movement row. `e.id` is `m:<uuid>`; the RPC needs the
                        raw uuid. Audit rows AND system-managed 'receipt_line'
                        rows (noteEditable=false) fall through to the static
                        branch below (never editable). */}
                    <EditableMovementNote
                      variant="inline"
                      movementId={e.id.replace(/^m:/, '')}
                      note={e.notes}
                      canEdit
                    />
                  </>
                ) : (
                  e.notes && (
                    <>
                      <span aria-hidden className="mx-1.5">
                        ·
                      </span>
                      <span className="italic">&ldquo;{e.notes}&rdquo;</span>
                    </>
                  )
                )}
              </>
            }
          >
            {/* Before/after diff drawer + changed_keys chip — audit rows
                only (movements carry no such metadata). Shared with
                AuditTimeline and the global audit log page. */}
            {e.kind === 'audit' ? <MetadataDiff metadata={e.metadata} /> : null}
          </TimelineEntry>
        );
      })}
    </Timeline>
  );
}
