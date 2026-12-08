import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the procedure screens cleared their spinner when a request got no
// answer (offline, a dropped connection, a server failure, a deploy) but said
// nothing, so the person could not tell whether anything was saved.

const router = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    storage: { from: () => ({ remove: vi.fn(async () => ({ error: null })) }) },
  }),
}));
vi.mock('@/server/actions/procedures', () => ({
  archiveProcedureAction: vi.fn(),
  restoreProcedureAction: vi.fn(),
  createProcedureAction: vi.fn(),
  updateProcedureAction: vi.fn(),
  createProcedureCommentAction: vi.fn(),
  updateProcedureCommentAction: vi.fn(),
  deleteProcedureCommentAction: vi.fn(),
  createProcedureVideoUploadAction: vi.fn(),
  recordProcedureVideoAction: vi.fn(),
  deleteProcedureVideoAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  archiveProcedureAction,
  createProcedureAction,
  createProcedureCommentAction,
  deleteProcedureCommentAction,
  deleteProcedureVideoAction,
  restoreProcedureAction,
  updateProcedureAction,
  updateProcedureCommentAction,
} from '@/server/actions/procedures';
import { offline, outOfDate } from '@/test/rejected-request';

import { ArchiveButton } from './archive-button';
import { CommentComposer } from './comment-composer';
import { CommentThread, type CommentView } from './comment-thread';
import { ProcedureForm } from './procedure-form';
import { RestoreButton } from './restore-button';
import { VideoUploader } from './video-uploader';

beforeEach(() => vi.clearAllMocks());

describe('Archive and Restore when the request gets no answer', () => {
  it('Archive says to try again and stays on the procedure', async () => {
    vi.mocked(archiveProcedureAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ArchiveButton procedureId="p1" />);
    await user.click(screen.getByRole('button', { name: /Archive/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't archive the procedure. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('Restore says to try again', async () => {
    vi.mocked(restoreProcedureAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<RestoreButton procedureId="p1" title="Receiving" />);
    await user.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't restore the procedure. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });
});

describe('the discussion when the request gets no answer', () => {
  const mine: CommentView = {
    id: 'c1',
    procedure_id: 'p1',
    body: 'Photograph damaged cartons.',
    author: { id: 'u1', full_name: 'Dana Whitcombe', avatar_url: null },
    is_own: true,
    parent_id: null,
    created_at: '2026-10-20T16:00:00.000Z',
    edited_at: null,
    deleted_at: null,
    replies: [],
  };

  function thread() {
    render(
      <CommentThread
        procedureId="p1"
        canPost={false}
        timeZone="America/Los_Angeles"
        comments={[mine]}
        canModerate={false}
      />,
    );
  }

  it('Post says to check the discussion, keeps the text, and works again', async () => {
    vi.mocked(createProcedureCommentAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<CommentComposer procedureId="p1" />);
    const box = screen.getByPlaceholderText('Add a comment…') as HTMLTextAreaElement;
    await user.type(box, 'Check the seal');
    await user.click(screen.getByRole('button', { name: /Post/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the comment was posted. Check the discussion before trying again.",
      ),
    );
    expect(box.value).toBe('Check the seal');
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: /Post/ })).toBeEnabled());
  });

  it('saving an edit says to try again and keeps the editor open', async () => {
    vi.mocked(updateProcedureCommentAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    thread();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the comment. Check your connection and try again.",
      ),
    );
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: /Save/ })).toBeEnabled());
  });

  it('Delete says to try again', async () => {
    vi.mocked(deleteProcedureCommentAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    thread();
    await user.click(screen.getByRole('button', { name: /Delete/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't delete the comment. Check your connection and try again.",
      ),
    );
    expect(router.refresh).not.toHaveBeenCalled();
  });
});

describe('the procedure form when the request gets no answer', () => {
  const base = {
    categories: [],
    warehouses: [],
    userId: 'u1',
    organizationId: 'org-1',
  };

  it('Save changes says to try again and stays on the form', async () => {
    vi.mocked(updateProcedureAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProcedureForm mode="edit" {...base} defaults={{ id: 'p1', title: 'Receiving' }} />);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the procedure. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  });

  it('Save changes on a page older than the server says to reload', async () => {
    vi.mocked(updateProcedureAction).mockRejectedValueOnce(outOfDate());
    const user = userEvent.setup();
    render(<ProcedureForm mode="edit" {...base} defaults={{ id: 'p1', title: 'Receiving' }} />);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't save the procedure. Reload the page, then try again.",
      ),
    );
  });

  it('Create procedure says to check the list of procedures and stays on the form', async () => {
    vi.mocked(createProcedureAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProcedureForm mode="create" {...base} />);
    await user.type(screen.getByLabelText('Title'), 'Receiving');
    await user.click(screen.getByRole('button', { name: 'Create procedure' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the procedure was created. Check the list of procedures before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create procedure' })).toBeEnabled(),
    );
  });
});

describe('removing a video when the request gets no answer', () => {
  it('says to try again and keeps the video in the list', async () => {
    vi.mocked(deleteProcedureVideoAction).mockRejectedValueOnce(offline());
    render(
      <VideoUploader
        mode="immediate"
        organizationId="org-1"
        procedureId="p1"
        initialVideos={[
          {
            id: 'v1',
            title: 'Pallet wrap',
            storage_path: 'org-1/p1/v1.mp4',
            signed_url: null,
            duration_seconds: 12,
            size_bytes: 1024,
            mime_type: 'video/mp4',
            order_idx: 0,
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete Pallet wrap' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't remove the video. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByText('Pallet wrap')).toBeInTheDocument();
  });
});
