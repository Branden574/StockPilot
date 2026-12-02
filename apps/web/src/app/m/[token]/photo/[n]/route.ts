import { unstable_cache } from 'next/cache';
import { NextResponse, type NextRequest } from 'next/server';

import { clientIpFromRequest } from '@/lib/client-ip';
import {
  stripMetadataForServing,
  type ReencodeKind,
  type ServablePhoto,
} from '@/lib/image-reencode';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  hashShareToken,
  resolveMaintenanceSharePhoto,
  type ResolvedMaintenanceSharePhoto,
} from '@/server/services/maintenance-share-links';

// createAdminClient()/checkRateLimit() need Node, not the edge runtime —
// matches /m/[token]/page.tsx's own declaration.
export const runtime = 'nodejs';
// Never cached/pre-rendered: authorization for this URL is "does the token
// still resolve right now", which can change between two requests for the
// exact same path (revoke, expiry).
export const dynamic = 'force-dynamic';

// Bucket id from migration 0315 — private, org-prefixed, no public SELECT
// policy. This route (plus MaintenanceAttachmentsService, which the
// authenticated dashboard uses) are the only places that ever read it, and
// always on the service-role client.
const BUCKET = 'maintenance-photos';

/** The stored types this route serves, and the format each is re-encoded
 *  to. Anything else is not served. */
const KIND_FOR_MIME: Record<string, ReencodeKind> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
};

