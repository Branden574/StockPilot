import 'server-only';

import { DecodeBusy, withCappedImage, type ImageKind } from '@/lib/image-decode';

/**
 * Re-encode an uploaded photo WITHOUT its metadata, and derive its thumbnail
 * from the same pixels (F1-4 photo evidence).
 *
 * ═══ WHY THE SERVER DOES THIS, NOT THE CLIENT ═══
 *
 * A phone photo's EXIF can carry where it was taken (GPS), the device and its
 * serial, and the owner's name. Checked 2026-09-27 against the maintenance
 * photo pipeline, which evidence photos reuse on both platforms:
 *   - the server never rewrites the bytes it is given (maintenance finalize
 *     reads a 4 KB prefix to sniff, then records the object as uploaded);
 *   - the web client re-encodes through a canvas (which drops EXIF), but falls
 *     back to uploading the ORIGINAL file whenever the re-encode is not
 *     smaller, the browser cannot decode it, or the canvas APIs are missing
 *     (lib/image-variants.ts and its worker);
 *   - the iOS app uploads the picker's file untouched when it is at most
 *     1600 px and already JPEG/PNG/WEBP (lib/image-resize.ts); with the
 *     screens' quality 0.7 the picker itself re-encodes JPEG and PNG, but a
 *     WEBP comes back byte for byte;
 *   - Android's picker copies the EXIF, GPS tags included, into the file it
 *     returns (CompressionImageExporter.copyExifData), and a small JPEG is
 *     then uploaded untouched.
 * So location data reaches storage on every platform in some case. Doing the
 * strip here covers all of them, and a direct PUT that skipped the app too.
 * Maintenance finalize (server/services/maintenance-attachments.ts) now runs
 * this step as well (2026-09-27), so the first point above describes it
 * before that change.
 *
 * ═══ WHAT COMES OUT ═══
 *
 *   - `master`: the same format as the input (JPEG stays JPEG, so the path's
 *     extension stays true), full size, EXIF orientation applied to the pixels
 *     first (withCappedImage opens with autoOrient) because dropping the tag would
 *     otherwise turn a portrait photo on its side. sharp writes NO metadata
 *     unless asked (no withMetadata/keepExif here): no EXIF, no GPS, no XMP,
 *     no IPTC, no maker notes.
 *   - `thumb`: a 400 px WEBP made from the cleaned master, so the thumbnail is
 *     always the same picture as the photo it stands for (a client-supplied
 *     thumbnail could show anything).
 *
 * Every decode here, of the upload and of this function's own output, goes
 * through the capped decoder (lib/image-decode.ts withCappedImage), which
 * checks the bytes against fixed limits before sharp opens them. Any failure,
 * a refusal by those limits included, resolves to null; the caller rejects
 * the upload and deletes the object. One does not: DecodeBusy (the decoder's
 * one-at-a-time slot was full or waited on too long) is thrown as it is,
 * since it says nothing about the photo; the caller answers "try again" and
 * keeps the upload.
 */

export type ReencodeKind = 'jpeg' | 'png' | 'webp';

export interface ReencodedPhoto {
  master: Uint8Array;
  thumb: Uint8Array;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number | null;
  height: number | null;
}

/** Longest edge of the thumbnail, in pixels. */
export const EVIDENCE_THUMB_MAX_EDGE = 400;

/** A decode past this many pixels is refused (a decompression bomb, not a
 *  photo: a 48 MP phone sensor is 48e6, a 50 MP one 49.9e6). 50e6 keeps the
 *  decode near 1 GB: a crafted 178 KB 10000x10000 WEBP with orientation 6
 *  peaked at 1.78 GB under the earlier 100e6 limit (sharp 0.35.4,
 *  2026-09-27). Both phone apps resize to 1600 px before upload, so only an
 *  unresized or direct upload comes near it. The default for exception
 *  evidence and maintenance; a caller may ask for less (`maxInputPixels`). */
const MAX_INPUT_PIXELS = 50_000_000;

/** JPEG and WEBP quality of the master. The default; a caller may ask for
 *  another (`quality`). */
const DEFAULT_QUALITY = 90;

export interface ReencodeOptions {
  /** Refuse (resolve to null) an image of more pixels than this. sharp checks
   *  it from the header, before any pixel is decoded, so it bounds the
   *  memory the decode takes: measured on sharp 0.35.4, a 178 KB
   *  10000x10000 WEBP with EXIF orientation 6 peaked at 1.78 GB, a 50 MP one
   *  at 0.94 GB (2026-09-27). Default MAX_INPUT_PIXELS. */
  maxInputPixels?: number;
  /** JPEG/WEBP quality of the master, 1-100. PNG is lossless and ignores
   *  it. Default DEFAULT_QUALITY. */
  quality?: number;
  /** The request's signal: a decode still waiting for the one-at-a-time
   *  slot when the request ends is dropped (lib/image-decode.ts). */
  signal?: AbortSignal;
}

