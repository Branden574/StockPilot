import 'server-only';

import { z } from 'zod';

import { formatLimit, MAX_PICKED_IDS } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { mapWithConcurrency } from '@/lib/supabase/in-filter';

import { audit } from './audit';
import { ServiceError, withContext, type ServiceContext } from './context';
import { ADMIN_COUNTS_TIME_LIMIT_MS, readAssignmentUserCounts } from './lib/assignment-counts';
import { throwCodeWriteError } from './lib/duplicate-code';
import { storedUnderPatchKeys } from './lib/edit-audit';
import { readInActiveOrg } from './lib/in-active-org';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from './lib/lookup-ceiling';
import {
  assertCanEditOrganizationSetup,
  isPolicyRefusal,
  isSetupRefusal,
  reportSetupWriteFailure,
  setupNothingSaved,
  setupPartlySaved,
  WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY,
} from './lib/organization-setup-gate';
import { fetchAllRows } from './lib/paginate';
import { postgrestErrorText } from './lib/postgrest-error';

export const createWarehouseSchema = z.object({
  name: z.string().min(1).max(120).trim(),
  code: z.string().min(1).max(32).trim(),
  /** Charters this warehouse services. Replaces old single charterId. */
  charterIds: z
    .array(z.string().uuid())
    .max(MAX_PICKED_IDS, `Choose at most ${formatLimit(MAX_PICKED_IDS)} charters.`)
    .default([]),
  contactName: z.string().max(120).optional(),
  contactEmail: z.string().email().max(254).optional().or(z.literal('')),
  contactPhone: z.string().max(40).optional(),
  managerUserId: z.string().uuid().nullable().optional(),
  address: z
    .object({
      line1: z.string().optional(),
      line2: z.string().optional(),
      city: z.string().optional(),
      region: z.string().optional(),
      postalCode: z.string().optional(),
      country: z.string().optional(),
    })
    .optional(),
  notes: z.string().max(2000).optional(),
  status: z.enum(['active', 'inactive', 'archived']).default('active'),
});
export type CreateWarehouseInput = z.infer<typeof createWarehouseSchema>;

/**
 * The most warehouses Admin > Warehouses counts items for, one HEAD count
 * each (docket B90, part 2). The first ones by name get a count; any past it
 * show a dash, as a count that could not be read does, reported once. Far
 * above any organization today; it bounds the requests one page view makes.
 */
export const ADMIN_COUNT_MAX_WAREHOUSES = 200;

export const updateWarehouseSchema = createWarehouseSchema.partial();

/**
 * Each field of an edit and the column it is stored in, for the audit row's
 * before. The charter list is not a column (warehouse_charters, which records
 * its own row), so it has no before here.
 */
const WAREHOUSE_PATCH_COLUMNS: Readonly<Record<string, string>> = {
  name: 'name',
  code: 'code',
  contactName: 'contact_name',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
  managerUserId: 'manager_user_id',
  address: 'address',
  notes: 'notes',
  status: 'status',
};
export type UpdateWarehouseInput = z.infer<typeof updateWarehouseSchema>;

/** A save's fields without its charter list: what an audit row may claim when
 *  the row was written and the links were not. */
function withoutCharterIds<T extends { charterIds?: unknown }>(input: T): Omit<T, 'charterIds'> {
  const { charterIds: _charterIds, ...fields } = input;
  return fields;
}

export interface WarehouseRow {
  id: string;
  name: string;
  code: string;
  /** All charters this warehouse services (M:N via warehouse_charters). */
  charters: Array<{ id: string; name: string }>;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  manager_user_id: string | null;
  manager_name: string | null;
  status: 'active' | 'inactive' | 'archived';
  notes: string | null;
  /** Distinct people assigned. Only with `withCounts`; null when not known. */
  user_count: number | null;
  /** Active, not deleted items (the warehouse page's Items on hand). Only
   *  with `withCounts`; null when not known. */
  item_count: number | null;
  created_at: string;
  updated_at: string;
}

export interface WarehouseAddress {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

/**
 * Detail row returned by `get(id)`. Includes the manager profile (resolved
 * via the `manager_user_id` FK) for the per-warehouse detail page.
 */
export interface WarehouseDetail {
  id: string;
  organization_id: string;
  name: string;
  code: string;
  address: WarehouseAddress | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  manager_user_id: string | null;
  manager: {
    id: string;
    full_name: string | null;
    email: string | null;
    avatar_url: string | null;
  } | null;
  status: 'active' | 'inactive' | 'archived';
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export class WarehousesService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new WarehousesService(await withContext());
  }

