'use client';

import { Check, Loader2, Lock } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import {
  digitalPickCompletionConfirm,
  lineOwedUnits,
  orderLineItemName,
  PICK_RACK_REFUSAL_CODES,
  PICK_RACKS_UNAVAILABLE_COPY,
  PICK_SHORT_IN_WAREHOUSE,
  pickRackRefusalSentence,
  pickRacksTotal,
  roundPickQuantity,
  sameItemLineIds,
  type OrderReadinessResult,
  type PickRackLineChoice,
  type PickRackOption,
} from '@stockpilot/core';

import { FefoLotHint } from '@/components/orders/fefo-lot-hint';
import {
  PickRackChooser,
  pickRackGroupId,
  pickRackTakes,
  type PickRackLineState,
} from '@/components/orders/pick-rack-chooser';
import { StatePanel } from '@/components/patterns/state-panel';
import { BlankZeroNumberInput } from '@/components/ui/blank-zero-number-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import { completePickingAction, recordPickedLineAction } from '@/server/actions/order-requests';
import type { OrderRequestLineWithItem } from '@/server/services/order-requests';
import type { FefoSuggestion } from '@/server/services/lots';

/** The DOM id of a line's picked-quantity field ("Review short lines" lands
 *  on the first short one). */
function pickLineInputId(lineId: string): string {
  return `pick-line-${lineId}`;
}

interface DigitalPickProps {
  orderId: string;
  initialLines: OrderRequestLineWithItem[];
  /** Whether THIS viewer may edit the pick (the assigned picker or a
   *  manager+). When false, the editable inputs are replaced with a
   *  read-only lock notice — the server blocks the write regardless. */
  canPick: boolean;
  /** Display name of the current claimant, for the locked notice. */
  assignedPickerName: string | null;
  /**
   * The order's readiness (F2-2), read by the pick page beside the order: the
   * completion confirm projects complete_picking over it with what the picker
   * entered (core digitalPickCompletionConfirm, the phone's too). Null or a
   * failed read still confirms what was entered short and says stock could
   * not be checked: the confirm is never skipped for want of facts. Required,
   * so no caller can skip it by leaving it out.
   */
  readiness: OrderReadinessResult | null;
  lotSerial?: { enabled: boolean; fefoByItemId: Record<string, FefoSuggestion[]> };
  /**
   * The racks holding each line's item (0495 pick_rack_options), read by the
   * pick page for a viewer who picks. A line with racks shows where it will be
   * taken from (the suggested rack first and preselected) and lets the picker
   * choose another or split it; a line left alone is drawn in the automatic
   * order, as before. A line whose item is on another line of the order
   * (core sameItemLineIds) only lists what each rack holds: no choice, and
   * nothing sent, so it is always drawn in the usual order. null: the read
   * failed (the pick still works, and says so). Left out: no rack choice on
   * this screen.
   */
  rackOptions?: PickRackOption[] | null;
}

