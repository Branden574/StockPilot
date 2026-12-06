import { notFound } from 'next/navigation';

import { formatOrderNumber } from '@stockpilot/core';

import { ExternalHeader, ExternalStatusCard } from '@/components/auth/external-shell';
import { SignatureCollector } from '@/components/orders/signature-collector';
import { alreadySignedMessage } from '@/lib/orders/sign-outcome';
import { createAdminClient } from '@/lib/supabase/admin';
import { ownAddressVerdict } from '@/server/lib/current-member';
import { resolveSignatureToken, SIGNATURE_TOKEN_RE } from '@/server/lib/order-secrets';
import {
  isActiveOrgMember,
  verifiedSessionUserIdWithoutRefresh,
} from '@/server/lib/sign-page-session';
// Liquid Glass for the pages people open from a link (stage 4:
// styles/liquid-glass/pages/links.css): every rule is scoped to the inert
// data-glass-page="links" root that this route's layout draws (ExternalShell glassPage="links") and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/links.css';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The root layout's title template adds " · StockPilot" (CONFLICTS D15).
export const metadata = {
  title: 'Sign for order',
  robots: { index: false, follow: false },
};

/**
 * Order summary surfaced to the public signature page. Stays minimal —
 * only enough context for the recipient to confirm "yes this is my
 * order" before signing. We deliberately do NOT expose internal IDs,
 * stock quantities, or warehouse staff names beyond what's needed for
 * confirmation.
 */
export interface OrderSignSummary {
  id: string;
  status: string;
  requesterName: string | null;
  requesterEmail: string | null;
  /**
   * Whether the requester hears about a hand-over made on their behalf (B98):
   * false for a requester who deleted their account (A3) or is no longer a
   * current member of the order's organization (docket S36), who are sent
   * nothing.
   */
  requesterNotified: boolean;
  fulfillmentType: 'pickup' | 'delivery';
  warehouseName: string | null;
  charterName: string | null;
  lines: Array<{
    itemName: string;
    quantityPicked: number;
    quantityRequested: number;
  }>;
}