const EXT_FOR_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Filesystem-safe Content-Disposition filename. Collapses to `[a-z0-9-]`
 *  like every other export/download route in the app (a newline or a
 *  double quote in a Content-Disposition value is a header-injection
 *  primitive — see `lib/exports/filename.ts`'s own sanitizer). The
 *  extension comes from the STORED mime type, not from the stored
 *  filename, which may already have lost its extension when IT was
 *  sanitized at upload time (`sanitizeFilenameSegment` collapses `.` to
 *  `-` too). */
function safeDownloadName(filename: string, mimeType: string): string {
  const base =
    filename
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'photo';
  const ext = EXT_FOR_MIME[mimeType] ?? 'jpg';
  return `${base}.${ext}`;
}

const CONTENT_TYPE_FOR_KIND: Record<ReencodeKind, ServablePhoto['contentType']> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** How long a cleaned photo is kept in the data cache (see servablePhoto). */
const SHARE_PHOTO_CACHE_TTL_SEC = 24 * 60 * 60;
/** The largest cleaned photo the data cache is given. Entries are stored as
 *  base64 inside JSON and the cache refuses an entry over 2 MiB (Next 16
 *  incremental-cache, FetchCache), so a larger photo is cleaned on every
 *  request, as before. */
const SHARE_PHOTO_CACHE_MAX_BYTES = 1_400_000;

/** The stored photo, downloaded and cleaned, or null when it cannot be
 *  served. Uncached: every failure (download, decode, a busy decoder)
 *  lands here. */
async function cleanStoredPhoto(
  photo: ResolvedMaintenanceSharePhoto,
  kind: ReencodeKind,
  signal: AbortSignal | undefined,
): Promise<ServablePhoto | null> {
  const admin = createAdminClient();
  const { data: blob, error } = await admin.storage.from(BUCKET).download(photo.storagePath);
  if (error || !blob) return null;
  // Never the stored bytes: a photo stored before finalize began removing
  // metadata (#279) may still say where it was taken, and nothing stored
  // tells it from a cleaned one. Every photo is re-encoded here without
  // metadata, whatever its age; a photo that cannot be is not served.
  return stripMetadataForServing(new Uint8Array(await blob.arrayBuffer()), kind, { signal });
}

/**
 * The cleaned photo, from the data cache when this stored version was
 * cleaned before.
 *
 * Only ever called AFTER the token has resolved on this request, so a
 * revoked, expired or rotated link stops at resolveMaintenanceSharePhoto and
 * never reaches the cache; nothing here is keyed by the token. The key is the
 * storage path plus the attachment row's id and created_at: the object at a
 * path is written once at finalize, before its row exists, and the bucket
 * has no UPDATE policy, so the key names one version of the bytes. A deleted
 * attachment has no row, so its key is never formed again; its entry ages out
 * after SHARE_PHOTO_CACHE_TTL_SEC. Only successes are stored (a failure
 * throws, and unstable_cache keeps no rejected result), so a decoder that
 * was busy, or a download that failed, is retried by the next request.
 */
async function servablePhoto(
  photo: ResolvedMaintenanceSharePhoto,
  kind: ReencodeKind,
  signal: AbortSignal,
): Promise<ServablePhoto | null> {
  if (typeof photo.attachmentId !== 'string' || typeof photo.createdAt !== 'string') {
    return cleanStoredPhoto(photo, kind, signal);
  }
  // This request's own result, when the cache ran the function for it (a
  // photo too large for the cache is handed back this way).
  let fresh = null as ServablePhoto | null;
  const cached = unstable_cache(
    async (_path: string, _id: string, _createdAt: string, _kind: ReencodeKind) => {
      // A background refresh of a stale entry can run after this request
      // has ended; it must not inherit an aborted signal.
      const clean = await cleanStoredPhoto(photo, kind, signal.aborted ? undefined : signal);
      if (!clean) throw new Error('share photo not servable');
      fresh = clean;
      if (clean.bytes.byteLength > SHARE_PHOTO_CACHE_MAX_BYTES) return '';
      return Buffer.from(
        clean.bytes.buffer,
        clean.bytes.byteOffset,
        clean.bytes.byteLength,
      ).toString('base64');
    },
    ['maintenance-share-photo-v1'],
    { revalidate: SHARE_PHOTO_CACHE_TTL_SEC, tags: ['maintenance-share-photo'] },
  );
  let b64: string;
  try {
    b64 = await cached(photo.storagePath, photo.attachmentId, photo.createdAt, kind);
  } catch {
    return null;
  }
  if (fresh) return fresh;
  if (b64 === '') return cleanStoredPhoto(photo, kind, signal);
  return {
    bytes: new Uint8Array(Buffer.from(b64, 'base64')),
    contentType: CONTENT_TYPE_FOR_KIND[kind],
  };
}

function notFound(): NextResponse {
  return new NextResponse('Not found', { status: 404 });
}

/**
 * Public, unauthenticated photo proxy for a maintenance-request share link
 * (fix wave C1 — the single Critical finding on this feature). Brief §10
 * forbids exposing storage paths to a public viewer; the page used to
 * render `createSignedUrl()` output directly into `<img src>`/`<a href>`,
 * which put the bucket name plus the org/request/attachment UUIDs in the
 * query string of every image on the page. This route is the fix: the page
 * renders ONLY `/m/<token>/photo/<n>` URLs, and this handler resolves the
 * token, downloads the object bytes on the SERVICE-ROLE client, and
 * streams them back directly — no signed URL, no storage path, no bucket
 * name, no UUID ever reaches the browser.
 *
 * Every miss — malformed token, malformed/out-of-range `n`, rate-limited,
 * or an unresolved token (unknown/revoked/expired — indistinguishable
 * upstream) — returns the SAME generic 404. Token/index probing learns
 * nothing here either, mirroring the page's own posture.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string; n: string }> },
) {
  const { token, n } = await params;

  // Route-boundary shape guards BEFORE spending any rate-limit budget or
  // calling the resolver — mirrors the page's own length guard. `n` must be
  // a bare non-negative integer; anything else (negative, decimal, huge,
  // non-numeric) is just another flavor of "not a valid photo reference".
  if (!token || token.length < 16 || token.length > 128) return notFound();
  if (!/^\d+$/.test(n)) return notFound();
  const index = Number(n);
  if (!Number.isSafeInteger(index)) return notFound();

  // Rate-limited on the SAME per-token bucket the page uses (C1 — a
  // scanner hammering photo indices for one token shares that token's
  // budget with hammering the page itself; keyed by the token's SHA-256,
  // never a raw/sliced token — fix wave m6) plus the repo's hardened
  // per-IP helper (fix wave I4). Same "unknown IP never collapses into one
  // global bucket" posture as the page: skip the IP check rather than let
  // every visitor whose IP we can't resolve share a single throttle that
  // one bad actor could trip for everyone.
  const ip = clientIpFromRequest(req);
  const checks = [
    checkRateLimit(
      `maintenance:share:token:${hashShareToken(token)}`,
      120,
      60 * 60 * 1000,
      'closed',
    ),
  ];
  if (ip !== 'unknown') {
    checks.push(checkRateLimit(`maintenance:share:ip:${ip}`, 60, 60 * 60 * 1000, 'closed'));
  }
  const results = await Promise.all(checks);
  if (results.some((r) => !r.allowed)) return notFound();

  const photo = await resolveMaintenanceSharePhoto(token, index);
  if (!photo) return notFound();
  const kind = Object.hasOwn(KIND_FOR_MIME, photo.mimeType)
    ? KIND_FOR_MIME[photo.mimeType]
    : undefined;
  if (!kind) return notFound();

  // A failed download, a photo that cannot be cleaned and a decoder too
  // busy to take it all answer the same 404 as every other miss.
  const clean = await servablePhoto(photo, kind, req.signal);
  if (!clean) return notFound();

  return new NextResponse(clean.bytes as unknown as ArrayBuffer, {
    status: 200,
    headers: {
      // The format the bytes were just re-encoded to, named by the STORED,
      // sniffed-at-upload mime type (MaintenanceAttachmentsService.finalize()
      // writes it from `sniffImage()`, never the client's declared
      // Content-Type) — never anything client-input-derived here.
      'Content-Type': clean.contentType,
      'Content-Disposition': `inline; filename="${safeDownloadName(photo.filename, photo.mimeType)}"`,
      // Never cached by a shared/browser cache: this URL's authorization is
      // "does this specific request still resolve right now", which can
      // change (revoke, expiry) between two requests for the same path.
      'Cache-Control': 'private, no-store',
    },
  });
}
