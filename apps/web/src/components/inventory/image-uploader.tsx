'use client';

import { ImagePlus, Loader2, Maximize2, Trash2, Upload } from 'lucide-react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { BatchProgress, uploadWithProgress } from '@/lib/upload-with-progress';

// Dynamic + conditional render — the lightbox carousel is 450+
// lines including image-zoom math + transition state. Only opens
// when the user clicks the maximize affordance; ship the chunk
// then, not on uploader mount.
const ImageLightbox = dynamic(
  () =>
    import('@/components/inventory/image-lightbox').then((m) => ({
      default: m.ImageLightbox,
    })),
  { ssr: false },
);
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { compressImageVariants } from '@/lib/image-variants';
import { VARIANT_MIME } from '@/lib/image-variants.config';
import {
  createImageUploadAction,
  recordImageAction,
  removeImageAction,
} from '@/server/actions/item-images';
import { cn } from '@/lib/utils';

import {
  forgetPhotoResultsHandedTo,
  photoResultsHandedTo,
  photoResultsToast,
  PhotoResultsList,
  type PhotoResult,
} from './photo-results';

interface ImageRow {
  id: string;
  url: string;
  isPrimary: boolean;
}

interface ImageUploaderProps {
  itemId: string;
  initialImages: ImageRow[];
}

const MAX_BYTES = 10 * 1024 * 1024;
// HEIC + HEIF added so iPhone Safari (which ships HEIC by default
// unless the user has flipped Camera > Format to "Most Compatible")
// can upload directly. compressImageVariants transcodes via
// heic2any before the normal canvas pipeline.
const ACCEPT = ['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/heic', 'image/heif'];

