import 'server-only';

import {
  can,
  formatMaintenanceRequestNumber,
  formatOrderNumber,
  maintenanceRecipientsForRouting,
  buildMaintenanceRequestWebFormSchema,
  maintenanceRequestFormSchema,
  maintenanceResolveSchema,
  parseMaintenanceRequestNumber,
  parseOrgEmailRouting,
  uuidSchema,
  type MaintenanceEmailContent,
  type MaintenanceEmailInput,
  type MaintenancePriority,
  type MaintenanceStatus,
  type OrgEmailRoutingReadState,
  type OrgEmailRoutingState,
} from '@stockpilot/core';

import { maybeSendMaintenanceResolvedEmail } from '@/server/email/maintenance-resolved';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { resolveOrgTimezone } from '@stockpilot/core';
import { formatOrgDateTime } from '@/lib/timezone';
import { createAdminClient } from '@/lib/supabase/admin';

import { audit } from './audit';
import {
  assertModuleEnabled,
  assertPermission,
  mfaGateError,
  ServiceError,
  type ServiceContext,
  permissionRefusal,
} from './context';
import { keepAlive } from './lib/defer';
import { maintenanceShareLinksEnabled, MaintenanceShareLinksService } from './maintenance-share-links';
import { notifyMaintenanceEvent } from './maintenance-notify';
import { isDefiniteRefusal } from './lib/postgrest-error';

/**
 * The ONLY audit_logs events the detail page's "StockPilot activity"
 * timeline may ever surface (fix wave Important 1). `audit_logs` SELECT
 * under RLS requires the `activity_logs:read` permission (migration 0279),
 * which is DISTINCT from `maintenance_requests:manage` — a manager who was
 * never separately granted `activity_logs:read` gets zero rows back from a
 * plain `ctx.supabase` read, silently. `listTimelineEvents` below therefore
 * reads on the ADMIN client (same posture as the WRITES in
 * maintenance-share-links.ts), but only after re-deriving get()'s own view
 * boundary first, and only for this one request's own rows.
 *
 * Belt-and-suspenders allow-listing: the query itself filters on `.in(...)`
 * (so the admin client never even pulls a non-maintenance event off the
 * wire), AND the mapped result is filtered again in JS against this same
 * Set before it ever leaves the method. A future `maintenance_request.*`
 * audit event (e.g. a status-change event added later) must be added to
 * this list EXPLICITLY before it can ever reach the page — silence is the
 * safe default, never an auto-appearing row.
 */
const TIMELINE_ALLOWED_EVENTS = [
  'maintenance_request.attachment_added',
  'maintenance_request.owner_assigned',
] as const;
const TIMELINE_ALLOWED_EVENT_SET = new Set<string>(TIMELINE_ALLOWED_EVENTS);

export type MaintenanceTimelineEventType = (typeof TIMELINE_ALLOWED_EVENTS)[number];

export interface MaintenanceTimelineEvent {
  event: MaintenanceTimelineEventType;
  createdAt: string;
  extra: Record<string, unknown>;
}

// Same fallback the rest of the app uses when building an absolute app URL
// server-side (order-requests.ts:2378/3220) — never window.location, since
// this runs in Server Actions/API routes with no browser context.
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com';

const LIST_COLUMNS =
  'id, request_number, created_at, subject, status, priority, category, requester_user_id, requester_name_snapshot, local_owner_user_id, outlook_draft_opened_at, charter_id';

/** Fix wave 2 (I2): caps the "relevant item names" list emailInput() builds
 *  for a related order's §8 field list. An order can carry dozens of lines;
 *  unlike the description (which prepareMaintenanceEmail's condense pass
 *  trims via CONDENSED_DESCRIPTION_CHARS — packages/core/src/maintenance/
 *  email.ts), this array is never condensed downstream, so an unbounded
 *  list could push a routine order past the Outlook/mailto compose-link
 *  length budget (DRAFT_URL_LIMIT) on its own. Capped here, before the
 *  builder ever sees it, rather than in the builder — the builder has no
 *  DB access to know how many lines existed beyond what it's handed. */
const MAX_RELATED_ORDER_ITEM_NAMES = 10;

/** What a manager reads when the person named as local owner cannot be one.
 *  The database guard raises the same text (0362, 0505, 0509). */
const LOCAL_OWNER_NOT_ACTIVE_MEMBER = 'That user is not an active member of this organization.';

export interface MaintenanceRequestListRow {
  id: string;
  requestNumber: number;
  createdAt: string;
  subject: string;
  status: MaintenanceStatus;
  priority: MaintenancePriority;
  category: string | null;
  siteName: string | null;
  requesterName: string;
  requesterUserId: string | null;
  photoCount: number;
  draftOpened: boolean;
  localOwnerUserId: string | null;
}

export interface MaintenanceRequestDetail extends MaintenanceRequestListRow {
  description: string;
  requesterEmail: string | null;
  requesterPhone: string | null;
  charterId: string | null;
  warehouseId: string | null;
  building: string | null;
  roomOrArea: string | null;
  department: string | null;
  accessInstructions: string | null;
  relatedItemId: string | null;
  relatedOrderRequestId: string | null;
  relatedRentalId: string | null;
  relatedLocationId: string | null;
  outlookDraftOpenedAt: string | null;
  outlookDraftOpenCount: number;
  archivedAt: string | null;
  cancelledAt: string | null;
  /** Maintenance Resolved (spec §1.1): StockPilot-local close-out record.
   *  resolvedByName is the RESOLVER's display-name snapshot (the same
   *  requester_name_snapshot pattern, taken at write time from the
   *  authenticated profile) — never a live join back to user_profiles. */
  resolvedAt: string | null;
  resolvedByName: string | null;
  resolutionNote: string | null;
  updatedAt: string;
}

/**
 * Fields a REQUESTER may edit on their own pre-archive request. Everything
 * else (owner assignment, status flips, counters) is manage/service-only and
 * lives in dedicated methods (assignLocalOwner/archive/cancel/
 * recordDraftOpened) that never accept a client patch — RLS enforces the ROW
 * boundary (0314 maintenance_requests_update), this list enforces the FIELD
 * boundary within `update()`. Every key in maintenanceRequestFormSchema is
 * currently requester-editable pre-archive; this set exists so a FUTURE
 * schema field that should stay manage-only has somewhere to be excluded
 * from without touching the update() control flow.
 */
const REQUESTER_EDITABLE = new Set([
  'subject',
  'description',
  'category',
  'priority',
  'charterId',
  'warehouseId',
  'building',
  'roomOrArea',
  'department',
  'accessInstructions',
  'requesterPhone',
  'relatedItemId',
  'relatedOrderRequestId',
  'relatedRentalId',
  'relatedLocationId',
]);

/** camelCase form field -> snake_case column, shared by update()'s allow-list
 *  filtering and the actual patch object it builds. */
const COLUMN_FOR_FIELD: Record<string, string> = {
  subject: 'subject',
  description: 'description',
  category: 'category',
  priority: 'priority',
  charterId: 'charter_id',
  warehouseId: 'warehouse_id',
  building: 'building',
  roomOrArea: 'room_or_area',
  department: 'department',
  accessInstructions: 'access_instructions',
  requesterPhone: 'requester_phone_snapshot',
  relatedItemId: 'related_item_id',
  relatedOrderRequestId: 'related_order_request_id',
  relatedRentalId: 'related_rental_id',
  relatedLocationId: 'related_location_id',
};