export default async function OrderSignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!SIGNATURE_TOKEN_RE.test(token)) notFound();

  const admin = createAdminClient();

  // The same resolution as the POST route (migrations 0389 and 0392,
  // server/lib/order-secrets): a raw token from a QR or the panel's link
  // (sha256 of it is the order's column; 0392 hashed every older raw column
  // in place, so a QR printed before 0389 resolves the same way), or the
  // DIGEST every member can read. A digest opens the
  // page only for a signed-in member of the order's organization, verified
  // locally without refreshing the session (R1: this page cannot persist a
  // refresh); who may then hand the order over is decided by the POST route
  // handler. Every refusal is the one not-found an unknown token gets.
  const match = await resolveSignatureToken<{
    id: string;
    order_number: number | null;
    organization_id: string;
    status: string;
    requester_name: string | null;
    requester_email: string | null;
    requester_user_id: string | null;
    requester_deleted_at: string | null;
    fulfillment_type: 'pickup' | 'delivery';
    warehouse_id: string;
    delivery_charter_id: string | null;
    signature_token_expires_at: string | null;
    signed_at: string | null;
  }>(
    admin,
    token,
    'id, order_number, organization_id, status, requester_name, requester_email, requester_user_id, ' +
      'requester_deleted_at, fulfillment_type, warehouse_id, delivery_charter_id, ' +
      'signature_token_expires_at, signed_at',
  );
  if (!match) notFound();
  if (match.via === 'member') {
    const userId = await verifiedSessionUserIdWithoutRefresh();
    if (!userId || !(await isActiveOrgMember(admin, match.order.organization_id, userId))) {
      notFound();
    }
  }
  const order = match.order;

  const expired =
    order.signature_token_expires_at !== null &&
    new Date(order.signature_token_expires_at).getTime() < Date.now();
  const wrongStatus = !['staged_for_pickup', 'in_transit'].includes(order.status);
  const alreadySigned = order.signed_at !== null;

  if (expired || wrongStatus || alreadySigned) {
    return <InvalidPanel reason={alreadySigned ? 'already' : 'invalid'} status={order.status} />;
  }

  // Internal-user orders carry name/email in user_profiles, not on the
  // row — so when requester_user_id is set and the row columns are
  // blank, hydrate from the profile so the signature page can pre-fill.
  let resolvedRequesterName = order.requester_name;
  // The collector pre-fills the signer email with this, and the signer receipt
  // goes to whatever address is submitted. A requester who deleted their
  // account is never emailed again (A3), so their kept address is not offered
  // as the default (the person signing types their own).
  let resolvedRequesterEmail = order.requester_deleted_at ? null : order.requester_email;

  // B98: an order a member placed for themselves (no address recorded on it)
  // names them from their profile only while they are a current member of the
  // order's organization, the rule the sign route applies to every email
  // (resolveRequesterContact, docket S36). For someone who has left, been
  // removed or disabled, or whose membership could not be checked, the name
  // and email start blank: the person at the door types their own, and the
  // route would send no receipt to the former member's address anyway. Such a
  // requester is not told about the hand-over either, so the page does not
  // say they will be.
  const formerRequester =
    Boolean(order.requester_user_id) &&
    !order.requester_email &&
    !order.requester_deleted_at &&
    (await ownAddressVerdict(
      admin,
      { organizationId: order.organization_id, userId: order.requester_user_id },
      { tag: 'orders.sign_page.requester_member_check', extra: { orderId: order.id } },
    )) !== 'current';
  if (formerRequester) {
    resolvedRequesterName = null;
    resolvedRequesterEmail = null;
  } else if (order.requester_user_id && (!resolvedRequesterName || !resolvedRequesterEmail)) {
    const { data: profile } = await admin
      .from('user_profiles')
      .select('full_name, email')
      .eq('id', order.requester_user_id)
      .maybeSingle();
    const p = profile as { full_name?: string | null; email?: string | null } | null;
    if (!resolvedRequesterName && p?.full_name) resolvedRequesterName = p.full_name;
    if (!resolvedRequesterEmail && p?.email) resolvedRequesterEmail = p.email;
  }

  // Parallel: warehouse name + charter name + lines.
  const [whRes, charterRes, linesRes] = await Promise.all([
    admin.from('warehouses').select('name').eq('id', order.warehouse_id).maybeSingle(),
    order.delivery_charter_id
      ? admin.from('charters').select('name').eq('id', order.delivery_charter_id).maybeSingle()
      : Promise.resolve({ data: null }),
    admin
      .from('order_request_lines')
      .select(
        `quantity_picked, quantity_requested,
         item:inventory_items!item_id (name)`,
      )
      .eq('order_request_id', order.id),
  ]);

  type LineRow = {
    quantity_picked: number | null;
    quantity_requested: number;
    item: { name?: string } | { name?: string }[] | null;
  };
  const lines = ((linesRes.data ?? []) as LineRow[]).map((row) => {
    const itemField = row.item;
    const item = Array.isArray(itemField) ? (itemField[0] ?? null) : itemField;
    return {
      itemName: item?.name ?? '—',
      quantityPicked: Number(row.quantity_picked ?? 0),
      quantityRequested: Number(row.quantity_requested),
    };
  });

  const summary: OrderSignSummary = {
    id: order.id,
    status: order.status,
    requesterName: resolvedRequesterName,
    requesterEmail: resolvedRequesterEmail,
    requesterNotified: !formerRequester && !order.requester_deleted_at,
    fulfillmentType: order.fulfillment_type,
    warehouseName: (whRes.data as { name?: string } | null)?.name ?? null,
    charterName: (charterRes.data as { name?: string } | null)?.name ?? null,
    lines,
  };

  // The number the app, the emails and the print view use (L91); the short
  // id only for an order without one.
  const orderNumber = formatOrderNumber(order.order_number);
  const orderLabel = orderNumber
    ? `Order ${orderNumber}`
    : `Order #${summary.id.slice(0, 8).toUpperCase()}`;

  return (
    <div className="space-y-6">
      <ExternalHeader eyebrow="StockPilot" title="Sign for your order" description={orderLabel} />
      <SignatureCollector token={token} summary={summary} />
    </div>
  );
}

/**
 * Ambiguous-failure panel — we deliberately don't tell the signer which
 * check failed (expired vs wrong status vs invalid token) so a bad
 * actor probing tokens learns nothing from response variation. The
 * "already signed" branch is its own message because that's the only
 * benign case where the signer might rationally expect a different
 * outcome.
 */
function InvalidPanel({ reason, status }: { reason: 'invalid' | 'already'; status: string }) {
  return (
    <ExternalStatusCard
      eyebrow="StockPilot"
      title={reason === 'already' ? 'This order is already signed' : "We can't sign this order"}
      body={
        reason === 'already'
          ? alreadySignedMessage(status)
          : 'This link is invalid, expired, or the order is no longer awaiting a signature. If you think this is wrong, get in touch with the warehouse.'
      }
    />
  );
}