  /**
   * Lists warehouses for the manager view. By default returns rows with
   * `status = 'active'`. When `opts.includeArchived` is true, returns
   * ONLY rows with `status = 'archived'`. Rows with `status = 'inactive'`
   * intentionally show up in neither view — inactive is a separate
   * concept (warehouses that exist but aren't operating right now).
   *
   * Each warehouse's `charters` come from their own read of the links, every
   * page, ordered by warehouse and then charter (B47 part C), not from a
   * to-many embed. The Admin > Warehouses editor starts from this list and
   * every save sends it back to WarehouseChartersService.prepareSetForWarehouse,
   * which reads every link the same way. With the editor's list cut at 1000
   * (PostgREST may cut an embed like any response), a save that changed
   * nothing would DELETE the links nobody unticked, and the cascade would
   * remove the staff charter assignments on them. Archived charters keep
   * their links and stay named here, as the embed named them.
   *
   * The links read stops at LOOKUP_ROW_CEILING for the whole organization
   * (the first by warehouse, then charter), reported once. A warehouse past
   * that point gets a cut list, so the save refuses to remove a link while
   * the organization is at the ceiling (prepareSetForWarehouse).
   *
   * COUNTS (docket B90, part 2): only `withCounts` (Admin > Warehouses) reads
   * them; every other caller gets null counts and pays for no count read.
   * They were to-many embeds counted here, and PostgREST cuts an embed at
   * max_rows (1000) with no error, so each cell stopped at 1,000, and Items
   * counted archived and deleted items, disagreeing with the warehouse page.
   * Now: Items is an exact HEAD count per warehouse with the warehouse
   * page's predicate (active, not deleted), at most 4 in flight, for at most
   * ADMIN_COUNT_MAX_WAREHOUSES warehouses, all within one time limit
   * (ADMIN_COUNTS_TIME_LIMIT_MS); Users comes
   * from one paged read of the assignments (readAssignmentUserCounts). A
   * count that cannot be read is null (reported), never a wrong number.
   */
  async list(
    opts: { includeArchived?: boolean; withCounts?: boolean } = {},
  ): Promise<WarehouseRow[]> {
    const targetStatus = opts.includeArchived ? 'archived' : 'active';
    type LinkRow = { warehouse_id: string; charter: unknown };
    const [{ data, error }, links] = await Promise.all([
      this.ctx.supabase
        .from('warehouses')
        .select(
          `id, name, code, contact_name, contact_email, contact_phone,
           manager_user_id, status, notes, created_at, updated_at,
           manager:user_profiles!manager_user_id (full_name, email)`,
        )
        .eq('organization_id', this.ctx.organizationId)
        .eq('status', targetStatus)
        .order('name', { ascending: true }),
      fetchAllRows<LinkRow>(
        (from, to) =>
          this.ctx.supabase
            .from('warehouse_charters')
            .select('warehouse_id, charter:charters!charter_id (id, name)')
            .eq('organization_id', this.ctx.organizationId)
            .order('warehouse_id', { ascending: true })
            .order('charter_id', { ascending: true })
            .range(from, to),
        { cap: LOOKUP_ROW_CEILING },
      ),
    ]);
    if (error) throw new ServiceError('internal_error', error.message);
    if (links.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('warehouses.list.charter_links', {
        organizationId: this.ctx.organizationId,
      });
    }

    const chartersByWarehouse = new Map<string, Array<{ id: string; name: string }>>();
    for (const link of links) {
      const c = (Array.isArray(link.charter) ? link.charter[0] : link.charter) as
        { id: string; name: string } | null | undefined;
      if (!c) continue;
      const list = chartersByWarehouse.get(link.warehouse_id) ?? [];
      list.push({ id: c.id, name: c.name });
      chartersByWarehouse.set(link.warehouse_id, list);
    }

    const rows = data ?? [];
    const counts = opts.withCounts
      ? await this.readCounts(rows.map((r) => r.id as string))
      : null;

    return rows.map((r) => {
      const mg = (r as { manager?: unknown }).manager;
      const manager = Array.isArray(mg) ? mg[0] : mg;

      const charters = (chartersByWarehouse.get(r.id as string) ?? []).sort((a, b) =>
        a.name.localeCompare(b.name),
      );

      return {
        id: r.id as string,
        name: r.name as string,
        code: r.code as string,
        charters,
        contact_name: (r.contact_name as string | null) ?? null,
        contact_email: (r.contact_email as string | null) ?? null,
        contact_phone: (r.contact_phone as string | null) ?? null,
        manager_user_id: (r.manager_user_id as string | null) ?? null,
        manager_name:
          (manager as { full_name?: string; email?: string } | null)?.full_name ??
          (manager as { full_name?: string; email?: string } | null)?.email ??
          null,
        status: r.status as 'active' | 'inactive' | 'archived',
        notes: (r.notes as string | null) ?? null,
        user_count: counts?.users ? (counts.users.get(r.id as string) ?? 0) : null,
        item_count: counts?.items.get(r.id as string) ?? null,
        created_at: r.created_at as string,
        updated_at: r.updated_at as string,
      };
    });
  }

