import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import { assertEmailWeight } from '@/lib/email/es/components';
import {
  FULFILLMENT_ORDERS_FROM,
  buildPrefEmailDelivery,
  renderReturnLinkEmail,
  renderReturnUpdateEmail,
  type ReturnUpdateEvent,
} from '@/lib/email/es/families/fulfillment';
import { sendEmail } from '@/lib/email/resend';
import { normalizeUnsubscribeEmail } from '@/lib/email/unsubscribe';
import { reportError } from '@/lib/error-reporter';

/**
 * The requester's return update email (returns RX-1, plan 3.6.8): one email
 * per event for an email-only or B2B portal requester of a requester-sourced
 * RMA. RX-2 adds the exchange's events (approved, changed, cancelled) and the
 * replacement order's reworded edges (server/email/replacement-update.ts). The caller emits it only after the RPC answered `changed: true`, so a
 * replay never sends twice; a crash between commit and send loses that one
 * email (best-effort, never a duplicate).
 *
 * A PUBLIC (account-less) requester who recorded a one-click opt-out
 * (public_email_unsubscribes, 0222) gets nothing; an unreadable list counts
 * as opted out (the return prompt's fail-closed posture). Account holders
 * manage this through their notification settings, and the footer links
 * there. Never throws.
 */
export type ReturnUpdateEmailEvent = ReturnUpdateEvent;

export type ReturnUpdateEmailResult =
  | { sent: true }
  | { sent: false; reason: 'suppressed' | 'send_failed' };

export async function sendReturnUpdateEmail(
  admin: SupabaseClient,
  args: {
    event: ReturnUpdateEvent;
    to: string;
    recipientName: string | null;
    returnNumber: string | null;
    orderNumber: string | null;
    isAccountHolder: boolean;
    viewUrl: string | null;
    appUrl: string;
    /** The button's words when not "View your return" (RX-2 exchange complete). */
    ctaLabel?: string | null;
  },
): Promise<ReturnUpdateEmailResult> {
  try {
    if (!args.isAccountHolder && (await isPublicAddressUnsubscribed(admin, args.to))) {
      return { sent: false, reason: 'suppressed' };
    }
    const base = args.appUrl.replace(/\/+$/, '');
    const delivery = buildPrefEmailDelivery({
      appUrl: base,
      recipientEmail: args.to,
      isAccountHolder: args.isAccountHolder,
    });
    const rendered = renderReturnUpdateEmail({
      event: args.event,
      returnNumber: args.returnNumber,
      orderNumber: args.orderNumber,
      recipientFirstName: args.recipientName,
      recipientEmail: args.to,
      viewUrl: args.viewUrl,
      ctaLabel: args.ctaLabel ?? null,
      urls: delivery.urls,
    });
    assertEmailWeight(rendered.html);
    await sendEmail({
      to: args.to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      from: FULFILLMENT_ORDERS_FROM,
      headers: delivery.headers,
    });
    return { sent: true };
  } catch (e) {
    try {
      await reportError(e, { tag: 'returns.update_email.send', extra: { event: args.event } });
    } catch {
      /* reporting is itself best-effort */
    }
    return { sent: false, reason: 'send_failed' };
  }
}

/**
 * The new return link a requester asked for (docket S24): one email to the
 * address the order holds, with the same suppression as every other return
 * email (a recorded public opt-out gets nothing; an unreadable list counts as
 * opted out). The link is built here from the code it is handed; nothing but
 * the code's own page is in it. Never throws.
 */
export async function sendReturnLinkEmail(
  admin: SupabaseClient,
  args: {
    to: string;
    recipientName: string | null;
    orderNumber: string | null;
    isAccountHolder: boolean;
    token: string;
    appUrl: string;
  },
): Promise<ReturnUpdateEmailResult> {
  try {
    if (!args.isAccountHolder && (await isPublicAddressUnsubscribed(admin, args.to))) {
      return { sent: false, reason: 'suppressed' };
    }
    const base = args.appUrl.replace(/\/+$/, '');
    const delivery = buildPrefEmailDelivery({
      appUrl: base,
      recipientEmail: args.to,
      isAccountHolder: args.isAccountHolder,
    });
    const rendered = renderReturnLinkEmail({
      orderNumber: args.orderNumber,
      recipientFirstName: args.recipientName,
      recipientEmail: args.to,
      linkUrl: `${base}/returns/request/${args.token}`,
      urls: delivery.urls,
    });
    assertEmailWeight(rendered.html);
    await sendEmail({
      to: args.to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      from: FULFILLMENT_ORDERS_FROM,
      headers: delivery.headers,
    });
    return { sent: true };
  } catch (e) {
    try {
      // The error only: the report carries no address and no code.
      await reportError(e, { tag: 'returns.link_email.send' });
    } catch {
      /* reporting is itself best-effort */
    }
    return { sent: false, reason: 'send_failed' };
  }
}

async function isPublicAddressUnsubscribed(admin: SupabaseClient, email: string): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from('public_email_unsubscribes')
      .select('email')
      .eq('email', normalizeUnsubscribeEmail(email))
      .maybeSingle();
    if (error) return true;
    return data != null;
  } catch {
    return true;
  }
}
