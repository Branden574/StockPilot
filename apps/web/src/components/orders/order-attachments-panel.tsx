'use client';

import { Loader2, Paperclip, Trash2, Upload } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { DetailSection } from '@/components/patterns/detail-section';
import { StatePanel } from '@/components/patterns/state-panel';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { isControlFlow } from '@/lib/control-flow';
import { compressImageVariants } from '@/lib/image-variants';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import { createClient } from '@/lib/supabase/client';
import {
  addOrderAttachmentAction,
  deleteOrderAttachmentAction,
} from '@/server/actions/order-attachments';
import type {
  OrderAttachment,
  OrderAttachmentKind,
} from '@/server/services/order-attachments';

const KIND_LABELS: Record<OrderAttachmentKind, string> = {
  signature: 'Wet signature',
  dropoff_photo: 'Items dropped off',
  location: 'Drop-off location',
  other: 'Other',
};

const BUCKET = 'order-attachments';
const ACCEPT = 'image/*,application/pdf';
const MAX_BYTES = 15 * 1024 * 1024; // 15 MB

// Lazy — the lightbox chunk (zoom/pan/pinch handlers) only loads when a
// proof photo is actually opened.
const ImageLightbox = dynamic(
  () =>
    import('@/components/inventory/image-lightbox').then((m) => ({
      default: m.ImageLightbox,
    })),
  { ssr: false },
);

