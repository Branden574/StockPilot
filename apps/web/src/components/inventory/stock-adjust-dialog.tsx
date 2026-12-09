'use client';

import { Loader2, Minus, Plus } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { adjustStockAction } from '@/server/actions/inventory';
import { cn } from '@/lib/utils';

import {
  checkManualStockReason,
  describeOpenPurchaseOrder,
  isManualStockReasonCode,
  MANUAL_STOCK_REASON_DETAILS_MAX,
  manualStockReasonNeedsDetails,
  manualMovementDirection,
  manualStockReasonsFor,
  RECEIVE_MANAGER_ONLY_COPY,
  purchaseOrderIdsShown,
  readOpenPurchaseOrderWarning,
  stockDirectionOf,
  type ManualStockReasonCode,
  type MovementType,
  type OpenPurchaseOrderWarning,
} from '@stockpilot/core';
import { IntentLink } from '@/components/ui/intent-link';

interface StockAdjustDialogProps {
  itemId: string;
  itemName: string;
  currentQuantity: number;
  trigger?: React.ReactNode;
}

type ManualMovementType = Exclude<MovementType, 'transfer' | 'receive_po' | 'initial'>;

const TYPE_PRESETS: Array<{ type: ManualMovementType; label: string; sign: 1 | -1 }> = [
  { type: 'add', label: 'Stock added', sign: 1 },
  { type: 'remove', label: 'Stock removed', sign: -1 },
  { type: 'adjust', label: 'Manual adjustment', sign: 1 },
  { type: 'damage', label: 'Damage / loss', sign: -1 },
  { type: 'return', label: 'Return', sign: 1 },
  { type: 'correction', label: 'Correction', sign: 1 },
];

/**
 * The item page's (and edit page's) Adjust stock dialog: a BY-HAND add or
 * removal, so it asks two things the server also checks (core
 * manual-stock-reason.ts; InventoryService.adjustStockByHand):
 *
 *   - a REASON from the one list, offered for the change's direction, with
 *     details required for Other. "Type of change" (what this select was
 *     labelled "Reason" for until 2026-12) still picks the movement kind and
 *     the sign; the reason says WHY.
 *   - on an add, the OPEN PURCHASE ORDER WARNING when the server answers with
 *     one: the orders, each a link to the purchase order where it is received,
 *     and "Add by hand anyway", which sends the same change again with the
 *     ids of the orders shown. Any edit to the change clears the warning, so
 *     the acknowledgement is only ever for what the person saw; an order the
 *     person was not shown brings the warning back.
 */
