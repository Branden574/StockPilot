'use client';

import { Check, Loader2, Pencil, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { cn } from '@/lib/utils';
import { editMovementNoteAction } from '@/server/actions/movements';

interface EditableMovementNoteProps {
  /** RAW stock_movements.id (uuid) — NOT the `m:`-prefixed activity id. */
  movementId: string;
  /** Current free-text note (stock_movements.notes). null when unset. */
  note: string | null;
  /**
   * Read-only "why" (stock_movements.reason) shown as the fallback display
   * text when there's no note. Only the `cell` variant uses it — the activity
   * feed renders `reason` itself, so it passes none. Never editable.
   */
  reason?: string | null;
  /**
   * Where the `reason` points, when it points anywhere — currently
   * /dashboard/orders/{id} for a pick or cancellation. Applied ONLY when the
   * reason is what's on screen (a user's own note is prose, not a reference,
   * and must never become a link). null/absent renders plain text.
   */
  reasonHref?: string | null;
  /**
   * When false the note is purely read-only (current behavior): no pencil, no
   * "Add note". The server action re-gates on `movements:edit_notes` regardless.
   */
  canEdit: boolean;
  /**
   * `cell` — a Movements-table cell (muted, with a reason fallback + em dash
   * when empty). `inline` — the item Activity feed meta line (quoted italic
   * note; only rendered for movement rows).
   */
  variant?: 'cell' | 'inline';
}

/**
 * The ONE client island for adding/editing a stock movement's note. Used in
 * three read-only-until-permitted surfaces: the global Movements table (both
 * the instant client table and the server-paged table) and the item-detail
 * Activity/Movements feed. Optimistic local update + toast + persistent inline
 * error (repo pattern #20 — a toast alone auto-dismisses and reads as
 * "nothing happened"). The append-only ledger only ever mutates `notes`.
 */
export function EditableMovementNote({
  movementId,
  note,
  reason = null,
  reasonHref = null,
  canEdit,
  variant = 'cell',
}: EditableMovementNoteProps) {
  const router = useRouter();
  const [value, setValue] = React.useState<string | null>(note);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const inline = variant === 'inline';

  function startEdit() {
    setDraft(value ?? '');
    setError(null);
    setEditing(true);
  }

  function cancelEdit() {
    setEditing(false);
    setDraft('');
    setError(null);
  }

  async function save() {
    const next = draft.trim();
    // No-op when unchanged (treat null and '' as equal) — just close.
    if (next === (value ?? '')) {
      cancelEdit();
      return;
    }
    setSaving(true);
    setError(null);
    let res: Awaited<ReturnType<typeof editMovementNoteAction>>;
    try {
      res = await editMovementNoteAction({ movementId, note: next });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Safe to send again: the note is SET to the text
      // given (edit_movement_note). The editor stays open with the text.
      const message = requestFailedMessage(e, 'save the note');
      setError(message);
      toast.error(message);
      return;
    } finally {
      setSaving(false);
    }
    if (!res.ok) {
      setError(res.error.message);
      toast.error(res.error.message);
      return;
    }
    setValue(res.data.note);
    setEditing(false);
    setDraft('');
    toast.success(res.data.note ? 'Note saved.' : 'Note cleared.');
    router.refresh();
  }

  if (editing) {
    return (
      <span className="inline-flex flex-col gap-1">
        {/* 8 px between the Save and Cancel buttons: below sm and on a coarse
            pointer each grows an invisible 44 px target, and at 4 px apart a
            tap on Save's right edge pressed Cancel and dropped the note. On a
            phone they are 44 px themselves, beside the 44 px field. */}
        <span className="inline-flex items-center gap-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
              if (e.key === 'Escape') cancelEdit();
            }}
            // The table's field is 160 px so the field and both buttons fit the
            // Note column (240 px at 1280): wider, the open editor pushed the
            // table past its card and Save and Cancel scrolled out of sight.
            className={inline ? 'h-7 w-48 text-xs' : 'w-40'}
            maxLength={2000}
            autoFocus
            placeholder="Add a note"
            aria-label="Movement note"
          />
          <Button
            variant="ghost"
            size="sm"
            className={cn('shrink-0 p-0 max-sm:size-11', inline ? 'size-7' : 'size-8')}
            onClick={() => void save()}
            disabled={saving}
            aria-label="Save note"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={cn('shrink-0 p-0 max-sm:size-11', inline ? 'size-7' : 'size-8')}
            onClick={cancelEdit}
            disabled={saving}
            aria-label="Cancel edit"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </span>
        {error && (
          <span role="alert" className="text-destructive text-[12px] leading-[18px]">
            {error}
          </span>
        )}
      </span>
    );
  }

  const displayText = value ?? (inline ? null : reason);

  // The cell is showing the REASON (no user note) and that reason references a
  // record we can navigate to — e.g. "Order pick (SO-000060)" → that order.
  // A user's own note is never linked: it's their prose, not a reference.
  const linkReason = !inline && !value && !!reason && !!reasonHref;
  // next/link, not a bare <a>: this is an in-app route, and an anchor tears
  // the whole document down and re-renders the app to reach it. The activity
  // feed already links the identical destination with <Link>.
  const displayNode = linkReason ? (
    <Link
      href={reasonHref as string}
      className="hover:text-foreground underline underline-offset-2"
    >
      {displayText}
    </Link>
  ) : (
    displayText
  );

  // Read-only: exactly the prior rendering. Cell shows text or an em dash;
  // inline shows a quoted italic note only when one exists.
  if (!canEdit) {
    if (inline) {
      return value ? <span className="italic">&ldquo;{value}&rdquo;</span> : null;
    }
    return <span>{displayText ? displayNode : '—'}</span>;
  }

  // Editable, has a note (or, for cells, a reason fallback) → text + pencil.
  if (displayText) {
    return (
      <span className="group inline-flex items-center gap-1">
        {inline ? <span className="italic">&ldquo;{displayText}&rdquo;</span> : <span>{displayNode}</span>}
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            'h-6 w-6 shrink-0 p-0 opacity-60 transition-opacity hover:opacity-100',
            'focus-visible:opacity-100',
          )}
          onClick={startEdit}
          aria-label="Edit note"
        >
          <Pencil className="text-muted-foreground h-3 w-3" />
        </Button>
      </span>
    );
  }

  // Editable, empty → subtle "Add note" affordance.
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground hover:text-foreground h-6 gap-1 px-1.5 text-xs font-normal"
      onClick={startEdit}
      aria-label="Add note"
    >
      <Plus className="h-3 w-3" /> Add note
    </Button>
  );
}
