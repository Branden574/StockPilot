'use client';

import { AlertTriangle, CheckCircle2, Loader2, Send } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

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
import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  HAND_OUT_EVENT_TAKEN,
  HAND_OUT_EVENT_LABEL,
  HAND_OUT_EVENT_PLACEHOLDER,
  HAND_OUT_NOT_FOR_AN_EVENT,
} from '@/lib/bundles/hand-out-event-words';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import {
  distributeBundleAction,
  previewBundleDistributionAction,
} from '@/server/actions/bundles';
import { cn, formatNumber } from '@/lib/utils';

interface Preview {
  fromPhantom: number;
  fromComponents: number;
  components: Array<{
    itemId: string;
    itemName: string;
    itemSku: string;
    perBundleQty: number;
    isOptional: boolean;
    needed: number;
    available: number;
    drawnFromComponents: number;
    shortage: number;
  }>;
  hasShortage: boolean;
  totalShortageItems: number;
  totalShortageUnits: number;
}

interface Props {
  bundleId: string;
  bundleName: string;
  warehouses: Array<{ id: string; name: string }>;
  upcomingEvents?: Array<{ id: string; title: string; startsAt: string }>;
  /**
   * The warehouse that holds this kit's finished (pre-assembled) stock, when
   * it has some. The form starts there, since finished kits come only from
   * their own warehouse and any other start would hand out the parts and
   * record a shortage. Ignored when this member cannot choose it.
   */
  preferredWarehouseId?: string | null;
  /**
   * B162: the open events that name this kit and have no hand-out yet, each
   * with the warehouse its kit comes from. While one of them takes the kit
   * from the chosen warehouse, the form asks which event the hand-out is for.
   * null: they could not be read, so the form asks.
   */
  eventCandidates?: Array<{
    id: string;
    title: string;
    startsAt: string;
    warehouseId: string;
  }> | null;
}

/** Nothing chosen: "None" while the field is optional, the unanswered
 *  question while it is asked. */
const NO_EVENT = '__none';
/** The person chose "Not for an event". */
const NOT_FOR_AN_EVENT = '__not_for_an_event';

