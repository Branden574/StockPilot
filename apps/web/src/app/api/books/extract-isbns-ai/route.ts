import { NextResponse } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import {
  aiExtractIsbns,
  aiExtractIsbnsFromBuffer,
} from '@/lib/books/isbn-ai-extract';
import {
  detectFileKind,
  ISBN_FILE_WRONG_TYPE_MESSAGE,
  uploadKindsForIsbnFile,
} from '@/lib/books/isbn-extract';
import { isOfficeKind, withOfficeParseSlot } from '@/lib/books/office-parse-slot';
import { reportError } from '@/lib/error-reporter';
import { classifyAiError } from '@/lib/ai/errors';
import { checkRateLimit } from '@/lib/rate-limit';
import { answerModuleState } from '@/server/lib/api-error-response';
import {
  checkUploadBytes,
  UPLOAD_EMPTY_MESSAGE,
  UPLOAD_NOT_CHECKED_MESSAGE,
} from '@/server/security/upload-checks';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
} from '@/server/services/context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Multimodal Gemini calls on big PDFs can take 20-40s.
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * AI-augmented ISBN extraction. PDFs and images go straight to
 * Gemini's multimodal API, so scanned/image PDFs and photos of
 * order sheets get OCR'd and parsed in one call — no local OCR
 * dependency. Office docs and plain text are extracted to a string
 * locally first (cheaper) and run through the text-based path.
 */
export async function POST(req: Request) {
  const read = await apiReadContext(req, 'read');
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthorized' });

  // MED-20: module gate + permission gate.
  //
  // This endpoint burns the org's model quota and serverless time on a
  // multimodal call, and it was reachable by ANY authenticated member of ANY
  // org — including an org that does not have the AI module, and including a
  // viewer. Every other AI endpoint gates both (see
  // /api/v1/ai/identify-from-photo and /api/ai/chat); this one only had a rate
  // limit, which caps the blast radius per minute without deciding who is
  // allowed to fire at all.
  //
  // items:create is the right permission: the ONLY consumer of the extracted
  // ISBNs is the bulk book import, which asserts items:create itself
  // (BooksImportService.execute). A user who cannot create items has no reason
  // to extract an ISBN list.
  try {
    assertModuleEnabled(ctx, 'ai');
    assertPermission(ctx, 'items:create');
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'module_disabled') {
      return NextResponse.json({ error: 'module_disabled', message: e.message }, { status: 403 });
    }
    if (e instanceof ServiceError && e.code === 'forbidden') {
      return NextResponse.json({ error: 'forbidden', message: e.message }, { status: 403 });
    }
    // A module state that could not be read (docket S81); anything else is
    // thrown on, as before.
    return answerModuleState(e, 'books.extract-isbns-ai.module_state');
  }

  // Rate-limit the Gemini-backed extraction per user. Every other AI endpoint
  // (ai-chat, po-imports/scan, cycle-count ai-scan) caps this; without it a
  // single authed session can drain the shared Gemini quota + serverless time.
  const rl = await checkRateLimit(`ai-isbn-extract:${ctx.userId}`, 20, 60_000, 'closed');
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', message: 'Too many extractions. Try again shortly.' },
      { status: 429 },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      { error: 'validation_error', message: 'Expected multipart/form-data with a `file` field.' },
      { status: 400 },
    );
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: 'validation_error', message: 'Missing `file` field.' },
      { status: 400 },
    );
  }
  // An empty file: the one empty-file sentence of every upload path, and
  // nothing recorded (lab walk 6, W6-F1).
  if (file.size === 0) {
    return NextResponse.json(
      { error: 'validation_error', message: UPLOAD_EMPTY_MESSAGE },
      { status: 400 },
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      {
        error: 'validation_error',
        message: `File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max is 10 MB.`,
      },
      { status: 413 },
    );
  }

  const kind = detectFileKind(file.name, file.type || null);
  if (!kind) {
    return NextResponse.json(
      {
        error: 'validation_error',
        message:
          'Unsupported file type. Accepted: PDF, Word, Excel, CSV, TXT, and common images (PNG/JPG/WEBP/HEIC).',
      },
      { status: 400 },
    );
  }

  // Part 6: the bytes must be the kind the name claims, through the one
  // upload check, before any parser or model sees them (a refusal is
  // recorded as a security event in this organization). Outside the try
  // below: a refusal is the check's sentence, never a model error.
  const buffer = Buffer.from(await file.arrayBuffer());
  const checked = await checkUploadBytes(new Uint8Array(buffer), {
    surface: 'isbn_file',
    accept: uploadKindsForIsbnFile(kind),
    pdfHeader: 'in_first_kilobyte',
    organizationId: ctx.organizationId,
    headers: req.headers,
    wrongTypeMessage: ISBN_FILE_WRONG_TYPE_MESSAGE[kind],
  });
  if (!checked.ok) {
    return NextResponse.json({ error: 'validation_error', message: checked.message }, { status: 400 });
  }

  try {
    // PDFs (including scanned/image PDFs) and standalone images go
    // through Gemini's multimodal API — it does the OCR for us, no
    // tesseract dependency. Office docs and text get pre-extracted
    // locally to keep tokens cheap.
    if (kind === 'pdf' || kind === 'image') {
      // The type the BYTES are (part 6), never the client's word for it.
      const mime = checked.mime;
      // A failed model call is reported by the helper and answered as a
      // fixed note, never the vendor's text (S16 review).
      const result = await aiExtractIsbnsFromBuffer(buffer, mime, {
        organizationId: ctx.organizationId,
      });
      return NextResponse.json({
        ok: true,
        kind,
        isbns: result.isbns,
        totalFound: result.isbns.length,
        candidates: result.candidates,
        notes: result.notes,
        filename: file.name,
        path: 'multimodal',
      });
    }

    // One Word or Excel file parsed at a time on this instance (stage 6d).
    const parsed = isOfficeKind(kind)
      ? await withOfficeParseSlot(() => fileToText(buffer, kind))
      : { ran: true as const, value: await fileToText(buffer, kind) };
    if (!parsed.ran) {
      return NextResponse.json({ error: 'busy', message: UPLOAD_NOT_CHECKED_MESSAGE }, { status: 503 });
    }
    const result = await aiExtractIsbns(parsed.value, { organizationId: ctx.organizationId });
    return NextResponse.json({
      ok: true,
      kind,
      isbns: result.isbns,
      totalFound: result.isbns.length,
      candidates: result.candidates,
      notes: result.notes,
      filename: file.name,
      path: 'text',
    });
  } catch (err) {
    void reportError(err, {
      tag: 'books.extract-isbns-ai',
      organizationId: ctx.organizationId,
      extra: { filename: file.name, size: file.size, kind },
    });
    const classified = classifyAiError(err);
    return NextResponse.json(
      { error: classified.code, message: classified.userMessage },
      { status: classified.status },
    );
  }
}

async function fileToText(
  buffer: Buffer,
  kind: ReturnType<typeof detectFileKind>,
): Promise<string> {
  if (kind === 'docx') {
    const mod = await import('mammoth');
    const r = await mod.extractRawText({ buffer });
    return r.value ?? '';
  }
  if (kind === 'xlsx') {
    const { xlsxBufferToCsv } = await import('@/lib/xlsx-to-csv');
    return xlsxBufferToCsv(buffer);
  }
  // csv / txt fall through here.
  return buffer.toString('utf8');
}
