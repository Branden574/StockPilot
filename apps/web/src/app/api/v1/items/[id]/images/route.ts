import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { isUuid } from '@stockpilot/core';

import { readAppVersionHeaders } from '@/lib/app-version-headers';
import { apiContextGate } from '@/server/lib/api-context-gate';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { ItemImagesService } from '@/server/services/item-images';
import { ServiceError } from '@/server/services/context';
import { expireOrdersPhotoMaps } from '@/server/services/lib/orders-photo-map-expiry';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * The most a call may run, in seconds: the phone waits 60 s for the answer
 * (apps/mobile item-photo-upload.ts), so the server's work, including the
 * stored photo's check and the thumbnail write, is held to the same time.
 */
export const maxDuration = 60;

/** The refusals that come before any photo row or file is written. */
const PHOTO_UNTOUCHED_CODES: ReadonlySet<string> = new Set(['validation_error', 'forbidden', 'not_found', 'unauthenticated']);

/**
 * `path` is the mint's answer, sent back unchanged. There is NO thumbnail
 * field: the server derives the thumbnail's name from `path` and makes the
 * thumbnail itself (as the maintenance finalize does), so the phone has
 * nothing to send for it.
 */
const finalizeSchema = z.object({
  path: z.string().min(1).max(500),
  primary: z.boolean().optional(),
  replacePrimary: z.boolean().optional(),
});

/**
 * POST /api/v1/items/[id]/images: the FINALIZE step of an item photo from
 * the phone (stage 6c-1a), after the mint (./upload-url) and the PUT.
 *
 * Body: `{ path, primary?, replacePrimary? }`.
 *   - `primary`: the photo becomes the item's main photo (the web's isFirst);
 *   - `replacePrimary`: "Replace photo": the photo becomes the main photo,
 *     and the main photos the item had when it started are removed, through
 *     the website's own removal (row first, then files). Of Replaces of one
 *     item at the same moment, one is kept as the main photo and the others
 *     are refused with `not_replaced`, their photos taken back.
 *
 * Everything is ItemImagesService.finalizePhoneUpload's: items:update, the
 * strict path shape (the mint's own, for this organization and this item),
 * the item, the rows read for this upload's names (a finalize sent again
 * after its photo was recorded answers that row again: never a second row),
 * one finalize per upload at a time, the web finalize's own check of the
 * stored photo (a refused photo is held or removed and the person reads the
 * same plain sentence as on the website), the thumbnail and the blur
 * placeholder made on the server, and the row and audit event the website
 * writes.
 *
 * The X-App-Version, X-App-Build and X-App-Update headers are read here for
 * COUNTING ONLY: written on the photo's audit event, never used to decide
 * anything (lib/app-version-headers.ts).
 *
 * Answers:
 *   200 `{ id, path, thumbPath, alreadyRecorded, replaced }`;
 *   400 `validation_error`: an id that is not a uuid, a body that is not
 *       JSON or not the shape above, or a photo the checks refused (the
 *       plain sentence the person reads);
 *   401 `unauthenticated`;
 *   403 `forbidden`: no items:update, or a path that is not this upload's;
 *   404 `not_found`: no such item in the caller's organization;
 *   409 `conflict`: the per-person limit (final), or, with `details.reason`
 *       `being_saved`, this upload being saved by another finalize (send it
 *       again shortly; also a Replace sent again before its first send has
 *       finished), or, with
 *       `details.reason` `not_replaced`, a Replace photo that was not made
 *       the main photo (another Replace of the item went ahead, or a step
 *       failed): nothing of it is kept, and sending it again will not help;
 *   500 `internal_error`, with a fixed sentence;
 *   503 `check_failed` from the API context gate: nothing ran.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await apiContextGate(req);
  if ('response' in gate) return gate.response;
  const ctx = gate.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: 'validation_error', message: 'That item id is not valid.' },
      { status: 400 },
    );
  }
  const itemId = id.toLowerCase();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = finalizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid request' },
      { status: 400 },
    );
  }

  try {
    const res = await new ItemImagesService(ctx).finalizePhoneUpload(itemId, {
      path: parsed.data.path,
      primary: parsed.data.primary ?? false,
      replacePrimary: parsed.data.replacePrimary ?? false,
      app: readAppVersionHeaders(req.headers),
    });
    // The photo (and, for Replace photo, the removal of the earlier one) is
    // written: the organization's order photo maps show it from the next read.
    expireOrdersPhotoMaps(ctx.organizationId, 'item_images.phone_finalize');
    return NextResponse.json(res);
  } catch (e) {
    // A refusal before anything was written (a bad request, no permission, no
    // such item) changes no photo. Anything else (a conflict that took its
    // photo back, a failed step) may have changed rows on the way.
    if (!(e instanceof ServiceError && PHOTO_UNTOUCHED_CODES.has(e.code))) {
      expireOrdersPhotoMaps(ctx.organizationId, 'item_images.phone_finalize');
    }
    return serviceErrorResponse(e, 'api.v1.items.images.finalize');
  }
}
