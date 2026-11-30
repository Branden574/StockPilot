import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';

import { withApiContext } from '@/lib/auth/api-context';
import { serviceErrorResponse } from '@/server/lib/service-error-response';
import { MaintenanceShareLinksService } from '@/server/services/maintenance-share-links';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The request's live share link, made when there is none
 * (MaintenanceShareLinksService.issueLink). Asking again hands back the SAME
 * URL: the link is reused, never rotated, so a URL already sent keeps
 * working. Only a live link this server cannot rebuild (made before
 * rebuildable links) is replaced here, as before.
 *
 * Response is deliberately `{ url, expiresAt }` ONLY — never the raw
 * `token` field MaintenanceShareLinksService.issueLink() also returns. The
 * url already embeds the token (`${APP_URL}/m/${token}`); echoing it back
 * a second time as a bare field would just be a second, easier-to-misuse
 * place for the credential to leak into logs/analytics that only meant to
 * capture "a url was returned".
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'validation_error', message: 'That request id is not valid.' }, { status: 400 });
  }

  try {
    const link = await new MaintenanceShareLinksService(ctx).issueLink(id);
    return NextResponse.json({ url: link.url, expiresAt: link.expiresAt });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.maintenance-requests.share-link.ensure');
  }
}

/** Revoke the request's live share link: it stops working everywhere,
 *  including in emails already sent. The next draft gets a new link.
 *  manage-only (service-enforced). */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withApiContext(req);
  if (!ctx) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'validation_error', message: 'That request id is not valid.' }, { status: 400 });
  }

  try {
    await new MaintenanceShareLinksService(ctx).revoke(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return serviceErrorResponse(e, 'api.v1.maintenance-requests.share-link.revoke');
  }
}
