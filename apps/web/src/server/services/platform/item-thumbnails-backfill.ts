import 'server-only';

import { DecodeBusy } from '@/lib/image-decode';
import { isSniffedKindAllowedInBucket, sniffImage } from '@/lib/image-signature';
import { makeItemPhotoThumbnail } from '@/lib/item-photo-thumbnail';
import { isValidStoragePath, itemImageAnyPathShape } from '@/lib/storage-path';
import { createAdminClient } from '@/lib/supabase/admin';
import { recordPlatformAudit, type PlatformAuditOutcome } from '@/server/services/platform/audit';

/**
 * THE ITEM PHOTO THUMBNAIL BACKFILL (docket B31): thumbnails for item photos
 * stored without one (item_images.thumb_path null), so lists stop signing the
 * full-size photo for them. Two doors use it:
 *   - app/api/admin/backfill-item-thumbs/route.ts, behind
 *     BACKFILL_ADMIN_SECRET (the engine below, unchanged from the route);
 *   - the platform console's "Make missing thumbnails"
 *     (server/actions/platform/item-thumbnails.ts, behind
 *     checkPlatformAdmin({ requireStepUp: true })), through
 *     runPlatformThumbnailBatch, which records the run first.
 * No gate of its own: the files that import it are the doors. Every call is
 * the service client's, so the callers gate before they call.
 *
 * Per row:
 *   1. The thumbnail's name is the web uploader's: the photo's folder, its
 *      name without the extension, then `-thumb.webp`.
 *   2. An object ALREADY at that name (a thumbnail that was stored but whose
 *      row was never pointed at it) is LINKED, never replaced, and only if
 *      its bytes are an image the bucket accepts.
 *   3. Otherwise the photo is downloaded, must be an image the bucket
 *      accepts, and the thumbnail is made from it here
 *      (lib/item-photo-thumbnail.ts: the web uploader's 200 px WEBP, aspect
 *      kept). It is uploaded at that name without overwriting anything.
 *   4. The row is pointed at it, guarded `.is('thumb_path', null)` and with
 *      row proof, so a re-run or a concurrent call changes nothing twice and
 *      a row changed meanwhile is reported, not overwritten.
 * Per-row outcomes are reported (with the path written, for the plan's
 * reversal), never thrown. A thumbnail uploaded for a row that then changed
 * is left in place: it is harmless, and another row may name it by then.
 * On a dry run every check runs and each row's outcome is reported as
 * `would-create` / `would-link`, and nothing is written.
 */

const BUCKET = 'item-images';
const CONCURRENCY = 5;
/** The most rows one call works on: each row can take a while on a large photo. */
export const THUMBNAIL_BATCH_MAX = 60;
/** A call's batch when it names none. */
export const THUMBNAIL_BATCH_DEFAULT = 40;

type AdminClient = ReturnType<typeof createAdminClient>;
type AdminBucket = ReturnType<AdminClient['storage']['from']>;

export interface ThumbnailCandidateRow {
  id: string;
  storage_path: string | null;
  thumb_path: string | null;
}

export type ThumbnailRowResult =
  | { id: string; outcome: 'created' | 'linked' | 'would-create' | 'would-link'; thumbPath: string }
  | { id: string; outcome: 'skipped'; reason: string }
  | { id: string; outcome: 'failed'; error: string };

export interface ThumbnailOutcomeCounts {
  created: number;
  linked: number;
  wouldCreate: number;
  wouldLink: number;
  skipped: number;
  failed: number;
}

/** `<same dir>/<master basename without extension>-thumb.webp` */
function thumbPathFor(storagePath: string): string {
  const slash = storagePath.lastIndexOf('/');
  const dir = slash >= 0 ? storagePath.slice(0, slash) : '';
  const file = slash >= 0 ? storagePath.slice(slash + 1) : storagePath;
  const dot = file.lastIndexOf('.');
  const base = dot > 0 ? file.slice(0, dot) : file;
  return `${dir ? dir + '/' : ''}${base}-thumb.webp`;
}

