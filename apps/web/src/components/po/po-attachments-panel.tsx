'use client';

import { Download, FileArchive, Loader2, Paperclip, Trash2, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { DetailSection } from '@/components/patterns/detail-section';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import { createClient } from '@/lib/supabase/client';
import { addPoAttachmentAction, deletePoAttachmentAction } from '@/server/actions/po-attachments';
import type { PoAttachment } from '@/server/services/po-attachments';

const BUCKET = 'po-attachments';
const ACCEPT = 'image/*,application/pdf';
const MAX_BYTES = 15 * 1024 * 1024; // must match the bucket's file_size_limit (mig 0211)

/**
 * Header actions for PO files — sits next to "Download PDF":
 *   • "Attach file" → upload one or more files onto this PO (managers / granted),
 *   • "Download all" → zip of the PO PDF + every attachment (shown only when
 *     there's something to bundle).
 * The list + delete lives in <PoAttachmentsList/> below; after an upload we
 * router.refresh() so that server-rendered list re-fetches.
 */
export function PoFileActions({
  purchaseOrderId,
  organizationId,
  canManage,
  hasAttachments,
}: {
  purchaseOrderId: string;
  organizationId: string;
  canManage: boolean;
  hasAttachments: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    const supabase = createClient();
    let uploaded = 0;
    try {
      uploaded = await attachFiles(supabase, files);
    } finally {
      // Whatever happened to a file, Attach file is free again.
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
    if (uploaded > 0) {
      toast.success(`Added ${uploaded} file${uploaded === 1 ? '' : 's'}.`);
      router.refresh();
    }
  }

  /** Uploads each file and records it on the purchase order. Answers how many were added. */
  async function attachFiles(
    supabase: ReturnType<typeof createClient>,
    files: FileList,
  ): Promise<number> {
    let uploaded = 0;
    for (const file of Array.from(files)) {
      if (file.size > MAX_BYTES) {
        toast.error(`${file.name} is too large (max 15 MB).`);
        continue;
      }
      const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
      const path = `${organizationId}/${purchaseOrderId}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (upErr) {
        toast.error(`Upload failed: ${upErr.message}`);
        continue;
      }
      let r: Awaited<ReturnType<typeof addPoAttachmentAction>>;
      try {
        r = await addPoAttachmentAction({
          purchaseOrderId,
          storagePath: path,
          fileName: file.name,
          contentType: file.type || null,
          sizeBytes: file.size,
        });
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return uploaded;
        // No answer came back, and the file may have been recorded on the
        // purchase order: its uploaded copy is kept (a recorded attachment
        // must not lose it), and the files after it are not sent.
        toast.error(
          requestUnconfirmedMessage(e, 'the file was attached', "the purchase order's attachments"),
        );
        return uploaded;
      }
      if (!r.ok) {
        toast.error(r.error.message);
        await supabase.storage.from(BUCKET).remove([path]); // roll back the orphan
        continue;
      }
      uploaded += 1;
    }
    return uploaded;
  }

  return (
    <>
      {hasAttachments && (
        <Button asChild variant="outline">
          <a
            href={`/api/purchase-orders/${purchaseOrderId}/attachments.zip`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <FileArchive className="h-4 w-4" /> Download all
          </a>
        </Button>
      )}
      {canManage && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => onFiles(e.target.files)}
          />
          <Button variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Attach file
          </Button>
        </>
      )}
    </>
  );
}

/** The attachments list + per-file delete (managers / granted). Body section. */
export function PoAttachmentsList({
  purchaseOrderId,
  attachments,
  canManage,
}: {
  purchaseOrderId: string;
  attachments: PoAttachment[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  // B54: the file whose Delete was pressed and is being asked about. The file
  // is removed only from the question's own button.
  const [askingId, setAskingId] = React.useState<string | null>(null);

  async function onDelete(id: string) {
    setDeletingId(id);
    let r: Awaited<ReturnType<typeof deletePoAttachmentAction>>;
    try {
      r = await deletePoAttachmentAction({ attachmentId: id, purchaseOrderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Deleting again is safe: a file that is already
      // gone is answered as not found, and nothing else is removed.
      toast.error(requestFailedMessage(e, 'delete the file'));
      return;
    } finally {
      // The question closes whatever the answer, as it does on a refusal.
      setDeletingId(null);
      setAskingId(null);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success('File removed.');
    router.refresh();
  }

  if (attachments.length === 0) return null;

  // A card on the PO's page (DESIGN-SPEC 6.7): the title in its header, the
  // sentence under it, then one hairline row per file with the open link and
  // two 32 px icon buttons (each with the 44 px touch area, 6 px apart). The
  // file name wraps rather than being cut with an ellipsis: in the right column
  // at 1280 (358 px) a cut name lost its end, the slip number and ".pdf"
  // (P68-2). A name with no spaces breaks anywhere, so it never runs wider.
  return (
    <DetailSection title="Attachments" flush>
      <p className="text-muted-foreground px-[18px] py-3 text-[12.5px] leading-[18.75px]">
        Packing slips, receipts, and other files for this purchase order.
      </p>
      <ul className="divide-border border-border divide-y border-t">
        {attachments.map((a) => (
          <li key={a.id} className="flex min-w-0 items-center gap-2.5 py-1.5 pl-[18px] pr-3">
            <Paperclip aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
            <a
              href={a.url ?? '#'}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground min-w-0 flex-1 text-[13.5px] [overflow-wrap:anywhere] hover:underline"
              title={a.fileName ?? 'File'}
            >
              {a.fileName ?? 'File'}
            </a>
            <div className="flex shrink-0 items-center gap-1.5">
              {a.url && (
                <Button asChild variant="ghost" size="icon" className="text-muted-foreground">
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Download ${a.fileName ?? 'file'}`}
                    download
                  >
                    <Download className="h-4 w-4" />
                  </a>
                </Button>
              )}
              {canManage && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setAskingId(a.id)}
                  disabled={deletingId === a.id}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${a.fileName ?? 'file'}`}
                >
                  {deletingId === a.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <DestructiveConfirm
        open={askingId !== null}
        onOpenChange={(open) => {
          if (!open) setAskingId(null);
        }}
        title="Delete this file?"
        description="The file is removed from this purchase order."
        confirmLabel="Delete"
        cancelLabel="Keep file"
        pending={deletingId !== null}
        onConfirm={() => {
          if (askingId !== null) return onDelete(askingId);
        }}
      />
    </DetailSection>
  );
}
