import 'server-only';

import {
  SUPPORT_CONCEPT_FROM,
  SUPPORT_TICKET_FROM,
  assertConceptEmailsEnabled,
  renderSupportReceivedEmailHtml,
  renderSupportResolvedEmailHtml,
  renderSupportTicketEmailHtml,
  supportReceivedSubject,
  supportResolvedSubject,
  supportTicketSubject,
} from '@/lib/email/es/families/support';
import { sendEmail } from '@/lib/email/resend';
import { reportError } from '@/lib/error-reporter';
import { SITE_URL, SUPPORT_EMAIL } from '@/lib/site';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  supportTicketOwner,
  supportTicketSubmitterAccountDeleted,
} from '@/server/lib/kept-address';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * Support tickets — public "report a problem" submissions + platform-admin
 * triage. The table (migration 0173) has RLS on with NO policies, so every
 * access here goes through the SERVICE-ROLE admin client; authorization is
 * enforced by the callers (public create is rate-limited in the action; triage
 * is isPlatformAdmin-gated). The DB is the source of truth — the notification
 * email is best-effort, so a bounced email never loses a ticket.
 */

export const TICKET_CATEGORIES = ['bug', 'billing', 'account', 'feature', 'other'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface SupportTicketRow {
  id: string;
  organizationId: string | null;
  submittedBy: string | null;
  name: string | null;
  email: string;
  category: TicketCategory;
  priority: TicketPriority;
  subject: string;
  message: string;
  status: TicketStatus;
  pageUrl: string | null;
  adminNotes: string | null;
  /** Storage key in the private support-attachments bucket (mig 0260). */
  attachmentPath: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface CreateSupportTicketInput {
  name?: string | null;
  email: string;
  category: TicketCategory;
  priority?: TicketPriority;
  subject: string;
  message: string;
  pageUrl?: string | null;
  userAgent?: string | null;
  /**
   * A ticket a member files in the app names both; a public one names
   * neither. Half a pair is refused (supportTicketOwner, server/lib/
   * kept-address.ts): the resolved notice reads "an organization and nobody"
   * as a member who deleted their account.
   */
  organizationId?: string | null;
  submittedBy?: string | null;
  /**
   * Storage key of an optional screenshot in the private support-attachments
   * bucket. Callers MUST have verified the `{submittedBy}/` prefix already
   * (the dashboard action does) — this layer just persists it.
   */
  attachmentPath?: string | null;
}

function mapRow(r: Record<string, unknown>): SupportTicketRow {
  return {
    id: r.id as string,
    organizationId: (r.organization_id as string | null) ?? null,
    submittedBy: (r.submitted_by as string | null) ?? null,
    name: (r.name as string | null) ?? null,
    email: r.email as string,
    category: r.category as TicketCategory,
    priority: r.priority as TicketPriority,
    subject: r.subject as string,
    message: r.message as string,
    status: r.status as TicketStatus,
    pageUrl: (r.page_url as string | null) ?? null,
    adminNotes: (r.admin_notes as string | null) ?? null,
    attachmentPath: (r.attachment_path as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    resolvedAt: (r.resolved_at as string | null) ?? null,
  };
}

export async function createSupportTicket(
  input: CreateSupportTicketInput,
): Promise<{ id: string }> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('support_tickets')
    .insert({
      // Both or neither, or this throws before anything is written.
      ...supportTicketOwner(input),
      name: input.name?.trim() || null,
      email: input.email.trim().toLowerCase(),
      category: input.category,
      priority: input.priority ?? 'normal',
      subject: input.subject.trim().slice(0, 200),
      message: input.message.trim().slice(0, 8000),
      page_url: input.pageUrl?.slice(0, 500) ?? null,
      user_agent: input.userAgent?.slice(0, 500) ?? null,
      attachment_path: input.attachmentPath ?? null,
    })
    .select('id')
    .single();
  if (error) throw new Error(`support_tickets insert: ${error.message}`);
  const id = (data as { id: string }).id;

  // Notify support — best-effort; the ticket row is already durable. Both
  // emails are kept alive past the response (lib/defer.ts keepAlive): a bare
  // `void` held nothing once the route answered, so a suspended instance
  // never sent them, and the submitter was told the ticket was received with
  // no email to support and no acknowledgment.
  keepAlive(
    notifySupport({ ...input, id }).catch((e) =>
      reportError(e, { tag: 'support-tickets.notify', extra: { id } }),
    ),
  );
  // Owner decision 2026-07-20: the support-received concept is LIVE — a
  // one-time acknowledgment to the submitter. Best-effort like the triage
  // notification.
  keepAlive(
    sendSubmitterAck({ ...input, id }).catch((e) =>
      reportError(e, { tag: 'support-tickets.ack', extra: { id } }),
    ),
  );
  return { id };
}

/** Human ticket reference for submitter-facing emails (never a raw UUID). */
function ticketRef(id: string): string {
  return `SUP-${id.slice(0, 8).toUpperCase()}`;
}

function firstNameOf(name: string | null | undefined): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

/** First-response expectation shown in the acknowledgment, per priority. */
const ACK_SLA: Record<TicketPriority, string> = {
  urgent: '4 business hours',
  high: '4 business hours',
  normal: '1 business day',
  low: '2 business days',
};

async function sendSubmitterAck(t: CreateSupportTicketInput & { id: string }): Promise<void> {
  assertConceptEmailsEnabled();
  const ref = ticketRef(t.id);
  const priority = t.priority ?? 'normal';
  const sla = ACK_SLA[priority];
  const submittedAt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  }).format(new Date());
  const subject = t.subject.trim().slice(0, 200);
  const html = renderSupportReceivedEmailHtml({
    firstName: firstNameOf(t.name),
    email: t.email,
    subject,
    ticketRef: ref,
    priority,
    submittedAt,
    sla,
    ticketUrl: `${SITE_URL}/dashboard/support`,
    supportUrl: `${SITE_URL}/dashboard/support`,
  });
  const text = [
    `We got your request — it's logged as ${ref}.`,
    '',
    `Subject: ${subject}`,
    `Priority: ${priority}`,
    `Typical first response: within ${sla}.`,
    '',
    `Track it: ${SITE_URL}/dashboard/support`,
    'Add screenshots or details any time by replying to this email.',
  ].join('\n');
  await sendEmail({
    to: t.email,
    subject: supportReceivedSubject(subject),
    html,
    text,
    from: SUPPORT_CONCEPT_FROM,
    // Replies must reach the MONITORED inbox — the registry's "replies
    // append to the ticket" routing, not the unmonitored sender address.
    replyTo: SUPPORT_EMAIL,
  });
}

