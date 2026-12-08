'use client';

import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { addCycleCountNoteAction } from '@/server/actions/cycle-counts';

/** The most one added note may hold (the service and the action say the same). */
const NOTE_MAX = 1000;

/**
 * A finished (completed or canceled) count's notes, whole and in order, with
 * "Add a note" for people who may write to the count. Notes are append-only:
 * nothing already written is edited here, a new note is added after it with
 * its own stamp (name and time are put on by the server). The text is shown
 * as text (React escapes it), its line breaks kept.
 */
export function CountNotes({
  countId,
  notes,
  canAdd,
}: {
  countId: string;
  notes: string | null;
  canAdd: boolean;
}) {
  // What this card shows: the page's notes, or the whole notes the last add
  // returned (so the new note appears without a reload). A fresh page value
  // replaces it.
  const [shown, setShown] = React.useState<string | null>(notes);
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the page's value
    setShown(notes);
  }, [notes]);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const fieldId = React.useId();

  if (!shown && !canAdd) return null;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) {
      setError('Write a note first.');
      return;
    }
    if (text.length > NOTE_MAX) {
      setError(`A note can be at most ${NOTE_MAX} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    let r: Awaited<ReturnType<typeof addCycleCountNoteAction>>;
    try {
      r = await addCycleCountNoteAction({ id: countId, text });
    } catch (caught) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(caught)) return;
      // No answer came back. Notes are only ever added, so a second send
      // could write the note twice: the text stays in the box.
      setError(requestUnconfirmedMessage(caught, 'the note was added', "the count's notes"));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      setError(r.error.message);
      return;
    }
    setShown(r.data.notes);
    setDraft('');
    toast.success('Note added.');
  }

  return (
    <section
      aria-label="Count notes"
      data-testid="count-notes"
      className="border-border bg-card min-w-0 rounded-lg border px-[18px] py-3.5"
    >
      <h2 className="text-[13px] font-medium">Notes</h2>
      {shown && (
        <p
          data-testid="count-notes-text"
          className="text-ink-2 mt-1.5 whitespace-pre-wrap text-[13px] leading-5 [overflow-wrap:anywhere]"
        >
          {shown}
        </p>
      )}
      {canAdd && (
        <form onSubmit={add} className="mt-3 flex flex-col gap-2">
          <Label htmlFor={fieldId} className="text-[12.5px]">
            Add a note
          </Label>
          <Textarea
            id={fieldId}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={NOTE_MAX}
            rows={3}
            disabled={busy}
          />
          {error && (
            <p role="alert" className="text-destructive text-[12px]">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-[12px]">
              Added after the notes above. It cannot be edited or removed afterwards.
            </span>
            <Button type="submit" size="sm" disabled={busy || draft.trim() === ''}>
              {busy ? 'Adding…' : 'Add note'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
