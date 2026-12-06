import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { isUuid } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { checkRateLimit } from '@/lib/rate-limit';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The warehouse refusal's own text names the warehouse by its id; the phone
// shows what this route answers, so the answer is plain words with no id.
export const NOTE_WAREHOUSE_REFUSED_MESSAGE =
  "You don't have access to this warehouse, so you can't add a note to this count.";

// The same words and limit the web action says (addCycleCountNoteAction).
const bodySchema = z.object({
  text: z
    .string({ message: 'Write a note first.' })
    .trim()
    .min(1, 'Write a note first.')
    .max(1000, 'A note can be at most 1000 characters.'),
});

/**
 * POST /api/v1/cycle-counts/[id]/notes: the phone's "Add a note" on a
 * completed or canceled count. Body `{ text }`; answers `{ ok: true, notes }`,
 * the count's whole notes after the add (append-only, stamped by the server),
 * so the screen shows the new note without another read.
 *
 * The Bearer twin of addCycleCountNoteAction: everything lives in
 * CycleCountsService.addNote (module gate, stock:adjust, warehouse write
 * access, the count's read scope, the length limits, the audit row).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'invalid_id' }, { status: 400 });
  }

  const rl = await checkRateLimit(`cycle-count-note:${ctx.userId}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAt: rl.resetAt },
      {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) },
      },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'validation_error',
        message: parsed.error.issues[0]?.message ?? 'Write a note first.',
      },
      { status: 400 },
    );
  }

  try {
    const svc = new CycleCountsService(ctx);
    const result = await svc.addNote(id, parsed.data.text);
    return NextResponse.json({ ok: true, notes: result.notes });
  } catch (e) {
    // A refusal for where the member works (not the unreadable-access 503,
    // which serviceErrorResponse answers) says so in plain words, no id.
    if (e instanceof ForbiddenError && !e.accessUnreadable) {
      return NextResponse.json(
        { error: 'forbidden', message: NOTE_WAREHOUSE_REFUSED_MESSAGE },
        { status: 403 },
      );
    }
    return serviceErrorResponse(e, 'api.v1.cycle_counts.notes', {
      organizationId: ctx.organizationId,
    });
  }
}
