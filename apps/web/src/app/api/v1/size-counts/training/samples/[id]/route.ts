import { NextResponse, type NextRequest } from 'next/server';

import { isUuid } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { SizeCountsService } from '@/server/services/size-counts';
import { sizeCountError } from '../../../route';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Delete one training sample (row + storage object). Manager-gated. */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'invalid_id' }, { status: 400 });
  }
  try {
    const svc = new SizeCountsService(ctx);
    await svc.deleteTrainingSample(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return sizeCountError(e);
  }
}
