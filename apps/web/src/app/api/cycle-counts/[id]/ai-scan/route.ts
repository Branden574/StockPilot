import { GoogleGenerativeAI } from '@google/generative-ai';
import { NextResponse, type NextRequest } from 'next/server';

import { withApiContext } from '@/lib/auth/api-context';
import { env } from '@/lib/env';
import { claudeGenerateJsonString } from '@/lib/ai/claude';
import { resolveAiProvider } from '@/lib/ai/provider';
import {
  buildShelfScanPrompt,
  parseShelfScanResponse,
  SHELF_SCAN_RESPONSE_SCHEMA,
  type ShelfScanLineInput,
} from '@/lib/ai/shelf-scan';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  internalErrorResponse,
  unreadableRequestResponse,
  VISION_FAILED_MESSAGE,
} from '@/server/lib/api-error-response';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { checkUploadBytes } from '@/server/security/upload-checks';
import { scanStoredUploadLater } from '@/server/security/upload-scan';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * AI Shelf Scan v1 — POST endpoint.
 *
 * Flow:
 *   1. Auth + rate-limit gate.
 *   2. Validate cycle count belongs to caller's org and is in_progress
 *      (assertSessionAccess inside CycleCountsService throws otherwise).
 *   3. Load the books-only line set via getLineSetForAiScan.
 *   4. Read the multipart photo body (already compressed client-side
 *      to WebP master from `compressImageVariants` in apps/mobile).
 *   5. Upload the photo to the `cycle-count-scans` bucket — service
 *      role since the request was already authorized above.
 *   6. Call Gemini 2.0 Flash with the structured-output schema.
 *   7. Parse + filter the response (drops hallucinated SKUs).
 *   8. Persist a `cycle_count_ai_scans` row with the raw response.
 *   9. Return { scanId, photoSignedUrl, results } for the mobile
 *      review screen to render.
 */
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** Shelf scans one organization may run a day (F8.4); each is a paid vision call. */
const AI_SCANS_PER_ORG_PER_DAY = 200;
const AI_SCAN_ORG_LIMIT_MESSAGE =
  "Your organization has reached today's limit for AI shelf scans. Count by hand or try again tomorrow.";