export function DistributeBundleModal({
  bundleId,
  bundleName,
  warehouses,
  upcomingEvents = [],
  preferredWarehouseId = null,
  eventCandidates = [],
}: Props) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [quantity, setQuantity] = React.useState('1');
  // The warehouse the person picked, if they picked one. Until then the start
  // follows the page, so kits assembled in this same visit (the page refreshes
  // and passes a new preferredWarehouseId) are not missed.
  const [pickedWarehouseId, setPickedWarehouseId] = React.useState<string | null>(null);
  const warehouseId =
    pickedWarehouseId ??
    warehouses.find((w) => w.id === preferredWarehouseId)?.id ??
    warehouses[0]?.id ??
    '';
  const [scheduleEventId, setScheduleEventId] = React.useState<string>(NO_EVENT);
  const [notes, setNotes] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // The server refused a send that named no event (an event was made after
  // this page loaded): ask from then on.
  const [askedByServer, setAskedByServer] = React.useState(false);

  // B162: the events this hand-out could be for, from the chosen warehouse.
  const eventsForWarehouse = (eventCandidates ?? []).filter(
    (e) => e.warehouseId === warehouseId,
  );
  const eventChoiceRequired =
    eventCandidates === null || eventsForWarehouse.length > 0 || askedByServer;
  // Those events first, then the upcoming ones as before, each once.
  const eventOptions = [
    ...eventsForWarehouse,
    ...upcomingEvents.filter((u) => !eventsForWarehouse.some((e) => e.id === u.id)),
  ];

  function changeWarehouse(next: string) {
    setPickedWarehouseId(next);
    // Whether an event is asked for depends on the warehouse, so a choice
    // made for another warehouse is not carried over.
    if (eventCandidates === null || eventCandidates.length > 0) setScheduleEventId(NO_EVENT);
  }

  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [previewing, setPreviewing] = React.useState(false);

  React.useEffect(() => {
    // Both early returns must clear `previewing`, not just `preview`. A previous
    // run may already have flipped the flag on and armed the 200ms debounce; if
    // the input goes invalid (or the dialog closes) inside that window, the
    // cleanup below aborts the timer, so the callback that would have called
    // setPreviewing(false) never runs. Leaving the flag set stranded
    // PreviewBlock on "Calculating preview…" forever — e.g. type 5, clear the
    // box within 200ms, and the empty box spins until a valid quantity resolves.
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open/close
      setPreview(null);
      setPreviewing(false);
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0 || !warehouseId) {
      setPreview(null);
      setPreviewing(false);
      return;
    }
    setPreviewing(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      let res: Awaited<ReturnType<typeof previewBundleDistributionAction>>;
      try {
        res = await previewBundleDistributionAction({
          id: bundleId,
          quantity: qty,
          warehouseId,
        });
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // Replaced by a newer preview, or the dialog closed: not this one's
        // to report.
        if (ctrl.signal.aborted) return;
        // No answer came back. A read: nothing was changed.
        setPreview(null);
        toast.error(requestFailedMessage(e, 'calculate the preview'));
        return;
      } finally {
        // A replaced preview leaves the flag to the one that replaced it.
        if (!ctrl.signal.aborted) setPreviewing(false);
      }
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        setPreview(null);
        return;
      }
      setPreview(res.data as unknown as Preview);
    }, 200);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [open, quantity, warehouseId, bundleId]);

  async function submit() {
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast.error('Enter a positive quantity.');
      return;
    }
    if (!warehouseId) {
      toast.error('Pick a warehouse to distribute from.');
      return;
    }
    if (eventChoiceRequired && scheduleEventId === NO_EVENT) {
      toast.error(HAND_OUT_EVENT_CHOICE_REQUIRED);
      return;
    }
    const notForAnEvent = eventChoiceRequired && scheduleEventId === NOT_FOR_AN_EVENT;
    const allowShortage = preview?.hasShortage ?? false;
    setBusy(true);
    let res: Awaited<ReturnType<typeof distributeBundleAction>>;
    try {
      res = await distributeBundleAction({
        id: bundleId,
        quantity: qty,
        warehouseId,
        scheduleEventId:
          scheduleEventId === NO_EVENT || scheduleEventId === NOT_FOR_AN_EVENT
            ? null
            : scheduleEventId,
        notes: notes.trim() || null,
        allowShortage,
        ...(notForAnEvent ? { notForAnEvent: true } : {}),
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the kits may have gone out: a second send
      // would distribute them twice. The dialog stays open as typed.
      toast.error(
        requestUnconfirmedMessage(e, 'the kits were distributed', "the bundle's distributions"),
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      if (res.error.message === HAND_OUT_EVENT_CHOICE_REQUIRED) {
        // An event for this kit was made after the page loaded. Ask now, and
        // load the events so it can be picked.
        setAskedByServer(true);
        setScheduleEventId(NO_EVENT);
        router.refresh();
      } else if (res.error.message === HAND_OUT_EVENT_TAKEN) {
        // That event has its hand-out now: clear the choice and read the
        // events again, so it is no longer offered.
        setScheduleEventId(NO_EVENT);
        router.refresh();
      }
      return;
    }
    toast.success(
      allowShortage
        ? `Distributed ${qty} ${bundleName} kit${qty === 1 ? '' : 's'} (with shortage logged).`
        : `Distributed ${qty} ${bundleName} kit${qty === 1 ? '' : 's'}.`,
    );
    setOpen(false);
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {/* The ink primary: distributing commits the work in front of you
            (DESIGN-SPEC 6.2 hierarchy). */}
        <Button>
          <Send className="h-3.5 w-3.5" />
          Distribute
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Distribute {bundleName}</DialogTitle>
          <DialogDescription>
            Drains pre-assembled kits first, then components for any
            remainder. Live preview shows what will be drawn.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="dist-qty">Quantity</Label>
              <Input
                id="dist-qty"
                type="number"
                min={1}
                step="any"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="dist-warehouse">Warehouse</Label>
              <Select value={warehouseId} onValueChange={changeWarehouse} disabled={busy}>
                <SelectTrigger id="dist-warehouse">
                  <SelectValue placeholder="Pick a warehouse" />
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
          </div>

          {(eventChoiceRequired || upcomingEvents.length > 0) && (
            <div className="space-y-1.5">
              <Label htmlFor="dist-event">
                {eventChoiceRequired ? HAND_OUT_EVENT_LABEL : 'Linked event (optional)'}
              </Label>
              <Select
                // While the question is asked there is no default: the
                // placeholder shows until the person chooses.
                value={
                  eventChoiceRequired
                    ? scheduleEventId === NO_EVENT
                      ? ''
                      : scheduleEventId
                    : scheduleEventId === NOT_FOR_AN_EVENT
                      ? NO_EVENT
                      : scheduleEventId
                }
                onValueChange={setScheduleEventId}
                disabled={busy}
              >
                <SelectTrigger id="dist-event">
                  <SelectValue
                    placeholder={eventChoiceRequired ? HAND_OUT_EVENT_PLACEHOLDER : undefined}
                  />
                </SelectTrigger>
                <SelectContent>
                  {!eventChoiceRequired && <SelectItem value={NO_EVENT}>None</SelectItem>}
                  {eventOptions.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.title} —{' '}
                      {new Date(e.startsAt).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                      })}
                    </SelectItem>
                  ))}
                  {eventChoiceRequired && (
                    <SelectItem value={NOT_FOR_AN_EVENT}>{HAND_OUT_NOT_FOR_AN_EVENT}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="dist-notes">Notes (optional)</Label>
            <Textarea
              id="dist-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={2000}
              disabled={busy}
            />
          </div>

          <PreviewBlock preview={preview} previewing={previewing} />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={preview?.hasShortage ? 'destructive' : 'default'}
            onClick={submit}
            disabled={busy || previewing || !preview}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {preview?.hasShortage
              ? `Distribute with shortage`
              : `Distribute ${formatNumber(Number(quantity) || 0)} kit${Number(quantity) === 1 ? '' : 's'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PreviewBlock({
  preview,
  previewing,
}: {
  preview: Preview | null;
  previewing: boolean;
}) {
  if (previewing && !preview) {
    return (
      <div className="border-border bg-sunk text-muted-foreground rounded-md border p-3 text-[12.5px]">
        <Loader2 className="mr-2 inline h-3.5 w-3.5 animate-spin" />
        Calculating preview…
      </div>
    );
  }
  if (!preview) {
    return null;
  }

  const fromComponents = preview.components.filter(
    (c) => c.drawnFromComponents > 0 || c.shortage > 0,
  );

  return (
    <div className="space-y-2">
      {preview.fromPhantom > 0 && (
        <div className="bg-success-wash text-success flex items-start gap-2 rounded-md p-3 text-[12.5px]">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          <div>
            <div className="font-medium">
              {formatNumber(preview.fromPhantom)} kit
              {preview.fromPhantom === 1 ? '' : 's'} from pre-assembled stock
            </div>
          </div>
        </div>
      )}
      {preview.fromComponents > 0 && (
        <div
          className={cn(
            'flex items-start gap-2 rounded-md p-3 text-[12.5px]',
            preview.hasShortage
              ? 'bg-destructive-wash text-destructive'
              : 'bg-warning-wash text-warning',
          )}
        >
          {preview.hasShortage ? (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
          )}
          <div className="flex-1">
            <div className="font-medium">
              {formatNumber(preview.fromComponents)} kit
              {preview.fromComponents === 1 ? '' : 's'} from individual components
            </div>
            <div className="mt-1.5 space-y-0.5 font-mono">
              {fromComponents.map((c) => (
                <div key={c.itemId} className="flex items-center gap-2">
                  <span className="flex-1 truncate">
                    {c.itemName}
                    {c.isOptional && (
                      <span className="text-muted-foreground ml-1 text-[11px]">
                        (optional)
                      </span>
                    )}
                  </span>
                  <span className="tabular-nums">
                    -{formatNumber(c.drawnFromComponents)}
                  </span>
                  {c.shortage > 0 && !c.isOptional && (
                    <span className="text-destructive inline-flex items-center gap-1 font-semibold tabular-nums">
                      <AlertTriangle aria-hidden="true" className="h-3 w-3 shrink-0" />
                      {formatNumber(c.shortage)} short
                    </span>
                  )}
                </div>
              ))}
            </div>
            {preview.hasShortage && (
              <p className="mt-2 text-[12px] font-medium">
                Distribution will record {formatNumber(preview.totalShortageUnits)}{' '}
                missing unit{preview.totalShortageUnits === 1 ? '' : 's'} as a
                shortage marker. Confirm to proceed.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
