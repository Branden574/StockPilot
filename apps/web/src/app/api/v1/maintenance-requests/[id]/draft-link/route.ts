import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { MaintenanceShareLinksService } from '@/server/services/maintenance-share-links';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The address is a credential: never stored by a browser or a proxy. */
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * The photos link for an email draft, asked for by the phone at the moment
 * the person opens the draft or copies its text (web: the same service call
 * through prepareMaintenanceDraftLinkAction). A POST, not a read: it may make
 * the request's live link when there is none
 * (MaintenanceShareLinksService.ensureDraftLink: reused as is, never rotated
 * or extended, never made again after a manager's revoke). `{ url: null }`
 * means the draft goes out with today's text. Response is `{ url, expiresAt }`
 * only — never a bare `token` field.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'validation_error', message: 'That request id is not valid.' }, { status: 400 });
  }

  try {
    const link = await new MaintenanceShareLinksService(ctx).ensureDraftLink(id);
    return NextResponse.json(
      link ? { url: link.url, expiresAt: link.expiresAt } : { url: null, expiresAt: null },
      { headers: NO_STORE },
    );
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.maintenance-requests.draft-link');
  }
}