async function notifySupport(t: CreateSupportTicketInput & { id: string }): Promise<void> {
  // Text part unchanged from the classic notification; the HTML moved to
  // the redesigned email system (lib/email/es/families/support.ts).
  const text = [
    `New support ticket — ${t.priority ?? 'normal'} priority · ${t.category}`,
    '',
    `From: ${t.name ?? '(no name)'} <${t.email}>`,
    `Subject: ${t.subject}`,
    t.pageUrl ? `Reported from: ${t.pageUrl}` : '',
    '',
    t.message,
    '',
    `Triage → ${SITE_URL}/dashboard/admin/support`,
  ]
    .filter(Boolean)
    .join('\n');
  const html = renderSupportTicketEmailHtml({
    name: t.name ?? null,
    email: t.email,
    category: t.category,
    priority: t.priority ?? 'normal',
    subject: t.subject,
    message: t.message,
    pageUrl: t.pageUrl ?? null,
    triageUrl: `${SITE_URL}/dashboard/admin/support`,
  });
  // Registry routing: sender is tickets@stockpilotusa.com and the
  // Reply-To is the CUSTOMER — a direct reply from the support inbox
  // starts the thread with the submitter.
  await sendEmail({
    to: SUPPORT_EMAIL,
    subject: supportTicketSubject(t.subject),
    text,
    html,
    from: SUPPORT_TICKET_FROM,
    replyTo: t.email,
  });
}

