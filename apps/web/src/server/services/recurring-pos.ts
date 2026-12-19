import 'server-only';

import { z } from 'zod';

import { formatLimit, MAX_PO_LINES, nextRunAt, type RecurringCadence } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';

import { assertModuleEnabled, assertPermission, ServiceError, type ServiceContext } from './context';
import { shouldAutoSend } from './auto-reorder';
import { PurchaseOrdersService, refusedDestination } from './purchase-orders';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { whereOrderableItem } from './lib/orderable-items';
import { fetchAllRowsKeyset } from './lib/keyset-rows';
import { fetchAllRows, PAGE_SIZE } from './lib/paginate';
import { audit, insertAuditRowReported } from './audit';

// ── Zod schema ──────────────────────────────────────────────────────────────

const lineItemSchema = z.object({
  itemId: z.string().uuid(),
  quantityOrdered: z.coerce.number().positive(),
  unitCost: z.coerce.number().nonnegative(),
});

export const recurringTemplateSchema = z.object({
  name: z.string().min(1).max(255),
  supplierId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().nullable().optional(),
  cadence: z.enum(['weekly', 'biweekly', 'monthly', 'quarterly', 'custom']),
  customDays: z.number().int().min(1).max(365).nullable().optional(),
  sendMode: z.enum(['draft', 'send']).default('draft'),
  maxAutoSendCents: z.number().nonnegative().nullable().optional(),
  lineItems: z
    .array(lineItemSchema)
    .min(1, 'Add at least one line item')
    .max(MAX_PO_LINES, `A recurring order can have at most ${formatLimit(MAX_PO_LINES)} lines.`),
  notes: z.string().max(2000).nullable().optional(),
  enabled: z.boolean().optional(),
});

export type RecurringTemplateInput = z.infer<typeof recurringTemplateSchema>;

/** Why an item can never go on a purchase order (0366
 *  po_line_items_not_orderable, the rule save_purchase_order_draft applies). */
type NotOrderableReason = 'po_line_deleted' | 'po_line_bundle';

/** What one cron run did for one organization. */
export interface RecurringRunSummary {
  created: number;
  sent: number;
  heldForReview: number;
  failures: number;
  /** Template lines left off because their item was deleted or is a kit's
   *  pre-assembled stock (neither can go on a PO). */
  linesLeftOff: number;
  /** Names of the templates that left off at least one line, in run order. */
  templatesWithLinesLeftOff: string[];
  /** Names of the templates that created nothing because not one of their
   *  lines could be ordered (also counted in `failures`). */
  templatesWithNothingOrderable: string[];
  /**
   * The templates whose purchase order the save refused or could not make
   * (also counted in `failures`), in run order, each with why in words a
   * person can act on (skippedTemplateReason). The cron tells the
   * organization's owners and admins and each template's creator
   * (recurringRunNotice); the run also reports and audits each one.
   */
  templatesSkipped: RecurringSkippedTemplate[];
  /**
   * Names of the send-mode templates whose purchase order was created (a
   * draft, counted in `created`) and then could not be marked as ordered
   * (also counted in `failures`), in run order. The notice said only
   * "created" (slice 8 review).
   */
  templatesSendFailed: string[];
}

/** One template the run created no purchase order for, and why. */
export interface RecurringSkippedTemplate {
  templateId: string;
  name: string;
  /** Whole sentences, ending in what to do (or that it runs again). */
  reason: string;
  /** recurring_po_templates.created_by; null when the record names nobody. */
  createdBy: string | null;
}

/**
 * Where a template is fixed, said in the notification: templates are edited
 * on the web only (the phone's Recurring POs can pause, resume or delete
 * them), on the page the sidebar calls Recurring POs.
 */
const EDIT_TEMPLATE_DESTINATION =
  'On the web, open Recurring POs, edit the template and choose another destination.';

/**
 * Why a template's purchase order was not made, from what its save threw.
 *
 * A destination deleted after the template was saved, or one linked to no
 * warehouse (the purchase order save refuses both, refusedDestination), is
 * said in the template's words, by name, with where to fix it: the save's own
 * message for the second ("That destination location ... Pick a
 * warehouse-backed location.") points at a form the reader is not on. Any
 * other refusal (a ServiceError the app wrote: a destination the run may not
 * write to, a supplier not found, a line the database refuses) is the save's
 * own message, which names the problem. Anything else is an unexpected error:
 * its text can carry database detail, so it is never shown, only reported
 * (`refusal: 'unexpected'`).
 */
