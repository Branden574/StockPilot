import 'server-only';

import { assertWarehouseAccess } from '@/lib/auth/warehouse';
import {
  BUNDLE_DUPLICATE_COMPONENT,
  BUNDLE_NO_REQUIRED_COMPONENT,
  componentItemsDistinct,
  componentsHaveRequired,
} from '@/lib/bundles/component-set';
import {
  HAND_OUT_EVENT_CHOICE_REQUIRED,
  HAND_OUT_EVENT_TAKEN,
} from '@/lib/bundles/hand-out-event-words';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { audit } from './audit';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { readOpenEventsForKit, type KitHandOutEvent } from './kit-hand-out-events';
import { dbGuardRefusal } from './lib/db-guard-refusal';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';

import { roleCanHandOutKits } from '@stockpilot/core';

export interface BundleRow {
  id: string;
  organization_id: string;
  name: string;
  sku: string | null;
  description: string | null;
  is_active: boolean;
  preassembly_enabled: boolean;
  phantom_item_id: string | null;
  archived_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BundleComponentRow {
  bundle_id: string;
  item_id: string;
  quantity: number;
  is_optional: boolean;
}

export interface BundleComponent {
  itemId: string;
  itemName: string;
  itemSku: string;
  itemQuantityOnHand: number;
  unitCost: number;
  /** Per-bundle qty — units of this item per 1 kit. */
  quantity: number;
  isOptional: boolean;
}

export interface BundleSummary {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  preassemblyEnabled: boolean;
  preassembledQty: number;
  componentCount: number;
  lastDistributedAt: string | null;
  archivedAt: string | null;
}

export interface BundleDetail {
  bundle: BundleRow;
  components: BundleComponent[];
  phantom: {
    id: string;
    quantityOnHand: number;
    warehouseId: string | null;
    /** Set when the kit's stock item was soft-deleted; its kits cannot be used. */
    deletedAt: string | null;
  } | null;
}

/**
 * Per-component preview row. `drawnFromComponents` is what we'd subtract
 * from this item's stock; `shortage` is what's missing if stock is too
 * thin. When phantom kits cover part of the run, both numbers reflect
 * only the *virtual* remainder.
 */
export interface DistributionPreviewComponent {
  itemId: string;
  itemName: string;
  itemSku: string;
  unitCost: number;
  perBundleQty: number;
  isOptional: boolean;
  needed: number;
  available: number;
  drawnFromComponents: number;
  shortage: number;
}

export interface DistributionPreview {
  bundleId: string;
  quantity: number;
  fromPhantom: number;
  fromComponents: number;
  components: DistributionPreviewComponent[];
  hasShortage: boolean;
  totalShortageItems: number;
  totalShortageUnits: number;
}

/** One row of a kit's distribution history, as the kit page lists it. */
export interface BundleDistributionRow {
  id: string;
  warehouse_id: string;
  quantity: number;
  schedule_event_id: string | null;
  notes: string | null;
  shortage_recorded: boolean;
  distributed_at: string;
}

/** The columns recentDistributions reads: the ones the kit page shows, and no
 *  other (the row also carries its retry key, which no page shows). */
export const RECENT_DISTRIBUTION_COLUMNS =
  'id, warehouse_id, quantity, schedule_event_id, notes, shortage_recorded, distributed_at';

export interface CreateBundleInput {
  name: string;
  sku?: string | null;
  description?: string | null;
  preassemblyEnabled?: boolean;
  components: Array<{
    itemId: string;
    quantity: number;
    isOptional?: boolean;
  }>;
}

export interface UpdateBundleInput {
  name?: string;
  sku?: string | null;
  description?: string | null;
  isActive?: boolean;
  preassemblyEnabled?: boolean;
  components?: Array<{
    itemId: string;
    quantity: number;
    isOptional?: boolean;
  }>;
}

export interface DistributeInput {
  quantity: number;
  warehouseId: string;
  scheduleEventId?: string | null;
  notes?: string | null;
  allowShortage?: boolean;
  /**
   * Client-minted UUID (0347). A retry that carries the SAME key returns the
   * ORIGINAL distribution instead of drawing components again; the same key
   * with a different quantity/warehouse/shortage/event is refused as a
   * conflict. Mobile mints one before its first attempt and replays it from
   * the offline outbox; the web modal sends none (historical path).
   */
  idempotencyKey?: string | null;
  /**
   * B162: the person said this hand-out is for no event. Read only together
   * with `eventChoiceRequired`.
   */
  notForAnEvent?: boolean;
  /**
   * B162: the caller is a form that asks which event the hand-out is for (the
   * kit page). With it set, a hand-out that names no event and does not say
   * `notForAnEvent` is refused, before anything is drawn, while an open event
   * names this kit from this warehouse and has no hand-out of its own. A
   * caller that leaves it out (a phone build that has no such field) is
   * answered as before.
   */
  eventChoiceRequired?: boolean;
}

/**
 * Refusals assemble_bundle() / distribute_bundle() raise since 0365, as the
 * sentences the web modal and the phone show verbatim.
 */
/**
 * A bundle SKU is unique per organization (bundles_org_sku_unique, 0040). The
 * insert/update used to pass the 23505 through as internal_error, so a typed
 * duplicate showed "An internal error occurred". Say what is wrong instead.
 */
export const BUNDLE_SKU_TAKEN =
  'A bundle with that SKU already exists. Choose another SKU, or use Auto to generate one.';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A component set naming one item twice is refused before anything is
 *  written: (bundle_id, item_id) is the table's key, so the second row would
 *  fail the insert, or the upsert, part way through (L10). So is a set with no
 *  required component: since 0415 no kit can be built from it. */
function assertComponentSet(
  components: ReadonlyArray<{ itemId: string; isOptional?: boolean }>,
): void {
  if (!componentItemsDistinct(components)) {
    throw new ServiceError('validation_error', BUNDLE_DUPLICATE_COMPONENT);
  }
  if (!componentsHaveRequired(components)) {
    throw new ServiceError('validation_error', BUNDLE_NO_REQUIRED_COMPONENT);
  }
}

function bundleWriteError(error: { code?: string; message: string }): ServiceError {
  if (error.code === '23505' && /bundles_org_sku_unique/.test(error.message)) {
    return new ServiceError('conflict', BUNDLE_SKU_TAKEN);
  }
  return new ServiceError('internal_error', error.message);
}

export const BUNDLE_COMPONENT_NOT_IN_WAREHOUSE =
  "A component of this kit isn't stocked at this warehouse. Assemble the kit where its components are.";
export const BUNDLE_PHANTOM_DELETED =
  "This kit's stock item was deleted, so no more can be assembled.";
export const BUNDLE_COMPONENT_NOT_VISIBLE =
  "A component of this kit isn't in your inventory view, so the kit can't be built from it.";
/** 0415: assemble_bundle and distribute_bundle build no kit from a bundle
 *  whose components are all optional, or that has none. */
export const BUNDLE_NO_REQUIRED_COMPONENTS =
  "This kit has no required component, so it can't be built from components. Edit the bundle and mark at least one component as required.";
/** 0415: a component naming another organization's item is refused by name
 *  (the component policy no longer lets one be saved). */
export const BUNDLE_COMPONENT_NOT_IN_ORG =
  "A component of this kit is an item of another organization, so the kit can't be built. Edit the bundle and remove that component.";
/** 0415: a distribution linked to an event outside the kit's organization (or
 *  to one deleted meanwhile) is refused before anything is drawn. */
export const BUNDLE_SCHEDULE_EVENT_NOT_FOUND =
  "The linked schedule event wasn't found in this organization, so nothing was distributed. Link another event, or none.";
/** 0415: a component naming the kit's own item (the item its pre-assembled
 *  kits are counted on) is refused when kits are built from components;
 *  assembling one used to count kits that were never put together. */
export const BUNDLE_COMPONENT_IS_KIT_ITEM =
  "A component of this kit is the kit's own pre-assembled stock, so the kit can't be built from it. Edit the bundle and remove that component.";
/** 0415: a kit whose pre-assembled stock is recorded on an item that is not
 *  its own kit item (another organization's, a regular item, or one another
 *  bundle names) is refused before anything moves. Only the database links a
 *  kit item, so only support can repair one. */
export const BUNDLE_PHANTOM_NOT_KIT_ITEM =
  "This kit's pre-assembled stock is linked to an item that isn't this kit's own kit item, so nothing was assembled or handed out. Contact support to repair the bundle.";
/** A kit is handed out only by a manager or above (roleCanHandOutKits, the
 *  database's own floor), whatever the permissions say. */
export const KIT_HAND_OUT_MANAGER_ONLY =
  'Only a manager can hand out a kit. Ask a manager to hand this one out.';

/**
 * The refusals assemble_bundle() and distribute_bundle() raise by name (0365,
 * 0415), as the ServiceError whose sentence the web modal and the phone show
 * (the phone reaches distribute through the API, which forwards the
 * message), or null for any other error. ScheduleService's completion shows
 * the same sentence.
 */
export function kitRefusal(message: string): ServiceError | null {
  if (message.includes('bundle_no_required_components')) {
    return new ServiceError('validation_error', BUNDLE_NO_REQUIRED_COMPONENTS);
  }
  if (message.includes('component_not_in_org')) {
    return new ServiceError('validation_error', BUNDLE_COMPONENT_NOT_IN_ORG);
  }
  if (message.includes('component_not_visible')) {
    return new ServiceError('validation_error', BUNDLE_COMPONENT_NOT_VISIBLE);
  }
  if (message.includes('schedule_event_not_found')) {
    return new ServiceError('not_found', BUNDLE_SCHEDULE_EVENT_NOT_FOUND);
  }
  if (message.includes('component_is_kit_item')) {
    return new ServiceError('validation_error', BUNDLE_COMPONENT_IS_KIT_ITEM);
  }
  if (message.includes('phantom_not_kit_item')) {
    return new ServiceError('validation_error', BUNDLE_PHANTOM_NOT_KIT_ITEM);
  }
  return null;
}

/**
 * Whether stock on an item row can be drawn for a kit at `warehouseId`: the
 * row is in that warehouse, or in none (an org-level item). Since 0365 this is
 * the test distribute_bundle() and assemble_bundle() apply to component rows,
 * and distribute_bundle() applies to the pre-assembled (phantom) kits.
 */
function drawableAtWarehouse(itemWarehouseId: string | null, warehouseId: string): boolean {
  return itemWarehouseId == null || itemWarehouseId === warehouseId;
}

/** True when `quantity` is written with at most four decimal places (the
 *  scale of bundle_distributions.quantity). A number's shortest form is the
 *  decimal it was parsed from; an exponent form is a tiny or huge value. */
function hasAtMostFourDecimals(quantity: number): boolean {
  const text = String(quantity);
  if (/e/i.test(text)) return false;
  const dot = text.indexOf('.');
  return dot === -1 || text.length - dot - 1 <= 4;
}

/** A quantity at the four decimal places numeric(14,4) keeps, as an integer. */
function atColumnScale(quantity: number | string): number {
  return Math.round(Number(quantity) * 10_000);
}

export class BundlesService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new BundlesService(await withContext());
  }

  async list(opts: { search?: string; includeInactive?: boolean; includeArchived?: boolean } = {}): Promise<BundleSummary[]> {
    assertModuleEnabled(this.ctx, 'bundles');
    let query = this.ctx.supabase
      .from('bundles')
      .select(
        `id, name, sku, is_active, preassembly_enabled, phantom_item_id,
         archived_at, created_at,
         components:bundle_components(item_id),
         phantom:inventory_items!phantom_item_id(quantity_on_hand)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      .order('name', { ascending: true });

    // `includeArchived` is a strict toggle: when true, return ONLY rows
    // with archived_at IS NOT NULL — these are the archived bundles the
    // "Archived" view shows. Takes precedence over `includeInactive`.
    if (opts.includeArchived) {
      query = query.not('archived_at', 'is', null);
    } else if (!opts.includeInactive) {
      query = query.eq('is_active', true).is('archived_at', null);
    } else {
      // Legacy includeInactive=true path: show active + inactive but
      // exclude archived, so "All" doesn't double-up with "Archived".
      query = query.is('archived_at', null);
    }
    if (opts.search) {
      // Strip PostgREST/LIKE metacharacters (,()%*) before interpolating into
      // the .or() filter — otherwise an injected comma/paren escapes the ilike
      // clause and adds arbitrary predicates (reachable via the AI listBundles
      // tool). Mirrors InventoryService.list (audit 2026-06-09). RLS + the
      // org-eq above already block cross-tenant escape; this closes the
      // within-org filter-bypass + query-error vector.
      const term = `%${opts.search.trim().slice(0, 120).replace(/[,()%*]/g, ' ')}%`;
      query = query.or(`name.ilike.${term},sku.ilike.${term}`);
    }

    const { data: bundles, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);

    const ids = (bundles ?? []).map((b) => b.id as string);
    const lastSeen = await this.lastDistributedMap(ids);

    return (bundles ?? []).map((b) => {
      const phantomField = (b as { phantom?: { quantity_on_hand: number } | { quantity_on_hand: number }[] | null }).phantom;
      const phantom = Array.isArray(phantomField) ? phantomField[0] : phantomField;
      const components = (b as { components?: unknown[] }).components ?? [];
      return {
        id: b.id as string,
        name: b.name as string,
        sku: (b.sku as string | null) ?? null,
        isActive: Boolean(b.is_active),
        preassemblyEnabled: Boolean(b.preassembly_enabled),
        preassembledQty: Number(phantom?.quantity_on_hand ?? 0),
        componentCount: components.length,
        lastDistributedAt: lastSeen.get(b.id as string) ?? null,
        archivedAt: (b.archived_at as string | null) ?? null,
      } satisfies BundleSummary;
    });
  }

  /**
   * Newest distribution per bundle. Batched and paged: the bundle list has no
   * ceiling (one `.in()` past ~215 ids fails), and the unpaged read was cut at
   * 1000 rows, so a busy org's older bundles showed "never distributed".
   * Values are deduped, so all of one bundle's rows sit in one batch and the
   * newest-first pick holds; the `id` tie-break keeps pages stable.
   */
  private async lastDistributedMap(bundleIds: string[]): Promise<Map<string, string>> {
    if (bundleIds.length === 0) return new Map();
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<{ bundle_id: string; distributed_at: string }>(
      bundleIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('bundle_distributions')
          .select('bundle_id, distributed_at')
          .eq('organization_id', ctx.organizationId)
          .in('bundle_id', batch)
          .order('distributed_at', { ascending: false })
          .order('id')
          .range(from, to),
    );
    const map = new Map<string, string>();
    for (const row of data) {
      const bid = row.bundle_id as string;
      if (!map.has(bid)) map.set(bid, row.distributed_at as string);
    }
    return map;
  }

  async get(id: string): Promise<BundleDetail> {
    assertModuleEnabled(this.ctx, 'bundles');
    const { data: bundle, error } = await this.ctx.supabase
      .from('bundles')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!bundle) throw new ServiceError('not_found', 'Bundle not found');

    const { data: comps, error: cErr } = await this.ctx.supabase
      .from('bundle_components')
      .select(
        `quantity, is_optional,
         item:inventory_items!item_id (
           id, name, sku, quantity_on_hand, unit_cost
         )`,
      )
      .eq('bundle_id', id);
    if (cErr) throw new ServiceError('internal_error', cErr.message);

    const components: BundleComponent[] = (comps ?? []).map((c) => {
      const itemField = (c as Record<string, unknown>).item as
        | { id: string; name: string; sku: string; quantity_on_hand: number; unit_cost: number }
        | { id: string; name: string; sku: string; quantity_on_hand: number; unit_cost: number }[]
        | null;
      const item = Array.isArray(itemField) ? itemField[0] : itemField;
      return {
        itemId: item?.id ?? '',
        itemName: item?.name ?? 'Deleted item',
        itemSku: item?.sku ?? '',
        itemQuantityOnHand: Number(item?.quantity_on_hand ?? 0),
        unitCost: Number(item?.unit_cost ?? 0),
        quantity: Number((c as { quantity: number }).quantity),
        isOptional: Boolean((c as { is_optional: boolean }).is_optional),
      };
    });

    let phantom: BundleDetail['phantom'] = null;
    const phantomId = (bundle as BundleRow).phantom_item_id;
    if (phantomId) {
      const { data: ph, error: pErr } = await this.ctx.supabase
        .from('inventory_items')
        .select('id, quantity_on_hand, warehouse_id, deleted_at')
        .eq('id', phantomId)
        .maybeSingle();
      if (pErr) throw new ServiceError('internal_error', pErr.message);
      if (ph) {
        phantom = {
          id: ph.id as string,
          quantityOnHand: Number(ph.quantity_on_hand),
          warehouseId: (ph.warehouse_id as string | null) ?? null,
          deletedAt: (ph.deleted_at as string | null) ?? null,
        };
      }
    }

    return { bundle: bundle as BundleRow, components, phantom };
  }

  /**
   * Dry-run a distribution. No writes, no locks. Used by the Distribute
   * modal for live preview and by the chat AI's preview tool.
   *
   * The math mirrors the SQL distribute_bundle() function: phantom is
   * drained first, components cover the rest. Optional components are
   * included in the preview but their `shortage` count is informational
   * only — distribution won't fail because an optional is short.
   *
   * Availability follows the same rule as distribute_bundle() and
   * assemble_bundle() (0365), so the preview never promises stock the RPC
   * will not draw: a component counts only when its item row sits in the
   * chosen warehouse (or has no warehouse) and is not soft-deleted, and
   * pre-assembled kits count only when the phantom item sits in the chosen
   * warehouse (or has none) and is not soft-deleted. Anything else counts as
   * 0 available.
   */
  async preview(
    id: string,
    quantity: number,
    warehouseId: string,
  ): Promise<DistributionPreview> {
    assertModuleEnabled(this.ctx, 'bundles');
    // Reads bundle components + stock levels; viewer+ already see inventory
    // counts, so use `items:read` as the consistent read gate. Without
    // this gate a public-route caller (no permission elision intended)
    // could probe preview math.
    assertPermission(this.ctx, 'items:read');
    if (quantity <= 0) {
      throw new ServiceError('validation_error', 'Quantity must be positive');
    }
    const detail = await this.get(id);
    // Kits boxed at another warehouse, or on a deleted kit item, cannot be
    // handed out from this one: the RPC reads them as 0 and falls through to
    // components. Negative on-hand counts as 0, like the RPC's greatest(0, …).
    const phantomQty =
      detail.phantom &&
      detail.phantom.deletedAt == null &&
      drawableAtWarehouse(detail.phantom.warehouseId, warehouseId)
        ? Math.max(0, detail.phantom.quantityOnHand)
        : 0;
    const fromPhantom = Math.min(quantity, phantomQty);
    const fromComponents = quantity - fromPhantom;

    // Component stock, re-read with the two columns the rule needs
    // (detail.components carries only the joined item header). The rule is
    // applied below rather than in the query so it lives in one place, and so
    // a null-warehouse item counts, which `.eq('warehouse_id', …)` dropped.
    const componentItemIds = detail.components
      .map((c) => c.itemId)
      .filter((v): v is string => Boolean(v));
    const warehouseStock = new Map<string, number>();
    if (componentItemIds.length > 0) {
      // Batched like every id-list read (a bundle's components are capped at
      // 100 by the form, but older rows are not); a failed batch throws.
      const ctx = this.ctx;
      const stockRows = await fetchAllRowsByIds<{
        id: string;
        quantity_on_hand: number;
        warehouse_id: string | null;
        deleted_at: string | null;
      }>(
        componentItemIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('inventory_items')
            .select('id, quantity_on_hand, warehouse_id, deleted_at')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      for (const row of stockRows) {
        if (row.deleted_at != null) continue;
        if (!drawableAtWarehouse(row.warehouse_id, warehouseId)) continue;
        warehouseStock.set(row.id, Number(row.quantity_on_hand) || 0);
      }
    }

    let totalShortageItems = 0;
    let totalShortageUnits = 0;
    const componentRows: DistributionPreviewComponent[] = detail.components.map((c) => {
      const needed = c.quantity * fromComponents;
      // 0 when the component's item row is in another warehouse or is
      // deleted: the RPC skips those rows the same way.
      const available = Math.max(0, warehouseStock.get(c.itemId) ?? 0);
      const drawn = Math.min(needed, available);
      const shortage = needed - drawn;
      if (shortage > 0 && !c.isOptional) {
        totalShortageItems += 1;
        totalShortageUnits += shortage;
      }
      return {
        itemId: c.itemId,
        itemName: c.itemName,
        itemSku: c.itemSku,
        unitCost: c.unitCost,
        perBundleQty: c.quantity,
        isOptional: c.isOptional,
        needed,
        available,
        drawnFromComponents: drawn,
        shortage,
      };
    });

    return {
      bundleId: id,
      quantity,
      fromPhantom,
      fromComponents,
      components: componentRows,
      hasShortage: totalShortageItems > 0,
      totalShortageItems,
      totalShortageUnits,
    };
  }

  async recentDistributions(
    opts: { bundleId?: string; limit?: number } = {},
  ): Promise<BundleDistributionRow[]> {
    assertModuleEnabled(this.ctx, 'bundles');
    // Reads distribution history; gate at `items:read` to match preview()
    // and the rest of the bundle read surface.
    assertPermission(this.ctx, 'items:read');
    let query = this.ctx.supabase
      .from('bundle_distributions')
      .select(RECENT_DISTRIBUTION_COLUMNS)
      .eq('organization_id', this.ctx.organizationId)
      .order('distributed_at', { ascending: false })
      .limit(opts.limit ?? 50);
    if (opts.bundleId) query = query.eq('bundle_id', opts.bundleId);
    const { data, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return (data ?? []) as BundleDistributionRow[];
  }

  async create(input: CreateBundleInput): Promise<BundleDetail> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');
    if (input.components.length === 0) {
      throw new ServiceError('validation_error', 'A bundle needs at least one component');
    }
    assertComponentSet(input.components);

    const { data: bundle, error } = await this.ctx.supabase
      .from('bundles')
      .insert({
        organization_id: this.ctx.organizationId,
        name: input.name,
        sku: input.sku ?? null,
        description: input.description ?? null,
        preassembly_enabled: input.preassemblyEnabled ?? false,
        is_active: true,
        created_by: this.ctx.userId,
        updated_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) throw bundleWriteError(error);

    const componentsPayload = input.components.map((c) => ({
      bundle_id: bundle.id as string,
      item_id: c.itemId,
      quantity: c.quantity,
      is_optional: c.isOptional ?? false,
    }));
    const { error: cErr } = await this.ctx.supabase
      .from('bundle_components')
      .insert(componentsPayload);
    if (cErr) {
      await this.undoCreate(bundle.id as string);
      throw new ServiceError('internal_error', cErr.message);
    }

    await audit(
      {
        event: 'bundle.created',
        entityType: 'bundle',
        entityId: bundle.id as string,
        after: {
          name: input.name,
          componentCount: componentsPayload.length,
          preassemblyEnabled: input.preassemblyEnabled ?? false,
        },
      },
      this.ctx,
    );

    return this.get(bundle.id as string);
  }

  /**
   * Never leave a bundle with no components behind (L10): remove the one
   * create() just made when its components could not be saved.
   *
   * With the SERVICE ROLE, because the caller's client cannot do it for
   * everyone allowed to create: bundles_insert admits a manager (and
   * bundles:manage is a manager default), but bundles_delete (0140) admits
   * admins only, so for a manager RLS filters this DELETE to 0 rows with no
   * error and the empty bundle stays. The service role skips that policy, so
   * the call keeps itself to what the caller may undo: it runs only after
   * create()'s own checks (module on, bundles:manage) and the caller's own
   * RLS insert succeeded, and it names this org, the id that insert just
   * returned and the caller as its creator. Its components failed as one
   * statement, so none landed. Should anything else already name the row (a
   * distribution's foreign key restricts the delete), the delete fails and
   * is reported below.
   *
   * The row coming back confirms the removal; none coming back, or an error,
   * is reported, since the bundle then stays with no components.
   */
  private async undoCreate(bundleId: string): Promise<void> {
    let removed: number | null = null;
    let detail: string | null = null;
    try {
      const { data, error } = await createAdminClient()
        .from('bundles')
        .delete()
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', bundleId)
        .eq('created_by', this.ctx.userId)
        .select('id');
      if (error) detail = error.message;
      else removed = (data ?? []).length;
    } catch (e) {
      detail = e instanceof Error ? e.message : String(e);
    }
    if (detail !== null || removed !== 1) {
      void reportError(new Error('A bundle whose components failed could not be removed'), {
        tag: 'bundles.create.undo',
        organizationId: this.ctx.organizationId,
        extra: { bundleId, ...(detail !== null ? { detail } : { removed }) },
      });
    }
  }

  /**
   * After update()'s upsert and delete, read the set back; unless every item
   * of this save's set is there, write the set again.
   *
   * The two statements are separate calls, so two saves of one bundle can
   * interleave: A upserts {a}, B upserts {b}, A deletes everything but a, B
   * deletes everything but b, and the bundle has NO components (review
   * 2026-10-05, a rolled-back probe as a manager under RLS). Before 0415,
   * assemble_bundle then made kits from nothing; since 0415 it refuses a
   * bundle with no required component (bundle_no_required_components), so
   * the race would stop kits instead, and this read-back keeps the saved set.
   * The second write is an upsert ONLY, never another delete: the last
   * statement of two interleaved saves is then always one of them writing its
   * whole set, so the bundle is never left empty. It may keep both sets (the
   * old delete-then-insert's outcome of the same race); both saves are in the
   * audit log, and the report names the bundle. A failed read-back proves
   * nothing, so the set is written again then too (the upsert is idempotent).
   */
  private async rewriteComponentsIfDropped(
    bundleId: string,
    payload: Array<{ bundle_id: string; item_id: string; quantity: number; is_optional: boolean }>,
  ): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('bundle_components')
      .select('item_id')
      .eq('bundle_id', bundleId);
    const present = new Set(((data ?? []) as Array<{ item_id: string }>).map((r) => r.item_id));
    const missing = error ? payload.length : payload.filter((p) => !present.has(p.item_id)).length;
    if (missing === 0) return;

    void reportError(new Error("A bundle's components were written again after a save"), {
      tag: 'bundles.update.rewritten',
      organizationId: this.ctx.organizationId,
      extra: { bundleId, ...(error ? { readFailed: error.message } : { missing }) },
    });
    const { error: rErr } = await this.ctx.supabase
      .from('bundle_components')
      .upsert(payload, { onConflict: 'bundle_id,item_id' });
    if (rErr) throw new ServiceError('internal_error', rErr.message);
  }

  async update(id: string, patch: UpdateBundleInput): Promise<BundleDetail> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');

    // A refused component set (empty, an item twice, or no required
    // component) is refused before anything is written, the bundle row too.
    if (patch.components) {
      if (patch.components.length === 0) {
        throw new ServiceError('validation_error', 'A bundle needs at least one component');
      }
      assertComponentSet(patch.components);
    }

    // S39: the kit is read in THIS organization before anything is written,
    // for every patch, and a miss refuses. The kit row's update below is
    // filtered to this organization, but the component rows are written by
    // bundle_id alone, which the component policy admits for a manager of the
    // kit's own organization: from a page left open after a switch, the other
    // organization's components were rewritten and this organization's audit
    // log recorded it, and only then did the closing get() refuse. Turning
    // pre-assembly off reads the whole kit through get() (scoped the same way)
    // for the phantom check; every other patch reads the row alone.
    if (patch.preassemblyEnabled === false) {
      // Block toggling preassembly off while phantom stock exists.
      const detail = await this.get(id);
      if ((detail.phantom?.quantityOnHand ?? 0) > 0) {
        throw new ServiceError(
          'validation_error',
          'Disassemble or distribute remaining pre-assembled kits before disabling pre-assembly.',
        );
      }
    } else {
      await readInActiveOrg(this.ctx, 'bundles', id, 'Bundle not found');
    }

    const updatePayload: Record<string, unknown> = { updated_by: this.ctx.userId };
    if (patch.name !== undefined) updatePayload.name = patch.name;
    if (patch.sku !== undefined) updatePayload.sku = patch.sku;
    if (patch.description !== undefined) updatePayload.description = patch.description;
    if (patch.isActive !== undefined) updatePayload.is_active = patch.isActive;
    if (patch.preassemblyEnabled !== undefined)
      updatePayload.preassembly_enabled = patch.preassemblyEnabled;

    if (Object.keys(updatePayload).length > 1) {
      const { error } = await this.ctx.supabase
        .from('bundles')
        .update(updatePayload)
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id);
      if (error) throw bundleWriteError(error);
    }

    if (patch.components) {
      // Write the new set first, then drop the rows left out of it (L10). The
      // old delete-then-insert left a bundle with NO components when the
      // insert failed; now a failed upsert changes nothing, and a failed
      // delete leaves the new set plus rows that were to be dropped. The set
      // is then read back, so a concurrent save's delete cannot leave the
      // bundle empty (rewriteComponentsIfDropped).
      const payload = patch.components.map((c) => ({
        bundle_id: id,
        item_id: c.itemId,
        quantity: c.quantity,
        is_optional: c.isOptional ?? false,
      }));
      const keep = payload.map((p) => p.item_id);
      // The ids go into a PostgREST filter string below, so only uuids get
      // there. Checked before the upsert, so a refusal writes nothing.
      if (!keep.every((itemId) => UUID_SHAPE.test(itemId))) {
        throw new ServiceError('validation_error', 'Invalid component item');
      }
      const { error: uErr } = await this.ctx.supabase
        .from('bundle_components')
        .upsert(payload, { onConflict: 'bundle_id,item_id' });
      if (uErr) throw new ServiceError('internal_error', uErr.message);

      const { error: dErr } = await this.ctx.supabase
        .from('bundle_components')
        .delete()
        .eq('bundle_id', id)
        // in-list-bound: one bundle's components; the bundle actions cap them at 100
        .not('item_id', 'in', `(${keep.join(',')})`);
      if (dErr) throw new ServiceError('internal_error', dErr.message);

      await this.rewriteComponentsIfDropped(id, payload);
    }

    await audit(
      {
        event: 'bundle.updated',
        entityType: 'bundle',
        entityId: id,
        after: patch,
      },
      this.ctx,
    );

    return this.get(id);
  }

  /**
   * Archive, restore and setActive ask the changed row back (S41). The write
   * is filtered to this organization, and a filtered write that matches no
   * row is not an error, so only the returned row proves a kit of this
   * organization changed. No row answers 'Bundle not found' and records
   * nothing.
   */
  async archive(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');
    const { data: row, error } = await this.ctx.supabase
      .from('bundles')
      .update({
        is_active: false,
        archived_at: new Date().toISOString(),
        updated_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Bundle not found');
    await audit({ event: 'bundle.archived', entityType: 'bundle', entityId: id }, this.ctx);
  }

  /**
   * Restore an archived bundle — clears `archived_at` and flips the
   * `is_active` flag back on so the bundle reappears in the active list
   * and can be distributed again. Same permission gate as archive().
   */
  async restore(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');
    const { data: row, error } = await this.ctx.supabase
      .from('bundles')
      .update({
        is_active: true,
        archived_at: null,
        updated_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Bundle not found');
    await audit({ event: 'bundle.restored', entityType: 'bundle', entityId: id }, this.ctx);
  }

  async setActive(id: string, isActive: boolean): Promise<void> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');
    const payload: Record<string, unknown> = {
      is_active: isActive,
      updated_by: this.ctx.userId,
    };
    if (isActive) payload.archived_at = null;
    const { data: row, error } = await this.ctx.supabase
      .from('bundles')
      .update(payload)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Bundle not found');
    await audit(
      {
        event: 'bundle.updated',
        entityType: 'bundle',
        entityId: id,
        after: { isActive },
      },
      this.ctx,
    );
  }

  /**
   * Pre-box N kits at the chosen warehouse. Decrements components,
   * creates the phantom item on first call, increments phantom by N.
   * Atomic via the assemble_bundle() SQL function.
   */
  async assemble(
    id: string,
    quantity: number,
    warehouseId: string,
    notes?: string | null,
  ): Promise<{ phantomItemId: string; phantomQty: number }> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:manage');
    // S39: the kit is read in THIS organization first, and a miss refuses
    // before the warehouse check and the function. assemble_bundle decides on
    // the kit's own organization, so the kit must be this organization's for
    // the audit row and the cache invalidation below to be filed where the
    // change ran. Read first, so the answer is not_found whoever asks; the
    // warehouse check below then asks for a warehouse of this organization,
    // and the function refuses a warehouse outside the kit's organization.
    await readInActiveOrg(this.ctx, 'bundles', id, 'Bundle not found');
    // H3: warehouse-scoped managers can hold `bundles:manage` org-wide
    // but must still be assigned to the target warehouse. Without this
    // gate, a manager restricted to warehouse A could pre-assemble kits
    // into warehouse B's stock. The RPC itself only knows about org role,
    // not assignment scope.
    await assertWarehouseAccess(warehouseId, 'write', this.ctx);
    const { data, error } = await this.ctx.supabase.rpc('assemble_bundle', {
      p_bundle_id: id,
      p_quantity: quantity,
      p_warehouse_id: warehouseId,
      p_notes: notes ?? null,
    });
    if (error) {
      // 0395: assemble_bundle refuses a caller without bundles:manage itself
      // (42501 forbidden, hint permission), as assertPermission above does.
      const guard = dbGuardRefusal(error, 'kit_assemble');
      if (guard) throw guard;
      const msg = error.message ?? '';
      if (msg.includes('insufficient_stock')) {
        throw new ServiceError(
          'validation_error',
          'Not enough stock to assemble this many kits. Lower the quantity or top up the short components.',
        );
      }
      if (msg.includes('bundle_not_active')) {
        throw new ServiceError(
          'validation_error',
          'This bundle is archived or inactive.',
        );
      }
      if (msg.includes('preassembly_disabled')) {
        throw new ServiceError(
          'validation_error',
          'Pre-assembly is disabled for this bundle.',
        );
      }
      if (msg.includes('phantom_warehouse_mismatch')) {
        throw new ServiceError(
          'validation_error',
          'Existing pre-assembled stock for this bundle is at a different warehouse. v1 only supports one warehouse per bundle phantom.',
        );
      }
      // 0365: a required component whose item row is in another warehouse
      // (or deleted) is refused by name, not reported as a stock shortage the
      // bundle page would contradict. The detail carries the item id.
      if (msg.includes('component_not_in_warehouse')) {
        throw new ServiceError('validation_error', BUNDLE_COMPONENT_NOT_IN_WAREHOUSE);
      }
      if (msg.includes('phantom_deleted')) {
        throw new ServiceError('validation_error', BUNDLE_PHANTOM_DELETED);
      }
      // 0365 component_not_visible; 0415 bundle_no_required_components,
      // component_is_kit_item, phantom_not_kit_item and component_not_in_org
      // (a 42501 with no hint, so before 'forbidden').
      const named = kitRefusal(msg);
      if (named) throw named;
      if (msg.includes('forbidden')) {
        throw new ServiceError('forbidden', 'Permission denied');
      }
      throw new ServiceError('internal_error', msg);
    }
    // assemble_bundle drew the components and credited the kit's phantom item.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'bundle.assemble');

    const row = Array.isArray(data) ? data[0] : data;
    await audit(
      {
        event: 'bundle.assembled',
        entityType: 'bundle',
        entityId: id,
        after: { quantity, warehouseId },
      },
      this.ctx,
    );
    return {
      phantomItemId: (row?.phantom_item_id as string) ?? '',
      phantomQty: Number(row?.phantom_qty ?? 0),
    };
  }

  async distribute(id: string, input: DistributeInput): Promise<{ distributionId: string }> {
    assertModuleEnabled(this.ctx, 'bundles');
    assertPermission(this.ctx, 'bundles:distribute');
    // distribute_bundle refuses every caller below manager (its FOR UPDATE read
    // of the kit is filtered by bundles_update's USING, then its own role
    // floor), whatever they hold. Refused here by role, before anything is
    // read or written, with a sentence that says who can, so the answer
    // depends only on the caller and never on the kit.
    if (!roleCanHandOutKits(this.ctx.role)) {
      throw new ServiceError('forbidden', KIT_HAND_OUT_MANAGER_ONLY);
    }
    // bundle_distributions.quantity is numeric(14,4): a quantity with more
    // decimal places would be rounded on insert, after the components were
    // drawn for the unrounded one. Refused here, before anything is read or
    // drawn, on every try (the web page and the phone route both pass here).
    if (!hasAtMostFourDecimals(input.quantity)) {
      throw new ServiceError('validation_error', 'Enter a quantity with at most four decimal places.');
    }
    // S39: read the kit in THIS organization first, as assemble() does:
    // distribute_bundle decides on the kit's own organization, and the audit
    // row and the cache invalidation below are this organization's.
    await readInActiveOrg(this.ctx, 'bundles', id, 'Bundle not found');
    // H3: warehouse-scope gate. Same rationale as assemble(): a warehouse-
    // scoped staff member shouldn't be able to draw from a warehouse they
    // aren't assigned to even though they hold `bundles:distribute`.
    await assertWarehouseAccess(input.warehouseId, 'write', this.ctx);
    // B162: an event that names this kit hands it out when it is completed,
    // unless a hand-out already names the event. A hand-out from the kit page
    // with no event named did not count, and the kit went out a second time.
    // So the kit page's hand-out names an event or says it is for none, and
    // one that says neither is refused here while such an event is open. The
    // events are the ones that name this kit and this warehouse: nothing is
    // matched by quantity or time. A read that fails decides nothing and
    // nothing is drawn.
    if (input.eventChoiceRequired && !input.scheduleEventId && !input.notForAnEvent) {
      let open: KitHandOutEvent[];
      try {
        open = await readOpenEventsForKit(
          this.ctx.supabase,
          this.ctx.organizationId,
          id,
          input.warehouseId,
        );
      } catch (e) {
        if (e instanceof ServiceError) throw e;
        throw new ServiceError('internal_error', e instanceof Error ? e.message : String(e));
      }
      if (open.length > 0) {
        throw new ServiceError('validation_error', HAND_OUT_EVENT_CHOICE_REQUIRED);
      }
    }
    const { data, error } = await this.ctx.supabase.rpc('distribute_bundle', {
      p_bundle_id: id,
      p_quantity: input.quantity,
      p_warehouse_id: input.warehouseId,
      p_allow_shortage: input.allowShortage ?? false,
      p_schedule_event_id: input.scheduleEventId ?? null,
      p_notes: input.notes ?? null,
      p_idempotency_key: input.idempotencyKey ?? null,
    });
    if (error) {
      // 0415: distribute_bundle refuses a direct call without
      // bundles:distribute itself (42501 forbidden, hint permission), as
      // assertPermission above does.
      const guard = dbGuardRefusal(error, 'kit_distribute');
      if (guard) throw guard;
      const msg = error.message ?? '';
      if (msg.includes('idempotency_conflict')) {
        // The same key arrived with a different request. The original attempt
        // stands; this one must not be silently applied or silently dropped.
        throw new ServiceError(
          'conflict',
          'This distribution was already submitted with different details. Start a new distribution.',
        );
      }
      // One hand-out per event (0082): another person, or a copy replayed
      // after the event was completed, got there first. A conflict (the
      // phone shows it and does not queue it), never an internal error.
      if (error.code === '23505' && /bundle_distributions_event_uniq/.test(msg)) {
        throw new ServiceError('conflict', HAND_OUT_EVENT_TAKEN);
      }
      if (msg.includes('insufficient_stock')) {
        throw new ServiceError(
          'validation_error',
          'Not enough stock to distribute. Either lower the quantity, top up components, or confirm shortage.',
        );
      }
      if (msg.includes('bundle_not_active')) {
        throw new ServiceError('validation_error', 'This bundle is archived or inactive.');
      }
      // 0365: a required component the caller's inventory view cannot see
      // used to be skipped, and the kit went out without it. 0415: a bundle
      // with no required component, a component of another organization, the
      // kit's own item as a component, a kit item that is not the kit's own
      // and an event outside this organization are refused by name.
      const named = kitRefusal(msg);
      if (named) throw named;
      if (msg.includes('forbidden')) {
        throw new ServiceError('forbidden', 'Permission denied');
      }
      throw new ServiceError('internal_error', msg);
    }
    // distribute_bundle drew every component off the shelf (or, for a key it
    // has seen, nothing; a list read again then costs nothing).
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'bundle.distribute');
    if (input.idempotencyKey) {
      await this.assertDistributionOfRequest(data as string | null, id, input);
    }
    await audit(
      {
        event: 'bundle.distributed',
        entityType: 'bundle_distribution',
        entityId: data as string,
        after: {
          bundleId: id,
          quantity: input.quantity,
          warehouseId: input.warehouseId,
          scheduleEventId: input.scheduleEventId ?? null,
          allowShortage: input.allowShortage ?? false,
        },
      },
      this.ctx,
    );
    return { distributionId: data as string };
  }

  /**
   * A key distribute_bundle has seen is answered with the distribution id its
   * stored row names (0347). That answer is used only when it is what a retry
   * of THIS request gets back: a distribution in this organization of this
   * kit, from this warehouse, in this quantity, made by this person
   * (distributed_by = auth.uid() at insert). A first send always answers its
   * own new row, which matches. Anything else is the conflict a key sent with
   * other details already gets. A read that fails is an internal error: the
   * phone keeps the key and sends the same request again, which this check
   * then passes.
   */
  private async assertDistributionOfRequest(
    distributionId: string | null,
    bundleId: string,
    input: DistributeInput,
  ): Promise<void> {
    const conflict = () =>
      new ServiceError(
        'conflict',
        'This distribution was already submitted with different details. Start a new distribution.',
      );
    if (typeof distributionId !== 'string' || distributionId.length === 0) throw conflict();
    const { data, error } = await this.ctx.supabase
      .from('bundle_distributions')
      .select('id, organization_id, bundle_id, warehouse_id, quantity, distributed_by')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', distributionId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    const row = data as {
      organization_id: string;
      bundle_id: string;
      warehouse_id: string;
      quantity: number | string;
      distributed_by: string | null;
    } | null;
    if (
      !row ||
      row.organization_id !== this.ctx.organizationId ||
      row.bundle_id.toLowerCase() !== bundleId.toLowerCase() ||
      row.warehouse_id.toLowerCase() !== input.warehouseId.toLowerCase() ||
      atColumnScale(row.quantity) !== atColumnScale(input.quantity) ||
      row.distributed_by !== this.ctx.userId
    ) {
      throw conflict();
    }
  }
}