export function ImageUploader({ itemId, initialImages }: ImageUploaderProps) {
  const router = useRouter();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);
  /** Real transported percentage for the active batch, or null when idle.
   *  Never synthesised - see lib/upload-with-progress.ts. */
  const [uploadPercent, setUploadPercent] = React.useState<number | null>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [images, setImages] = React.useState<ImageRow[]>(initialImages);
  const [lightboxIndex, setLightboxIndex] = React.useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<ImageRow | null>(null);
  const [deleteBusy, setDeleteBusy] = React.useState(false);
  /**
   * What became of each photo of the last pick, shown in the page under the
   * drop zone (lab walk 6, W6-F2): never "uploaded" for a photo the server
   * refused (lab walk 5, F4), and each one not added with its own sentence.
   * It opens with what the new-item form handed over for this item, if any.
   */
  const [results, setResults] = React.useState<PhotoResult[]>(() => photoResultsHandedTo(itemId));
  React.useEffect(() => {
    forgetPhotoResultsHandedTo(itemId);
  }, [itemId]);

  // Keep local state in sync if the server-passed list changes (e.g. after
  // router.refresh() following an upload).
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch lifecycle
    setImages(initialImages);
  }, [initialImages]);

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    setResults([]);

    // Validate BEFORE building the progress denominator. A file rejected here
    // never sends a byte, so leaving it in the total would strand the bar
    // permanently short of 100%. It is listed as not sent, with its sentence,
    // with the rest of the pick's results.
    const accepted: File[] = [];
    const notTaken: PhotoResult[] = [];
    for (const original of list) {
      if (!ACCEPT.includes(original.type)) {
        notTaken.push({
          name: original.name,
          outcome: 'unsent',
          sentence: `"${original.name}" isn't a supported image type. Use PNG, JPG, WEBP, or AVIF.`,
        });
        continue;
      }
      if (original.size > MAX_BYTES) {
        notTaken.push({
          name: original.name,
          outcome: 'unsent',
          sentence: `"${original.name}" is over 10 MB. Pick a smaller image.`,
        });
        continue;
      }
      accepted.push(original);
    }
    if (accepted.length === 0) {
      showResults(notTaken);
      return;
    }

    // Weighted by ORIGINAL sizes so the denominator is fixed for the whole
    // batch — see BatchProgress for why a compressed-size denominator would
    // let the percentage travel backwards.
    const batch = new BatchProgress(
      accepted.map((f, i) => ({ key: `${i}:${f.name}`, weight: f.size })),
    );
    setUploadPercent(0);
    const publishProgress = () => setUploadPercent(batch.percent);

    setUploading(true);
    // Snapshot once at the start so every file in this batch sees the
    // same emptiness signal — matches the prior sequential behavior.
    const galleryWasEmpty = images.length === 0;
    try {
      // Concurrency-limited parallel upload. Three at a time matches
      // the typical browser HTTP/2 concurrency to one origin without
      // saturating a slow uplink — a batch of 4 phone photos drops
      // from ~12s to ~4s. Each item runs validate → compress → presign
      // → PUT → record independently, so a failure on one doesn't
      // block the others (mirrors the prior `continue` semantics).
      const CONCURRENCY = 3;
      async function processOne(original: File, index: number): Promise<PhotoResult> {
        // Validation already ran above, before the progress denominator was
        // fixed — every file reaching here is one we intend to upload.
        const progressKey = `${index}:${original.name}`;
        const { master, thumbBlob, lqip } = await compressImageVariants(original);
        const ext = master.name.split('.').pop() ?? 'webp';

        const presign = await createImageUploadAction({ itemId, fileExt: ext });
        if (!presign.ok) {
          return { name: original.name, outcome: 'refused', sentence: presign.error.message };
        }

        // PUT master + thumb in parallel — the thumb is tiny (~5-15 KB)
        // so the wall-clock is dominated by the master upload anyway.
        //
        // XHR rather than fetch(): fetch() exposes no upload-progress signal
        // at all, so a percentage built on it could only ever be invented.
        // See lib/upload-with-progress.ts. Progress is reported from the
        // MASTER only — the thumb is a rounding error next to it, and mixing
        // two independent byte streams into one file's fraction would let the
        // number wobble.
        const [masterRes, thumbRes] = await Promise.all([
          uploadWithProgress({
            url: presign.data.signedUrl,
            body: master,
            contentType: master.type,
            headers: { 'x-upsert': 'true' },
            onProgress: ({ loaded, total }) => {
              batch.set(progressKey, total > 0 ? loaded / total : 0);
              publishProgress();
            },
          }),
          thumbBlob
            ? uploadWithProgress({
                url: presign.data.thumbSignedUrl,
                body: thumbBlob,
                // The blob's OWN type: the canvas decides what these bytes are
                // (WebP; JPEG or PNG on Safari). Labelling them by hand is how
                // PNG thumbnails were stored as image/webp.
                contentType: thumbBlob.type || VARIANT_MIME,
                headers: { 'x-upsert': 'true' },
              })
            : Promise.resolve(null),
        ]);
        if (!masterRes.ok) {
          // Settle as FAILED so this file keeps the fraction it actually
          // reached. A failed upload must never let the batch read 100%.
          batch.settle(progressKey, false);
          publishProgress();
          return {
            name: original.name,
            outcome: 'unsent',
            sentence: `Couldn't upload "${original.name}". Check your network and try again.`,
          };
        }
        batch.settle(progressKey, true);
        publishProgress();
        // Thumb failure is non-fatal — the master is up, the row will
        // just render from the master via the existing fallback path.
        const thumbOk = thumbRes ? thumbRes.ok : false;

        // Only the first file claims isFirst when the gallery started
        // empty. Mirrors the original code which read the same
        // images.length snapshot for every iteration but is now
        // explicit about which item wins.
        const isFirst = galleryWasEmpty && index === 0;
        const record = await recordImageAction({
          itemId,
          storagePath: presign.data.path,
          thumbPath: thumbOk ? presign.data.thumbPath : null,
          lqip,
          isFirst,
        });
        if (!record.ok) {
          // The server's own sentence for this photo (a refusal, a limit).
          return { name: original.name, outcome: 'refused', sentence: record.error.message };
        }
        return { name: original.name, outcome: 'added' };
      }

      // Drain the list in waves of CONCURRENCY using a worker pool —
      // simpler + cheaper than a full p-limit dep for a constant N.
      // Drains `accepted`, not the raw list: the progress keys and the
      // isFirst index are both defined over the accepted files, so a rejected
      // file must not occupy a slot or shift an index.
      // Each result is kept at its photo's place in the pick, whatever order
      // the uploads finish in.
      let cursor = 0;
      const sent: PhotoResult[] = [];
      const workers = Array.from({ length: Math.min(CONCURRENCY, accepted.length) }, async () => {
        while (cursor < accepted.length) {
          const i = cursor++;
          const file = accepted[i]!;
          try {
            sent[i] = await processOne(file, i);
          } catch {
            sent[i] = {
              name: file.name,
              outcome: 'unsent',
              sentence: `Couldn't upload "${file.name}". Try again.`,
            };
          }
        }
      });
      await Promise.all(workers);
      showResults([...notTaken, ...sent]);
      router.refresh();
    } finally {
      setUploading(false);
      setUploadPercent(null);
    }
  }

  /**
   * The pick's last word: each photo not added is listed in the page with its
   * sentence, and the toast only counts (lab walk 6, W6-F2). An all-added
   * pick puts nothing in the page (PhotoResultsList shows nothing for it).
   */
  function showResults(all: PhotoResult[]) {
    setResults(all);
    const summary = photoResultsToast(all);
    toast[summary.tone](summary.text);
  }

  // Variant used by the lightbox toolbar (already confirmed there).
  async function deleteImageById(imageId: string) {
    let res: Awaited<ReturnType<typeof removeImageAction>>;
    try {
      res = await removeImageAction(imageId, itemId);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back (offline, a dropped connection): the image stays.
      toast.error(requestFailedMessage(e, 'remove the image'));
      return;
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setImages((arr) => arr.filter((i) => i.id !== imageId));
    router.refresh();
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteImageById(deleteTarget.id);
    } finally {
      setDeleteBusy(false);
      setDeleteTarget(null);
    }
  }

  return (
    <div className="space-y-3">
      {images.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {images.map((img, i) => (
            <div
              key={img.id}
              // The photo tile: white in both themes (photos shot on white
              // read the same either way, DESIGN-SPEC 6.14), hairline, radius 8.
              className="border-border group relative aspect-square overflow-hidden rounded-lg border bg-white"
            >
              <button
                type="button"
                onClick={() => setLightboxIndex(i)}
                className="group/open absolute inset-0 cursor-zoom-in focus:outline-none"
                aria-label="Open image full screen"
              >
                <Image
                  src={img.url}
                  alt=""
                  fill
                  sizes="(max-width: 640px) 33vw, (max-width: 1024px) 25vw, 200px"
                  className="object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                />
                <span
                  aria-hidden
                  className="[.group\/open:focus-visible_&]:ring-ring absolute inset-0 grid place-items-center bg-black/0 text-white/0 transition-colors group-hover:bg-black/20 group-hover:text-white/90 [.group\/open:focus-visible_&]:ring-2 [.group\/open:focus-visible_&]:ring-inset"
                >
                  <Maximize2 className="h-5 w-5" />
                </span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteTarget(img);
                }}
                // A dark chip over the photo, legible on any picture in both
                // themes; it turns to the danger tone under the pointer.
                className="hover:bg-destructive hover:text-destructive-foreground absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-md bg-black/65 text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                aria-label="Remove image"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              {img.isPrimary && (
                <Badge variant="default" className="pointer-events-none absolute left-1.5 top-1.5">
                  Primary
                </Badge>
              )}
            </div>
          ))}
        </div>
      )}

      {lightboxIndex !== null && images[lightboxIndex] && (
        <ImageLightbox
          images={images}
          startIndex={lightboxIndex}
          open
          onClose={() => setLightboxIndex(null)}
          onDelete={(id) => deleteImageById(id)}
        />
      )}

      <label
        htmlFor="image-upload"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files) uploadFiles(e.dataTransfer.files);
        }}
        className={cn(
          // The drop zone: a quiet dashed box on the stronger hairline (the
          // reference's "+ Save view" recipe), the neutral hover fill, and the
          // accent edge on the accent wash while a file is dragged over it.
          'bg-card hover:bg-muted relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--ed-line-strong)] px-6 py-7 text-center transition-colors',
          dragOver && 'border-accent bg-success-wash hover:bg-success-wash',
        )}
      >
        {uploading ? (
          <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
        ) : (
          <ImagePlus className="text-muted-foreground h-5 w-5" />
        )}
        <p className="text-[13.5px] font-medium">
          {uploading
            ? uploadPercent === null
              ? 'Preparing photos…'
              : `Uploading… ${uploadPercent}%`
            : 'Drop images, or click to browse'}
        </p>
        <p className="text-muted-foreground text-[12px]">
          PNG, JPG, WebP, AVIF · up to 10 MB each · optimized in browser before upload
        </p>
        <input
          id="image-upload"
          ref={inputRef}
          type="file"
          accept={ACCEPT.join(',')}
          multiple
          tabIndex={-1}
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) uploadFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
        >
          <Upload className="h-3.5 w-3.5" /> Choose files
        </Button>
      </label>

      <PhotoResultsList results={results} />

      <DestructiveConfirm
        open={deleteTarget !== null}
        onOpenChange={(v) => {
          if (!v) setDeleteTarget(null);
        }}
        title="Remove this image?"
        description="The image is removed from this item and deleted from storage. This cannot be undone — re-upload the photo if you need it back."
        confirmLabel="Remove"
        pending={deleteBusy}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