export function OrderAttachmentsPanel({
  orderId,
  organizationId,
  attachments,
  canManage,
  canAttach,
}: {
  orderId: string;
  organizationId: string;
  attachments: OrderAttachment[];
  canManage: boolean;
  canAttach: boolean;
}) {
  const router = useRouter();
  const [kind, setKind] = React.useState<OrderAttachmentKind>('dropoff_photo');
  const [busy, setBusy] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  // B54: the attachment whose Delete was pressed and is being asked about. It
  // is removed only from the question's own button.
  const [askingId, setAskingId] = React.useState<string | null>(null);
  // Attachment ids whose <img> failed to decode (HEIC on desktop, expired
  // URL) — those tiles fall back to the file chip instead of a broken glyph.
  const [failedIds, setFailedIds] = React.useState<Set<string>>(new Set());
  const [lightboxIndex, setLightboxIndex] = React.useState<number | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  // Image attachments only (in display order), for the lightbox's prev/next.
  // Each uses the FULL original url — the grid tiles use the smaller thumb.
  const lightboxImages = React.useMemo(
    () =>
      attachments
        .filter(
          (a) => (a.contentType ?? '').startsWith('image/') && !failedIds.has(a.id) && a.url,
        )
        .map((a) => ({ id: a.id, url: a.url! })),
    [attachments, failedIds],
  );

  function openViewer(attachmentId: string) {
    const idx = lightboxImages.findIndex((img) => img.id === attachmentId);
    if (idx >= 0) setLightboxIndex(idx);
  }

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    const supabase = createClient();
    let uploaded = 0;
    try {
      uploaded = await addFiles(supabase, files);
    } finally {
      // Whatever happened to a file, Add is free again.
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
    if (uploaded > 0) {
      toast.success(`Added ${uploaded} attachment${uploaded === 1 ? '' : 's'}.`);
      router.refresh();
    }
  }

  /** Uploads each file and records it on the order. Answers how many were added. */
  async function addFiles(
    supabase: ReturnType<typeof createClient>,
    files: FileList,
  ): Promise<number> {
    let uploaded = 0;
    for (const rawFile of Array.from(files)) {
      if (rawFile.size > MAX_BYTES) {
        toast.error(`${rawFile.name} is too large (max 15 MB).`);
        continue;
      }
      // Compress image proofs before upload (2048px WebP, visually lossless)
      // — same treatment item photos and the mobile app already get. This
      // also transcodes iPhone HEIC to a browser-renderable format at the
      // source. Owner-approved 2026-07-01: raw originals are not kept.
      // Non-images (PDFs) and any compression failure upload the raw file.
      let file = rawFile;
      if (rawFile.type.startsWith('image/')) {
        try {
          const { master } = await compressImageVariants(rawFile);
          file = master;
        } catch {
          /* compression failure — upload the original */
        }
      }
      const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
      const path = `${organizationId}/${orderId}/${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (upErr) {
        toast.error(`Upload failed: ${upErr.message}`);
        continue;
      }
      let r: Awaited<ReturnType<typeof addOrderAttachmentAction>>;
      try {
        r = await addOrderAttachmentAction({
          orderRequestId: orderId,
          storagePath: path,
          fileName: file.name,
          contentType: file.type || null,
          sizeBytes: file.size,
          kind,
        });
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return uploaded;
        // No answer came back, and the attachment may have been recorded: its
        // uploaded file is kept (a recorded attachment must not lose it), and
        // the files after it are not sent.
        toast.error(
          requestUnconfirmedMessage(
            e,
            'the attachment was added',
            "the order's proof of delivery",
          ),
        );
        return uploaded;
      }
      if (!r.ok) {
        toast.error(r.error.message);
        // Clean up the orphaned object if the metadata insert was rejected.
        await supabase.storage.from(BUCKET).remove([path]);
        continue;
      }
      uploaded += 1;
    }
    return uploaded;
  }

  async function onDelete(id: string) {
    setDeletingId(id);
    let r: Awaited<ReturnType<typeof deleteOrderAttachmentAction>>;
    try {
      r = await deleteOrderAttachmentAction({ attachmentId: id, orderRequestId: orderId });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Deleting again is safe: an attachment that is
      // already gone answers "Attachment not found.", and nothing else goes.
      toast.error(requestFailedMessage(e, 'delete the attachment'));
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
    toast.success('Attachment removed.');
    router.refresh();
  }

  return (
    // A titled card (DESIGN-SPEC 6.7): the kind picker and Add in the header,
    // the gallery of bounded thumbnails (the ~400 px grid variant) below.
    <DetailSection
      title="Proof of delivery"
      aside={
        canAttach ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={kind} onValueChange={(v) => setKind(v as OrderAttachmentKind)}>
              {/* 28 px like Add beside it, so the card's header keeps the
                  49 px every titled card has with a small control aside (a
                  32 px control makes it 53); a phone still gets 44 px. */}
              <SelectTrigger className="h-7 w-[160px] text-[12.5px]" aria-label="Attachment kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="dropoff_photo">Items dropped off</SelectItem>
                <SelectItem value="location">Drop-off location</SelectItem>
                <SelectItem value="signature">Wet signature</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              multiple
              className="hidden"
              onChange={(e) => onFiles(e.target.files)}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              Add
            </Button>
          </div>
        ) : undefined
      }
    >
      <p className="text-muted-foreground text-[12.5px]">
        Wet signatures, photos of dropped-off items, and where they were left.
      </p>

      {attachments.length === 0 ? (
        <StatePanel
          kind="empty"
          surface="plain"
          icon={null}
          headingLevel={null}
          className="mt-3 p-6"
          title={
            canAttach
              ? 'No attachments yet. Add photos or a signed slip as proof of delivery.'
              : 'No attachments.'
          }
        />
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {attachments.map((a) => {
            // HEIC/HEIF (iPhone default) is bucket-allowed but most desktop
            // browsers can't decode it — without onError those tiles render
            // as a broken-image glyph that reads like lost delivery proof.
            // Failed images fall back to the file tile below instead.
            const isImage =
              (a.contentType ?? '').startsWith('image/') && !failedIds.has(a.id);
            const tile =
              isImage && (a.thumbUrl ?? a.url) ? (
                // ~400px cached grid variant (thumbUrl). Signed URL to a
                // private bucket object — plain img, not next/image.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={(a.thumbUrl ?? a.url)!}
                  alt={a.fileName ?? 'Attachment'}
                  className="h-28 w-full object-cover"
                  loading="lazy"
                  decoding="async"
                  onError={() => setFailedIds((prev) => new Set(prev).add(a.id))}
                />
              ) : (
                <div className="text-muted-foreground flex h-28 w-full flex-col items-center justify-center gap-1">
                  <Paperclip className="h-5 w-5" />
                  <span className="max-w-[90%] truncate px-2 text-[11.5px]">
                    {a.fileName ?? 'File'}
                  </span>
                </div>
              );
            return (
              <div
                key={a.id}
                className="group bg-background border-border relative overflow-hidden rounded-lg border"
              >
                {isImage ? (
                  // Images open in the shared lightbox (zoom + prev/next across
                  // the order's photos, with an Open-original link inside).
                  <button
                    type="button"
                    onClick={() => openViewer(a.id)}
                    className="block w-full"
                  >
                    {tile}
                  </button>
                ) : (
                  // PDFs / non-images keep the new-tab download path.
                  <a
                    href={a.url ?? '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block"
                  >
                    {tile}
                  </a>
                )}
                <div className="border-border flex items-center justify-between gap-1 border-t py-1 pl-2.5 pr-1">
                  <span className="text-muted-foreground truncate text-[12px]">
                    {KIND_LABELS[a.kind] ?? 'Other'}
                  </span>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => setAskingId(a.id)}
                      disabled={deletingId === a.id}
                      // 28 px, so the tile's one control is a real target
                      // (it was the bare 14 px icon).
                      className="text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:ring-ring grid size-7 shrink-0 place-items-center rounded-md focus-visible:outline-none focus-visible:ring-2"
                      aria-label="Delete attachment"
                    >
                      {deletingId === a.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {lightboxIndex !== null && lightboxImages.length > 0 && (
        <ImageLightbox
          images={lightboxImages}
          startIndex={Math.min(lightboxIndex, lightboxImages.length - 1)}
          open
          onClose={() => setLightboxIndex(null)}
        />
      )}
      <DestructiveConfirm
        open={askingId !== null}
        onOpenChange={(open) => {
          if (!open) setAskingId(null);
        }}
        title="Delete this attachment?"
        description="The attachment is removed from this order."
        confirmLabel="Delete"
        cancelLabel="Keep attachment"
        pending={deletingId !== null}
        onConfirm={() => {
          if (askingId !== null) return onDelete(askingId);
        }}
      />
    </DetailSection>
  );
}
