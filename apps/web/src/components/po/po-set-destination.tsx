'use client';

import { Loader2, Warehouse } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { cn } from '@/lib/utils';
import { setPoDestinationWarehouseAction } from '@/server/actions/purchase-orders';

interface Props {
  poId: string;
  warehouses: Array<{ id: string; name: string }>;
  /**
   * True when the PO HAS a destination location but it isn't linked to a
   * warehouse (so receiving can't resolve a target). Distinct from the
   * no-destination-at-all case purely for the explanatory copy.
   */
  hasUnreceivableDestination?: boolean;
  /**
   * Whether this person may set the destination (B11): the server action
   * (setPoDestinationWarehouseAction) asks purchase_orders:manage, after the
   * module and purchase_orders:read the page itself asks. Without it the
   * banner says who sets it instead of offering a picker the server refuses.
   * The action still checks every rule itself, including write access to the
   * chosen warehouse.
   */
  canSet?: boolean;
}

/** What a person who may not set the destination reads instead of the picker (B11). */
export const DESTINATION_NEEDS_MANAGER = 'A manager needs to set where this order is received.';

/**
 * Inline picker that shows when a PO can't resolve a receiving warehouse —
 * either no destination is set, or its destination location has no warehouse.
 * Receiving is gated on a warehouse, so without this the user is stuck.
 * On change → resolves a location for the chosen warehouse on the server
 * (auto-creates one if needed) → page refreshes → Receive button appears.
 */
export function PoSetDestination({
  poId,
  warehouses,
  hasUnreceivableDestination,
  canSet = true,
}: Props) {
  const router = useRouter();
  const headingId = React.useId();
  const pickerId = React.useId();
  const [warehouseId, setWarehouseId] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  async function save() {
    if (!warehouseId) {
      toast.error('Pick a destination warehouse first.');
      return;
    }
    setBusy(true);
    let r: Awaited<ReturnType<typeof setPoDestinationWarehouseAction>>;
    try {
      r = await setPoDestinationWarehouseAction({ poId, warehouseId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Setting it again is safe: the purchase order is
      // pointed at the warehouse's one site location, and a location the
      // first try made for it is found and used again
      // (setPoDestinationWarehouseAction, the `existing` read).
      toast.error(requestFailedMessage(e, 'set the destination'));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success('Destination set. The Receive button is now available.');
    router.refresh();
  }

  if (!canSet) {
    return (
      <div className={cn(BANNER, 'flex items-start gap-2.5')}>
        <Warehouse aria-hidden className="text-warning mt-0.5 h-4 w-4 shrink-0" />
        <p>
          {hasUnreceivableDestination ? (
            <>
              <strong className="font-medium">
                This PO&apos;s destination isn&apos;t linked to a warehouse.
              </strong>{' '}
              Received stock has nowhere to go, so the Receive button is hidden.{' '}
            </>
          ) : (
            <>
              <strong className="font-medium">No destination set.</strong>{' '}
            </>
          )}
          {DESTINATION_NEEDS_MANAGER}
        </p>
      </div>
    );
  }

  // A quiet caution banner under the page header (the caution wash with its
  // hairline, words in ink, the icon in the caution tone), in both themes:
  // the old fixed-amber tint was all but invisible in dark.
  if (warehouses.length === 0) {
    return (
      <div className={cn(BANNER, 'flex items-start gap-2.5')}>
        <Warehouse aria-hidden className="text-warning mt-0.5 h-4 w-4 shrink-0" />
        <p>
          This PO has no destination warehouse and no warehouses exist yet. Create one in Admin →
          Warehouses, then come back here.
        </p>
      </div>
    );
  }

  return (
    <div className={BANNER}>
      <div className="flex items-start gap-2.5">
        <Warehouse aria-hidden className="text-warning mt-0.5 h-4 w-4 shrink-0" />
        <p>
          {hasUnreceivableDestination ? (
            <>
              <strong id={headingId} className="font-medium">
                This PO&apos;s destination isn&apos;t linked to a warehouse.
              </strong>{' '}
              Received stock has nowhere to go, so the Receive button is hidden. Pick a warehouse
              below to fix it.
            </>
          ) : (
            <>
              <strong id={headingId} className="font-medium">
                No destination set.
              </strong>{' '}
              Pick a warehouse so receiving can post stock against this PO.
            </>
          )}
        </p>
      </div>
      {/* The secondary button: on a draft the page's one ink button is Mark as
          ordered, which shows beside this banner. */}
      <div className="mt-3 flex flex-wrap items-end gap-2 sm:pl-[26px]">
        {/* A visible label names the picker (the banner sentence above only
            describes it), so a screen reader no longer reads the picker as
            "No destination set." even after a warehouse is chosen. */}
        <div className="flex w-full flex-col gap-1.5 sm:w-[280px]">
          <Label htmlFor={pickerId}>Destination warehouse</Label>
          <Select value={warehouseId} onValueChange={setWarehouseId}>
            <SelectTrigger id={pickerId} aria-describedby={headingId} className="w-full">
              <SelectValue placeholder="Pick warehouse" />
            </SelectTrigger>
            <SelectContent>
              {warehouses.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" onClick={save} disabled={busy || !warehouseId}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Set destination
        </Button>
      </div>
    </div>
  );
}

const BANNER =
  'border-warning/40 bg-warning-wash text-foreground rounded-lg border px-4 py-3 text-[13px] leading-5';
