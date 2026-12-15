import { NextResponse, type NextRequest } from 'next/server';

import { apiReadContext } from '@/server/lib/api-read-context';
import { reportError } from '@/lib/error-reporter';
import { fetchOrderDrivers } from '@/server/lib/order-drivers';

import { can } from '@stockpilot/core';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Candidate drivers for the assign-delivery step (mobile parity for the web
 * AssignDeliveryDialog) — the members assign_order_delivery accepts
 * (server/lib/order-drivers.ts, the same list the web order page offers).
 * Gated on `orders:assign_delivery`, the same permission the assign action
 * enforces, so only assigners see the roster. Returns name/email only
 * (already member-readable via RLS).
 */
export async function GET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) return signedOutAnswer(req, { error: 'unauthenticated' });
  if (!can(ctx, 'orders:assign_delivery')) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  try {
    const { drivers: offered, failed } = await fetchOrderDrivers(ctx.supabase, ctx.organizationId);
    if (failed) return NextResponse.json({ error: 'internal_error' }, { status: 500 });
    const drivers = offered
      .map((d) => ({ id: d.userId, name: d.fullName?.trim() || d.email, email: d.email }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({ drivers });
  } catch (e) {
    void reportError(e, { tag: 'api.v1.orders.drivers' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