/** How many tickets the triage pages show: the newest 500. */
export const SUPPORT_TICKETS_LIMIT = 500;
/** How many of their own tickets a member's Support page shows: the newest 50. */
export const MY_TICKETS_LIMIT = 50;

/**
 * The newest tickets for triage. Reads ONE row past SUPPORT_TICKETS_LIMIT, so
 * a page can tell a list that was cut from one that holds exactly the limit:
 * more rows than the limit means there are more. The page shows only the
 * first SUPPORT_TICKETS_LIMIT and says the list was cut.
 */
export async function listSupportTickets(opts?: {
  status?: TicketStatus;
}): Promise<SupportTicketRow[]> {
  const admin = createAdminClient();
  let q = admin
    .from('support_tickets')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(SUPPORT_TICKETS_LIMIT + 1);
  if (opts?.status) q = q.eq('status', opts.status);
  const { data, error } = await q;
  if (error) throw new Error(`support_tickets list: ${error.message}`);
  return (data ?? []).map((r) => mapRow(r as Record<string, unknown>));
}

/**
 * The tickets ONE user submitted from ONE workspace — powers the
 * "My submissions" list on /dashboard/support. Service-role read (RLS has no
 * policies), so BOTH filters are mandatory and must come from the server
 * session, never the client. Reads ONE row past MY_TICKETS_LIMIT, as
 * listSupportTickets does, so the page can say when the list was cut.
 */
export async function listMyTickets(opts: {
  userId: string;
  organizationId: string;
}): Promise<SupportTicketRow[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('support_tickets')
    .select('*')
    .eq('submitted_by', opts.userId)
    .eq('organization_id', opts.organizationId)
    .order('created_at', { ascending: false })
    .limit(MY_TICKETS_LIMIT + 1);
  if (error) throw new Error(`support_tickets listMyTickets: ${error.message}`);
  return (data ?? []).map((r) => mapRow(r as Record<string, unknown>));
}

/**
 * Short-lived (1 h) signed URLs for ticket screenshots in the private
 * support-attachments bucket, batched in ONE storage call. Service-role —
 * callers must already be behind a platform-admin gate. Best-effort: missing
 * objects are simply absent from the result, never thrown.
 */
export async function createAttachmentSignedUrls(paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const admin = createAdminClient();
  // sign-bound: one path a ticket, and the one caller (the platform support
  // page) passes the tickets listSupportTickets reads, at most 500.
  const { data, error } = await admin.storage
    .from('support-attachments')
    .createSignedUrls(paths, 60 * 60);
  if (error) {
    void reportError(error, { tag: 'support-tickets.signed-urls' });
    return {};
  }
  const byPath: Record<string, string> = {};
  for (const row of data ?? []) {
    if (row.path && row.signedUrl && !row.error) byPath[row.path] = row.signedUrl;
  }
  return byPath;
}

export async function updateSupportTicket(
  id: string,
  patch: { status?: TicketStatus; priority?: TicketPriority; adminNotes?: string | null },
): Promise<void> {
  const admin = createAdminClient();
  // Prior state decides whether this update CROSSES into resolved — the
  // submitter gets the resolution notice at most once per crossing (a
  // re-save while already resolved must not resend it).
  const { data: before, error: readErr } = await admin
    .from('support_tickets')
    .select('status, email, name, subject, organization_id, submitted_by')
    .eq('id', id)
    .maybeSingle();
  if (readErr) throw new Error(`support_tickets read: ${readErr.message}`);
  if (!before) throw new Error('support_tickets update: ticket not found');

  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.status) {
    upd.status = patch.status;
    upd.resolved_at =
      patch.status === 'resolved' || patch.status === 'closed' ? new Date().toISOString() : null;
  }
  if (patch.priority) upd.priority = patch.priority;
  if (patch.adminNotes !== undefined) upd.admin_notes = patch.adminNotes?.trim() || null;

  const { error } = await admin.from('support_tickets').update(upd).eq('id', id);
  if (error) throw new Error(`support_tickets update: ${error.message}`);

  // Owner decision 2026-07-20: the support-resolved concept is LIVE.
  // Fires only on the open/in_progress -> resolved crossing; best-effort.
  const b = before as {
    status: TicketStatus;
    email: string;
    name: string | null;
    subject: string;
    organization_id: string | null;
    submitted_by: string | null;
  };
  // B23: never to the kept address of a member who deleted their account
  // (A3); server/lib/kept-address.ts says how that is known.
  if (
    patch.status === 'resolved' &&
    b.status !== 'resolved' &&
    b.status !== 'closed' &&
    !supportTicketSubmitterAccountDeleted(b)
  ) {
    // Kept alive past the response, like the two emails above.
    keepAlive(
      sendResolvedNotice(id, b).catch((e) =>
        reportError(e, { tag: 'support-tickets.resolved', extra: { id } }),
      ),
    );
  }
}