/** Fix wave 1 + fix wave 2 (C1): the same shape of related-id field needs
 *  the same resolveRelatedId() re-derivation in update() that create()
 *  already does (Task 17 / binding constraint 2) — the PATCH route
 *  (api/v1/maintenance-requests/[id]/route.ts) forwards the body straight to
 *  update() with no re-parse, so this is the only enforcement point standing
 *  between a Bearer-token caller and a foreign-org attach. Maps each
 *  camelCase field to the table resolveRelatedId() checks it against, so
 *  update()'s allow-list loop can special-case exactly these six keys
 *  without forking a second implementation of the lookup.
 *
 *  Fix wave 2 (C1): `charterId`/`warehouseId` joined the other four here.
 *  They are NOT "related StockPilot records" the way item/order/rental/
 *  location are (brief §8) — they are the request's own site/warehouse
 *  columns — but the underlying vulnerability is identical: `charter_id`
 *  and `warehouse_id` (migration 0314:117-118) are bare FKs with no
 *  organization_id CHECK, `charterId`/`warehouseId` sit in the exact same
 *  REQUESTER_EDITABLE / COLUMN_FOR_FIELD sets as the other four, and
 *  dashboard/maintenance/new/page.tsx's `?charterId=` deep-link param only
 *  UUID-shape-validates (`readUuidParam`), never org-scopes, before handing
 *  it to the form as a default that persists in RHF state even when the
 *  Site <select> renders blank for a value matching no option. Same
 *  precedent order-requests.ts's create() already applies to
 *  `deliveryCharterId` (re-deriving a client-supplied charter id against
 *  this org before trusting it, order-requests.ts:894-906) — this is that
 *  same discipline, generalized through the existing helper instead of a
 *  second bespoke check. */
const RELATED_ID_TABLE: Record<
  string,
  'inventory_items' | 'order_requests' | 'rentals' | 'locations' | 'charters' | 'warehouses'
> = {
  relatedItemId: 'inventory_items',
  relatedOrderRequestId: 'order_requests',
  relatedRentalId: 'rentals',
  relatedLocationId: 'locations',
  charterId: 'charters',
  warehouseId: 'warehouses',
};

export class MaintenanceRequestsService {
  constructor(private readonly ctx: ServiceContext) {}

  private get db() {
    return this.ctx.supabase;
  }

  private canReadAll(): boolean {
    return can(this.ctx, 'maintenance_requests:read_all') || can(this.ctx, 'maintenance_requests:manage');
  }

  /** Task 21: fire-and-forget notification emit, called AFTER the audit
   *  write on every hook below. `notifyMaintenanceEvent` never throws on its
   *  own (it reports and swallows internally), but the `.catch` here is the
   *  belt-and-suspenders binding constraint 5 asks for — a notify failure
   *  must never surface as an unhandled rejection or delay/fail the parent
   *  write, which has already committed and returned by the time this
   *  settles. Kept alive past the response (lib/defer.ts keepAlive): a bare
   *  `void` held nothing once the action returned, so a suspended instance
   *  never sent the notification. */
  private emitNotify(args: Parameters<typeof notifyMaintenanceEvent>[0]): void {
    keepAlive(
      notifyMaintenanceEvent(args).catch((err) => {
        void reportError(err instanceof Error ? err : new Error(String(err)), {
          tag: 'maintenance_notify.emit_failed',
          extra: { event: args.event, requestId: args.requestId },
        });
      }),
    );
  }

  /** Task 17 / binding constraint 2 (extended fix wave 2 / C1 to
   *  `charters`/`warehouses`): re-derives a client-supplied id against THIS
   *  org before it is ever attached to a request. Returns the id unchanged
   *  when a row exists in `table` with a matching `organization_id` —
   *  otherwise null. Never throws on a foreign/nonexistent id (that is the
   *  intended degrade-gracefully outcome, not an error); a genuine read
   *  failure still surfaces as internal_error, matching every other read in
   *  this file. Skips the round trip entirely when no id was supplied.
   *
   *  M2: deliberately checks ONLY `organization_id` + `id`, never a
   *  status/archived/deleted_at column on `table` — attaching an archived
   *  item, a cancelled order, a closed rental, or an inactive charter/
   *  warehouse that still belongs to THIS org is allowed on purpose. A
   *  maintenance request about equipment can easily outlive the record it
   *  references (the item gets archived while the ticket is still open),
   *  and the org boundary is the only property this helper exists to
   *  enforce. */
  private async resolveRelatedId(
    table: 'inventory_items' | 'order_requests' | 'rentals' | 'locations' | 'charters' | 'warehouses',
    id: string | null | undefined,
  ): Promise<string | null> {
    if (!id) return null;
    const { data, error } = await this.db
      .from(table)
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    return data ? id : null;
  }

  /**
   * Whether the organization has any active site for the Site list. The web
   * form requires a site only when there is one to choose (an empty list
   * would make the form impossible to save). Counted the same way the form's
   * list is read (active charters).
   */
  private async hasActiveSites(): Promise<boolean> {
    const { count, error } = await this.ctx.supabase
      .from('charters')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('status', 'active');
    if (error) throw new ServiceError('internal_error', error.message);
    return (count ?? 0) > 0;
  }

  /**
   * `opts.webForm`: the request comes from the web form, which requires the
   * site, category, building, room, department and contact phone (core
   * `buildMaintenanceRequestWebFormSchema`). Omitted: the base schema, which
   * is what the phone route (/api/v1/maintenance-requests) and the exception
   * escalation use, so installed phone builds keep working.
   */
  async create(
    input: unknown,
    opts: { webForm?: boolean } = {},
  ): Promise<{ id: string; requestNumber: number; createdAt: string }> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    assertPermission(this.ctx, 'maintenance_requests:submit');

