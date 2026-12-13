import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import { formatOrderNumber } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  RETURN_LINK_PER_IP_PER_HOUR,
  RETURN_LINK_PER_ORDER_PER_DAY,
  RETURN_LINK_PER_TOKEN_PER_HOUR,
  returnLinkIpBucketKey,
  returnLinkOrderBucketKey,
  returnLinkTokenBucketKey,
} from '@/lib/returns/public-limits';
import { sendReturnLinkEmail } from '@/server/email/return-update';
import { orderIdForAnyReturnToken, renewReturnLink } from '@/server/lib/order-secrets';

import { insertAuditRowReported } from './audit';

/**
 * "Email me a new link" (docket S24): the request made from the page that says
 * a return link is not active.
 *
 * The page's one answer is the same for every code (a code that is unknown, one
 * that is no longer live, one that is live, an order that cannot be emailed, a
 * limit reached for one order): this file's two halves are split so the route
 * can answer first.
 *
 *   requestAllowed: the per-address and per-code limits, fail-closed, the only
 *   answer that can differ (a refusal says "too many", whatever the code).
 *   processNewLinkRequest: everything that depends on the code, run after the
 *   answer is sent. It
 *     1. names the order the code belongs to (live or not); none: stop;
 *     2. counts the order's own requests (3 a day); over: stop, silently;
 *     3. stops unless the order was handed over, its returns module is on, its
 *        requester has not deleted the account and the order holds an address;
 *     4. asks for the new code (a code that is not live is replaced, once; a
 *        live one is answered unchanged) and emails it to the address the order
 *        already holds, and to no other;
 *     5. writes one audit row: the order, whether the code was replaced and
 *        whether the email went. Never the code, the address or a name.
 * Never throws; a failure is reported with its tag and nothing else.
 */

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

export type NewLinkAllowance = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export async function newLinkRequestAllowed(token: string, ip: string): Promise<NewLinkAllowance> {
  const [ipLimit, tokenLimit] = await Promise.all([
    checkRateLimit(returnLinkIpBucketKey(ip), RETURN_LINK_PER_IP_PER_HOUR, ONE_HOUR_MS, 'closed'),
    checkRateLimit(returnLinkTokenBucketKey(token), RETURN_LINK_PER_TOKEN_PER_HOUR, ONE_HOUR_MS, 'closed'),
  ]);
  const denied = !ipLimit.allowed ? ipLimit : !tokenLimit.allowed ? tokenLimit : null;
  if (!denied) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((denied.resetAt - Date.now()) / 1000)) };
}

interface OrderForLink {
  id: string;
  organization_id: string;
  status: string;
  requester_email: string | null;
  requester_name: string | null;
  requester_user_id: string | null;
  requester_deleted_at: string | null;
  order_number: number | null;
}

export async function processNewLinkRequest(
  admin: SupabaseClient,
  token: string,
  opts: { appUrl: string },
): Promise<void> {
  try {
    const orderId = await orderIdForAnyReturnToken(admin, token);
    if (!orderId) return;

    const perOrder = await checkRateLimit(
      returnLinkOrderBucketKey(orderId),
      RETURN_LINK_PER_ORDER_PER_DAY,
      ONE_DAY_MS,
      'closed',
    );
    if (!perOrder.allowed) return;

    const { data: row, error: rowErr } = await admin
      .from('order_requests')
      .select('id, organization_id, status, requester_email, requester_name, requester_user_id, requester_deleted_at, order_number')
      .eq('id', orderId)
      .maybeSingle();
    if (rowErr) {
      await reportError(new Error('new return link: order read failed'), {
        tag: 'returns.new_link.order_read',
        extra: { code: (rowErr as { code?: string }).code ?? null },
      });
      return;
    }
    const order = row as OrderForLink | null;
    if (!order) return;
    // Only an order that was handed over has a return page; the email goes to
    // the address the order holds, never one the request supplies.
    if (order.status !== 'completed' && order.status !== 'delivered') return;
    if (order.requester_deleted_at || !order.requester_email) return;

    const { data: mod, error: modErr } = await admin
      .from('organization_modules')
      .select('module_id')
      .eq('organization_id', order.organization_id)
      .eq('module_id', 'returns')
      .eq('enabled', true)
      .maybeSingle();
    if (modErr || !mod) return;

    const fresh = await renewReturnLink(admin, token);
    if (!fresh) return;

    const result = await sendReturnLinkEmail(admin, {
      to: order.requester_email,
      recipientName: order.requester_name,
      orderNumber: formatOrderNumber(order.order_number),
      isAccountHolder: Boolean(order.requester_user_id),
      token: fresh,
      appUrl: opts.appUrl,
    });

    await insertAuditRowReported({
      organization_id: order.organization_id,
      user_id: null,
      event: 'return.link_renewed',
      metadata: {
        entity_type: 'order',
        entity_id: order.id,
        replaced: fresh !== token,
        emailed: result.sent,
      },
    });
  } catch (e) {
    try {
      await reportError(e, { tag: 'returns.new_link' });
    } catch {
      /* reporting is itself best-effort */
    }
  }
}