async function sendResolvedNotice(
  id: string,
  t: { email: string; name: string | null; subject: string },
): Promise<void> {
  assertConceptEmailsEnabled();
  const ref = ticketRef(id);
  const now = new Date();
  const closedOn = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'America/Los_Angeles',
  }).format(now);
  const resolvedLine = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'America/Los_Angeles',
  }).format(now);
  const subject = t.subject.trim();
  // Headline summary stays short; the full subject rides the detail row.
  const summary = subject.length > 48 ? `${subject.slice(0, 45).trimEnd()}…` : subject;
  const reopenWindow = '7 days';
  const html = renderSupportResolvedEmailHtml({
    firstName: firstNameOf(t.name),
    email: t.email,
    subject,
    summary,
    ticketRef: ref,
    closedOn,
    resolvedLine,
    reopenWindow,
    // adminNotes is an INTERNAL field — never forwarded to the submitter.
    resolutionNote: 'the team has resolved this ticket — thanks for the report.',
    resolutionUrl: `${SITE_URL}/dashboard/support`,
    supportUrl: `${SITE_URL}/dashboard/support`,
  });
  const text = [
    `${ref} is resolved — thanks for the report.`,
    '',
    `Subject: ${subject}`,
    `Resolved: ${resolvedLine}`,
    '',
    `Still seeing it? Reply within ${reopenWindow} and the ticket reopens with full history.`,
    `Ticket history: ${SITE_URL}/dashboard/support`,
  ].join('\n');
  await sendEmail({
    to: t.email,
    subject: supportResolvedSubject(subject),
    html,
    text,
    from: SUPPORT_CONCEPT_FROM,
    replyTo: SUPPORT_EMAIL,
  });
}

/**
 * A support screenshot that could not be read at its finalize (part 6). Kept
 * at the end of the file: kept-address-senders.guard.test.ts pins line numbers
 * above.
 */
export const SUPPORT_SCREENSHOT_UNREADABLE_MESSAGE =
  'Your screenshot could not be read. Attach it again and send.';

/**
 * Kept at the end of this file: kept-address-senders.guard.test.ts pins line
 * numbers above.
 *
 * How many tickets there are in all, and how many of them are open or in
 * progress: the header of a triage page whose list was cut at
 * SUPPORT_TICKETS_LIMIT (B55). Two counts and no rows. A count that fails or
 * comes back without a number is thrown, as the list's own failure is: the
 * header never prints a number it does not have.
 */
export async function countSupportTickets(): Promise<{ total: number; open: number }> {
  const admin = createAdminClient();
  const [all, open] = await Promise.all([
    admin.from('support_tickets').select('id', { count: 'exact', head: true }),
    admin
      .from('support_tickets')
      .select('id', { count: 'exact', head: true })
      .in('status', ['open', 'in_progress']),
  ]);
  for (const read of [all, open]) {
    if (read.error) throw new Error(`support_tickets count: ${read.error.message}`);
    if (typeof read.count !== 'number') throw new Error('support_tickets count: no number');
  }
  return { total: all.count as number, open: open.count as number };
}