export function StockAdjustDialog({
  itemId,
  itemName,
  currentQuantity,
  trigger,
}: StockAdjustDialogProps) {
  // Each field's label names it (its accessible name), one id set per dialog.
  const fieldId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [movementType, setMovementType] = React.useState<ManualMovementType>('add');
  const [quantity, setQuantity] = React.useState('1');
  const [reasonCode, setReasonCode] = React.useState<ManualStockReasonCode | ''>('');
  const [details, setDetails] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [warning, setWarning] = React.useState<OpenPurchaseOrderWarning | null>(null);

  // Manual adjustment and Correction go either way (core
  // MANUAL_MOVEMENT_DIRECTION is null for both), so the person picks the
  // direction beside the quantity; every other type goes its own way only.
  const [flexibleSign, setFlexibleSign] = React.useState<1 | -1>(1);
  const preset = TYPE_PRESETS.find((p) => p.type === movementType) ?? TYPE_PRESETS[0]!;
  const goesEitherWay = manualMovementDirection(movementType) === null;
  const sign = goesEitherWay ? flexibleSign : preset.sign;
  const qtyNum = Number.parseFloat(quantity) || 0;
  const change = qtyNum * sign;
  const newQty = currentQuantity + change;
  const direction = stockDirectionOf(sign);
  const reasons = manualStockReasonsFor(direction, movementType);
  // With the type too: every preset's sign goes its type's way, so this never
  // refuses the type, and asks exactly what the server asks.
  const reasonCheck = checkManualStockReason({
    quantityChange: sign,
    movementType,
    reasonCode: reasonCode || undefined,
    reasonText: details,
  });
  const needsDetails = manualStockReasonNeedsDetails(reasonCode || null);

  function reset() {
    setMovementType('add');
    setFlexibleSign(1);
    setQuantity('1');
    setReasonCode('');
    setDetails('');
    setNotes('');
    setWarning(null);
  }

  function changeType(next: ManualMovementType) {
    setMovementType(next);
    setFlexibleSign(1);
    setWarning(null);
    // A reason offered only for the other direction no longer applies.
    const nextSign = TYPE_PRESETS.find((p) => p.type === next)?.sign ?? 1;
    dropReasonNotOfferedFor(nextSign, next);
  }

  function dropReasonNotOfferedFor(nextSign: 1 | -1, nextType: ManualMovementType) {
    if (
      reasonCode &&
      !manualStockReasonsFor(stockDirectionOf(nextSign), nextType).some(
        (r) => r.code === reasonCode,
      )
    ) {
      setReasonCode('');
    }
  }

  function changeDirection(next: 1 | -1) {
    setFlexibleSign(next);
    setWarning(null);
    dropReasonNotOfferedFor(next, movementType);
  }

  /**
   * `acknowledged`: the warning the person saw and chose "Add by hand anyway"
   * on. Its orders' ids go back to the server, which writes the change only if
   * no other order is open now (else it answers the warning again, with the
   * current list, which this dialog then shows).
   */
  async function submit(acknowledged: OpenPurchaseOrderWarning | null = null) {
    if (qtyNum <= 0) {
      toast.error('Enter a positive quantity to adjust by.');
      return;
    }
    if (newQty < 0) {
      toast.error('That adjustment would push stock below zero. Pick a smaller quantity.');
      return;
    }
    if (!reasonCheck.ok) {
      toast.error(reasonCheck.message);
      return;
    }
    setSubmitting(true);
    let res: Awaited<ReturnType<typeof adjustStockAction>>;
    try {
      res = await adjustStockAction({
        itemId,
        quantityChange: change,
        movementType,
        reasonCode: reasonCode || undefined,
        reasonText: details.trim() || undefined,
        notes: notes || undefined,
        ...(acknowledged
          ? { acknowledgedPurchaseOrderIds: purchaseOrderIdsShown(acknowledged) }
          : {}),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the adjustment may have been made.
      toast.error(requestUnconfirmedMessage(e, 'the stock was adjusted', "the item's stock"));
      return;
    } finally {
      setSubmitting(false);
    }
    if (!res.ok) {
      const openPo = readOpenPurchaseOrderWarning(res.error.details);
      if (openPo) {
        // Nothing was written: the dialog shows the orders and waits.
        setWarning(openPo);
        return;
      }
      toast.error(res.error.message);
      return;
    }
    toast.success(`Stock adjusted to ${newQty}.`);
    setOpen(false);
    reset();
    // No router.refresh() here. adjustStockAction revalidates paths, and a
    // Server Action that revalidated carries the re-rendered current page in
    // its own response (Next 16 action-handler: page rendering is skipped only
    // when nothing was revalidated), which the router applies as part of this
    // same action. A refresh on top rendered the whole page a second time,
    // queued behind any other router work.
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setWarning(null);
      }}
    >
      <DialogTrigger asChild>
        {trigger ?? (
          // data-glass-action: an inert hook (no classic CSS reads it); the Liquid
          // Glass item page keeps this action in its head row by it
          // (styles/liquid-glass/pages/item-detail.css).
          <Button variant="default" data-glass-action="adjust">
            <Plus className="h-4 w-4" />
            Adjust stock
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Adjust stock</DialogTitle>
          <DialogDescription>
            Adjusting <span className="text-foreground font-medium">{itemName}</span>. Current:{' '}
            <span className="tabular-nums">{currentQuantity}</span>.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-type`}>Type of change</Label>
            <Select
              value={movementType}
              onValueChange={(v: string) => changeType(v as ManualMovementType)}
            >
              <SelectTrigger id={`${fieldId}-type`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TYPE_PRESETS.map((p) => (
                  <SelectItem key={p.type} value={p.type}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-quantity`}>Quantity</Label>
            <div className="flex items-center gap-2">
              {/* The direction of the change, beside the quantity: added on the
                  accent wash, removed on the danger wash (the sign is also in
                  the New quantity line, so the tone is never the only cue). */}
              {goesEitherWay ? (
                // Manual adjustment and Correction: the same plus and minus,
                // pressable. Named with the words the type list already uses.
                <div
                  role="radiogroup"
                  aria-label="Direction"
                  className="flex shrink-0 items-center gap-1"
                >
                  {(
                    [
                      { value: 1, label: 'Stock added', Icon: Plus },
                      { value: -1, label: 'Stock removed', Icon: Minus },
                    ] as const
                  ).map(({ value, label, Icon }) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={sign === value}
                      aria-label={label}
                      title={label}
                      onClick={() => changeDirection(value)}
                      className={cn(
                        'grid size-8 shrink-0 place-items-center rounded-md max-sm:size-11',
                        sign === value
                          ? value > 0
                            ? 'bg-success-wash text-success'
                            : 'bg-destructive-wash text-destructive'
                          : 'text-muted-foreground hover:bg-muted',
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </button>
                  ))}
                </div>
              ) : (
                <span
                  aria-hidden
                  className={cn(
                    'grid size-8 shrink-0 place-items-center rounded-md max-sm:size-11',
                    sign > 0
                      ? 'bg-success-wash text-success'
                      : 'bg-destructive-wash text-destructive',
                  )}
                >
                  {sign > 0 ? <Plus className="h-4 w-4" /> : <Minus className="h-4 w-4" />}
                </span>
              )}
              <Input
                id={`${fieldId}-quantity`}
                type="number"
                step="1"
                min="0"
                value={quantity}
                onChange={(e) => {
                  setQuantity(e.target.value);
                  setWarning(null);
                }}
                className="flex-1"
              />
            </div>
            <p className="text-muted-foreground text-[12px]">
              New quantity:{' '}
              <span className={cn('font-semibold tabular-nums', newQty < 0 && 'text-destructive')}>
                {newQty}
              </span>
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-reason`}>Reason</Label>
            <Select
              value={reasonCode}
              onValueChange={(v: string) => {
                if (isManualStockReasonCode(v)) setReasonCode(v);
                setWarning(null);
              }}
            >
              <SelectTrigger id={`${fieldId}-reason`} aria-required="true">
                <SelectValue placeholder="Choose a reason" />
              </SelectTrigger>
              <SelectContent>
                {reasons.map((r) => (
                  <SelectItem key={r.code} value={r.code}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-details`}>
              {needsDetails ? 'Details (required)' : 'Details (optional)'}
            </Label>
            <Input
              id={`${fieldId}-details`}
              placeholder="What happened, in a few words"
              maxLength={MANUAL_STOCK_REASON_DETAILS_MAX}
              aria-required={needsDetails}
              value={details}
              onChange={(e) => {
                setDetails(e.target.value);
                setWarning(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-internal-notes`}>Internal notes</Label>
            <Textarea
              id={`${fieldId}-internal-notes`}
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {warning ? (
            <div
              role="alert"
              className="border-warning/30 bg-warning-wash space-y-2 rounded-md border p-3 text-sm"
              data-testid="open-po-warning"
            >
              <p className="text-foreground font-medium">
                {warning.purchaseOrders.length === 1
                  ? 'This item is on an open purchase order.'
                  : 'This item is on open purchase orders.'}
              </p>
              <p className="text-muted-foreground">
                If this stock came in on{' '}
                {warning.purchaseOrders.length === 1 ? 'that order' : 'one of them'}, receive it on
                the purchase order instead, so it is not counted twice.
              </p>
              <ul className="space-y-1.5">
                {warning.purchaseOrders.map((po) => (
                  <li key={po.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-foreground tabular-nums">
                      {describeOpenPurchaseOrder(po)}
                    </span>
                    <Button asChild size="sm" variant="outline">
                      <IntentLink href={`/dashboard/purchase-orders/${po.id}`}>
                        {warning.canReceive ? `Receive on ${po.poNumber}` : `Open ${po.poNumber}`}
                      </IntentLink>
                    </Button>
                  </li>
                ))}
              </ul>
              {warning.canReceive ? null : (
                <p className="text-muted-foreground">{RECEIVE_MANAGER_ONLY_COPY}</p>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={submitting}>
            Cancel
          </Button>
          {/* The commit in front of you: the ink primary (DESIGN-SPEC 6.2). */}
          {warning ? (
            <Button
              variant="default"
              onClick={() => void submit(warning)}
              disabled={submitting || !reasonCheck.ok}
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Add by hand anyway'}
            </Button>
          ) : (
            <Button
              variant="default"
              onClick={() => void submit()}
              disabled={submitting || qtyNum <= 0 || newQty < 0 || !reasonCheck.ok}
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Apply'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
