import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { exportRateLimited } from '@/lib/export-rate-limit';
import { createAdminClient } from '@/lib/supabase/admin';
import { isHandOverEntitled, readOrderSecrets } from '@/server/lib/order-secrets';
import { invalidPathIdResponse } from '@/server/lib/path-id';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A customer's signature is never kept by a shared or browser cache (review finding 7). */
const NO_STORE = { 'cache-control': 'private, no-store' } as const;

/**
 * Lazily returns the captured signature (data-URL PNG) for one order. The
 * order-detail page used to serialize this base64 blob into the RSC flight
 * payload on every render for manager/driver viewers, even though it's only
 * ever seen inside a closed-by-default dialog. Fetching it on dialog-open
 * keeps the blob out of the initial payload.
 *
 * Auth: the user-scoped client scopes the row to the caller's org, but that is
 * NOT sufficient on its own — `order_requests_select` is a MEMBER-level RLS
 * policy (is_org_member), so every role including viewer passes it. Without an
 * app-layer gate any member could enumerate order ids and harvest customers'
 * captured signature PNGs (PII). So the image goes to the audience of the
 * order page's View signature button: an order approver (effective
 * orders:approve, in ANY warehouse: the image changes nothing, so security
 * slice E's warehouse rule for the panel's steps does not apply to it; the
 * page keeps this read in the panel for an approver outside the order's
 * warehouse, lib/orders/actions-panel-reads) OR the order's assigned delivery
 * driver; everyone else 403s. The phone's View signature card reads the image
 * here too, so it answers the same people.
 * A shared export throttle matches the sibling order-document routes so the
 * endpoint can't be scripted to exfiltrate signatures in bulk.
 *
 * The phone reads it through the alias /api/v1/orders/[id]/signature (the
 * Vercel firewall bypass covers /api/v1*), since migration 0389; it used to
 * select the image straight from the table. Since 0414 the image lives only
 * in order_request_secrets (the order row's column is always null: 0414 moved
 * every stored image there and its trigger moves every new one), read with
 * the admin client after the gate.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  // A malformed id is a 400 before anything is read or spent (B63).
  const invalidId = invalidPathIdResponse(id, 'That order id is not valid.', NO_STORE);
  if (invalidId) return invalidId;

  const { data, error } = await ctx.supabase
    .from('order_requests')
    .select('assigned_delivery_user_id')
    .eq('organization_id', ctx.organizationId)
    .eq('id', id)
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  const row = data as { assigned_delivery_user_id: string | null } | null;

  // The View signature audience (header): can(orders:approve), in any
  // warehouse, OR the assigned driver (assigned_delivery_user_id is non-null
  // AND equals the caller; isHandOverEntitled in server/lib/order-secrets).
  if (!isHandOverEntitled(ctx, { assigned_delivery_user_id: row?.assigned_delivery_user_id ?? null })) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  // The throttle counts only reads the caller may make (a refused caller must
  // not spend the shared export budget or trip the abuse alert).
  const limited = await exportRateLimited(req, ctx.userId, ctx.organizationId);
  if (limited) return limited;
  if (!row) return NextResponse.json({ signatureDataUrl: null }, { headers: NO_STORE });

  // The side table (an order of this organization: the row above was read
  // with the caller's own client, scoped to ctx.organizationId). A failed side
  // read, or no service key, is no image (the dialog's empty state), never a
  // 500.
  let side: Awaited<ReturnType<typeof readOrderSecrets>>;
  try {
    side = await readOrderSecrets(createAdminClient(), id);
  } catch {
    side = { ok: false };
  }
  return NextResponse.json(
    { signatureDataUrl: side.ok ? (side.secrets?.signatureDataUrl ?? null) : null },
    { headers: NO_STORE },
  );
}
