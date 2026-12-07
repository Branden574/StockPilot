'use client';

import { Loader2, Pencil, Plus } from 'lucide-react';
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
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { updatePoNotesAction } from '@/server/actions/purchase-orders';

const NOTES_MAX = 2000;

/**
 * Notes block on the PO detail page with inline add/edit. Notes are a pure
 * annotation (no stock/money impact), so this works at ANY PO status —
 * including received/ordered POs that can't use the draft-only edit form.
 */
export function PoNotesEditor({
  poId,
  currentNotes,
}: {
  poId: string;
  currentNotes: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [value, setValue] = React.useState(currentNotes ?? '');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset to current on open
      setValue(currentNotes ?? '');
    }
  }, [open, currentNotes]);

  async function save() {
    setBusy(true);
    let res: Awaited<ReturnType<typeof updatePoNotesAction>>;
    try {
      res = await updatePoNotesAction(poId, value);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Saving again is safe: the notes are set to
      // what is typed here, whatever they were. The dialog keeps the text.
      toast.error(requestFailedMessage(e, 'save the notes'));
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success('Notes saved.');
    setOpen(false);
    router.refresh();
  }

  const hasNotes = Boolean((currentNotes ?? '').trim());

  // The last row of the Summary card, under its label / value rows: the same
  // 18 px sides, the label in the rows' quiet ink, and Add or Edit as a small
  // ghost button that lines its words up with the card's edge.
  return (
    <div className="border-border border-t px-[18px] py-3">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <p className="text-muted-foreground text-[13.5px] leading-[20.25px]">Notes</p>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button variant="ghost" size="sm" className="-mr-2 [&_svg]:size-3.5">
              {hasNotes ? (
                <>
                  <Pencil className="h-3 w-3" /> Edit
                </>
              ) : (
                <>
                  <Plus className="h-3 w-3" /> Add
                </>
              )}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{hasNotes ? 'Edit notes' : 'Add notes'}</DialogTitle>
              <DialogDescription>
                Notes can be updated at any time, even after the order is received.
              </DialogDescription>
            </DialogHeader>
            <Textarea
              value={value}
              onChange={(e) => setValue(e.target.value.slice(0, NOTES_MAX))}
              placeholder="Add a note about this purchase order…"
              rows={5}
              autoFocus
            />
            <p className="text-muted-foreground text-right text-xs">
              {value.length}/{NOTES_MAX}
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                Cancel
              </Button>
              <Button onClick={save} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      {hasNotes ? (
        <p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-[20.25px] [overflow-wrap:anywhere]">
          {currentNotes}
        </p>
      ) : (
        <p className="text-muted-foreground mt-1 text-[13.5px] italic leading-[20.25px]">
          No notes yet.
        </p>
      )}
    </div>
  );
}