/** The whole object, or null when it cannot be read. */
async function download(store: AdminBucket, path: string): Promise<Uint8Array | null> {
  try {
    const { data, error } = await store.download(path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Is there an object at `path`? null when storage could not say. storage-js
 * answers `{ data: false }` for a 400 or 404 (no object) and THROWS for
 * anything else. A wrong "no" is still safe: the upload below never
 * overwrites, so it is refused instead.
 */
async function objectExists(store: AdminBucket, path: string): Promise<boolean | null> {
  try {
    const { data } = await store.exists(path);
    return data === true;
  } catch {
    return null;
  }
}

/** The bytes are an image the item-images bucket accepts (magic bytes, not a name or a header). */
function isAcceptedImage(bytes: Uint8Array): boolean {
  const sniffed = sniffImage(bytes);
  return !!sniffed && isSniffedKindAllowedInBucket(sniffed.kind, 'item-images');
}

async function pointRowAt(
  admin: AdminClient,
  id: string,
  thumbPath: string,
): Promise<{ ok: true } | { ok: false; why: string }> {
  const { data, error } = await admin
    .from('item_images')
    .update({ thumb_path: thumbPath })
    .eq('id', id)
    .is('thumb_path', null)
    .select('id')
    .maybeSingle();
  if (error) return { ok: false, why: `update: ${error.message}` };
  if (!data) return { ok: false, why: 'the row changed or was removed meanwhile' };
  return { ok: true };
}

async function backfillRow(
  admin: AdminClient,
  row: ThumbnailCandidateRow,
  dryRun: boolean,
): Promise<ThumbnailRowResult> {
  const id = row.id;
  if (row.thumb_path) return { id, outcome: 'skipped', reason: 'already has a thumbnail' };
  const master = row.storage_path;
  if (!master) return { id, outcome: 'skipped', reason: 'no photo path' };
  // The service role can read the whole bucket, so a path that is not an item
  // photo's shape is never handed to storage (HI-8; item-images.ts signs only
  // these shapes too).
  if (!isValidStoragePath(master, itemImageAnyPathShape())) {
    return { id, outcome: 'failed', error: 'the photo path is not an item photo path' };
  }
  if (/-thumb\.[A-Za-z0-9]+$/.test(master)) {
    return { id, outcome: 'skipped', reason: 'the photo path is itself a thumbnail' };
  }
  const target = thumbPathFor(master);
  // The derived name must be an item photo path too: the web signs only those
  // (item-images.ts isSignableItemImagePath), so a row pointed at any other
  // name shows no photo at all. A photo named with two dots (`a.v2.jpg`)
  // derives `a.v2-thumb.webp`, which is not one.
  if (!isValidStoragePath(target, itemImageAnyPathShape())) {
    return { id, outcome: 'failed', error: 'the thumbnail name would not be an item photo path' };
  }
  const store = admin.storage.from(BUCKET);

  // 2. A thumbnail already stored at the name: link it, never replace it.
  const present = await objectExists(store, target);
  if (present === null)
    return { id, outcome: 'failed', error: 'could not tell whether a thumbnail exists' };
  if (present) {
    const existing = await download(store, target);
    if (!existing)
      return { id, outcome: 'failed', error: 'the existing thumbnail could not be read' };
    if (!isAcceptedImage(existing)) {
      return {
        id,
        outcome: 'failed',
        error: 'an object that is not an accepted image sits at the thumbnail name',
      };
    }
    if (dryRun) return { id, outcome: 'would-link', thumbPath: target };
    const linked = await pointRowAt(admin, id, target);
    return linked.ok
      ? { id, outcome: 'linked', thumbPath: target }
      : { id, outcome: 'failed', error: linked.why };
  }

  // 3. Make it from the photo.
  const photo = await download(store, master);
  if (!photo) return { id, outcome: 'failed', error: 'the photo could not be read' };
  if (!isAcceptedImage(photo))
    return { id, outcome: 'failed', error: 'the photo is not an accepted image' };
  let thumb: Uint8Array | null;
  try {
    thumb = await makeItemPhotoThumbnail(photo);
  } catch (e) {
    // The decoder was too busy (DecodeBusy): nothing was written, and the
    // next run makes it. Not a photo that cannot be decoded.
    if (e instanceof DecodeBusy) {
      return { id, outcome: 'failed', error: 'the server was busy; run it again' };
    }
    throw e;
  }
  if (!thumb) return { id, outcome: 'failed', error: 'the photo could not be decoded' };
  if (dryRun) return { id, outcome: 'would-create', thumbPath: target };
  // Never over an existing object (upsert false): one stored since the check
  // above is refused here, and the next run links it instead.
  const { error: upErr } = await store.upload(target, thumb, {
    contentType: 'image/webp',
    upsert: false,
  });
  if (upErr) return { id, outcome: 'failed', error: `upload: ${upErr.message}` };

  // 4. Point the row at it.
  const pointed = await pointRowAt(admin, id, target);
  return pointed.ok
    ? { id, outcome: 'created', thumbPath: target }
    : { id, outcome: 'failed', error: pointed.why };
}

/** A read's answer: the rows, or the database's own words (the caller reports them). */
export type ThumbnailCandidateRead =
  { ok: true; rows: ThumbnailCandidateRow[] } | { ok: false; message: string };

/** Exactly these rows (at most THUMBNAIL_BATCH_MAX ids; the caller bounds them). */
export async function readThumbnailCandidatesByIds(
  admin: AdminClient,
  ids: string[],
): Promise<ThumbnailCandidateRead> {
  const { data, error } = await admin
    .from('item_images')
    .select('id, storage_path, thumb_path')
    // in-list-bound: at most THUMBNAIL_BATCH_MAX (60) ids; the callers refuse more.
    .in('id', ids.slice(0, THUMBNAIL_BATCH_MAX));
  if (error) return { ok: false, message: error.message };
  return { ok: true, rows: (data ?? []) as ThumbnailCandidateRow[] };
}

/**
 * The first `limit` rows by id that have a photo and no thumbnail (never more
 * than THUMBNAIL_BATCH_MAX). With `organizationId`, that organization's rows
 * only; with `afterId`, only rows whose id sorts after it, so a caller can
 * page through rows a run leaves as they were (a dry run, or rows that fail).
 */
export async function readThumbnailCandidates(
  admin: AdminClient,
  opts: { limit: number; organizationId?: string | null; afterId?: string | null },
): Promise<ThumbnailCandidateRead> {
  const limit = Math.max(1, Math.min(THUMBNAIL_BATCH_MAX, Math.floor(opts.limit)));
  let q = admin
    .from('item_images')
    .select('id, storage_path, thumb_path')
    .is('thumb_path', null)
    .not('storage_path', 'is', null);
  if (opts.organizationId) q = q.eq('organization_id', opts.organizationId);
  if (opts.afterId) q = q.gt('id', opts.afterId);
  const { data, error } = await q.order('id', { ascending: true }).limit(limit);
  if (error) return { ok: false, message: error.message };
  return { ok: true, rows: (data ?? []) as ThumbnailCandidateRow[] };
}

/** Every row, at most CONCURRENCY at once. Per-row failures are recorded, never thrown. */
export async function runThumbnailBatch(
  admin: AdminClient,
  rows: ThumbnailCandidateRow[],
  dryRun: boolean,
): Promise<ThumbnailRowResult[]> {
  const results: ThumbnailRowResult[] = [];
  let cursor = 0;
  async function worker() {
    while (cursor < rows.length) {
      const row = rows[cursor++]!;
      try {
        results.push(await backfillRow(admin, row, dryRun));
      } catch (err) {
        results.push({
          id: row.id,
          outcome: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, () => worker()));
  return results;
}

/**
 * How many rows still have a photo and no thumbnail: in every organization,
 * or in one. null when the count could not be read.
 */
export async function countMissingThumbnails(
  admin: AdminClient,
  organizationId?: string | null,
): Promise<number | null> {
  let q = admin
    .from('item_images')
    .select('id', { count: 'exact', head: true })
    .is('thumb_path', null)
    .not('storage_path', 'is', null);
  if (organizationId) q = q.eq('organization_id', organizationId);
  const { count } = await q;
  return count ?? null;
}

export function countThumbnailOutcomes(results: ThumbnailRowResult[]): ThumbnailOutcomeCounts {
  const tally = (o: ThumbnailRowResult['outcome']) => results.filter((r) => r.outcome === o).length;
  return {
    created: tally('created'),
    linked: tally('linked'),
    wouldCreate: tally('would-create'),
    wouldLink: tally('would-link'),
    skipped: tally('skipped'),
    failed: tally('failed'),
  };
}

// ── The platform console's door ───────────────────────────────────────────

export interface PlatformThumbnailRunInput {
  /** The id and email Auth verified for the request (checkPlatformAdmin). */
  actorUserId: string;
  actorEmail: string;
  /** One organization, or null for every organization. */
  organizationId: string | null;
  dryRun: boolean;
  /** 1 to THUMBNAIL_BATCH_MAX. */
  limit: number;
  /** Continue after this row id (the last row of the batch before), or null to start. */
  afterId: string | null;
}

export type PlatformThumbnailRun =
  | {
      ok: true;
      dryRun: boolean;
      organizationId: string | null;
      /** Rows this call worked on. */
      processed: number;
      counts: ThumbnailOutcomeCounts;
      /** Photos still without a thumbnail in the scope asked for (null: unreadable). */
      remaining: number | null;
      /** The same, in every organization. */
      remainingAll: number | null;
      /** The last row id of this batch, for the next press to continue after (null: none). */
      lastId: string | null;
    }
  | { ok: false; code: 'read_failed' | 'record_refused' | 'record_no_answer' };

/**
 * ONE BATCH FROM THE PLATFORM CONSOLE. The caller has passed
 * checkPlatformAdmin({ requireStepUp: true }) and hands the verified pair.
 *
 * Its platform audit row (action `item_thumbnails_made`) is written FIRST,
 * after the candidate read and before any photo is read or anything is
 * written, with the rows it is about to work on (ids only: never a path or a
 * photo's bytes). A record the audit trail refuses, or that gets no answer,
 * stops the call there: nothing is read from storage and nothing is written.
 * The outcome of each row is then reported to the page; the row ids in the
 * record and item_images.thumb_path say afterwards what changed.
 */
export async function runPlatformThumbnailBatch(
  input: PlatformThumbnailRunInput,
): Promise<PlatformThumbnailRun> {
  const admin = createAdminClient();
  const limit = Math.max(1, Math.min(THUMBNAIL_BATCH_MAX, Math.floor(input.limit)));

  const read = await readThumbnailCandidates(admin, {
    limit,
    organizationId: input.organizationId,
    afterId: input.afterId,
  });
  if (!read.ok) return { ok: false, code: 'read_failed' };
  const rows = read.rows;

  // How the insert ended (a box: TypeScript would narrow a plain `let` set in the callback).
  const told: { outcome: PlatformAuditOutcome } = { outcome: 'no_answer' };
  const recorded = await recordPlatformAudit({
    actorUserId: input.actorUserId,
    actorEmail: input.actorEmail,
    action: 'item_thumbnails_made',
    targetOrganizationId: input.organizationId,
    detail: {
      dryRun: input.dryRun,
      organizationId: input.organizationId,
      limit,
      afterId: input.afterId,
      rowCount: rows.length,
      rowIds: rows.map((r) => r.id),
    },
    onOutcome: (o) => {
      told.outcome = o;
    },
  });
  if (!recorded) {
    return { ok: false, code: told.outcome === 'refused' ? 'record_refused' : 'record_no_answer' };
  }

  const results = await runThumbnailBatch(admin, rows, input.dryRun);
  const [remainingAll, remainingOrg] = await Promise.all([
    countMissingThumbnails(admin),
    input.organizationId ? countMissingThumbnails(admin, input.organizationId) : null,
  ]);

  return {
    ok: true,
    dryRun: input.dryRun,
    organizationId: input.organizationId,
    processed: rows.length,
    counts: countThumbnailOutcomes(results),
    remaining: input.organizationId ? remainingOrg : remainingAll,
    remainingAll,
    lastId: rows.length > 0 ? rows[rows.length - 1]!.id : null,
  };
}

/** The console's counts: every organization, and one organization when asked (else null). */
export async function readMissingThumbnailCounts(
  organizationId: string | null,
): Promise<{ all: number | null; organization: number | null }> {
  const admin = createAdminClient();
  const [all, organization] = await Promise.all([
    countMissingThumbnails(admin),
    organizationId ? countMissingThumbnails(admin, organizationId) : null,
  ]);
  return { all, organization };
}

/** The most organizations the picker lists (a disclosed cap, like the directory's). */
export const THUMBNAIL_ORGANIZATIONS_LIMIT = 500;

/** The organizations for the console's picker, by name: id and name only. Throws when unreadable. */
export async function listThumbnailOrganizations(): Promise<Array<{ id: string; name: string }>> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('organizations')
    .select('id, name')
    .order('name', { ascending: true })
    .limit(THUMBNAIL_ORGANIZATIONS_LIMIT);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string; name: string }>).map((r) => ({
    id: r.id,
    name: r.name,
  }));
}