export function DigitalPick({
  orderId,
  initialLines,
  canPick,
  assignedPickerName,
  readiness,
  lotSerial,
  rackOptions,
}: DigitalPickProps) {
  const router = useRouter();
  // The racks per line, in the draw order, and what the picker chose (0495).
  const racksByLine = React.useMemo(() => {
    const m = new Map<string, PickRackOption[]>();
    for (const o of rackOptions ?? []) {
      const list = m.get(o.lineId) ?? [];
      list.push(o);
      m.set(o.lineId, list);
    }
    return m;
  }, [rackOptions]);
  // Lines sharing their item with another line: no rack choice (what a later
  // line finds depends on what the earlier ones take, which no read can know).
  const sameItemLines = React.useMemo(
    () => sameItemLineIds(initialLines.map((l) => ({ lineId: l.id, itemId: l.item_id }))),
    [initialLines],
  );
  const [rackChoice, setRackChoice] = React.useState<Record<string, PickRackLineState | undefined>>({});
  const [picked, setPicked] = React.useState<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const l of initialLines) {
      out[l.id] = Number(l.quantity_picked ?? 0);
    }
    return out;
  });
  const [savingLine, setSavingLine] = React.useState<string | null>(null);
  const [completing, setCompleting] = React.useState(false);

  async function save(lineId: string, qty: number) {
    setSavingLine(lineId);
    let res: Awaited<ReturnType<typeof recordPickedLineAction>>;
    try {
      res = await recordPickedLineAction({ orderId, lineId, quantity: qty });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return false;
      // No answer came back. Saving again is safe: the line's picked quantity
      // is set to this number (partial_pick_line), and no stock moves until
      // picking is completed.
      toast.error(requestFailedMessage(e, 'save the picked quantity'));
      return false;
    } finally {
      setSavingLine(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return false;
    }
    return true;
  }

  /**
   * What a line takes at completion: complete_picking's min(entered, owed),
   * at four decimal places as the database compares it.
   */
  function linePicking(line: OrderRequestLineWithItem): number {
    const owed = lineOwedUnits({
      quantityRequested: line.quantity_requested,
      quantityFulfilled: line.quantity_fulfilled,
    });
    return roundPickQuantity(Math.max(0, Math.min(picked[line.id] ?? 0, owed)));
  }

  function focusRacks(lineId: string | null | undefined) {
    const el = lineId ? document.getElementById(pickRackGroupId(lineId)) : null;
    if (!el) return;
    el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    el.focus({ preventScroll: true });
  }

  /**
   * The racks the picker chose, per line they changed (and that picks
   * something), checked as the server checks them: they add up to what the
   * line picks, and no rack gives more than it holds. A refusal is the
   * server's own sentence, and lands on the line.
   */
  function chosenRacks(): { ok: true; racks: PickRackLineChoice[] } | { ok: false } {
    const out: PickRackLineChoice[] = [];
    for (const line of initialLines) {
      const state = rackChoice[line.id];
      const picking = linePicking(line);
      if (!state || !(picking > 0) || sameItemLines.has(line.id)) continue;
      const takes = pickRackTakes(state, picking);
      const name = orderLineItemName(line.item);
      const chosen = pickRacksTotal(takes);
      if (chosen !== picking) {
        toast.error(pickRackRefusalSentence('pick_racks_sum_mismatch', { chosen, picking }, name));
        focusRacks(line.id);
        return { ok: false };
      }
      for (const t of takes) {
        const holds = racksByLine.get(line.id)?.find((o) => o.locationId === t.locationId)?.quantity;
        if (holds !== undefined && t.quantity > holds) {
          toast.error(pickRackRefusalSentence('pick_rack_short', { holds, chosen: t.quantity }, name));
          focusRacks(line.id);
          return { ok: false };
        }
      }
      out.push({ lineId: line.id, racks: takes });
    }
    return { ok: true, racks: out };
  }

  async function complete() {
    const chosen = chosenRacks();
    if (!chosen.ok) return;
    setCompleting(true);

    // Flush any unsaved line quantities BEFORE calling
    // complete_picking. The RPC reads quantity_picked off each line
    // row and skips adjust_stock when it's null/0 — so if the user
    // typed a quantity into the input but never clicked Save, the
    // status would flip to picking_complete without any stock
    // decrement. We persist the local state first to guarantee the
    // RPC has accurate per-line numbers to deduct from.
    const flushes = initialLines
      .map((line) => {
        const localQty = picked[line.id] ?? 0;
        const serverQty = Number(line.quantity_picked ?? 0);
        if (localQty === serverQty) return null;
        return { lineId: line.id, qty: localQty };
      })
      .filter((x): x is { lineId: string; qty: number } => x !== null);

    // True once the completion itself has been sent: from then on the stock
    // may have been taken.
    let completionSent = false;
    let res: Awaited<ReturnType<typeof completePickingAction>>;
    try {
      for (const f of flushes) {
        const flushed = await recordPickedLineAction({
          orderId,
          lineId: f.lineId,
          quantity: f.qty,
        });
        if (!flushed.ok) {
          toast.error(`Couldn't save line before completing: ${flushed.error.message}`);
          return;
        }
      }

      completionSent = true;
      res = await completePickingAction({
        id: orderId,
        ...(chosen.racks.length > 0 ? { racks: chosen.racks } : {}),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. While the typed quantities were being saved,
      // nothing was completed and saving again is safe (each line is set to
      // its number). Once the completion was sent, the pick may have taken
      // its stock.
      toast.error(
        completionSent
          ? requestUnconfirmedMessage(e, 'picking was completed', 'the order')
          : requestFailedMessage(e, 'save the picked quantities'),
      );
      return;
    } finally {
      setCompleting(false);
    }
    if (!res.ok) {
      // A refused rack choice names its line's item and lands on its racks.
      const reason = res.error.details?.reason;
      const lineId = res.error.details?.lineId;
      const line =
        typeof reason === 'string' &&
        (PICK_RACK_REFUSAL_CODES as readonly string[]).includes(reason) &&
        typeof lineId === 'string'
          ? initialLines.find((l) => l.id === lineId)
          : undefined;
      if (line) {
        toast.error(`${orderLineItemName(line.item)}: ${res.error.message}`);
        focusRacks(line.id);
        return;
      }
      // 0496: this warehouse cannot cover a line. The sentence already names
      // the item; land on the line's quantity (pick fewer is one remedy).
      if (reason === PICK_SHORT_IN_WAREHOUSE) {
        toast.error(res.error.message);
        const input = typeof lineId === 'string' ? document.getElementById(pickLineInputId(lineId)) : null;
        if (input) {
          input.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
          input.focus({ preventScroll: true });
        }
        return;
      }
      toast.error(res.error.message);
      return;
    }
    toast.success('Picking complete. Stock decremented.');
    router.push(`/dashboard/orders/${orderId}`);
  }

  const allLinesPicked = initialLines.every((l) => (picked[l.id] ?? 0) > 0);
  const anyLinePicked = initialLines.some((l) => (picked[l.id] ?? 0) > 0);

  // Short-completion guard (F2-2): complete_picking takes min(entered, owed)
  // per line once the entered numbers are saved, so the confirm projects the
  // completion with what the picker ENTERED, over the order's readiness (core
  // digitalPickCompletionConfirm, word for word what the phone's digital pick
  // and the one-click "Mark picking complete" say). It speaks when a line
  // comes up short ("Not everything will be picked. L4L - Pen Black & Rose
  // Gold: 0 of 60. ..."), when the pick would fail (units still in Staging),
  // and when stock could not be checked; otherwise Complete runs at once.
  const completionConfirm = digitalPickCompletionConfirm(
    initialLines.map((l) => ({
      id: l.id,
      itemName: l.item?.name ?? null,
      // Core lineOwedUnits is the one definition of owed (pattern #26).
      owed: lineOwedUnits({
        quantityRequested: l.quantity_requested,
        quantityFulfilled: l.quantity_fulfilled,
      }),
      picking: picked[l.id] ?? 0,
    })),
    readiness,
  );
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  // "Review short lines" lands on the first short line's quantity, once the
  // dialog has closed (it hands focus back to its opener otherwise).
  const reviewAfterClose = React.useRef<string | null>(null);

  function onCompleteClick() {
    if (completionConfirm) {
      setConfirmOpen(true);
      return;
    }
    void complete();
  }

  // Locked to another picker (or unclaimed and the viewer isn't a manager).
  // The server rejects the write either way; this just avoids showing
  // editable inputs the viewer can't submit. Hooks above run unconditionally.
  if (!canPick) {
    // The shared forbidden state (StatePanel), with the page's own words.
    return (
      <StatePanel
        kind="forbidden"
        icon={Lock}
        size="sm"
        data-testid="digital-pick-locked"
        title={
          assignedPickerName
            ? `This order is being picked by ${assignedPickerName}.`
            : 'This order needs to be claimed before you can pick it.'
        }
        description={
          assignedPickerName
            ? 'Ask a manager to reassign it if you need to take over.'
            : 'Go back to the order and tap “Claim picking” to start.'
        }
        action={
          <Button variant="outline" asChild>
            <Link href={`/dashboard/orders/${orderId}`}>Back to order</Link>
          </Button>
        }
      />
    );
  }

  // The count workbench's card (DESIGN-SPEC 7.7, M6): one row per line with
  // the item on the left and the entry on the right (the field right-aligned
  // in mono on the sunk fill, "of N", Save), the lot hint under its line, and
  // the commit in the card's footer. On a phone the entry wraps under the
  // item. "of N" holds six characters and Save its own width while it
  // spins, so the fields line up down the card whatever each line asks
  // for; on a phone Save takes the field's 44 px height. Every word, id,
  // clamp and button is the one the page had.
  return (
    <div
      className="border-border bg-card overflow-hidden rounded-lg border"
      data-testid="digital-pick"
      data-glass="card"
      data-glass-role="order-pick"
    >
      {rackOptions === null ? (
        <p
          className="border-border text-muted-foreground border-b px-[18px] py-2.5 text-[12.5px] leading-[18px]"
          data-testid="pick-racks-unavailable"
        >
          {PICK_RACKS_UNAVAILABLE_COPY}
        </p>
      ) : null}
      <ul className="divide-border divide-y">
        {initialLines.map((line) => {
          const requested = Number(line.quantity_requested);
          const current = picked[line.id] ?? 0;
          const isSaving = savingLine === line.id;
          return (
            <li key={line.id} className="px-[18px] py-3" data-testid="digital-pick-line">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-56">
                  <div className="text-[13.5px] font-medium leading-5 [overflow-wrap:anywhere]">
                    {line.item?.name ?? '—'}
                  </div>
                  <div className="text-muted-foreground mt-0.5 flex flex-wrap gap-x-2 font-mono text-[11.5px] leading-[18px]">
                    <span>{line.item?.sku ?? '—'}</span>
                    <span className="font-sans text-[12px]">requested {requested}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <BlankZeroNumberInput
                    id={pickLineInputId(line.id)}
                    aria-label={`Picked quantity for ${orderLineItemName(line.item)}`}
                    min={0}
                    max={requested}
                    value={current}
                    onValueChange={(n) =>
                      setPicked((p) => ({
                        ...p,
                        [line.id]: Math.max(0, Math.min(requested, n)),
                      }))
                    }
                    // A word, never a number: the requested quantity as a grey
                    // placeholder made a line with nothing entered look filled
                    // (F2-2 walk). What is asked for sits beside the field, as
                    // on the phone.
                    placeholder="Qty"
                    className="bg-sunk h-8 w-[72px] text-right font-mono tabular-nums"
                  />
                  <span className="text-muted-foreground min-w-[6ch] font-mono text-[12.5px] tabular-nums">
                    of {requested}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant={current === requested ? 'default' : 'outline'}
                    className="min-w-[72px] max-sm:h-11 max-sm:px-4"
                    disabled={isSaving}
                    onClick={async () => {
                      const ok = await save(line.id, current);
                      if (ok) toast.success(`Saved ${current} / ${requested}`);
                    }}
                  >
                    {isSaving ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <Check className="h-4 w-4" />
                        Save
                      </>
                    )}
                  </Button>
                </div>
              </div>
              {(racksByLine.get(line.id)?.length ?? 0) > 0 ? (
                <PickRackChooser
                  lineId={line.id}
                  itemName={orderLineItemName(line.item)}
                  options={racksByLine.get(line.id) ?? []}
                  picking={linePicking(line)}
                  state={rackChoice[line.id]}
                  onChange={(next) => setRackChoice((c) => ({ ...c, [line.id]: next }))}
                  disabled={completing}
                  choice={!sameItemLines.has(line.id)}
                />
              ) : null}
              {lotSerial?.enabled && line.item?.tracking_type === 'lot' && (
                <FefoLotHint
                  orderId={orderId}
                  orderLineId={line.id}
                  itemId={line.item.id}
                  suggestions={lotSerial.fefoByItemId[line.item.id] ?? []}
                />
              )}
            </li>
          );
        })}
      </ul>

      <div className="border-border flex justify-end border-t px-[18px] py-3.5">
        <Button
          onClick={onCompleteClick}
          disabled={completing || !anyLinePicked}
          variant="default"
          className="max-sm:h-11 max-sm:px-5"
          data-glass-role="order-primary"
        >
          {completing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <>Complete picking{allLinesPicked ? '' : ' (partial)'}</>
          )}
        </Button>
      </div>

      {/* Short-completion confirm (F2-2): which lines come up short, what
          would stop the pick, what could not be checked, in core's words.
          "Review short lines" goes back to the first short line; "Complete
          picking" goes ahead, and what was not picked is owed at hand-over
          (the server stays permissive: shipping short is legitimate). */}
      <Dialog
        open={confirmOpen && completionConfirm !== null}
        onOpenChange={(v) => {
          if (completing) return;
          setConfirmOpen(v);
        }}
      >
        <DialogContent
          className="max-w-md"
          data-testid="completion-confirm"
          onCloseAutoFocus={(e) => {
            const lineId = reviewAfterClose.current;
            reviewAfterClose.current = null;
            const input = lineId ? document.getElementById(pickLineInputId(lineId)) : null;
            if (!input) return;
            e.preventDefault();
            input.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
            input.focus({ preventScroll: true });
          }}
        >
          <DialogHeader data-glass="dialog-header">
            <DialogTitle>{completionConfirm?.title}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                {completionConfirm?.paragraphs.map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter data-glass="dialog-footer">
            <Button
              variant="outline"
              onClick={() => {
                reviewAfterClose.current = completionConfirm?.focusLineId ?? null;
                setConfirmOpen(false);
              }}
              disabled={completing}
            >
              {completionConfirm?.reviewLabel}
            </Button>
            <Button
              variant="default"
              onClick={() => {
                setConfirmOpen(false);
                void complete();
              }}
              disabled={completing}
            >
              {completing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {completionConfirm?.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
