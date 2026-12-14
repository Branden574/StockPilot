import { NextResponse } from 'next/server';

import { lookupIsbn, normalizeIsbn } from '@/lib/books/lookup';
import { checkRateLimit } from '@/lib/rate-limit';
import { apiReadContext } from '@/server/lib/api-read-context';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';

// The model answer behind the lookup (used only when the four free sources
// find nothing, and never cached, so each miss costs again): a limit per
// member, and a cap per organization per day. A misses-only count: bulk import
// can look up a few hundred codes in one sitting, but only a miss reaches the
// model. Chat allows 1000 a day and the shelf scan 200.
const MODEL_PER_MEMBER = 10;
const MODEL_PER_MEMBER_WINDOW_MS = 60_000;
const MODEL_PER_ORG_PER_DAY = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ISBN lookup for a signed-in member. Resolves a raw ISBN to merged metadata across
 * Google Books, Open Library, and the Library of Congress. The
 * pipeline lives in lib/books/lookup.ts so the AI tools can call it
 * directly without an HTTP round trip.
 */
export async function GET(request: Request) {
  const read = await apiReadContext(request, 'read');
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(request, { error: 'unauthorized' });

  const { searchParams } = new URL(request.url);
  const raw = searchParams.get('isbn');
  if (!raw) {
    return NextResponse.json({ error: 'Missing isbn param' }, { status: 400 });
  }
  if (!normalizeIsbn(raw)) {
    return NextResponse.json({ error: 'Invalid ISBN format' }, { status: 400 });
  }
  // Fans out to 3 external book APIs: rate-limit per member (fail-CLOSED so a
  // DB outage can't unlock unlimited amplification).
  const rl = await checkRateLimit(`books-lookup:user:${ctx.userId}`, 30, 60_000, 'closed');
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 });
  }
  // Both limits are spent only when the free sources found nothing. When
  // either is reached the model is skipped and the answer is the free
  // sources' own (a miss reads as "No metadata found"), never an error.
  const merged = await lookupIsbn(raw, {
    allowModelFallback: async () => {
      const member = await checkRateLimit(
        `books-lookup-model:user:${ctx.userId}`,
        MODEL_PER_MEMBER,
        MODEL_PER_MEMBER_WINDOW_MS,
        'closed',
      );
      if (!member.allowed) return false;
      const org = await checkRateLimit(
        `books-lookup-model-org:${ctx.organizationId}`,
        MODEL_PER_ORG_PER_DAY,
        DAY_MS,
        'closed',
      );
      return org.allowed;
    },
  });
  if (!merged) {
    return NextResponse.json(
      { error: 'No metadata found for this ISBN' },
      { status: 404 },
    );
  }
  return NextResponse.json(merged);
}