    // `.strict()` at every depth of maintenanceRequestFormSchema (packages/
    // core/src/schemas/maintenance.ts) means a client body carrying a
    // requester-identity-shaped key (requesterName, requesterEmail — neither
    // is a field on this schema) is a hard REJECTION here, before any of
    // that data could ever reach the snapshot below. requesterPhone IS a
    // real schema field: it is contact info the requester supplies, not an
    // identity claim, and there is no profile column to source it from (see
    // the snapshot comment below) — matches the order_requests.requester_phone
    // precedent (order-requests.ts's create path takes it straight from
    // client input too).
    const schema = opts.webForm
      ? buildMaintenanceRequestWebFormSchema({ requireSite: await this.hasActiveSites() })
      : maintenanceRequestFormSchema;
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      throw new ServiceError('validation_error', parsed.error.issues[0]?.message ?? 'Please check the form.');
    }
    const v = parsed.data;

    const limit = await checkRateLimit(`maintenance:create:${this.ctx.userId}`, 20, 60 * 60 * 1000, 'closed');
    if (!limit.allowed) {
      throw new ServiceError('conflict', 'Too many maintenance requests in the last hour. Please try again later.');
    }

    // Identity snapshots come from the AUTHENTICATED PROFILE, never the
    // client body — brief §7. user_profiles has no `phone` column (0001
    // init: id/email/full_name/avatar_url/default_organization_id only), so
    // requester_phone_snapshot is the one snapshot field that legitimately
    // comes from client input (see the schema-strictness comment above).
    //
    // Task 17 / binding constraint 2: relatedItemId/relatedOrderRequestId/
    // relatedRentalId/relatedLocationId are a DEEP-LINK HINT, never
    // authority — a launch-point query string (Report a problem on an
    // item/order/rental detail page) reaches here as plain form input,
    // indistinguishable from an id the requester actually picked, and the
    // column-level FK only proves the row exists SOMEWHERE, not that it
    // belongs to THIS org. Every one of the four is re-derived against this
    // org, in parallel with the profile lookup, before it is ever
    // persisted: a foreign-org or nonexistent id degrades to null (the
    // request still saves — only that one attachment is dropped), it never
    // throws and it is never inserted verbatim. Same defense-in-depth shape
    // as assignLocalOwner's organization_members re-check (I2) below.
    //
    // Fix wave 2 (C1): charterId/warehouseId get the IDENTICAL treatment.
    // The new-request page's `?charterId=` deep-link param is exactly as
    // untrustworthy as `?itemId=` — readUuidParam() only checks UUID shape,
    // never org membership — and maintenance-request-form.tsx's Site
    // <select> is `form.watch('charterId')`-controlled, so a value matching
    // no rendered option still stays in RHF state and submits verbatim. A
    // foreign-org charterId reaching this far unresolved would previously
    // have persisted onto `charter_id`, which the share-link page later
    // renders on an ANONYMOUS surface (maintenance-share-links.ts) — the
    // reachable cross-tenant leak this fix wave closes.
    const [profileRes, relatedItemId, relatedOrderRequestId, relatedRentalId, relatedLocationId, charterId, warehouseId] =
      await Promise.all([
        this.db.from('user_profiles').select('full_name, email').eq('id', this.ctx.userId).maybeSingle(),
        this.resolveRelatedId('inventory_items', v.relatedItemId),
        this.resolveRelatedId('order_requests', v.relatedOrderRequestId),
        this.resolveRelatedId('rentals', v.relatedRentalId),
        this.resolveRelatedId('locations', v.relatedLocationId),
        this.resolveRelatedId('charters', v.charterId),
        this.resolveRelatedId('warehouses', v.warehouseId),
      ]);
    // A web form site that is not one of this organization's sites came back
    // null above: say so instead of saving a request with no site.
    if (opts.webForm && v.charterId && !charterId) {
      throw new ServiceError('validation_error', 'Choose the site.');
    }
    const profile = profileRes.data;
    const fullName = (profile?.full_name as string | null | undefined)?.trim();
    const email = (profile?.email as string | null | undefined) ?? null;

    const { data: row, error } = await this.db
      .from('maintenance_requests')
      .insert({
        organization_id: this.ctx.organizationId,
        requester_user_id: this.ctx.userId,
        requester_name_snapshot: fullName || email || 'Unknown requester',
        requester_email_snapshot: email,
        requester_phone_snapshot: v.requesterPhone ?? null,
        subject: v.subject,
        description: v.description,
        category: v.category ?? null,
        priority: v.priority,
        // Fix wave 2 (C1): the RESOLVED (org-checked) values, never
        // `v.charterId ?? null` / `v.warehouseId ?? null` verbatim — see the
        // Promise.all comment above.
        charter_id: charterId,
        warehouse_id: warehouseId,
        building: v.building ?? null,
        room_or_area: v.roomOrArea ?? null,
        department: v.department ?? null,
        access_instructions: v.accessInstructions ?? null,
        related_item_id: relatedItemId,
        related_order_request_id: relatedOrderRequestId,
        related_rental_id: relatedRentalId,
        related_location_id: relatedLocationId,
        status: 'saved',
      })
      .select('id, request_number, created_at')
      .single();
    if (error || !row) {
      // F1-5: an insert that failed without a database answer (no SQLSTATE:
      // a dropped connection, a gateway timeout) may have committed with its
      // answer lost. `insertUnconfirmed` tells a caller that must not assume
      // nothing was saved (ExceptionEscalationService); it is never sent to
      // a client (internal_error details are dropped at every boundary).
      throw new ServiceError(
        'internal_error',
        error?.message ?? 'Could not save the request.',
        isDefiniteRefusal(error) ? undefined : { insertUnconfirmed: true },
      );
    }

    await audit(
      {
        event: 'maintenance_request.created',
        entityType: 'maintenance_request',
        entityId: row.id as string,
        extra: {
          request_number: row.request_number,
          priority: v.priority,
          category: v.category ?? null,
          // Reflects what was ACTUALLY attached post-org-scoping, not
          // merely what the client requested — a dropped foreign-org id
          // must never show up here as though it succeeded.
          has_related_item: Boolean(relatedItemId),
          // NEVER the description, subject, phone, or a compose URL (GC 27).
        },
      },
      this.ctx,
    );

    // Task 21: emit AFTER the audit write, fire-and-forget — never awaited,
    // never allowed to fail or delay this create(). An urgent request uses
    // the 'urgent_request' resolution (which already includes everyone
    // configured 'all' OR 'urgent_only' — resolveMaintenanceAudience's own
    // doc comment), never a second 'new_request' call on top of it.
    this.emitNotify({
      organizationId: this.ctx.organizationId,
      event: v.priority === 'urgent' ? 'urgent_request' : 'new_request',
      requestId: row.id as string,
      requestHandle:
        formatMaintenanceRequestNumber(row.request_number as number, row.created_at as string) ??
        `MR-${(row.id as string).slice(0, 8)}`,
      subject: v.subject,
      actorUserId: this.ctx.userId,
    });

    return {
      id: row.id as string,
      requestNumber: row.request_number as number,
      createdAt: row.created_at as string,
    };
  }

  async list(args: {
    scope: 'mine' | 'all';
    q?: string;
    status?: MaintenanceStatus | 'active';
    limit?: number;
    offset?: number;
  }): Promise<MaintenanceRequestListRow[]> {
    // NOT module-gated (0314 Q3, mirrored verbatim in the
    // maintenance_requests_select RLS policy's own comment): request
    // history stays visible after the module is disabled. Only WRITES are
    // gated — do not "restore" this call.
    if (args.scope === 'all' && !this.canReadAll()) {
      throw permissionRefusal('maintenance_requests:read_all');
    }

    const offset = args.offset ?? 0;
    let q = this.db
      .from('maintenance_requests')
      .select(`${LIST_COLUMNS}, charters!charter_id(name), maintenance_request_attachments(count)`)
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: false })
      .range(offset, offset + Math.min(args.limit ?? 50, 100) - 1);

    if (args.scope === 'mine') q = q.eq('requester_user_id', this.ctx.userId);
    if (args.status && args.status !== 'active') q = q.eq('status', args.status);

    if (args.q?.trim()) {
      const handle = parseMaintenanceRequestNumber(args.q);
      if (handle) {
        q = q.eq('request_number', handle);
      } else {
        // Same sanitization as the inventory search (inventory.ts): strip
        // characters that would let a term escape its .or() clause and cap
        // length, rather than the narrower [%,]-only strip.
        const term = args.q.trim().slice(0, 120).replace(/[,()%*]/g, ' ');
        if (term.trim()) {
          q = q.or(`subject.ilike.%${term}%,description.ilike.%${term}%,requester_name_snapshot.ilike.%${term}%`);
        }
      }
    }

    const { data, error } = await q;
    if (error) throw new ServiceError('internal_error', error.message);

    let rows = (data ?? []) as Record<string, unknown>[];
    // 'active' excludes archived/cancelled JS-SIDE — never PostgREST
    // not.in, which silently drops NULL rows (recurring pattern #23).
    if (args.status === 'active') {
      rows = rows.filter((r) => r.status === 'saved' || r.status === 'draft_opened');
    }
    return rows.map((r) => this.toListRow(r));
  }

  private toListRow(r: Record<string, unknown>): MaintenanceRequestListRow {
    const charter = r.charters as { name?: string } | null;
    const att = r.maintenance_request_attachments as { count?: number }[] | null;
    return {
      id: r.id as string,
      requestNumber: r.request_number as number,
      createdAt: r.created_at as string,
      subject: r.subject as string,
      status: r.status as MaintenanceStatus,
      priority: r.priority as MaintenancePriority,
      category: (r.category as string | null) ?? null,
      siteName: charter?.name ?? null,
      requesterName: r.requester_name_snapshot as string,
      requesterUserId: (r.requester_user_id as string | null) ?? null,
      photoCount: att?.[0]?.count ?? 0,
      draftOpened: Boolean(r.outlook_draft_opened_at),
      localOwnerUserId: (r.local_owner_user_id as string | null) ?? null,
    };
  }

  async get(id: string): Promise<MaintenanceRequestDetail> {
    // NOT module-gated (0314 Q3) — same reasoning as list(): history reads
    // survive a module disable. update()/cancel()/recordDraftOpened() all
    // call this internally but each carries its OWN assertModuleEnabled at
    // the top of the write method, so every write path is still gated —
    // do not "restore" this call.
    const { data: r, error } = await this.db
      .from('maintenance_requests')
      .select('*, charters!charter_id(name), maintenance_request_attachments(count)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!r) throw new ServiceError('not_found', 'Maintenance request not found');

    const row = r as Record<string, unknown>;
    // I1: zero-query defense in depth. RLS (0314 maintenance_requests_select)
    // already scopes this SELECT to requester-own OR read_all OR manage —
    // the row is in hand, so assert the SAME boundary here rather than
    // trusting RLS as the only enforcement layer. not_found, never
    // forbidden: an unauthorized caller must not learn a foreign request
    // even exists. Every write method below routes through get() first, so
    // this closes the same hole for update()/cancel()/recordDraftOpened()/
    // emailInput() too — each still layers its OWN manage-vs-requester
    // decision on top for the narrower "can VIEW but not EDIT" case (e.g. a
    // read_all holder who isn't the requester and isn't a manage-holder).
    if (!this.canReadAll() && (row.requester_user_id as string | null) !== this.ctx.userId) {
      throw new ServiceError('not_found', 'Maintenance request not found');
    }
    const base = this.toListRow(row);
    return {
      ...base,
      description: row.description as string,
      requesterEmail: (row.requester_email_snapshot as string | null) ?? null,
      requesterPhone: (row.requester_phone_snapshot as string | null) ?? null,
      charterId: (row.charter_id as string | null) ?? null,
      warehouseId: (row.warehouse_id as string | null) ?? null,
      building: (row.building as string | null) ?? null,
      roomOrArea: (row.room_or_area as string | null) ?? null,
      department: (row.department as string | null) ?? null,
      accessInstructions: (row.access_instructions as string | null) ?? null,
      relatedItemId: (row.related_item_id as string | null) ?? null,
      relatedOrderRequestId: (row.related_order_request_id as string | null) ?? null,
      relatedRentalId: (row.related_rental_id as string | null) ?? null,
      relatedLocationId: (row.related_location_id as string | null) ?? null,
      outlookDraftOpenedAt: (row.outlook_draft_opened_at as string | null) ?? null,
      outlookDraftOpenCount: (row.outlook_draft_open_count as number) ?? 0,
      archivedAt: (row.archived_at as string | null) ?? null,
      cancelledAt: (row.cancelled_at as string | null) ?? null,
      resolvedAt: (row.resolved_at as string | null) ?? null,
      resolvedByName: (row.resolved_by_name_snapshot as string | null) ?? null,
      resolutionNote: (row.resolution_note as string | null) ?? null,
      updatedAt: row.updated_at as string,
    };
  }

  /**
   * `opts.webForm`: a field that is sent must still meet the web form's rule
   * (a required field cannot be blanked). Fields not sent are left alone, so
   * a request saved before these fields were required stays editable.
   * Omitted: the base partial schema (the phone's PATCH route).
   */
  async update(id: string, patch: unknown, opts: { webForm?: boolean } = {}): Promise<void> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    // The authenticator answer first (mfaGateError, as assertPermission gives
    // it), for the requester and for a manager alike.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    const detail = await this.get(id);
    const isManager = can(this.ctx, 'maintenance_requests:manage');
    const isRequester = detail.requesterUserId === this.ctx.userId;
    if (!isManager && !isRequester) throw new ServiceError('forbidden', 'Not your request.');
    // Maintenance Resolved: resolved joins archived/cancelled as a CLOSED
    // state for the requester's own-row edit path — manage still bypasses
    // this entirely (a manage-holder may still edit a resolved request's
    // metadata, same as an archived one today).
    if (!isManager && (detail.archivedAt || detail.cancelledAt || detail.resolvedAt)) {
      throw new ServiceError('conflict', 'This request is closed and can no longer be edited.');
    }

    const parsed = (
      opts.webForm
        ? buildMaintenanceRequestWebFormSchema({ requireSite: true }).partial()
        : maintenanceRequestFormSchema.partial()
    ).safeParse(patch);
    if (!parsed.success) {
      throw new ServiceError('validation_error', parsed.error.issues[0]?.message ?? 'Please check the form.');
    }
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    // Fix wave 1 (extended fix wave 2 / C1 to charterId/warehouseId):
    // related-id fields are collected separately rather than written
    // straight into `updates` like every other field below — each one
    // still needs the SAME org re-derivation create() already applies
    // (Task 17 / binding constraint 2) before it can be trusted. A patched
    // relatedItemId/relatedOrderRequestId/relatedRentalId/relatedLocationId/
    // charterId/warehouseId is exactly as untrustworthy as one supplied at
    // create time: the column's FK only proves the row exists SOMEWHERE,
    // never that it belongs to THIS org, and the PATCH route forwards this
    // body with no re-parse of its own. charterId/warehouseId reach this
    // loop automatically once RELATED_ID_TABLE lists them — no separate
    // code path to add here.
    const pendingRelatedIds: { key: string; table: (typeof RELATED_ID_TABLE)[string]; value: unknown }[] = [];
    for (const [key, value] of Object.entries(parsed.data as Record<string, unknown>)) {
      if (value === undefined) continue;
      if (!isManager && !REQUESTER_EDITABLE.has(key)) continue;
      const col = COLUMN_FOR_FIELD[key];
      if (!col) continue;
      const relatedTable = RELATED_ID_TABLE[key];
      if (relatedTable) {
        pendingRelatedIds.push({ key, table: relatedTable, value });
        continue;
      }
      updates[col] = value ?? null;
    }
    if (pendingRelatedIds.length > 0) {
      // Reuses resolveRelatedId() verbatim — the same helper create() calls
      // — rather than forking a second lookup implementation. A foreign-org
      // or nonexistent id degrades to null (no throw, the rest of the patch
      // still applies); only a genuine read failure surfaces as
      // internal_error, matching resolveRelatedId's own contract.
      const resolved = await Promise.all(
        pendingRelatedIds.map(({ table, value }) => this.resolveRelatedId(table, value as string | null)),
      );
      pendingRelatedIds.forEach(({ key }, i) => {
        updates[COLUMN_FOR_FIELD[key]!] = resolved[i];
      });
    }

    const { data, error } = await this.db
      .from('maintenance_requests')
      .update(updates)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: fail CLOSED, not open. get() above already confirmed this id
    // exists, is in-org, and is readable/editable by this caller — so a
    // zero-row result here means RLS refused the WRITE itself (the row's
    // archived_at/cancelled_at flipped between that read and this write, or
    // a permission changed mid-request). That is a state-changed conflict,
    // not a missing/foreign row — get() already ruled the latter out.
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This request changed state and can no longer be edited this way. Reload and try again.',
      );
    }

    await audit(
      {
        event: 'maintenance_request.updated',
        entityType: 'maintenance_request',
        entityId: id,
        extra: { changed_keys: Object.keys(updates).filter((k) => k !== 'updated_at') },
      },
      this.ctx,
    );
  }

  /** manage-only. Sets status + archived_at TOGETHER, in one write — the DB
   *  has no lockstep trigger by design (plan C1), so this service owns
   *  keeping the two consistent on every transition.
   *
   *  Maintenance Resolved (owner decision D1 — a deliberate REVERSAL of the
   *  prior M1 fix): archive() now ACCEPTS both a cancelled row and a
   *  resolved row. Archive is a re-bucket ("get this off my active list"),
   *  not a second closed-state — a cancelled or resolved request is still
   *  perfectly nameable history, and hiding it from the active view is a
   *  legitimate housekeeping action a manage-holder should be able to take
   *  without StockPilot refusing. GC 12 (history is sacred, D4): this write
   *  NEVER includes resolved_at/resolved_by/resolved_by_name_snapshot/
   *  resolution_note/cancelled_at in its update object — archiving must
   *  never overwrite or clear any of those columns, only add archived_at on
   *  top of whatever closed state (if any) already exists. */
  async archive(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    assertPermission(this.ctx, 'maintenance_requests:manage');

    // Refuse only an ALREADY-archived request — re-archiving is the one
    // state transition that makes no sense (there is nothing left to
    // re-bucket). Narrow pre-read (status column only), same shape as
    // cycle-counts.ts's assign() header check — archive() had NO existence
    // check at all before the original fix, so a missing row here is
    // genuinely not_found, not a race.
    const { data: header, error: hErr } = await this.db
      .from('maintenance_requests')
      .select('archived_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Maintenance request not found.');
    if ((header as { archived_at: string | null }).archived_at) {
      throw new ServiceError('conflict', 'This request is already archived.');
    }

    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('maintenance_requests')
      .update({ status: 'archived', archived_at: now, updated_at: now })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: the pre-read above already confirmed the row exists — a zero-row
    // result here means it changed state (or the module got disabled)
    // between that read and this write. Conflict, not not_found: the row
    // is still there, just no longer writable the way this caller expects.
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This request changed state and can no longer be archived this way. Reload and try again.',
      );
    }
    await audit({ event: 'maintenance_request.archived', entityType: 'maintenance_request', entityId: id }, this.ctx);
  }

  /** Requester's OWN pre-archive request, or manage. Same lockstep
   *  discipline as archive(): status + cancelled_at in one write. */
  async cancel(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    // The authenticator answer first, as in update().
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    const detail = await this.get(id);
    const isManager = can(this.ctx, 'maintenance_requests:manage');
    if (!isManager && detail.requesterUserId !== this.ctx.userId) {
      throw new ServiceError('forbidden', 'Not your request.');
    }
    if (detail.archivedAt) throw new ServiceError('conflict', 'This request is archived.');
    if (detail.cancelledAt) throw new ServiceError('conflict', 'This request is already cancelled.');
    // Maintenance Resolved: a resolved request is closed the SAME way an
    // archived one is — cancel() means "never mind, this is no longer
    // relevant," which does not apply to a request the team has already
    // recorded as fixed. Unlike archive() (D1), there is no reversal here:
    // cancel refuses resolved for BOTH the requester and manage paths.
    if (detail.resolvedAt) {
      throw new ServiceError('conflict', 'This request is resolved and can no longer be cancelled.');
    }
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('maintenance_requests')
      .update({ status: 'cancelled', cancelled_at: now, updated_at: now })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      // TOCTOU guard — the same three write-time .is() predicates
      // resolve()'s UPDATE carries. The read-time checks above race this
      // write: a request resolved (or archived, or cancelled by a repeat
      // click) between get()'s read and here would otherwise still match
      // on org+id alone and be clobbered to cancelled, silently
      // overwriting the recorded close-out. With the predicates, a row
      // whose state moved matches zero rows and the C2 guard below turns
      // that into the same conflict the pre-checks would have raised.
      .is('resolved_at', null)
      .is('archived_at', null)
      .is('cancelled_at', null)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: get() above already confirmed existence and the archivedAt check
    // just passed — a zero-row result here means the row's state moved
    // between that read and this write (e.g. someone else archived it, or
    // a repeat cancel raced itself). Conflict, not not_found.
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This request changed state and can no longer be cancelled this way. Reload and try again.',
      );
    }
    await audit({ event: 'maintenance_request.cancelled', entityType: 'maintenance_request', entityId: id }, this.ctx);
  }

  /** manage-only close-out (owner decision D1/D2). Records a StockPilot-local
   *  resolution: status + resolved_at + resolved_by + name snapshot + the
   *  note, in ONE guarded write. Proof photos are uploaded by the dialog
   *  BEFORE this call (kind='resolution', request still open) — this method
   *  never touches Storage. Requester notification (both channels) fires
   *  fire-and-forget AFTER the audit write; the email is at-most-once via
   *  resolution_email_sent_at (server/email/maintenance-resolved.ts). */
  async resolve(id: string, input: unknown): Promise<void> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    assertPermission(this.ctx, 'maintenance_requests:manage');

    const parsed = maintenanceResolveSchema.safeParse(input);
    if (!parsed.success) {
      throw new ServiceError('validation_error', parsed.error.issues[0]?.message ?? 'Please check the resolution note.');
    }
    const note = parsed.data.note;

    const { data: header, error: hErr } = await this.db
      .from('maintenance_requests')
      .select('archived_at, cancelled_at, resolved_at, requester_user_id, request_number, created_at, subject')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Maintenance request not found.');
    const h = header as {
      archived_at: string | null;
      cancelled_at: string | null;
      resolved_at: string | null;
      requester_user_id: string | null;
      request_number: number | null;
      created_at: string | null;
      subject: string | null;
    };
    if (h.archived_at) throw new ServiceError('conflict', 'This request is archived and can no longer be resolved.');
    if (h.cancelled_at) throw new ServiceError('conflict', 'This request is cancelled and can no longer be resolved.');
    if (h.resolved_at) throw new ServiceError('conflict', 'This request is already resolved.');

    // Resolver display-name snapshot — the create() identity-snapshot pattern:
    // the authenticated profile, never client input.
    const { data: profile } = await this.db
      .from('user_profiles')
      .select('full_name, email')
      .eq('id', this.ctx.userId)
      .maybeSingle();
    const resolverName = (
      (profile?.full_name as string | null | undefined)?.trim() ||
      (profile?.email as string | null | undefined) ||
      'Unknown'
    ).slice(0, 200);

    const { count: proofCount } = await this.db
      .from('maintenance_request_attachments')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('maintenance_request_id', id)
      .eq('kind', 'resolution');

    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('maintenance_requests')
      .update({
        status: 'resolved',
        resolved_at: now,
        resolved_by: this.ctx.userId,
        resolved_by_name_snapshot: resolverName,
        resolution_note: note,
        updated_at: now,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .is('resolved_at', null)
      .is('archived_at', null)
      .is('cancelled_at', null)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: the pre-read above already confirmed the row exists and was open —
    // a zero-row result here means it changed state between that read and
    // this write. Conflict, not not_found: fail CLOSED, no phantom audit.
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This request changed state and can no longer be resolved this way. Reload and try again.',
      );
    }

    await audit(
      {
        event: 'maintenance_request.resolved',
        entityType: 'maintenance_request',
        entityId: id,
        // NEVER the note text (GC 16/27 posture) — only whether one exists
        // and how many resolution-kind photos back it up.
        extra: { has_note: true, proof_photo_count: proofCount ?? 0 },
      },
      this.ctx,
    );

    const handle =
      formatMaintenanceRequestNumber(h.request_number, h.created_at) ?? `MR-${id.slice(0, 8)}`;

    // Channel (a): in-app/push — suppressed for self-resolve (a manage-
    // holder resolving their OWN submitted request), pref-gated fail-open
    // inside notifyMaintenanceEvent.
    if (h.requester_user_id && h.requester_user_id !== this.ctx.userId) {
      this.emitNotify({
        organizationId: this.ctx.organizationId,
        event: 'resolved',
        requestId: id,
        requestHandle: handle,
        subject: h.subject ?? '',
        actorUserId: this.ctx.userId,
        targetUserId: h.requester_user_id,
      });
    }

    // Share link for the email's proof-photo proxy URLs — same conditions
    // as before (photos of ANY kind + org setting), manage always eligible;
    // a ServiceError from it degrades to "no link" rather than failing this
    // already-committed resolution (the email falls back to its in-app
    // line). Mig 0330: the DB now stores only the token's hash, so the
    // PLAINTEXT handed out here must be threaded into the email send below —
    // the sender does not read it back at send time.
    let shareToken: string | null = null;
    try {
      const { count: anyPhotos } = await this.db
        .from('maintenance_request_attachments')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('maintenance_request_id', id);
      if ((anyPhotos ?? 0) > 0 && (await maintenanceShareLinksEnabled(this.ctx))) {
        // Never ends a link (one in a sent draft keeps working); null when
        // the live link's address cannot be made again, after a revoke, or
        // with links switched off: the email then goes without photo links.
        shareToken = (await new MaintenanceShareLinksService(this.ctx).linkForResolvedEmail(id))?.token ?? null;
      }
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
    }

    // Channel (b): the at-most-once email. Fire-and-forget; the stamp column
    // (server/email/maintenance-resolved.ts) makes replays safe regardless
    // of what happens to this promise. M3 fix wave: createAdminClient() is
    // constructed INSIDE this async boundary, not passed as a bare argument
    // — the old shape evaluated it EAGERLY, before any .catch() was even
    // attached, so a throw there (unset SUPABASE_SERVICE_ROLE_KEY — the
    // documented 2026-07-21 outage class) would escape resolve() entirely:
    // the resolution had already committed and audited above, but the
    // caller saw an unhandled exception, the resolution_email_sent_at stamp
    // was never claimed, and a retry then 409s (resolved_at is already set)
    // with no path to resend. Wrapping construction in the SAME try/catch as
    // the send makes that throw just another best-effort failure, exactly
    // like a send_failed from inside maybeSendMaintenanceResolvedEmail
    // itself. Kept alive past the response (lib/defer.ts keepAlive): a bare
    // `void (async () => ...)()` held nothing once resolve() returned, so a
    // suspended instance never sent the email (the stamp makes a resend safe,
    // but nothing resends it).
    keepAlive(
      (async () => {
        try {
          await maybeSendMaintenanceResolvedEmail(createAdminClient(), id, {
            appUrl: APP_URL,
            shareToken,
          });
        } catch (err) {
          void reportError(err instanceof Error ? err : new Error(String(err)), {
            tag: 'maintenance_resolved.email',
            extra: { requestId: id },
          });
        }
      })(),
    );
  }

  /** manage-only. "Local owner" is a StockPilot coordinator, never a
   *  Zendesk assignee (permissions.ts doc comment). */
  async assignLocalOwner(id: string, userId: string | null): Promise<void> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    assertPermission(this.ctx, 'maintenance_requests:manage');

    if (userId !== null) {
      // I2: uuid-shape validation FIRST — the column's only constraint is a
      // FK to auth.users(id), so without this a garbage string reaches
      // Postgres and comes back as an opaque 22P02 internal_error instead
      // of a clear, actionable validation_error.
      if (!uuidSchema.safeParse(userId).success) {
        throw new ServiceError('validation_error', 'That is not a valid user id.');
      }
      // I2: cross-org tampering check, same shape as cycle-counts.ts's
      // assign(). The FK is to auth.users, NOT organization_members, so
      // without this a foreign-org uuid the caller happens to know is a
      // perfectly valid write — it would silently route the request (and
      // the "assigned to you" notification + detail-page display) to
      // someone outside this organization entirely.
      // The database guard (tg_maintenance_requests_guard) also refuses a
      // membership whose act-as time has ended and a disabled account, with
      // this same sentence. Asking the same here answers it as a plain
      // refusal before any write.
      const { data: member, error: mErr } = await this.db
        .from('organization_members')
        .select('id, impersonation_expires_at, user:user_profiles!user_id (disabled_at)')
        .eq('organization_id', this.ctx.organizationId)
        .eq('user_id', userId)
        .not('accepted_at', 'is', null)
        .maybeSingle();
      if (mErr) throw new ServiceError('internal_error', mErr.message);
      const row = member as {
        impersonation_expires_at?: string | null;
        user?: { disabled_at: string | null } | { disabled_at: string | null }[] | null;
      } | null;
      const profile = Array.isArray(row?.user) ? row?.user[0] : row?.user;
      const seatEnded =
        typeof row?.impersonation_expires_at === 'string' &&
        new Date(row.impersonation_expires_at).getTime() <= Date.now();
      if (!row || seatEnded || Boolean(profile?.disabled_at)) {
        throw new ServiceError('validation_error', LOCAL_OWNER_NOT_ACTIVE_MEMBER);
      }
    }

    const { data, error } = await this.db
      .from('maintenance_requests')
      // request_number/created_at/subject ride along on the SAME write —
      // Task 21's emit hook below needs them for the notification
      // title/body, and this avoids a second round trip just to re-read
      // what this update already touched.
      .update({ local_owner_user_id: userId, updated_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id, request_number, created_at, subject')
      .maybeSingle();
    // The guard's own refusal of the person named (the membership or the
    // account changed after the check above): the same plain refusal.
    if (error?.code === '42501' && error.message === LOCAL_OWNER_NOT_ACTIVE_MEMBER) {
      throw new ServiceError('validation_error', LOCAL_OWNER_NOT_ACTIVE_MEMBER);
    }
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: assignLocalOwner() never pre-reads the row (unlike update()/
    // cancel()/recordDraftOpened(), which route through get() first) — a
    // zero-row result here is the FIRST and only existence signal this
    // method gets, so a stale/foreign id reads as not_found, not conflict.
    if (!data) throw new ServiceError('not_found', 'Maintenance request not found.');
    await audit(
      {
        event: 'maintenance_request.owner_assigned',
        entityType: 'maintenance_request',
        entityId: id,
        extra: { local_owner_user_id: userId },
      },
      this.ctx,
    );

    // Task 21: only a real assignment (never a clear-to-null) is worth a
    // ping — fire-and-forget, AFTER the audit write, same as create().
    // Suppress self-assignment notifications to prevent a manager from being
    // pinged about their own action.
    if (userId !== null && userId !== this.ctx.userId) {
      this.emitNotify({
        organizationId: this.ctx.organizationId,
        event: 'assigned',
        requestId: id,
        requestHandle:
          formatMaintenanceRequestNumber(data.request_number as number | null, data.created_at as string | null) ??
          `MR-${id.slice(0, 8)}`,
        subject: (data.subject as string | null) ?? '',
        actorUserId: this.ctx.userId,
        targetUserId: userId,
      });
    }
  }

  /** manage-only internal note — NEVER visible to the requester, NEVER
   *  synced anywhere (0314: notes RLS is manage-only in both directions). */
  async addNote(id: string, body: string): Promise<{ id: string }> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    assertPermission(this.ctx, 'maintenance_requests:manage');
    const text = body.trim();
    if (!text || text.length > 4000) {
      throw new ServiceError('validation_error', 'Notes must be 1 to 4,000 characters.');
    }

    // M3: confirm the parent exists in THIS org before inserting. Without
    // this, a foreign/stale id trips the notes INSERT RLS policy's `exists
    // (... maintenance_requests r ...)` check and comes back as an opaque
    // internal_error instead of a clear not_found — narrow read, same shape
    // as archive()'s pre-check above.
    const { data: parent, error: pErr } = await this.db
      .from('maintenance_requests')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (pErr) throw new ServiceError('internal_error', pErr.message);
    if (!parent) throw new ServiceError('not_found', 'Maintenance request not found.');

    const { data, error } = await this.db
      .from('maintenance_request_notes')
      .insert({
        organization_id: this.ctx.organizationId,
        maintenance_request_id: id,
        author_user_id: this.ctx.userId,
        body: text,
      })
      .select('id')
      .single();
    if (error || !data) throw new ServiceError('internal_error', error?.message ?? 'Could not add the note.');
    await audit({ event: 'maintenance_request.note_added', entityType: 'maintenance_request', entityId: id }, this.ctx);
    return { id: data.id as string };
  }

  async listNotes(
    id: string,
  ): Promise<{ id: string; authorUserId: string | null; body: string; createdAt: string }[]> {
    // NOT module-gated (0314 Q3): notes are part of request history, and a
    // manage-holder still needs to read them (triage, wind-down) after a
    // disable. The manage permission check below is untouched — do not
    // "restore" the module gate here.
    assertPermission(this.ctx, 'maintenance_requests:manage');
    const { data, error } = await this.db
      .from('maintenance_request_notes')
      .select('id, author_user_id, body, created_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('maintenance_request_id', id)
      .order('created_at', { ascending: true })
      // M4: an internal notes thread has no pagination UI — cap it so a
      // pathological request can't pull an unbounded row set.
      .limit(500);
    if (error) throw new ServiceError('internal_error', error.message);
    return ((data ?? []) as Record<string, unknown>[]).map((n) => ({
      id: n.id as string,
      authorUserId: (n.author_user_id as string | null) ?? null,
      body: n.body as string,
      createdAt: n.created_at as string,
    }));
  }

  /** Records that a DRAFT WAS OPENED. Nothing more is knowable (brief §20/
   *  21) — StockPilot cannot observe Send, delivery, or Zendesk ticket
   *  creation. The first-open timestamp is sticky; only the count moves on
   *  a re-open. */
  async recordDraftOpened(id: string): Promise<{ openCount: number }> {
    assertModuleEnabled(this.ctx, 'maintenance_requests');
    // The authenticator answer first, as in update().
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    const detail = await this.get(id);

    // C1: get() only decided whether this caller may VIEW the row (owner OR
    // read_all/manage — I1). Recording a draft-open is a WRITE, and 0314's
    // UPDATE policy is narrower than that: the requester may write ONLY
    // while archived_at/cancelled_at are both null, and a plain read_all
    // holder who is neither the requester nor a manage-holder has no write
    // path at all. Without this explicit decision, that combination
    // reached the .update() below, RLS matched 0 rows, `error` came back
    // null (a no-op UPDATE is not a Postgres error), and the method
    // returned an openCount that was never persisted while audit()
    // recorded a draft_opened event for a mutation that never happened.
    const isManager = can(this.ctx, 'maintenance_requests:manage');
    if (!isManager && detail.requesterUserId !== this.ctx.userId) {
      throw new ServiceError('forbidden', 'Not your request.');
    }
    // C1: closed-state guard mirroring RLS's `using` clause — the
    // requester's own write path there requires archived_at IS NULL AND
    // cancelled_at IS NULL AND (Maintenance Resolved) resolved_at IS NULL;
    // manage/manager bypasses it entirely, same as update()'s identical
    // guard.
    if (!isManager && (detail.archivedAt || detail.cancelledAt || detail.resolvedAt)) {
      throw new ServiceError('conflict', 'This request is closed and can no longer be edited.');
    }

    const openCount = detail.outlookDraftOpenCount + 1;
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('maintenance_requests')
      .update({
        outlook_draft_opened_at: detail.outlookDraftOpenedAt ?? now,
        outlook_draft_open_count: openCount,
        status: detail.status === 'saved' ? 'draft_opened' : detail.status,
        updated_at: now,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // C2: the checks above already confirmed existence + writability — a
    // zero-row result here means state moved between that read and this
    // write. Conflict, not not_found. Audit only fires AFTER this guard, so
    // a phantom mutation is never recorded as though it happened.
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This request changed state and can no longer be edited this way. Reload and try again.',
      );
    }
    await audit(
      {
        event: 'maintenance_request.draft_opened',
        entityType: 'maintenance_request',
        entityId: id,
        extra: { open_count: openCount },
      },
      this.ctx,
    );
    return { openCount };
  }

  /** Assembles the pure-builder input SERVER-side: related-record facts are
   *  snapshotted from the database (never client payloads), and record URLs
   *  use the APP_URL convention (never window.location — there is no window
   *  here). Read-only: never writes, never audits.
   *
   *  RETURNS CONTENT AND ROUTING SEPARATELY (per-org email routing,
   *  migration 0337). `content` is always built — the detail page renders
   *  related-record panels from it regardless of routing — while
   *  `emailRouting` says whether a compose action may exist at all:
   *  'valid' carries the org's resolved recipients as plain strings (the
   *  surfaces re-brand through the validating factory at their own seam),
   *  'unset' means the action is HIDDEN, 'invalid' means the stored value
   *  failed the factory and the action is hidden with the reason surfaced
   *  to admins only. The compiled sample constants appear ONLY when the
   *  `email_routing` column does not exist yet (the code-before-migration
   *  window; see the routing read below).
   *
   *  NOT module-gated (0314 Q3, by extension of get()): this only renders
   *  text off data get() already exposes post-disable, and the requester
   *  could copy the same content straight off the detail page — gating the
   *  render would just be theater on top of an already-readable read. Do
   *  not add an assertModuleEnabled call here. */
  async emailInput(
    id: string,
    opts: { shareUrl: string | null },
  ): Promise<{ content: MaintenanceEmailContent; emailRouting: OrgEmailRoutingState }> {
    const detail = await this.get(id);
    const requestNumber =
      formatMaintenanceRequestNumber(detail.requestNumber, detail.createdAt) ?? String(detail.requestNumber);

    let relatedItem: MaintenanceEmailInput['relatedItem'] = null;
    if (detail.relatedItemId) {
      // Master brief §8's item field list — name/SKU/barcode/model number/
      // warehouse/location/link, deliberately NO asset tag (audit Q6: no
      // `asset_tag` column exists anywhere). Warehouse/location are two
      // hops out: item -> primary_location_id -> locations row ->
      // warehouse_id -> warehouses row. Same 2-hop embed shape the
      // relatedRental block below already uses successfully
      // (rentals -> rental_lines -> inventory_items) — cast through
      // `unknown` first for the same reason (Database=any makes
      // supabase-js infer a structurally different, incompatible shape for
      // a nested embed than the real PostgREST response).
      const { data: item } = await this.db
        .from('inventory_items')
        .select('id, name, sku, barcode, model_number, locations!primary_location_id(name, warehouses!warehouse_id(name))')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', detail.relatedItemId)
        .maybeSingle();
      if (item) {
        const loc =
          (item.locations as unknown as { name: string; warehouses: { name: string } | null } | null) ?? null;
        relatedItem = {
          name: item.name as string,
          sku: (item.sku as string | null) ?? null,
          barcode: (item.barcode as string | null) ?? null,
          modelNumber: (item.model_number as string | null) ?? null,
          warehouseName: loc?.warehouses?.name ?? null,
          locationName: loc?.name ?? null,
          url: `${APP_URL}/dashboard/inventory/${item.id}`,
        };
      }
    }

    let relatedOrder: MaintenanceEmailInput['relatedOrder'] = null;
    if (detail.relatedOrderRequestId) {
      // order_requests has no `requested_for` column (0044_order_requests.sql
      // defines requester_name/requester_email/requester_user_id) — the
      // brief's sketch named the wrong column; requester_name is the real
      // "who this order is for" field or-requests.ts reads elsewhere.
      //
      // Fix wave 2 (I2): extended with §8's remaining two order fields, in
      // the SAME query (one extended embed, not a second round trip) — the
      // same 2-hop shape the relatedRental block below already uses.
      // `charters!delivery_charter_id(name)` (0110_orders_delivery_charter.
      // sql:27-29) is the delivery site; `order_request_lines(inventory_
      // items(name))` (0044_order_requests.sql:83) is the relevant item
      // names.
      const { data: order } = await this.db
        .from('order_requests')
        .select(
          'id, order_number, requester_name, charters!delivery_charter_id(name), order_request_lines(inventory_items(name))',
        )
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', detail.relatedOrderRequestId)
        .maybeSingle();
      if (order) {
        // Cast through `unknown` first: with Database=any, supabase-js's
        // select-string parser infers a structurally different (and
        // incompatible) shape for a nested embed than the real PostgREST
        // response — same reason the relatedItem/relatedRental blocks in
        // this method cast the same way.
        const deliveryCharter = (order.charters as unknown as { name: string } | null) ?? null;
        const lines =
          (order.order_request_lines as unknown as { inventory_items: { name: string } | null }[] | null) ?? [];
        const allItemNames = lines
          .map((l) => l.inventory_items?.name)
          .filter((n): n is string => Boolean(n));
        const itemNames = allItemNames.slice(0, MAX_RELATED_ORDER_ITEM_NAMES);
        relatedOrder = {
          handle: formatOrderNumber(order.order_number as number | null) ?? (order.id as string).slice(0, 8).toUpperCase(),
          requestedFor: (order.requester_name as string | null) ?? null,
          deliverySiteName: deliveryCharter?.name ?? null,
          itemNames,
          totalItemCount: allItemNames.length,
          url: `${APP_URL}/dashboard/orders/${order.id}`,
        };
      }
    }

    // F1-5: the location the request is about (an escalated exception's rack,
    // Staging or Unplaced; any request with a related location). Names only.
    // Its read error is bound: a failed read is reported and the line is left
    // out (the email builder drops this line first anyway), never guessed.
    let relatedLocation: MaintenanceEmailInput['relatedLocation'] = null;
    if (detail.relatedLocationId) {
      const { data: location, error: locationError } = await this.db
        .from('locations')
        .select('id, name, warehouses!warehouse_id(name)')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', detail.relatedLocationId)
        .maybeSingle();
      if (locationError) {
        void reportError(new Error('Related location read failed; the email omits it'), {
          tag: 'maintenance.email_location_read',
          level: 'warning',
          organizationId: this.ctx.organizationId,
          extra: { requestId: id, detail: locationError.message },
        });
      } else if (location) {
        const warehouse = (location.warehouses as unknown as { name: string } | null) ?? null;
        relatedLocation = {
          name: location.name as string,
          warehouseName: warehouse?.name ?? null,
        };
      }
    }

    let relatedRental: MaintenanceEmailInput['relatedRental'] = null;
    if (detail.relatedRentalId) {
      // 0131_rentals.sql: rental line items live in `rental_lines`
      // (rental_id, item_id, quantity), NOT `rental_items` — the brief's
      // sketch used the wrong table name. borrower_name IS a real, always-
      // populated column on `rentals` itself (0131:40-41), so no embed is
      // needed for that half.
      const { data: rental } = await this.db
        .from('rentals')
        .select('id, borrower_name, rental_lines(inventory_items(name))')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', detail.relatedRentalId)
        .maybeSingle();
      if (rental) {
        // Cast through `unknown` first: with Database=any, supabase-js's
        // select-string parser infers a structurally different (and
        // incompatible) shape for a nested embed than the real PostgREST
        // response, so a direct `as` is rejected as a "may be a mistake"
        // conversion — same reason every other row in this file is cast
        // via `Record<string, unknown>` rather than trusting inference.
        const lines =
          (rental.rental_lines as unknown as { inventory_items: { name: string } | null }[] | null) ?? [];
        const items = lines.map((l) => l.inventory_items?.name).filter((n): n is string => Boolean(n));
        relatedRental = {
          itemNames: items,
          borrowerName: (rental.borrower_name as string | null) ?? null,
          url: `${APP_URL}/dashboard/rentals/${rental.id}`,
        };
      }
    }

    // Org timezone display for the Submitted line, PLUS the per-org email
    // routing — one row, one read. Via ctx.supabase (user-authed,
    // RLS-scoped to the caller's own org): every member may read both
    // columns (organizations_select), and the TO/CC are printed in the
    // email UI, so they are not secrets.
    //
    // DEPLOY-ORDER SAFETY: this feature must FAIL OPEN while the
    // `email_routing` column does not exist (code deployed before migration
    // 0337). That window errors the WHOLE select with Postgres 42703, so the
    // read retries with 'timezone' alone and records routing as 'fallback' —
    // which `maintenanceRecipientsForRouting` maps to the compiled sample
    // constants. Once the column exists this branch is never taken; an unset
    // org is 'unset' (action hidden) and an invalid value fails CLOSED.
    let orgRow: { timezone?: string | null; email_routing?: unknown } | null = null;
    let routingRead: OrgEmailRoutingReadState;
    const firstTry = await this.db
      .from('organizations')
      .select('timezone, email_routing')
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    if (firstTry.error) {
      if (firstTry.error.code !== '42703') {
        throw new ServiceError('internal_error', firstTry.error.message);
      }
      const retry = await this.db
        .from('organizations')
        .select('timezone')
        .eq('id', this.ctx.organizationId)
        .maybeSingle();
      orgRow = (retry.data as { timezone?: string | null } | null) ?? null;
      routingRead = { state: 'fallback' };
    } else {
      orgRow = (firstTry.data as { timezone?: string | null; email_routing?: unknown } | null) ?? null;
      routingRead = parseOrgEmailRouting(orgRow?.email_routing, 'maintenance_request');
    }

    // Fold the read into the resolution the surfaces consume: 'valid' with
    // plain-string recipients (fallback included — the compiled pair is a
    // routable pair), else the hidden/invalid state as-is.
    const recipients = maintenanceRecipientsForRouting(routingRead);
    const emailRouting: OrgEmailRoutingState = recipients
      ? {
          state: 'valid',
          recipients: {
            to: recipients.to,
            cc: recipients.cc,
            ...(recipients.toName !== undefined ? { toName: recipients.toName } : {}),
            ...(recipients.ccName !== undefined ? { ccName: recipients.ccName } : {}),
          },
        }
      : routingRead.state === 'invalid'
        ? { state: 'invalid', reason: routingRead.reason }
        : { state: 'unset' };

    // Through the ONE resolver, so no surface carries a private copy of the
    // org-timezone default. See resolveOrgTimezone in @stockpilot/core.
    const tz = resolveOrgTimezone(orgRow?.timezone as string | null);
    const submittedAtDisplay = formatOrgDateTime(detail.createdAt, { dateStyle: 'long', timeStyle: 'short' }, tz);

    const content: MaintenanceEmailContent = {
      requestNumber,
      subject: detail.subject,
      description: detail.description,
      category: detail.category,
      priority: detail.priority,
      submittedAtDisplay,
      requesterName: detail.requesterName,
      requesterEmail: detail.requesterEmail,
      requesterPhone: detail.requesterPhone,
      siteName: detail.siteName,
      department: detail.department,
      building: detail.building,
      roomOrArea: detail.roomOrArea,
      accessInstructions: detail.accessInstructions,
      relatedItem,
      relatedOrder,
      relatedRental,
      relatedLocation,
      photoCount: detail.photoCount,
      shareUrl: opts.shareUrl,
    };
    return { content, emailRouting };
  }

  /**
   * Real, per-event rows for the detail page's "StockPilot activity"
   * timeline (fix wave Important 1) — the same precedent
   * components/orders/order-timeline.tsx already established for orders,
   * adapted for maintenance's distinct audit-read permission boundary (see
   * the TIMELINE_ALLOWED_EVENTS doc comment above this class).
   *
   * `this.get(id)` re-derives get()'s OWN view boundary (requester-own OR
   * read_all OR manage) FIRST, on the RLS-scoped `ctx.supabase` client —
   * exactly mirroring emailInput()'s own shape. If this caller cannot view
   * the request at all, get() throws not_found and the admin client below
   * is never even constructed, let alone queried: a viewer who cannot see
   * the request never reaches the audit read.
   *
   * NOT module-gated (0314 Q3, by extension of get()): this only surfaces
   * history off rows get() already exposes post-disable.
   */
  async listTimelineEvents(id: string): Promise<MaintenanceTimelineEvent[]> {
    await this.get(id);

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('audit_logs')
      .select('event, created_at, metadata')
      .eq('organization_id', this.ctx.organizationId)
      .filter('metadata->>entity_id', 'eq', id)
      .in('event', TIMELINE_ALLOWED_EVENTS)
      .order('created_at', { ascending: true });
    if (error) throw new ServiceError('internal_error', error.message);

    return ((data ?? []) as Record<string, unknown>[])
      .map((r) => ({
        event: r.event as string,
        createdAt: r.created_at as string,
        extra: (r.metadata as Record<string, unknown> | null) ?? {},
      }))
      // JS-side re-filter (suspenders to the query's `.in()` belt): never
      // trust a query-shape guard alone to be the ONLY thing standing
      // between an unlisted event and the page — same defensive-redundancy
      // posture maintenance-attachments.ts's validateFinalizePath uses.
      .filter((r): r is MaintenanceTimelineEvent => TIMELINE_ALLOWED_EVENT_SET.has(r.event));
  }
}