export function skippedTemplateReason(e: unknown): { reason: string; refusal: string } {
  const refused = refusedDestination(e);
  if (refused) {
    const subject = refused.locationName ? `Its destination, "${refused.locationName}",` : 'Its destination';
    return refused.why === 'deleted'
      ? { reason: `${subject} was deleted. ${EDIT_TEMPLATE_DESTINATION}`, refusal: 'destination_deleted' }
      : {
          reason: `${subject} isn't linked to a warehouse. ${EDIT_TEMPLATE_DESTINATION}`,
          refusal: 'destination_no_warehouse',
        };
  }
  if (e instanceof ServiceError && e.code !== 'internal_error') {
    const message = e.message.trim();
    return { reason: /[.!?]$/.test(message) ? message : `${message}.`, refusal: e.code };
  }
  return { reason: 'An unexpected error stopped it. It runs again on its next date.', refusal: 'unexpected' };
}

/** At most this many template names are spelled out in a notification. */
const NOTICE_MAX_NAMES = 3;

function namesForNotice(names: string[]): string {
  const quoted = names.slice(0, NOTICE_MAX_NAMES).map((n) => `"${n}"`);
  const more = names.length - quoted.length;
  if (more > 0) quoted.push(`${more} more`);
  if (quoted.length === 1) return quoted[0] as string;
  return `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

/**
 * The admins' notification for one organization's cron run, or null when
 * there is nothing to tell. Before, admins heard only when a PO was created,
 * so a template whose lines were left off (deleted items, kit stock) ordered
 * less than it says every period with no word to anyone, and one with
 * nothing orderable left created nothing and notified nobody.
 *
 * `recipientId`: the notice for that person. The skipped templates they
 * created are named first, every one of them, then the others up to the
 * usual three; without it, the first three in run order. A template's creator
 * is told because of their template, and was told "1 more template" without
 * its name when it came fourth (slice 8 review).
 *
 * The title says it needs attention whenever a template created nothing or
 * its purchase order could not be marked as ordered, even beside others that
 * ran.
 *
 * It names the controls the reader uses (B64): Mark as ordered, the draft
 * page's button, on the web (the phone shows a draft read-only); Edit, in
 * Recurring POs on the web (the phone's Recurring POs can turn a template off
 * or delete it, but not edit it). And it says what the run did: it marks a
 * purchase order as ordered, the change Mark as ordered makes, and sends
 * nothing to a supplier (B105; it said "sent").
 */
export function recurringRunNotice(
  summary: RecurringRunSummary,
  opts: { recipientId?: string | null } = {},
): { title: string; body: string } | null {
  const leftOff = summary.linesLeftOff > 0;
  const skipped = summary.templatesSkipped;
  const sendFailed = summary.templatesSendFailed;
  if (summary.created === 0 && !leftOff && skipped.length === 0) return null;

  const parts: string[] = [];
  if (summary.created > 0) {
    const sentPart = summary.sent > 0 ? `, ${summary.sent} marked as ordered` : '';
    const heldPart = summary.heldForReview > 0 ? `, ${summary.heldForReview} held for review` : '';
    parts.push(
      `Recurring purchase orders created ${summary.created} purchase order${
        summary.created === 1 ? '' : 's'
      }${sentPart}${heldPart}.`,
    );
  }
  if (leftOff) {
    const n = summary.linesLeftOff;
    const names = summary.templatesWithLinesLeftOff;
    parts.push(
      `${n} template line${n === 1 ? ' was' : 's were'} left off (${namesForNotice(names)}) because the item was deleted or is a pre-assembled kit, which is never ordered. On the web, open Recurring POs and edit the template${
        names.length === 1 ? '' : 's'
      } to remove ${n === 1 ? 'it' : 'them'}.`,
    );
  }
  const idle = summary.templatesWithNothingOrderable;
  if (idle.length > 0) {
    const one = idle.length === 1;
    parts.push(
      `${namesForNotice(idle)} created no purchase order: none of ${
        one ? 'its' : 'their'
      } items can be ordered any more. In Recurring POs, edit ${one ? 'it' : 'them'} on the web or turn ${
        one ? 'it' : 'them'
      } off.`,
    );
  }
  // A send-mode template whose purchase order exists as a draft because
  // marking it as ordered failed (the draft stays; someone marks it as
  // ordered on the web).
  if (sendFailed.length > 0) {
    parts.push(
      sendFailed.length === 1
        ? `${namesForNotice(sendFailed)} created its purchase order as a draft, but it could not be marked as ordered. Open it in Purchase orders on the web and select Mark as ordered.`
        : `${namesForNotice(sendFailed)} created their purchase orders as drafts, but they could not be marked as ordered. Open each in Purchase orders on the web and select Mark as ordered.`,
    );
  }
  // A template whose purchase order the save refused or could not make
  // (until 2026-10-11 only counted, so a refusal told nobody anything). The
  // recipient's own templates first, all of them.
  const recipientId = opts.recipientId ?? null;
  const mine = recipientId ? skipped.filter((s) => s.createdBy === recipientId) : [];
  const others = recipientId ? skipped.filter((s) => s.createdBy !== recipientId) : skipped;
  const named = [...mine, ...others.slice(0, Math.max(0, NOTICE_MAX_NAMES - mine.length))];
  for (const s of named) {
    parts.push(`"${s.name}" created no purchase order. ${s.reason}`);
  }
  const moreSkipped = skipped.length - named.length;
  if (moreSkipped > 0) {
    parts.push(`${moreSkipped} more template${moreSkipped === 1 ? '' : 's'} created no purchase order.`);
  }
  const needsAttention =
    summary.created === 0 ||
    skipped.length > 0 ||
    summary.templatesWithNothingOrderable.length > 0 ||
    sendFailed.length > 0;
  return {
    title: needsAttention ? 'Recurring purchase orders need attention' : 'Recurring purchase orders ran',
    body: parts.join(' '),
  };
}

// ── Service ─────────────────────────────────────────────────────────────────

export class RecurringPoTemplatesService {
  constructor(private readonly ctx: ServiceContext) {}

  // ── list ──────────────────────────────────────────────────────────────────

  async list() {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    // A template is a standing purchase order, so it is held to the rule a
    // purchase order is written under: View purchase orders too (the template
    // policies require it), asked first in the permission's words.
    assertPermission(this.ctx, 'purchase_orders:read');

    type Row = {
      id: string;
      organization_id: string;
      supplier_id: string | null;
      destination_location_id: string | null;
      name: string;
      enabled: boolean;
      cadence: string;
      custom_days: number | null;
      send_mode: string;
      max_auto_send_cents: number | null;
      line_items: unknown;
      notes: string | null;
      last_run_at: string | null;
      next_run_at: string;
      created_at: string;
      updated_at: string;
    };

    return fetchAllRows<Row>((from, to) =>
      this.ctx.supabase
        .from('recurring_po_templates')
        .select(
          'id, organization_id, supplier_id, destination_location_id, name, enabled, cadence, custom_days, send_mode, max_auto_send_cents, line_items, notes, last_run_at, next_run_at, created_at, updated_at',
        )
        .eq('organization_id', this.ctx.organizationId)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    );
  }

  // ── writeRefusedOrMissing ─────────────────────────────────────────────────

  /**
   * A template write matched no row. The database writes a template only for
   * someone who may write a purchase order to its destination (below manager:
   * no destination, a place with no warehouse, or a warehouse they may
   * change), while every member reads every template, so the list can show
   * one this member may not change. Says which it is instead of calling a
   * template on the screen "not found". A viewer may change no warehouse's
   * (user_can_access_warehouse 'write'), also the ones they are assigned to
   * and read, where "go to your warehouses" would be false, so a viewer is
   * told that their access is view only.
   */
  private async writeRefusedOrMissing(id: string): Promise<ServiceError> {
    const { data, error } = await this.ctx.supabase
      .from('recurring_po_templates')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) return new ServiceError('internal_error', error.message);
    if (!data) return new ServiceError('not_found', 'Recurring PO template not found');
    if (this.ctx.role === 'viewer') {
      return new ServiceError(
        'forbidden',
        "Your warehouse access is view only, so you can't change this recurring purchase order.",
      );
    }
    return new ServiceError(
      'forbidden',
      'You can change only the recurring purchase orders that go to your warehouses.',
    );
  }

  // ── assertDestination ─────────────────────────────────────────────────────

  /**
   * A template's destination is where every purchase order it creates goes.
   * It must be a location of this organization that is not deleted, and it is
   * held to the rule those purchase orders are saved with: the daily run saves
   * each one through PurchaseOrdersService.create, whose
   * resolveDestinationWarehouseId refuses a location linked to no warehouse,
   * or to one the caller may not write to. The same method refuses it here,
   * in the same words. Before 2026-10-06 this checked only the organization,
   * so such a template saved, and then created nothing every period (the run
   * counts a failed save and moves on).
   *
   * Deleted: the purchase order save does not refuse a deleted location (it
   * checks the organization and the warehouse, the database only the
   * organization, and deleted locations stay readable), so a template holding
   * one would create purchase orders to a place that no longer exists, period
   * after period, and nobody would see it in the form, which lists no deleted
   * location. A template is a standing order, so it is refused here.
   *
   * A staging area is NOT refused: the purchase order save accepts one (it is
   * linked to its warehouse), and a template is held to no stricter rule. The
   * form never offers one, and Make recurring no longer keeps one out of sight
   * (RecurringTemplatesPanel: the form opens with no destination and says
   * where the purchase order went).
   */
  private async assertDestination(locationId: string | null | undefined): Promise<void> {
    if (!locationId) return;
    const { data, error } = await this.ctx.supabase
      .from('locations')
      .select('id, name, deleted_at')
      .eq('id', locationId)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('validation_error', 'Destination location not found in your organization.');
    const location = data as { name: string | null; deleted_at: string | null };
    if (location.deleted_at) {
      const name = (location.name ?? '').trim();
      throw new ServiceError(
        'validation_error',
        `${name ? `"${name}"` : 'The destination location'} was deleted, so this template's purchase orders would go to a location that no longer exists. Choose another destination and save again.`,
      );
    }
    await new PurchaseOrdersService(this.ctx).resolveDestinationWarehouseId(locationId);
  }

  // ── assertSupplierInOrg ───────────────────────────────────────────────────

  private async assertSupplierInOrg(supplierId: string | null | undefined) {
    if (!supplierId) return;
    const { data, error } = await this.ctx.supabase
      .from('suppliers')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', supplierId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('validation_error', 'Supplier not found in your organization.');
  }

  // ── orderability of template lines ───────────────────────────────────────

  /**
   * Which of `itemIds` can never go on a purchase order, and why: deleted, or
   * a kit's pre-assembled stock (is_bundle). Asks the database's own rule,
   * po_line_items_not_orderable (0366): the check save_purchase_order_draft
   * runs on every PO the cron creates. It reads past RLS, so an item the
   * caller cannot see (no warehouse, or a warehouse a staff buyer is not
   * assigned to) is judged the same way the cron's save will judge it. A
   * failed read throws: "could not check" is never "nothing to refuse".
   */
  private async notOrderable(itemIds: string[]): Promise<Map<string, NotOrderableReason>> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return new Map();
    const { data, error } = await this.ctx.supabase.rpc('po_line_items_not_orderable', {
      p_org_id: this.ctx.organizationId,
      p_item_ids: ids,
    });
    if (error) throw new ServiceError('internal_error', error.message);
    const rows = (Array.isArray(data) ? data : []) as Array<{ item_id: string; refusal: string }>;
    const out = new Map<string, NotOrderableReason>();
    for (const r of rows) {
      if (r.refusal === 'po_line_deleted' || r.refusal === 'po_line_bundle') out.set(r.item_id, r.refusal);
    }
    return out;
  }

  /**
   * Refuses a template whose lines include an item that can never be
   * ordered, naming the first such line's item (line order), the way the PO
   * save does. Without this the template saved, and every period the cron
   * had to leave that line off (or, with nothing else on it, create nothing).
   */
  private async assertLinesOrderable(lineItems: Array<{ itemId: string }>): Promise<void> {
    const refused = await this.notOrderable(lineItems.map((l) => l.itemId));
    if (refused.size === 0) return;
    const first = lineItems.find((l) => refused.has(l.itemId));
    if (!first) return;
    // The name only as the caller may read it; a failed or hidden read just
    // leaves the item unnamed (the refusal stands either way).
    const { data } = await this.ctx.supabase
      .from('inventory_items')
      .select('name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', first.itemId)
      .maybeSingle();
    const name = ((data as { name?: string | null } | null)?.name ?? '').trim();
    const label = name ? `"${name}"` : 'An item on this template';
    throw new ServiceError(
      'validation_error',
      refused.get(first.itemId) === 'po_line_deleted'
        ? `${label} was deleted, so it can't be ordered. Remove it from the template and save again.`
        : `${label} is a pre-assembled kit, and kits can't be ordered on a purchase order: they are built from their components. Order the components instead.`,
    );
  }

  // ── create ────────────────────────────────────────────────────────────────

  async create(input: RecurringTemplateInput) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    assertPermission(this.ctx, 'purchase_orders:read'); // as list() says

    const parsed = recurringTemplateSchema.parse(input);
    await this.assertDestination(parsed.destinationLocationId);
    await this.assertSupplierInOrg(parsed.supplierId);
    await this.assertLinesOrderable(parsed.lineItems);
    const now = new Date();
    const nextRun = nextRunAt(parsed.cadence as RecurringCadence, now, parsed.customDays ?? undefined);

    const { data, error } = await this.ctx.supabase
      .from('recurring_po_templates')
      .insert({
        organization_id: this.ctx.organizationId,
        supplier_id: parsed.supplierId ?? null,
        destination_location_id: parsed.destinationLocationId ?? null,
        name: parsed.name,
        enabled: parsed.enabled ?? true,
        cadence: parsed.cadence,
        custom_days: parsed.customDays ?? null,
        send_mode: parsed.sendMode,
        max_auto_send_cents: parsed.maxAutoSendCents ?? null,
        line_items: parsed.lineItems,
        notes: parsed.notes ?? null,
        next_run_at: nextRun.toISOString(),
        created_by: this.ctx.userId,
        updated_by: this.ctx.userId,
      })
      .select('id')
      .single();

    if (error) throw new ServiceError('internal_error', error.message);

    void audit(
      {
        event: 'recurring_po_template.created',
        entityType: 'recurring_po_template',
        entityId: (data as { id: string }).id,
        extra: { name: parsed.name, cadence: parsed.cadence },
      },
      this.ctx,
    );

    return { id: (data as { id: string }).id };
  }

  // ── update ────────────────────────────────────────────────────────────────

  async update(id: string, input: RecurringTemplateInput) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    assertPermission(this.ctx, 'purchase_orders:read'); // as list() says

    const parsed = recurringTemplateSchema.parse(input);
    await this.assertDestination(parsed.destinationLocationId);
    await this.assertSupplierInOrg(parsed.supplierId);
    await this.assertLinesOrderable(parsed.lineItems);

    const { data, error } = await this.ctx.supabase
      .from('recurring_po_templates')
      .update({
        supplier_id: parsed.supplierId ?? null,
        destination_location_id: parsed.destinationLocationId ?? null,
        name: parsed.name,
        cadence: parsed.cadence,
        custom_days: parsed.customDays ?? null,
        send_mode: parsed.sendMode,
        max_auto_send_cents: parsed.maxAutoSendCents ?? null,
        line_items: parsed.lineItems,
        notes: parsed.notes ?? null,
        updated_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw await this.writeRefusedOrMissing(id);

    void audit(
      {
        event: 'recurring_po_template.updated',
        entityType: 'recurring_po_template',
        entityId: id,
        extra: { name: parsed.name },
      },
      this.ctx,
    );

    return { id };
  }

  // ── setEnabled ────────────────────────────────────────────────────────────

  async setEnabled(id: string, enabled: boolean) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    assertPermission(this.ctx, 'purchase_orders:read'); // as list() says

    const { data, error } = await this.ctx.supabase
      .from('recurring_po_templates')
      .update({ enabled, updated_by: this.ctx.userId })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw await this.writeRefusedOrMissing(id);

    void audit(
      {
        event: 'recurring_po_template.toggled',
        entityType: 'recurring_po_template',
        entityId: id,
        extra: { enabled },
      },
      this.ctx,
    );

    return { id };
  }

  // ── remove ────────────────────────────────────────────────────────────────

  async remove(id: string) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    assertPermission(this.ctx, 'purchase_orders:read'); // as list() says

    const { data, error } = await this.ctx.supabase
      .from('recurring_po_templates')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw await this.writeRefusedOrMissing(id);

    void audit(
      {
        event: 'recurring_po_template.deleted',
        entityType: 'recurring_po_template',
        entityId: id,
        extra: {},
      },
      this.ctx,
    );
  }

  // ── seedFromPo ────────────────────────────────────────────────────────────

  /**
   * Returns a non-persisted template payload pre-filled from an existing PO's
   * supplier and line items. The UI uses this to open the create form prefilled
   * ("Make recurring"). Does NOT write to the DB.
   *
   * A line whose item can never be ordered again (deleted, or a kit's
   * pre-assembled stock, which the reorder paths drafted before 0366) is left
   * out: the template save would refuse it. `linesLeftOff` says how many, so
   * the caller can tell the buyer instead of dropping them silently.
   */
  async seedFromPo(poId: string): Promise<{
    supplierId: string | null;
    destinationLocationId: string | null;
    lineItems: Array<{ itemId: string; quantityOrdered: number; unitCost: number }>;
    linesLeftOff: number;
  }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    assertPermission(this.ctx, 'purchase_orders:read'); // as list() says

    // Only columns purchase_orders has: it has no `destination` (the
    // destination is destination_location_id). Selecting one made PostgREST
    // refuse the read (42703), so "Make recurring" always failed until
    // 2026-10-05.
    const { data: po, error: poError } = await this.ctx.supabase
      .from('purchase_orders')
      .select('id, organization_id, supplier_id, destination_location_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', poId)
      .maybeSingle();

    if (poError) throw new ServiceError('internal_error', poError.message);
    if (!po) throw new ServiceError('not_found', 'Purchase order not found');

    type PoRow = {
      supplier_id: string | null;
      destination_location_id: string | null;
    };
    const poRow = po as PoRow;

    // EVERY line, page by page (keyset on the line's id): the data API cuts one
    // read at 1,000 rows, and a template seeded from the first 1,000 of a
    // larger order was saved as if it were the whole order.
    type LineRow = { id: string; item_id: string | null; quantity_ordered: number; unit_cost: number };
    const ctx = this.ctx;
    const lines = await fetchAllRowsKeyset<LineRow>(
      'id',
      (after) => {
        const q = ctx.supabase
          .from('purchase_order_items')
          .select('id, item_id, quantity_ordered, unit_cost')
          .eq('purchase_order_id', poId);
        return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
      },
      'purchase_order_items',
    );
    const withItem = lines.filter(
      (l): l is LineRow & { item_id: string } => Boolean(l.item_id),
    );
    const refused = await this.notOrderable(withItem.map((l) => l.item_id));
    const orderable = withItem.filter((l) => !refused.has(l.item_id));

    return {
      supplierId: poRow.supplier_id,
      destinationLocationId: poRow.destination_location_id,
      lineItems: orderable.map((l) => ({
        itemId: l.item_id,
        quantityOrdered: Number(l.quantity_ordered),
        unitCost: Number(l.unit_cost),
      })),
      linesLeftOff: withItem.length - orderable.length,
    };
  }

  // ── runDueTemplates ───────────────────────────────────────────────────────

  /**
   * Daily-cron entry point. CLAIMS each due template (next_run_at <= now) by
   * advancing its schedule conditionally, then — only if the claim won — creates
   * one PO and optionally marks it as ordered (updateStatus 'ordered', the
   * change the draft page's Mark as ordered makes; nothing is sent to the
   * supplier). Per-template fail-open. Money-safe: only in send_mode 'send',
   * and only under a ceiling (shouldAutoSend): with a cap, when total <= cap
   * and total < the org's PO approval threshold, if it has one; with no cap,
   * when total < the threshold; with neither, never (it stays a draft). The
   * cap is optional: a blank cap does NOT keep a template to drafts when the
   * org has a threshold. A failed threshold-read BLOCKS all of them
   * (fail-closed).
   *
   * Claim-BEFORE-create is what makes the run at-most-once per due period even
   * when two invocations overlap (a manual "Run" or an operator curl with
   * CRON_SECRET while the daily cron is still in the loop): nothing downstream
   * dedupes — PurchaseOrdersService.create has no idempotency key, and the
   * `purchase_order.ordered` outbox dedupe key is per-PO-id, so two POs mean two
   * connector pushes and real duplicate spend.
   */
  async runDueTemplates(now: Date): Promise<RecurringRunSummary> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');

    type TemplateRow = {
      id: string;
      supplier_id: string | null;
      destination_location_id: string | null;
      name: string;
      cadence: string;
      custom_days: number | null;
      send_mode: string;
      max_auto_send_cents: number | null;
      line_items: unknown;
      notes: string | null;
      next_run_at: string;
      created_by: string | null;
    };

    // Paginate enabled templates that are due.
    const templates = await fetchAllRows<TemplateRow>((from, to) =>
      this.ctx.supabase
        .from('recurring_po_templates')
        .select(
          'id, supplier_id, destination_location_id, name, cadence, custom_days, send_mode, max_auto_send_cents, line_items, notes, next_run_at, created_by',
        )
        .eq('organization_id', this.ctx.organizationId)
        .eq('enabled', true)
        .lte('next_run_at', now.toISOString())
        .order('next_run_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    );

    let created = 0;
    let sent = 0;
    let heldForReview = 0;
    let failures = 0;
    let linesLeftOff = 0;
    const templatesWithLinesLeftOff: string[] = [];
    const templatesWithNothingOrderable: string[] = [];
    const templatesSkipped: RecurringSkippedTemplate[] = [];
    const templatesSendFailed: string[] = [];

    for (const tpl of templates) {
      // ── CLAIM ────────────────────────────────────────────────────────────
      // Advance the schedule for EVERY due template BEFORE doing any work, so
      // it fires at most once per due period: no double-fire on a re-run, no
      // catch-up burst for an overdue/dormant template, and no infinite retry of
      // a failing one. Advance until strictly in the future.
      //
      // The `.eq('next_run_at', tpl.next_run_at)` predicate is the claim itself
      // (compare-and-swap on the value we read). Without it a SECOND overlapping
      // invocation — the cron route has no lock, any caller with CRON_SECRET can
      // start one mid-run — would select the same template, create a second PO
      // and, in send mode under the cap, auto-order it too. 0 rows matched means
      // the other invocation owns this period: skip SILENTLY, it is not a
      // failure. `enabled` is re-checked here too so a template disabled between
      // the select and the claim never spends money.
      let claimed = false;
      try {
        let nextRun = new Date(tpl.next_run_at);
        for (let guard = 0; nextRun.getTime() <= now.getTime() && guard < 1000; guard += 1) {
          nextRun = nextRunAt(
            tpl.cadence as RecurringCadence,
            nextRun,
            tpl.custom_days ?? undefined,
          );
        }
        const { data: advanced, error: advErr } = await this.ctx.supabase
          .from('recurring_po_templates')
          .update({
            next_run_at: nextRun.toISOString(),
            last_run_at: now.toISOString(),
            updated_by: this.ctx.userId,
          })
          .eq('organization_id', this.ctx.organizationId)
          .eq('id', tpl.id)
          .eq('enabled', true)
          .eq('next_run_at', tpl.next_run_at)
          .select('id')
          .maybeSingle();
        // An ERROR is a failure worth surfacing in the cron summary; a clean
        // 0-row match is a lost race and stays silent.
        if (advErr) throw advErr;
        claimed = Boolean(advanced);
      } catch (e) {
        // Reported, naming the template: a claim that fails every day (a
        // refusal on recurring_po_templates) would stop the template for good
        // with only the cron's failure count to show for it.
        failures += 1;
        void reportError(e, {
          tag: 'recurring_pos.claim_failed',
          organizationId: this.ctx.organizationId,
          extra: { templateId: tpl.id },
        });
      }
      if (!claimed) continue;

      // Set once the template's purchase order exists: an error after that
      // (sending it) is not a skipped template, the purchase order is there
      // as a draft.
      let createdPoId: string | null = null;
      try {
        // Parse line items from jsonb — fail-closed: malformed/empty → skip. The
        // schedule was already advanced by the claim above, so a bad template
        // can't retry forever.
        const rawLines = Array.isArray(tpl.line_items) ? tpl.line_items : [];
        let lines = rawLines
          .map((l: unknown) => {
            const o = l as Record<string, unknown>;
            return {
              itemId: String(o.itemId ?? ''),
              quantityOrdered: Number(o.quantityOrdered ?? 0),
              unitCost: Number(o.unitCost ?? 0),
            };
          })
          // Defense-in-depth: a row mutated out-of-band can't sneak a negative
          // unitCost (which would lower the total under the auto-send cap).
          .filter((l) => l.itemId && l.quantityOrdered > 0 && l.unitCost >= 0);

        // A template keeps its item ids after the items change. A deleted
        // item, or a kit's pre-assembled stock, can no longer go on a PO:
        // the save refuses such a line (0366, po_line_deleted /
        // po_line_bundle), and one such line would fail the whole template's
        // PO every period, silently (a failure is only counted). Leave those
        // lines off, order the rest, and report what was left off: to the
        // admins through the run summary (recurringRunNotice), and to error
        // reporting. Template saves refuse such lines now, so this catches
        // an item deleted after its template was saved. Read as the cron's
        // service client, which sees every item; a failed read throws into
        // the catch below (counted as a failure, no PO).
        const orderableIds = await this.orderableItemIds(lines.map((l) => l.itemId));
        const unorderable = lines.filter((l) => !orderableIds.has(l.itemId));
        if (unorderable.length > 0) {
          linesLeftOff += unorderable.length;
          templatesWithLinesLeftOff.push(tpl.name);
          void reportError(
            new Error(
              `recurring PO template left off ${unorderable.length} line(s) whose item is deleted or a pre-assembled kit`,
            ),
            {
              tag: 'recurring_pos.unorderable_lines',
              level: 'warning',
              organizationId: this.ctx.organizationId,
              extra: { templateId: tpl.id, linesLeftOff: unorderable.length, linesKept: lines.length - unorderable.length },
            },
          );
          lines = lines.filter((l) => orderableIds.has(l.itemId));
        }

        if (lines.length === 0) {
          failures++;
          if (unorderable.length > 0) templatesWithNothingOrderable.push(tpl.name);
        } else {
          const total = lines.reduce((sum, l) => sum + l.quantityOrdered * l.unitCost, 0);

          // Create the PO (always starts as draft). The destination goes
          // through the purchase order save's own rule
          // (resolveDestinationWarehouseId): one linked to no warehouse, or
          // deleted AFTER the template was saved (refused since 2026-10-11;
          // before, the PO was created to a location that no longer exists),
          // is refused there, and the catch below skips the template and
          // says why.
          const po = await new PurchaseOrdersService(this.ctx).create({
            supplierId: tpl.supplier_id ?? null,
            destinationLocationId: tpl.destination_location_id ?? null,
            notes: tpl.notes ?? undefined,
            lines,
          });
          createdPoId = po.id;
          created++;

          // Auto-send decision — only relevant when send_mode==='send'.
          if (tpl.send_mode === 'send') {
            // Approval threshold — FAIL CLOSED: read error → sendBlocked=true.
            let threshold: number | null = null;
            let sendBlocked = false;
            const { data: modRow, error: modErr } = await this.ctx.supabase
              .from('organization_modules')
              .select('settings')
              .eq('organization_id', this.ctx.organizationId)
              .eq('module_id', 'purchase_orders')
              .maybeSingle();
            if (modErr) {
              sendBlocked = true;
            } else {
              const modSettings = (
                (modRow as { settings?: unknown } | null)?.settings ?? {}
              ) as Record<string, unknown>;
              const rawThreshold = Number(modSettings.approvalThresholdAmount);
              threshold =
                Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : null;
            }

            const capDollars =
              tpl.max_auto_send_cents != null ? tpl.max_auto_send_cents / 100 : null;

            if (!sendBlocked && shouldAutoSend(total, capDollars, threshold)) {
              await new PurchaseOrdersService(this.ctx).updateStatus(po.id, 'ordered');
              sent++;
            } else {
              heldForReview++;
            }
          }
        }
      } catch (e) {
        // The claim already stamped last_run_at / next_run_at, so this template
        // will NOT retry inside the same period — same as the previous
        // "advance for every attempted template" contract.
        failures++;
        if (createdPoId !== null) {
          // The purchase order exists (a draft); only marking it as ordered
          // failed. The notice names the template (it said only "created"
          // until the slice 8 review), so someone marks the draft as ordered
          // on the web.
          templatesSendFailed.push(tpl.name);
          void reportError(e, {
            tag: 'recurring_pos.auto_send_failed',
            organizationId: this.ctx.organizationId,
            extra: { templateId: tpl.id, poId: createdPoId },
          });
        } else {
          // Until 2026-10-11 this was the whole of it: a failure counted and
          // nothing said, while last_run_at read as if the template ran.
          // Now the template is named with why: in the summary (the cron
          // tells the owners and admins and the template's creator), in
          // error reporting and in the audit log, on the template. One
          // template never stops the others: the loop goes on.
          const { reason, refusal } = skippedTemplateReason(e);
          templatesSkipped.push({ templateId: tpl.id, name: tpl.name, reason, createdBy: tpl.created_by ?? null });
          if (refusal === 'unexpected') {
            void reportError(e, {
              tag: 'recurring_pos.template_failed',
              organizationId: this.ctx.organizationId,
              extra: { templateId: tpl.id },
            });
          } else {
            void reportError(new Error(`recurring PO template skipped: the purchase order save refused it (${refusal})`), {
              tag: 'recurring_pos.template_skipped',
              level: 'warning',
              organizationId: this.ctx.organizationId,
              extra: { templateId: tpl.id, refusal },
            });
          }
          // A SYSTEM row (no user): nobody skipped it. audit() writes the
          // context's user, which for the cron is the first owner or admin
          // found (the actor its purchase orders are created as), so the log
          // read as if that person had done it. Same metadata shape as
          // audit() writes; the log shows "System" for a row naming nobody.
          void insertAuditRowReported({
            organization_id: this.ctx.organizationId,
            user_id: null,
            event: 'recurring_po_template.run_skipped',
            metadata: {
              entity_type: 'recurring_po_template',
              entity_id: tpl.id,
              warehouse_id: null,
              before: null,
              after: null,
              reason,
              name: tpl.name,
              refusal,
            },
          });
        }
      }
    }

    return {
      created,
      sent,
      heldForReview,
      failures,
      linesLeftOff,
      templatesWithLinesLeftOff,
      templatesWithNothingOrderable,
      templatesSkipped,
      templatesSendFailed,
    };
  }

  /**
   * The ids, among `itemIds`, that may still go on a purchase order in this
   * organization (whereOrderableItem: not deleted, not a kit's pre-assembled
   * stock). Batched past the URL limit; throws on a failed read, so the
   * caller never mistakes "could not read" for "nothing is orderable".
   */
  private async orderableItemIds(itemIds: string[]): Promise<Set<string>> {
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<{ id: string }>(
      itemIds,
      (batch) => (from, to) =>
        whereOrderableItem(ctx.supabase.from('inventory_items').select('id'), ctx.organizationId)
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    return new Set(rows.map((r) => r.id));
  }
}
