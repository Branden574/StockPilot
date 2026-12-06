import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import {
  countMissingThumbnails,
  countThumbnailOutcomes,
  readThumbnailCandidates,
  readThumbnailCandidatesByIds,
  runThumbnailBatch,
  THUMBNAIL_BATCH_DEFAULT,
  THUMBNAIL_BATCH_MAX,
  type ThumbnailCandidateRow,
  type ThumbnailRowResult,
} from '@/server/services/platform/item-thumbnails-backfill';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Each row = up to two reads, one thumbnail, one upload and one update; a
// 60-row batch at concurrency 5 can take a while on large photos.
export const maxDuration = 300;

/**
 * Thumbnails for item photos stored without one (item_images.thumb_path
 * null), so lists stop signing the full-size photo for them (docket B31).
 * It runs on the server because SUPABASE_SERVICE_ROLE_KEY is marked Sensitive
 * in Vercel (unpullable), so no local script can run this against
 * production; the one it was ported from (scripts/backfill-item-thumbs.mjs)
 * was retired in B31. This route does the work behind BACKFILL_ADMIN_SECRET,
 * in bounded batches.
 *
 * POST, Authorization: Bearer $BACKFILL_ADMIN_SECRET, and one of:
 *
 *   ?ids=<id>,<id>,...  exactly these item_images rows (at most 60), each
 *                       only while its thumb_path is still null. The way the
 *                       reviewed backfill plan runs it: the ids come from its
 *                       read-only report, so no other row is touched.
 *   ?limit=N            the first N rows by id that have a photo and no
 *                       thumbnail, in every organization (1-60, default 40).
 *
 * Add `dryRun=1` to either: every check runs and each row's outcome is
 * reported as `would-create` / `would-link`, and nothing is written.
 *
 * GET, with the same secret, writes nothing and says what this build accepts:
 * a caller asks it first, because the build before B31 ignored `ids` and
 * `dryRun` and wrote on every call.
 *
 * The per-row work (name, link-never-replace, make, guarded update) and the
 * batch are the shared engine in
 * server/services/platform/item-thumbnails-backfill.ts, which the platform
 * console's "Make missing thumbnails" uses too; this route is its
 * secret-holder door, unchanged.
 */

const DEFAULT_LIMIT = THUMBNAIL_BATCH_DEFAULT;
const MAX_LIMIT = THUMBNAIL_BATCH_MAX;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Constant-time string compare (same as cron/drain-outbox — a naive
 * `a !== b` leaks the matching-prefix length through timing).
 */
function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** `ids` from the query: null when absent, an error string when malformed. */
function parseIds(raw: string | null): string[] | null | string {
  if (raw === null) return null;
  const ids = [
    ...new Set(
      raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) return 'ids is empty';
  if (ids.length > MAX_LIMIT) return `at most ${MAX_LIMIT} ids per call`;
  if (!ids.every((v) => UUID.test(v))) return 'every id must be a uuid';
  return ids;
}

/** The bearer secret, compared in constant time. Fail-closed when it is unset
 *  or empty, so an unauthenticated call can't drive service-role storage writes. */
function authorized(req: Request): boolean {
  if (!env.BACKFILL_ADMIN_SECRET) return false;
  const auth = req.headers.get('authorization') ?? '';
  return secretsEqual(auth, `Bearer ${env.BACKFILL_ADMIN_SECRET}`);
}

/**
 * What this build of the route accepts, for the reviewed plan's caller to ask
 * BEFORE its first POST. The build before B31 has no GET (405) and ignores
 * `ids` and `dryRun`, so any authorized POST to it writes square-cropped
 * thumbnails over up to 40 rows of any organization; the caller stops unless
 * this answers. Reads and writes nothing.
 */
export async function GET(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  return NextResponse.json({
    backfill: 'item-thumbs',
    version: 2,
    accepts: ['ids', 'limit', 'dryRun'],
    maxIds: MAX_LIMIT,
  });
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const url = new URL(req.url);
  const dryRun = url.searchParams.get('dryRun') === '1';
  const ids = parseIds(url.searchParams.get('ids'));
  if (typeof ids === 'string') {
    return NextResponse.json({ error: ids }, { status: 400 });
  }
  const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit)))
    : DEFAULT_LIMIT;

  try {
    const admin = createAdminClient();

    let rows: ThumbnailCandidateRow[];
    const results: ThumbnailRowResult[] = [];
    if (ids) {
      // in-list-bound: at most MAX_LIMIT (60) ids; parseIds refuses more.
      const read = await readThumbnailCandidatesByIds(admin, ids);
      if (!read.ok) {
        return internalErrorResponse(new Error(read.message), 'admin.backfill-item-thumbs', {
          extra: { step: 'row_read' },
        });
      }
      rows = read.rows;
      // Every id asked for is answered: one that matches no row says so.
      const found = new Set(rows.map((r) => r.id));
      for (const id of ids) {
        if (!found.has(id)) results.push({ id, outcome: 'skipped', reason: 'no such row' });
      }
    } else {
      const read = await readThumbnailCandidates(admin, { limit });
      if (!read.ok) {
        return internalErrorResponse(new Error(read.message), 'admin.backfill-item-thumbs', {
          extra: { step: 'candidates' },
        });
      }
      rows = read.rows;
    }

    // Bounded worker pool — per-row failures are recorded, never thrown.
    results.push(...(await runThumbnailBatch(admin, rows, dryRun)));

    // How many rows, in every organization, still have a photo and no thumbnail.
    const remaining = await countMissingThumbnails(admin);

    const counts = countThumbnailOutcomes(results);
    return NextResponse.json({
      dryRun,
      processed: rows.length,
      created: counts.created,
      linked: counts.linked,
      wouldCreate: counts.wouldCreate,
      wouldLink: counts.wouldLink,
      skipped: counts.skipped,
      failed: counts.failed,
      results,
      remaining,
    });
  } catch (err) {
    // The run's own failures are reported, never answered (S16). A row's
    // failure stays in its result: the secret holder reads it to fix the row.
    return internalErrorResponse(err, 'admin.backfill-item-thumbs');
  }
}