const SIGNED_URL_TTL_SEC = 60 * 60; // photo URL only needs to live during the review session

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: cycleCountId } = await params;

  const ctx = await withApiContext(req);
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  // A malformed id is a 400 before anything is read with it (B63).
  const invalidId = invalidPathIdResponse(cycleCountId, 'That cycle count id is not valid.');
  if (invalidId) return invalidId;

  if (!env.GEMINI_API_KEY) {
    return NextResponse.json({ error: 'feature_unavailable' }, { status: 503 });
  }

  // 10 scans/min/user. Each scan involves multipart upload + Gemini
  // round-trip, so this is meaningfully tighter than the
  // identify-from-photo cap (30/min) — the realistic mobile capture
  // cadence on a shelf is one every ~5-10 seconds anyway.
  const rl = await checkRateLimit(`ai-shelf-scan:${ctx.userId}`, 10, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAt: rl.resetAt },
      { status: 429 },
    );
  }

  // Read multipart body. Only image/webp + image/jpeg accepted — the
  // mobile compress pipeline outputs WebP; the JPEG fallback covers
  // older devices where the canvas encode failed and the raw camera
  // file got uploaded.
  const contentType = req.headers.get('content-type') ?? '';
  if (!contentType.startsWith('multipart/form-data')) {
    return NextResponse.json(
      { error: 'expected multipart/form-data' },
      { status: 415 },
    );
  }
  let photoBlob: Blob;
  try {
    const form = await req.formData();
    const file = form.get('image');
    if (!(file instanceof Blob)) {
      return NextResponse.json({ error: 'image field is required' }, { status: 400 });
    }
    photoBlob = file;
  } catch {
    return unreadableRequestResponse();
  }
  if (photoBlob.size > PHOTO_MAX_BYTES) {
    return NextResponse.json(
      { error: `image too large (max ${PHOTO_MAX_BYTES} bytes)` },
      { status: 413 },
    );
  }
  const mimeType = photoBlob.type.startsWith('image/') ? photoBlob.type : 'image/jpeg';

  // Load the line set BEFORE uploading the photo + calling the vision model —
  // getLineSetForAiScan now runs the FULL pre-flight gate (module +
  // stock:adjust permission + warehouse scope + assignee lock + in_progress
  // status), so an unauthorized / non-assignee / closed-count request fails
  // fast without wasting a paid vision call or a storage write.
  const svc = new CycleCountsService(ctx);
  let lineSet: ShelfScanLineInput[];
  try {
    lineSet = await svc.getLineSetForAiScan(cycleCountId);
  } catch (e) {
    return serviceErrorResponse(e, 'cycle_counts.ai_scan', { organizationId: ctx.organizationId });
  }
  if (lineSet.length === 0) {
    return NextResponse.json(
      { error: 'no_books', message: 'This cycle count has no book lines to scan.' },
      { status: 422 },
    );
  }

  // Upload the photo to the cycle-count-scans bucket. Service role
  // because the photo path is org-scoped + the request was already
  // authorized via withApiContext. Path:
  //   {organization_id}/{cycle_count_id}/{uuid}.webp
  const admin = createAdminClient();
  const photoExt =
    mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : 'jpg';
  const photoStoragePath = `${ctx.organizationId}/${cycleCountId}/${crypto.randomUUID()}.${photoExt}`;
  const photoBytes = await photoBlob.arrayBuffer();

  // ═══ SNIFF BEFORE THE WRITE, AND BEFORE THE AI ═══
  //
  // `mimeType` above is the multipart part's declared Content-Type — the
  // client's word for it, exactly like the bucket's own allowed_mime_types
  // check. These bytes then do two things: they land in cycle-count-scans, and
  // they are base64'd to a vision model a few lines below.
  //
  // Because the bytes pass THROUGH this handler, the check goes here rather
  // than as the fetch-back-and-delete the attachment finalizes need. Nothing
  // unverified reaches storage at all, and — the point the upload-security
  // brief makes separately — nothing unverified reaches the AI provider.
  //
  // And whether anything is hiding after the end of the image. Cheap here
  // because the bytes are already in hand — no second read, no signed URL.
  // Both are the one upload check (part 6), which records a refusal as a
  // security event in this organization. The kinds are the bucket's pin
  // (cycle-count-scans: PNG, JPEG, WebP).
  const checkedPhoto = await checkUploadBytes(new Uint8Array(photoBytes), {
    surface: 'cycle_count_scan',
    accept: ['png', 'jpeg', 'webp'],
    organizationId: ctx.organizationId,
    headers: req.headers,
  });
  if (!checkedPhoto.ok) {
    return NextResponse.json(
      { error: 'invalid_image', message: checkedPhoto.message },
      { status: 422 },
    );
  }

  // Daily cap for the whole organization (F8.4): one person is bounded by the
  // per-minute limit above, but a team of counters can still pile on, and each
  // scan is a paid vision call. Counted here, after the count's own gate and
  // the photo check, so a refused or unreadable request never uses it, and
  // before anything is stored or sent to a model. Like the chat route's
  // organization cap it fails CLOSED: when the limiter cannot count, nothing
  // else bounds a day of paid scans (the per-person limit above is the same
  // limiter and passes with it), so the scan is answered as unavailable and
  // the limit sentence is never shown for a limit that was not reached.
  // Counting by hand is always possible.
  const orgRl = await checkRateLimit(
    `ai-shelf-scan-org:${ctx.organizationId}`,
    AI_SCANS_PER_ORG_PER_DAY,
    24 * 60 * 60 * 1000,
    'closed',
  );
  if (orgRl.failed) {
    return NextResponse.json({ error: 'feature_unavailable' }, { status: 503 });
  }
  if (!orgRl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited_org', message: AI_SCAN_ORG_LIMIT_MESSAGE, retryAt: orgRl.resetAt },
      { status: 429 },
    );
  }

  const { error: uploadErr } = await admin.storage
    .from('cycle-count-scans')
    .upload(photoStoragePath, photoBytes, {
      // The SNIFFED mime, never the declared one — the stored value is what
      // storage later serves this object as.
      contentType: checkedPhoto.mime,
      upsert: false,
    });
  if (uploadErr) {
    // Storage's text names the bucket and the path: reported, never answered.
    return internalErrorResponse(new Error(uploadErr.message), 'cycle_counts.ai_scan.storage', {
      organizationId: ctx.organizationId,
      status: 502,
      code: 'storage_failed',
      extra: { step: 'upload' },
    });
  }
  // The stored photo (the bytes the check passed above), sent to the
  // known-malware scanner after the response; record only (stage 6e-2).
  scanStoredUploadLater({
    store: admin.storage.from('cycle-count-scans'),
    path: photoStoragePath,
    sizeBytes: photoBytes.byteLength,
    surface: 'cycle_count_scan',
    organizationId: ctx.organizationId,
    headers: req.headers,
  });

  // Mint a signed URL the mobile client can use to render the photo
  // on the review screen. 1 hour TTL — review session is short and
  // the URL doesn't need to outlive it.
  const { data: signed, error: signErr } = await admin.storage
    .from('cycle-count-scans')
    .createSignedUrl(photoStoragePath, SIGNED_URL_TTL_SEC);
  if (signErr || !signed?.signedUrl) {
    await discardStoredPhoto(admin, photoStoragePath, false);
    return internalErrorResponse(
      new Error(signErr?.message ?? 'createSignedUrl answered no URL'),
      'cycle_counts.ai_scan.storage',
      {
        organizationId: ctx.organizationId,
        status: 502,
        code: 'storage_failed',
        extra: { step: 'sign' },
      },
    );
  }

  // Call the vision model. Structured-output schema enforces the response
  // shape; parseShelfScanResponse defensively filters anything that
  // sneaks past (hallucinated SKU, out-of-range confidence, etc).
  const base64 = Buffer.from(photoBytes).toString('base64');
  const prompt = buildShelfScanPrompt(lineSet);
  const useClaude = resolveAiProvider() === 'claude';
  const modelVersion = useClaude ? env.ANTHROPIC_MODEL : env.GEMINI_MODEL;

  let rawResponse: string;
  try {
    if (useClaude) {
      rawResponse = await claudeGenerateJsonString({
        prompt,
        media: [{ data: base64, mediaType: mimeType }],
        schema: SHELF_SCAN_RESPONSE_SCHEMA,
      });
    } else {
      const model = new GoogleGenerativeAI(env.GEMINI_API_KEY).getGenerativeModel({
        model: env.GEMINI_MODEL,
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: SHELF_SCAN_RESPONSE_SCHEMA,
        },
      });
      const result = await model.generateContent([
        { text: prompt },
        { inlineData: { data: base64, mimeType } },
      ]);
      rawResponse = result.response.text();
    }
  } catch (e) {
    await discardStoredPhoto(admin, photoStoragePath, false);
    // The vendor's text names the vendor, the model and its quota: reported.
    return internalErrorResponse(e, 'cycle_counts.ai_scan.vision', {
      organizationId: ctx.organizationId,
      status: 502,
      code: 'vision_failed',
      message: VISION_FAILED_MESSAGE,
      level: 'warning',
    });
  }

  const results = parseShelfScanResponse(rawResponse, lineSet);

  // Persist the audit row regardless of whether the user later
  // confirms — abandoned scans are useful signal for tuning.
  let scanId: string;
  try {
    const inserted = await svc.insertAiScan({
      cycleCountId,
      photoStoragePath,
      geminiResponse: safeJsonParse(rawResponse),
      modelVersion,
    });
    scanId = inserted.id;
  } catch (e) {
    // The row may have been written before the answer was lost: look first.
    await discardStoredPhoto(admin, photoStoragePath, true);
    return serviceErrorResponse(e, 'cycle_counts.ai_scan', { organizationId: ctx.organizationId });
  }

  return NextResponse.json({
    scanId,
    photoSignedUrl: signed.signedUrl,
    results,
  });
}


/**
 * A scan that fails after its photo was stored leaves nothing pointing at the
 * photo, so it is removed (best effort: a failed removal is reported and never
 * changes the answer). With `lookFirst`, a photo that a scan row already names
 * is kept, and so is one when the look itself fails.
 */
async function discardStoredPhoto(
  admin: ReturnType<typeof createAdminClient>,
  path: string,
  lookFirst: boolean,
): Promise<void> {
  try {
    if (lookFirst) {
      const { data, error } = await admin
        .from('cycle_count_ai_scans')
        .select('id')
        .eq('photo_storage_path', path)
        .maybeSingle();
      if (error || data) return;
    }
    const { error } = await admin.storage.from('cycle-count-scans').remove([path]);
    if (error) {
      void reportError(new Error(error.message), {
        tag: 'cycle_counts.ai_scan.storage',
        extra: { step: 'discard' },
      });
    }
  } catch (e) {
    void reportError(e instanceof Error ? e : new Error(String(e)), {
      tag: 'cycle_counts.ai_scan.storage',
      extra: { step: 'discard' },
    });
  }
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return { raw: s };
  }
}
