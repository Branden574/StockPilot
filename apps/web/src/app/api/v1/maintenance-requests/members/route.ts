import { NextResponse, type NextRequest } from 'next/server';

import { can } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { reportError } from '@/lib/error-reporter';
import { fetchAcceptedMembers } from '@/server/lib/maintenance-members';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Roster for the mobile assign-owner picker — mirrors the web
 * AssignOwnerSelect's data source (fetchAcceptedMembers, lifted into
 * server/lib/maintenance-members.ts in this same task so the page and this
 * route share exactly ONE query).
 *
 * A STATIC `members` segment living alongside the DYNAMIC `[id]` segment at
 * the same directory level — the App Router always prefers the static
 * match for a literal `/maintenance-requests/members` request, so this
 * route is reached correctly and `[id]/route.ts` never sees "members" as an
 * id. It would fail that route's own uuid check regardless if it somehow
 * did.
 *
 * manage-gated directly here via `can()` (no service call —
 * fetchAcceptedMembers is a shared QUERY, not a service method), matching
 * the orders drivers-roster route's precedent
 * (api/v1/orders/[id]/drivers/route.ts): only a manage-holder may pull the
 * org roster to assign a local owner. Returns an ALLOW-LIST projection
 * only — userId + display name, never email/role/raw member row — so a
 * cross-org or over-privileged read here can leak at most a name.
 */
export async function GET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });
  if (!can(ctx, 'maintenance_requests:manage')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  try {
    const members = await fetchAcceptedMembers(ctx);
    return NextResponse.json({ members });
  } catch (e) {
    void reportError(e, { tag: 'api.v1.maintenance-requests.members' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
