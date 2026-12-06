import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { isUuid } from '@stockpilot/core';

import { apiContextGate } from '@/server/lib/api-context-gate';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { ItemImagesService } from '@/server/services/item-images';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * The most a call may run, in seconds. The mint reads the item, asks the write
 * rule and signs one upload URL; it never reads the photo or writes a
 * thumbnail (the finalize does both). The phone waits 20 s for this answer
 * (api.ts's own limit), so 60 s is a ceiling it never reaches, kept equal to
 * the finalize's.
 */
export const maxDuration = 60;

const mintSchema = z.object({
  fileExt: z.string().trim().min(1).max(8),
});

/**
 * POST /api/v1/items/[id]/images/upload-url: the MINT step of an item photo
 * from the phone (stage 6c-1a). The phone PUTs the photo to the signed URL
 * this answers, then calls POST /api/v1/items/[id]/images (the finalize),
 * which is where the bytes are checked, the thumbnail is made and the row is
 * written. This route never sees the photo's bytes. Built on the maintenance
 * photo pair (maintenance-requests/[id]/attachments and its finalize).
 *
 * Body: `{ fileExt }`: jpg, jpeg, png or webp (the phone turns HEIC into
 * JPEG before it asks).
 *
 * The gate is ItemImagesService.createPhoneUploadUrl's: items:update (with
 * the organization's authenticator rule), then the item read in the caller's
 * organization under the caller's own session, before any storage call; then
 * a per-person limit. The path is the server's: `{org}/items/{item}/{uuid}.{ext}`.
 *
 * Answers:
 *   200 `{ path, signedUrl, token, contentType, maxBytes }`;
 *   400 `validation_error`: an id that is not a uuid, a body that is not
 *       JSON or not the shape above, an extension the finalize does not take;
 *   401 `unauthenticated`: no session, or one that still owes its
 *       authenticator code;
 *   403 `forbidden`: no items:update (or `details.reason` mfa_required);
 *   404 `not_found`: no such item in the caller's organization;
 *   409 `conflict`: the per-person limit (as the maintenance mint: 409, not 429);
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
  const parsed = mintSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Invalid request' },
      { status: 400 },
    );
  }

  try {
    const ticket = await new ItemImagesService(ctx).createPhoneUploadUrl(itemId, parsed.data.fileExt);
    // The answer carries a one-time upload token: never kept by a cache.
    return NextResponse.json(ticket, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.items.images.mint');
  }
}
