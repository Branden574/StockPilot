'use client';

import { Pencil, Send, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { capture } from '@/lib/analytics';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { updatePoStatusAction } from '@/server/actions/purchase-orders';

/** What did not happen, after "We couldn't", when a status gets no answer (B40). */
const STATUS_NOT_SET: Record<'draft' | 'ordered' | 'cancelled', string> = {
  draft: 'mark the purchase order as draft',
  ordered: 'mark the purchase order as ordered',
  cancelled: 'cancel the purchase order',
};

/**
 * The status actions of a purchase order's page: Edit and Mark as ordered on a
 * draft, Cancel PO until it is cancelled or received. The page draws them
 * only for a member who holds purchase_orders:manage, which the server asks
 * for each (B11).
 *
 * `part` splits them for the page header's hierarchy (DESIGN-SPEC 6.2: one
 * ink-filled button, the commit, after the secondary ones): `secondary` draws
 * Edit and Cancel PO, `commit` draws Mark as ordered, and the default `all`
 * draws the three in their old order. Each button keeps its own busy state,
 * as before.
 *
 * B54: Mark as ordered and Cancel PO ask first (neither can be taken back
 * from this page: an ordered purchase order is no longer edited, a cancelled
 * one is not reopened). The status is posted only from the question's own
 * button; a refusal closes the question so its message is not left behind it.
 */
export function PoActions({
  poId,
  status,
  part = 'all',
}: {
  poId: string;
  status: string;
  part?: 'all' | 'secondary' | 'commit';
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<'ordered' | 'cancelled' | null>(null);

  async function setStatus(next: 'draft' | 'ordered' | 'cancelled') {
    setBusy(next);
    let res: Awaited<ReturnType<typeof updatePoStatusAction>>;
    try {
      res = await updatePoStatusAction(poId, next);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Sending the status again is safe: a purchase
      // order already in that status is left as it is, with nothing written
      // (PurchaseOrdersService.updateStatus, "Already there").
      toast.error(requestFailedMessage(e, STATUS_NOT_SET[next]));
      return;
    } finally {
      // The question closes whatever the answer, as it does on a refusal.
      setBusy(null);
      setAsking(null);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    // Product analytics (no-op until PostHog is configured).
    if (next === 'ordered') {
      capture('purchase_order_ordered', { po_id: poId });
    }
    toast.success(`Purchase order marked as ${next}.`);
    router.refresh();
  }

  const secondary = part !== 'commit';
  const commit = part !== 'secondary';

  return (
    <>
      {secondary && status === 'draft' && (
        <Button variant="outline" asChild>
          <Link href={`/dashboard/purchase-orders/${poId}/edit`}>
            <Pencil className="h-4 w-4" /> Edit
          </Link>
        </Button>
      )}
      {commit && status === 'draft' && (
        <Button
          variant="default"
          disabled={busy === 'ordered'}
          onClick={() => setAsking('ordered')}
        >
          <Send className="h-4 w-4" /> Mark as ordered
        </Button>
      )}
      {secondary && status !== 'cancelled' && status !== 'received' && (
        <Button
          variant="outline"
          disabled={busy === 'cancelled'}
          onClick={() => setAsking('cancelled')}
        >
          <X className="h-4 w-4" /> Cancel PO
        </Button>
      )}
      {commit && (
        <DestructiveConfirm
          open={asking === 'ordered'}
          onOpenChange={(open) => setAsking(open ? 'ordered' : null)}
          tone="primary"
          title="Mark this purchase order as ordered?"
          description="It leaves draft and can no longer be edited."
          confirmLabel="Mark as ordered"
          cancelLabel="Keep as draft"
          pending={busy === 'ordered'}
          onConfirm={() => setStatus('ordered')}
        />
      )}
      {secondary && (
        <DestructiveConfirm
          open={asking === 'cancelled'}
          onOpenChange={(open) => setAsking(open ? 'cancelled' : null)}
          title="Cancel this purchase order?"
          description="A cancelled purchase order cannot be reopened."
          confirmLabel="Cancel PO"
          cancelLabel="Keep PO"
          pending={busy === 'cancelled'}
          onConfirm={() => setStatus('cancelled')}
        />
      )}
    </>
  );
}