const CONTENT_TYPE: Record<ReencodeKind, ReencodedPhoto['contentType']> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** The formats an upload is read as: a photo stored as one of these. */
const READ_KINDS: readonly ImageKind[] = ['jpeg', 'png', 'webp'];

export async function reencodeWithoutMetadata(
  bytes: Uint8Array,
  kind: ReencodeKind,
  options: ReencodeOptions = {},
): Promise<ReencodedPhoto | null> {
  try {
    const maxInputPixels = options.maxInputPixels ?? MAX_INPUT_PIXELS;
    const quality = options.quality ?? DEFAULT_QUALITY;
    // The EXIF orientation is applied to the pixels (withCappedImage opens
    // every picture with autoOrient), and sharp writes no metadata unless
    // asked.
    const { data: master, info } = await withCappedImage(
      bytes,
      [kind],
      (image) =>
        (kind === 'jpeg'
          ? image.jpeg({ quality, mozjpeg: true })
          : kind === 'png'
            ? image.png({ compressionLevel: 9 })
            : image.webp({ quality })
        ).toBuffer({ resolveWithObject: true }),
      { maxInputPixels, fullSize: true, signal: options.signal },
    );
    // The master is this function's own output; its decode is capped the
    // same way.
    const thumb = await withCappedImage(
      master,
      [kind],
      (image) =>
        image
          .resize({
            width: EVIDENCE_THUMB_MAX_EDGE,
            height: EVIDENCE_THUMB_MAX_EDGE,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: 80 })
          .toBuffer(),
      { maxInputPixels },
    );
    return {
      master: new Uint8Array(master.buffer, master.byteOffset, master.byteLength),
      thumb: new Uint8Array(thumb.buffer, thumb.byteOffset, thumb.byteLength),
      contentType: CONTENT_TYPE[kind],
      width: info.width ?? null,
      height: info.height ?? null,
    };
  } catch (e) {
    if (e instanceof DecodeBusy) throw e;
    return null;
  }
}

/** What the public share route may send: one photo, re-encoded with no
 *  metadata, in the format its stored type names. */
export interface ServablePhoto {
  bytes: Uint8Array;
  contentType: ReencodedPhoto['contentType'];
}

/**
 * The photo as the PUBLIC share route (/m/<token>/photo/<n>) sends it: the
 * stored bytes re-encoded on the way out with no EXIF, GPS, XMP or IPTC
 * (orientation applied to the pixels first), whatever the photo's age.
 *
 * Why on the way out as well as at upload: finalize began re-encoding
 * maintenance photos in #279 (aa77f45, merged 2026-09-28), and nothing stored
 * tells a photo cleaned then from one uploaded before, so an older photo may
 * still carry where it was taken. The signed-in app does not use this; only
 * the link anyone can open does.
 *
 * Fails closed: any decode or encode failure, or an output that still reads
 * as carrying metadata or is not the asked format, resolves to null, and the
 * route sends nothing.
 */
export async function stripMetadataForServing(
  bytes: Uint8Array,
  kind: ReencodeKind,
  options: ReencodeOptions = {},
): Promise<ServablePhoto | null> {
  try {
    const maxInputPixels = options.maxInputPixels ?? MAX_INPUT_PIXELS;
    const quality = options.quality ?? DEFAULT_QUALITY;
    // failOn 'none' (serving only; finalize keeps sharp's default): an old
    // JPEG cut a little short, which a browser still shows, is served rather
    // than lost. 'error' and 'truncated' were tried and still refuse it
    // ("premature end of JPEG image", sharp 0.35). Bytes with no readable
    // header still fail, and every limit and the re-read below still apply,
    // so nothing with metadata is ever sent. The stored photo is read as any
    // of the three formats a photo is stored as; `kind` names the output.
    // The JPEG save flattens onto white first (B62): the kind is the stored
    // type, sniffed at upload, so the bytes should be JPEG and have no
    // transparency; if a row ever named JPEG for bytes that do, they are
    // served on white, not on black.
    const out = await withCappedImage(
      bytes,
      READ_KINDS,
      (image) =>
        (kind === 'jpeg'
          ? image.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true })
          : kind === 'png'
            ? image.png({ compressionLevel: 9 })
            : image.webp({ quality })
        ).toBuffer(),
      { maxInputPixels, failOn: 'none', fullSize: true, signal: options.signal },
    );
    // Checked again before it leaves: the output's own header must show no
    // metadata and the asked format.
    const meta = await withCappedImage(out, [kind], (image) => image.metadata(), {
      maxInputPixels,
    });
    if (meta.exif || meta.xmp || meta.iptc || meta.format !== kind) return null;
    return {
      bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength),
      contentType: CONTENT_TYPE[kind],
    };
  } catch {
    return null;
  }
}
