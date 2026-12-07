'use client';

import { CheckCircle2, Loader2, Play, RotateCcw, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { kitPageToastOptions } from '@/components/schedule/kit-page-toast';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { updateScheduleEventAction } from '@/server/actions/schedule';

type Status = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';

interface Props {
  eventId: string;
  currentStatus: Status;
  /**
   * The event's kit was handed out with no event named since the event was
   * made (ScheduleService.get's kitHandedOutWithoutEvent; false with Bundles
   * off, where completing hands nothing out). Mark complete asks first.
   */
  kitHandedOutWithoutEvent?: boolean;
}

/**
 * B158 (r): a hand-out from the kit's page that did not name this event does
 * not count for it, so completing the event hands the kit out again.
 */
const KIT_HANDED_OUT_WITHOUT_EVENT =
  'This kit has already been handed out without this event. Completing the event will hand it out again.';

/**
 * One-click status flips on the event detail page. Saves the user
 * having to open Edit → change dropdown → Save just to mark a job
 * complete. Buttons surface contextually:
 *
 *   scheduled    → Cancel, Start
 *   in_progress  → Cancel, Mark complete
 *   completed    → Reopen
 *   cancelled    → Reopen
 *
 * "Reopen" sets the status back to 'scheduled' so the event flows
 * through the normal lifecycle again.
 *
 * Start and Mark complete commit the work in front of you, so they are the
 * page's one ink-filled button (DESIGN-SPEC 6.2); Cancel and Reopen are
 * secondary. All sit in the page header's actions row at 32 px, after the
 * page's Edit, with the ink button last, as PageHeader orders its slots
 * (DESIGN-SPEC 6.1: secondary actions first, the commit action rightmost).
 */
/**
 * The status a refused answer says was saved anyway: ScheduleService.update's
 * "Event marked complete, but ..." conflict carries `details.savedStatus`
 * (the completion stands; only the kit's hand-out failed). Null otherwise.
 */
function savedStatusOf(details: Record<string, unknown> | undefined): Status | null {
  return details?.savedStatus === 'completed' ? 'completed' : null;
}

/** What each button did, for "We couldn't confirm that ...": named as the
 *  button and its success message name it. */
const STATUS_CHANGE: Record<Status, string> = {
  scheduled: 'the event was reopened',
  in_progress: 'the event was started',
  completed: 'the event was marked complete',
  cancelled: 'the event was cancelled',
};

export function ScheduleStatusActions({
  eventId,
  currentStatus,
  kitHandedOutWithoutEvent = false,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<Status | null>(null);
  const [confirmComplete, setConfirmComplete] = React.useState(false);
  // B158 (n, q): after a "marked complete, but" answer the buttons show the
  // saved status at once, and the page is drawn again. It kept showing Mark
  // complete, and a second press said "Event marked complete." with nothing
  // handed out. A new status from the page replaces this, and is the end of
  // it: once the page moves off the status it was saved from, it is dropped,
  // so a later Reopen then Start in the same visit shows Mark complete again.
  const [saved, setSaved] = React.useState<{ from: Status; to: Status } | null>(null);
  if (saved && saved.from !== currentStatus) setSaved(null);
  const status = saved && saved.from === currentStatus ? saved.to : currentStatus;

  async function flip(next: Status, label: string) {
    if (busy) return;
    setBusy(next);
    try {
      const res = await updateScheduleEventAction(eventId, { status: next });
      if (!res.ok) {
        const kitPage = kitPageToastOptions(res.error.details, (href) => router.push(href));
        if (kitPage) toast.error(res.error.message, kitPage);
        else toast.error(res.error.message);
        const savedStatus = savedStatusOf(res.error.details);
        if (savedStatus) {
          setSaved({ from: currentStatus, to: savedStatus });
          router.refresh();
        }
        return;
      }
      // A completion saved without its kit handed out (Bundles is off) says
      // so under the success message.
      if (res.data.notice) toast.success(label, { description: res.data.notice });
      else toast.success(label);
      router.refresh();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the status may have changed (completing can
      // hand out the event's kit): look before pressing again.
      toast.error(requestUnconfirmedMessage(e, STATUS_CHANGE[next], 'the event'));
    } finally {
      setBusy(null);
    }
  }

  if (status === 'scheduled') {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          disabled={busy !== null}
          onClick={() => flip('cancelled', 'Event cancelled.')}
        >
          {busy === 'cancelled' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <X className="h-3.5 w-3.5" />
          )}
          Cancel
        </Button>
        <Button
          type="button"
          variant="default"
          disabled={busy !== null}
          onClick={() => flip('in_progress', 'Event started.')}
        >
          {busy === 'in_progress' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          Start
        </Button>
      </>
    );
  }

  if (status === 'in_progress') {
    return (
      <>
        <Button
          type="button"
          variant="outline"
          disabled={busy !== null}
          onClick={() => flip('cancelled', 'Event cancelled.')}
        >
          {busy === 'cancelled' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <X className="h-3.5 w-3.5" />
          )}
          Cancel
        </Button>
        <Button
          type="button"
          variant="default"
          disabled={busy !== null}
          onClick={() =>
            kitHandedOutWithoutEvent
              ? setConfirmComplete(true)
              : flip('completed', 'Event marked complete.')
          }
        >
          {busy === 'completed' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          Mark complete
        </Button>
        {kitHandedOutWithoutEvent ? (
          // Asked before anything is saved (B158 r); the words are the page's
          // own (Mark complete, Cancel) and the approved sentence.
          <DestructiveConfirm
            open={confirmComplete}
            onOpenChange={setConfirmComplete}
            title="Mark complete"
            description={KIT_HANDED_OUT_WITHOUT_EVENT}
            confirmLabel="Mark complete"
            pending={busy === 'completed'}
            onConfirm={async () => {
              await flip('completed', 'Event marked complete.');
              setConfirmComplete(false);
            }}
          />
        ) : null}
      </>
    );
  }

  // completed | cancelled
  return (
    <Button
      type="button"
      variant="outline"
      disabled={busy !== null}
      onClick={() => flip('scheduled', 'Event reopened.')}
    >
      {busy === 'scheduled' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <RotateCcw className="h-3.5 w-3.5" />
      )}
      Reopen
    </Button>
  );
}
