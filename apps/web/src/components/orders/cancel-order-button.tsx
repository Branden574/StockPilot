'use client';

import { Loader2, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { cancelOrderRequestAction } from '@/server/actions/order-requests';

import type { OrderRequestStatus } from '@/server/services/order-requests';

const TERMINAL: OrderRequestStatus[] = ['completed', 'denied', 'cancelled'];

interface Props {
  orderId: string;
  status: OrderRequestStatus;
  /**
   * Which cancel this person is offered (core's orderCancelOffer, which the
   * page asks before it draws this button). The words follow it, as they do on
   * the phone.
   */
  offer: 'approver' | 'requester';
  /**
   * Any line was delivered (quantity_fulfilled above zero). An approver's
   * confirm then says delivered items are not put back in stock, at any
   * status: a cancel never restocks what was delivered.
   */
  anythingDelivered?: boolean;
}

interface CancelWords {
  label: string;
  title: string;
  body: string;
  confirmLabel: string;
  keepLabel: string;
}

/**
 * B51: the words of the phone's cancel (apps/mobile order-cancel-action.ts),
 * so the two say the same thing. Someone who approves orders is told what
 * happens to the stock, and for a backordered order that delivered items are
 * not put back. A person cancelling their own request, which they may only do
 * while it waits for approval, keeps the request's words.
 */
function cancelWords(
  offer: Props['offer'],
  status: OrderRequestStatus,
  anythingDelivered: boolean,
): CancelWords {
  if (offer === 'requester') {
    return {
      label: 'Cancel request',
      title: 'Cancel this order request?',
      body: 'The request is marked cancelled and any stock reservations attached to it are released back to available stock. The request stays on the record for the audit trail.',
      confirmLabel: 'Cancel request',
      keepLabel: 'Keep request',
    };
  }
  return {
    label: 'Cancel order',
    title: 'Cancel this order?',
    // The delivered sentence follows what was delivered, not the status. A
    // backordered order that delivered keeps its own words; any other order
    // that delivered gets the sentence written on OWNER-LIST-2026-12-08.md
    // ("Cancel order words for approvers") added to the default words.
    body: anythingDelivered
      ? status === 'backordered'
        ? 'The order is voided. Already-delivered items are NOT restocked; the hold on the remaining items is released.'
        : 'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. Already-delivered items are NOT restocked. The order stays on the record.'
      : 'The order is marked cancelled and the stock held for it is released. Anything already picked goes back into stock. The order stays on the record.',
    confirmLabel: 'Cancel order',
    keepLabel: 'Keep order',
  };
}

export function CancelOrderButton({ orderId, status, offer, anythingDelivered = false }: Props) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  // I8: optional reason textarea. Captured in component state and sent
  // through to the action when the user confirms. Reset on close so a
  // half-typed reason doesn't leak into the next request the user
  // cancels in the same session.
  const [reason, setReason] = React.useState('');

  // Reset reason whenever the dialog closes — covers both confirm-path
  // and explicit-dismiss.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open/close
    if (!open) setReason('');
  }, [open]);

  if (TERMINAL.includes(status)) return null;

  const words = cancelWords(offer, status, anythingDelivered);

  async function confirmCancel() {
    setBusy(true);
    const trimmed = reason.trim();
    let res: Awaited<ReturnType<typeof cancelOrderRequestAction>>;
    try {
      res = await cancelOrderRequestAction({
        id: orderId,
        reason: trimmed.length > 0 ? trimmed : undefined,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the order may have been cancelled and its
      // stock released. Named as the button names it.
      toast.error(
        offer === 'requester'
          ? requestUnconfirmedMessage(e, 'the request was cancelled', 'the request')
          : requestUnconfirmedMessage(e, 'the order was cancelled', 'the order'),
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setOpen(false);
    // An approver cancelling an order that was approved reads "Order
    // cancelled."; a request that was still waiting for approval keeps its
    // own words.
    toast.success(
      offer === 'approver' && status !== 'pending_approval'
        ? 'Order cancelled.'
        : 'Order request cancelled.',
    );
    router.refresh();
  }

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} disabled={busy}>
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <X className="h-3.5 w-3.5" />
        )}
        {words.label}
      </Button>
      <DestructiveConfirm
        open={open}
        onOpenChange={setOpen}
        title={words.title}
        description={
          <div className="space-y-3">
            <p>{words.body}</p>
            <div className="space-y-1.5">
              <Label htmlFor="cancel-order-reason">
                Reason
                <span className="ml-1 font-normal text-muted-foreground">
                  (optional)
                </span>
              </Label>
              <Textarea
                id="cancel-order-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why is this being cancelled?"
                maxLength={500}
                rows={3}
                disabled={busy}
              />
            </div>
          </div>
        }
        confirmLabel={words.confirmLabel}
        cancelLabel={words.keepLabel}
        pending={busy}
        onConfirm={confirmCancel}
      />
    </>
  );
}
