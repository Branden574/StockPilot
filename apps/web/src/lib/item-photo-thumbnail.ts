import 'server-only';

import { DecodeBusy, withCappedImage } from './image-decode';
import { IMAGE_VARIANTS } from './image-variants.config';

/**
 * An item photo's thumbnail, made on the SERVER from the stored photo's bytes,
 * for the photos that were stored without one (docket B31: the thumbnail
 * backfill, api/admin/backfill-item-thumbs).
 *
 * It is the file the web uploader makes in the browser (image-variants.ts):
 * the longest edge IMAGE_VARIANTS.thumb.maxDimension, the aspect ratio kept,
 * never enlarged, WEBP at the thumbnail's quality. The photo's EXIF
 * orientation is applied first, so the thumbnail stands the way a browser
 * shows the photo; sharp writes no metadata unless asked, so none is kept.
 *
 * It replaces the backfill's earlier method, a Supabase on-demand transform of
 * the photo at 200 x 200 `cover`: that CROPPED every photo to a square (the
 * Items grid and the spreadsheet export draw the thumbnail whole, so a
 * backfilled photo lost its edges there), and each one was a billed,
 * rate-limited render.
 *
 * The decode is the capped decoder's (lib/image-decode.ts, S45): the bytes
 * must be a PNG, JPEG, WebP or AVIF within that format's pixel cap (50
 * million; AVIF 4096 x 4096), and it opens sharp with the EXIF orientation
 * applied. null when the bytes cannot be decoded (not one of those formats,
 * over the cap, or a file sharp's build cannot read). DecodeBusy (the
 * decoder's one-at-a-time slot was full) is thrown as it is: it says nothing
 * about the photo, and the caller tries again later.
 */

/** The config's 0-1 qualities, as sharp's 1-100. */
const PERCENT = 100;

export async function makeItemPhotoThumbnail(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const edge = IMAGE_VARIANTS.thumb.maxDimension;
    const out = await withCappedImage(bytes, ['png', 'jpeg', 'webp', 'avif'], (img) =>
      img
        .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: Math.round(IMAGE_VARIANTS.thumb.quality * PERCENT) })
        .toBuffer(),
    );
    if (out.byteLength === 0) return null;
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (e) {
    if (e instanceof DecodeBusy) throw e;
    return null;
  }
}

/**
 * An item photo's blur placeholder (the `lqip` column), made on the SERVER
 * from the stored photo's bytes, for the phone's item photos (stage 6c-1a: the
 * phone no longer makes or stores anything but the photo itself).
 *
 * It is the value the web uploader makes in the browser (image-variants.ts):
 * the longest edge IMAGE_VARIANTS.lqip.maxDimension, the aspect ratio kept,
 * never enlarged, WEBP at the placeholder's quality, written as a base64
 * `data:image/webp;base64,...` URL. A value longer than
 * IMAGE_VARIANTS.lqip.maxChars (the 0122 size check) is dropped, as the web
 * drops it, and the row is then written with no placeholder. Same capped
 * decode as the thumbnail above; null when the bytes cannot be decoded, and
 * DecodeBusy thrown as it is.
 */
export async function makeItemPhotoLqip(bytes: Uint8Array): Promise<string | null> {
  try {
    const edge = IMAGE_VARIANTS.lqip.maxDimension;
    const out = await withCappedImage(bytes, ['png', 'jpeg', 'webp', 'avif'], (img) =>
      img
        .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: Math.round(IMAGE_VARIANTS.lqip.quality * PERCENT) })
        .toBuffer(),
    );
    if (out.byteLength === 0) return null;
    const url = `data:image/webp;base64,${out.toString('base64')}`;
    return url.length <= IMAGE_VARIANTS.lqip.maxChars ? url : null;
  } catch (e) {
    if (e instanceof DecodeBusy) throw e;
    return null;
  }
}
