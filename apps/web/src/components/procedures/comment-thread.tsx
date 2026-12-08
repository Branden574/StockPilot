'use client';

import { Loader2, MessageSquareReply, Pencil, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { formatRelative } from '@/lib/utils';
import { formatOrgDateTime } from '@stockpilot/core';
import {
  deleteProcedureCommentAction,
  updateProcedureCommentAction,
} from '@/server/actions/procedures';

import { CommentComposer } from './comment-composer';

export interface CommentAuthorView {
  id: string | null;
  full_name: string | null;
  avatar_url: string | null;
}

export interface CommentView {
  id: string;
  procedure_id: string;
  body: string;
  author: CommentAuthorView;
  is_own: boolean;
  parent_id: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  replies: CommentView[];
}

interface CommentThreadProps {
  procedureId: string;
  comments: CommentView[];
  /**
   * True when the viewer may post (the Manage categories permission, which
   * the server asks of every comment and reply). Without it Reply is not
   * offered; a person's own comment keeps Edit and Delete (B11 part 4b).
   */
  canPost: boolean;
  /** True when the current viewer is an admin or owner (can moderate). */
  canModerate: boolean;
  /**
   * The organization's time zone (resolveOrgTimezone of its stored zone), for
   * each comment's time tooltip. The page renders the thread on the server
   * first, so a time printed with the runtime's zone was the server's (UTC on
   * Vercel), and React kept it while hydrating (B9 review).
   */
  timeZone: string;
}

function initials(name: string | null): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '');
}

function CommentRow({
  procedureId,
  comment,
  canModerate,
  allowReply,
  timeZone,
}: {
  procedureId: string;
  comment: CommentView;
  canModerate: boolean;
  allowReply: boolean;
  timeZone: string;
}) {
  const router = useRouter();
  const [replyOpen, setReplyOpen] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [editBody, setEditBody] = React.useState(comment.body);
  const [busy, setBusy] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteBusy, setDeleteBusy] = React.useState(false);

  const isDeleted = comment.deleted_at !== null;
  const canEdit = (comment.is_own || canModerate) && !isDeleted;

  async function saveEdit() {
    const trimmed = editBody.trim();
    if (!trimmed) {
      toast.error('Comment cannot be empty.');
      return;
    }
    setBusy(true);
    try {
      const res = await updateProcedureCommentAction(comment.id, { body: trimmed });
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setEditing(false);
      router.refresh();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Safe to send again: the comment's text is SET
      // to what the box holds (ProcedureCommentsService.update).
      toast.error(requestFailedMessage(e, 'save the comment'));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    setDeleteBusy(true);
    try {
      const res = await deleteProcedureCommentAction(comment.id);
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      router.refresh();
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Safe to send again: deleting a comment that is
      // already deleted changes nothing (ProcedureCommentsService.delete).
      toast.error(requestFailedMessage(e, 'delete the comment'));
    } finally {
      setDeleteBusy(false);
      setDeleteOpen(false);
    }
  }

  return (
    <div data-slot="procedure-comment" className="flex gap-3">
      <Avatar className="h-8 w-8 flex-none">
        {comment.author.avatar_url ? <AvatarImage src={comment.author.avatar_url} alt="" /> : null}
        <AvatarFallback>{initials(comment.author.full_name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <p className="text-foreground text-[13.5px] font-medium">
            {comment.author.full_name ?? 'Unknown user'}
          </p>
          <time
            dateTime={comment.created_at}
            className="text-muted-foreground text-[12px] tabular-nums"
            // The organization's time, the same on the server and in the
            // browser: suppressHydrationWarning below also hides a title that
            // differs, so a bare toLocaleString() kept the server's UTC time.
            title={formatOrgDateTime(
              comment.created_at,
              { dateStyle: 'medium', timeStyle: 'short' },
              timeZone,
            )}
            // clock drifts between SSR + hydration; tolerate it instead
            // of unmounting the comment thread with React error #418.
            suppressHydrationWarning
          >
            {formatRelative(comment.created_at)}
          </time>
          {comment.edited_at && !isDeleted && (
            <span className="text-muted-foreground text-[12px]">(edited)</span>
          )}
        </div>
        {isDeleted ? (
          <p className="text-muted-foreground text-[13.5px] italic">(deleted)</p>
        ) : editing ? (
          <div className="space-y-2">
            <Textarea
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              rows={3}
              maxLength={5000}
            />
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(false);
                  setEditBody(comment.body);
                }}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button type="button" size="sm" onClick={saveEdit} disabled={busy}>
                {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                Save
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-foreground whitespace-pre-wrap text-[13.5px] leading-[1.6] [overflow-wrap:anywhere]">
            {comment.body}
          </p>
        )}
        {!editing && !isDeleted && (
          // 28 px buttons sit 8 px apart, so each one's 44 px touch target
          // on a phone never covers its neighbour (Button touch rule).
          <div className="-ml-2 flex flex-wrap items-center gap-2">
            {allowReply && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground px-2"
                onClick={() => setReplyOpen((o) => !o)}
              >
                <MessageSquareReply className="mr-1 h-3 w-3" /> Reply
              </Button>
            )}
            {canEdit && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground px-2"
                onClick={() => setEditing(true)}
              >
                <Pencil className="mr-1 h-3 w-3" /> Edit
              </Button>
            )}
            {canEdit && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive px-2"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="mr-1 h-3 w-3" /> Delete
              </Button>
            )}
          </div>
        )}
        {replyOpen && (
          <div className="pt-2">
            <CommentComposer
              procedureId={procedureId}
              parentId={comment.id}
              placeholder={`Reply to ${comment.author.full_name ?? 'this comment'}…`}
              onPosted={() => setReplyOpen(false)}
              autoFocus
            />
          </div>
        )}
        {comment.replies.length > 0 && (
          <ul className="border-border mt-3 space-y-4 border-l pl-4">
            {comment.replies.map((r) => (
              <li key={r.id}>
                <CommentRow
                  procedureId={procedureId}
                  comment={r}
                  canModerate={canModerate}
                  allowReply={false}
                  timeZone={timeZone}
                />
              </li>
            ))}
          </ul>
        )}
        <DestructiveConfirm
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title="Delete this comment?"
          description="The comment is hidden from the thread. Replies stay so the discussion still reads correctly."
          confirmLabel="Delete"
          pending={deleteBusy}
          onConfirm={confirmDelete}
        />
      </div>
    </div>
  );
}

export function CommentThread({
  procedureId,
  comments,
  canPost,
  canModerate,
  timeZone,
}: CommentThreadProps) {
  if (comments.length === 0) {
    return <p className="text-muted-foreground text-sm">No comments yet. Start the discussion.</p>;
  }
  return (
    <ul className="space-y-6">
      {comments.map((c) => (
        <li key={c.id}>
          <CommentRow
            procedureId={procedureId}
            comment={c}
            canModerate={canModerate}
            allowReply={canPost}
            timeZone={timeZone}
          />
        </li>
      ))}
    </ul>
  );
}