  /**
   * The Items and Users counts of list({ withCounts }). Items: one HEAD
   * `count: 'exact'` per warehouse (no LIMIT applies to a count), at most 4 in
   * flight, each failing on its own to null. Users: distinct people per
   * warehouse from every assignment, or null for every cell when that read
   * fails or passes the ceiling. The page renders either way.
   */
  private async readCounts(warehouseIds: string[]): Promise<{
    items: Map<string, number | null>;
    users: Map<string, number> | null;
  }> {
    // One deadline for every count read of this page view: an aborted read
    // answers an error, so its count is null and the page still renders.
    const signal = AbortSignal.timeout(ADMIN_COUNTS_TIME_LIMIT_MS);
    const counted = warehouseIds.slice(0, ADMIN_COUNT_MAX_WAREHOUSES);
    if (warehouseIds.length > counted.length) {
      void reportError(new Error('Admin warehouse item counts capped'), {
        tag: 'admin_counts.warehouse_items_capped',
        level: 'warning',
        organizationId: this.ctx.organizationId,
        extra: { warehouses: warehouseIds.length, counted: counted.length },
      });
    }
    const [itemCounts, users] = await Promise.all([
      mapWithConcurrency(counted, 4, async (warehouseId) => {
        const res = await this.ctx.supabase
          .from('inventory_items')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', this.ctx.organizationId)
          .eq('warehouse_id', warehouseId)
          .eq('status', 'active')
          .is('deleted_at', null)
          .abortSignal(signal);
        if (res.error || typeof res.count !== 'number') {
          // Past the time limit: null, reported once below, not per warehouse.
          if (signal.aborted) return null;
          void reportError(new Error('Admin warehouse item count unreadable'), {
            tag: 'admin_counts.warehouse_items',
            level: 'warning',
            organizationId: this.ctx.organizationId,
            extra: {
              warehouseId,
              cause: res.error ? postgrestErrorText(res.error, res) : 'no count',
            },
          });
          return null;
        }
        return res.count;
      }),
      readAssignmentUserCounts(this.ctx, 'warehouses.list.assignments', signal).catch((e: unknown) => {
        void reportError(e, {
          tag: 'admin_counts.warehouse_users',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
        return null;
      }),
    ]);
    if (signal.aborted) {
      void reportError(new Error('Admin warehouse counts reached their time limit'), {
        tag: 'admin_counts.time_limit',
        level: 'warning',
        organizationId: this.ctx.organizationId,
      });
    }
    return {
      items: new Map(counted.map((id, i) => [id, itemCounts[i] ?? null])),
      users: users?.byWarehouse ?? null,
    };
  }

  /**
   * Dropdown-weight list: `{ id, name }` of ACTIVE warehouses only, same
   * RLS client + name ordering as {@link list}.
   *
   * WHY (perf plan 2026-07-02 P1a): the full `list()` embeds the manager
   * profile, every user assignment, EVERY inventory_items id (to count
   * them), and the charter M:N — `pg_stat_statements` showed it as the
   * dashboard's single worst repeated statement (6,045 calls, mean 25ms,
   * max 732ms). Almost every caller was a dropdown that threw all of that
   * away. Use `list()` only where the counts/manager/charter fields are
   * actually rendered (the warehouses manager surfaces).
   */
  async listNames(): Promise<Array<{ id: string; name: string }>> {
    const { data, error } = await this.ctx.supabase
      .from('warehouses')
      .select('id, name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('status', 'active')
      .order('name', { ascending: true });
    if (error) throw new ServiceError('internal_error', error.message);
    return (data ?? []) as Array<{ id: string; name: string }>;
  }

  /**
   * Loads a single warehouse by id along with the manager profile (joined via
   * manager_user_id → user_profiles). RLS gates whether the row is returned at
   * all; if the user can't see it we throw `not_found` so callers can map to
   * a 404 without leaking existence.
   *
   * Only columns the table has: a warehouse's charters live in
   * warehouse_charters (0008 dropped warehouses.charter_id), and selecting the
   * dropped column made PostgREST refuse every read (42703), so the detail
   * page errored on every load until 2026-10-05.
   */
  async get(id: string): Promise<WarehouseDetail> {
    const { data, error } = await this.ctx.supabase
      .from('warehouses')
      .select(
        `id, organization_id, name, code, address,
         contact_name, contact_email, contact_phone, manager_user_id,
         status, notes, created_at, updated_at,
         manager:user_profiles!manager_user_id (id, full_name, email, avatar_url)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Warehouse not found');
    const r = data as Record<string, unknown>;
    const mgField = r.manager as
      | { id: string; full_name: string | null; email: string | null; avatar_url: string | null }
      | { id: string; full_name: string | null; email: string | null; avatar_url: string | null }[]
      | null;
    const mg = Array.isArray(mgField) ? (mgField[0] ?? null) : (mgField ?? null);
    return {
      id: r.id as string,
      organization_id: r.organization_id as string,
      name: r.name as string,
      code: r.code as string,
      address: (r.address as WarehouseAddress | null) ?? null,
      contact_name: (r.contact_name as string | null) ?? null,
      contact_email: (r.contact_email as string | null) ?? null,
      contact_phone: (r.contact_phone as string | null) ?? null,
      manager_user_id: (r.manager_user_id as string | null) ?? null,
      manager: mg
        ? {
            id: mg.id,
            full_name: mg.full_name ?? null,
            email: mg.email ?? null,
            avatar_url: mg.avatar_url ?? null,
          }
        : null,
      status: r.status as 'active' | 'inactive' | 'archived',
      notes: (r.notes as string | null) ?? null,
      created_at: r.created_at as string,
      updated_at: r.updated_at as string,
    };
  }

  /**
   * Owner or admin only, checked before any write: the write policies ask the
   * admin role (B99). A refused INSERT says nothing was saved. When the
   * warehouse is created and its charter links are not, the audit row records
   * the warehouse without them and the save says part of it was not saved.
   */
  async create(input: CreateWarehouseInput) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data, error } = await this.ctx.supabase
      .from('warehouses')
      .insert({
        organization_id: this.ctx.organizationId,
        name: input.name,
        code: input.code,
        contact_name: input.contactName ?? null,
        contact_email: input.contactEmail ? input.contactEmail.toLowerCase() : null,
        contact_phone: input.contactPhone ?? null,
        manager_user_id: input.managerUserId ?? null,
        address: input.address ?? null,
        notes: input.notes ?? null,
        status: input.status,
        created_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) {
      if (isPolicyRefusal(error)) {
        reportSetupWriteFailure('warehouse insert', error.code);
        throw setupNothingSaved();
      }
      throwCodeWriteError(error);
    }
    const newId = data.id as string;

    if (input.charterIds && input.charterIds.length > 0) {
      const { error: linkErr } = await this.ctx.supabase.from('warehouse_charters').insert(
        input.charterIds.map((charter_id) => ({
          organization_id: this.ctx.organizationId,
          warehouse_id: newId,
          charter_id,
        })),
      );
      if (linkErr) {
        // The warehouse exists; its links do not.
        reportSetupWriteFailure('new warehouse charter links insert', linkErr.code);
        await audit(
          {
            event: 'warehouse.created',
            entityType: 'warehouse',
            entityId: newId,
            warehouseId: newId,
            after: withoutCharterIds(input),
          },
          this.ctx,
        );
        throw setupPartlySaved();
      }
    }

    await audit(
      {
        event: 'warehouse.created',
        entityType: 'warehouse',
        entityId: newId,
        warehouseId: newId,
        after: input,
      },
      this.ctx,
    );
    return { id: newId };
  }

  /**
   * Owner or admin only, checked before any read or write (B99): the write
   * policies ask the admin role, so a member below admin given
   * organization:update is refused here, in plain words, before the row is
   * read. When the row lands and a link write then fails, the audit row
   * records the row change without the charter list, and the save says part
   * of it was not saved.
   */
  async update(id: string, patch: UpdateWarehouseInput) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    // S41: the warehouse is read in THIS organization before anything else,
    // and a miss refuses. Everything below names the warehouse by id: the
    // charter list's checks and writes, the row's update and the audit row.
    // The row's fields are read here too, for the audit row's before: without
    // it a cleared field read "—" on both sides and the Audit log's drawer did
    // not list it (B158 d).
    const prior = await readInActiveOrg<Record<string, unknown>>(
      this.ctx,
      'warehouses',
      id,
      'Warehouse not found.',
      'id, name, code, contact_name, contact_email, contact_phone, manager_user_id, address, notes, status',
    );
    // A key left out keeps its column; an emptied text field ('') is stored as null.
    const updates: Record<string, unknown> = {};
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.code !== undefined) updates.code = patch.code;
    if (patch.contactName !== undefined) updates.contact_name = patch.contactName || null;
    if (patch.contactEmail !== undefined)
      updates.contact_email = patch.contactEmail ? patch.contactEmail.toLowerCase() : null;
    if (patch.contactPhone !== undefined) updates.contact_phone = patch.contactPhone || null;
    if (patch.managerUserId !== undefined) updates.manager_user_id = patch.managerUserId ?? null;
    if (patch.address !== undefined) updates.address = patch.address ?? null;
    if (patch.notes !== undefined) updates.notes = patch.notes || null;
    if (patch.status !== undefined) updates.status = patch.status;

    // Charter list reconciliation lives in WarehouseChartersService — calling
    // it from here keeps the audit log + item-conflict checks in one place.
    // Its checks run BEFORE the warehouse row is written, and its writes
    // after (B47 decisions round): every refusal of the charter list (items
    // still tagged to a removed charter, a count that cannot be read, a list
    // at the lookup ceiling) used to come after the row change was saved, so
    // a refused save still renamed the warehouse.
    let applyCharters: (() => Promise<void>) | null = null;
    if (patch.charterIds !== undefined) {
      const { WarehouseChartersService } = await import('./warehouse-charters');
      const svc = new WarehouseChartersService(this.ctx);
      applyCharters = await svc.prepareSetForWarehouse(id, patch.charterIds);
    }

    let rowLanded = false;
    if (Object.keys(updates).length > 0) {
      // The changed row is asked back: a warehouse removed between the read
      // above and this write is not found, and nothing is recorded.
      const { data: row, error } = await this.ctx.supabase
        .from('warehouses')
        .update(updates)
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .select('id')
        .maybeSingle();
      if (error) throwCodeWriteError(error);
      if (!row) throw new ServiceError('not_found', 'Warehouse not found.');
      rowLanded = true;
    }

    if (applyCharters) {
      try {
        await applyCharters();
      } catch (e) {
        if (!rowLanded) throw e;
        // A refusal the link writes made was reported where it was made; any
        // other failure is reported here, because the answer below is a
        // conflict, which the action does not report.
        if (!isSetupRefusal(e)) {
          reportSetupWriteFailure(
            'warehouse charter links after the row update',
            e instanceof ServiceError ? e.code : 'unknown',
          );
        }
        // The row change is saved; the charter list is not, or only in part
        // (the link writes record what landed of it themselves).
        await audit(
          {
            event: 'warehouse.updated',
            entityType: 'warehouse',
            entityId: id,
            warehouseId: id,
            before: storedUnderPatchKeys(prior, patch, WAREHOUSE_PATCH_COLUMNS),
            after: withoutCharterIds(patch),
          },
          this.ctx,
        );
        throw setupPartlySaved();
      }
    }

    await audit(
      {
        event: 'warehouse.updated',
        entityType: 'warehouse',
        entityId: id,
        warehouseId: id,
        before: storedUnderPatchKeys(prior, patch, WAREHOUSE_PATCH_COLUMNS),
        after: patch,
      },
      this.ctx,
    );
  }

  async archive(id: string) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data: row, error } = await this.ctx.supabase
      .from('warehouses')
      .update({ status: 'archived' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Warehouse not found.');
    await audit({ event: 'warehouse.archived', entityType: 'warehouse', entityId: id, warehouseId: id }, this.ctx);
  }

  /**
   * Restore an archived warehouse — sets status back to 'active' so it
   * shows up again in pick lists and reports. Same owner-or-admin gate as
   * archive(). Note: we deliberately set 'active' (not 'inactive') —
   * restoring an archived warehouse means it goes back into active use.
   */
  async restore(id: string) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data: row, error } = await this.ctx.supabase
      .from('warehouses')
      .update({ status: 'active' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Warehouse not found.');
    await audit({ event: 'warehouse.restored', entityType: 'warehouse', entityId: id, warehouseId: id }, this.ctx);
  }
}
