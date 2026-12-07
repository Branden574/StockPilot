import 'server-only';

import { z } from 'zod';

import { reportError } from '@/lib/error-reporter';

import { audit } from './audit';
import { ServiceError, withContext, type ServiceContext } from './context';
import { ADMIN_COUNTS_TIME_LIMIT_MS, readAssignmentUserCounts } from './lib/assignment-counts';
import { throwCodeWriteError } from './lib/duplicate-code';
import { storedUnderPatchKeys } from './lib/edit-audit';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from './lib/lookup-ceiling';
import {
  assertCanEditOrganizationSetup,
  isPolicyRefusal,
  reportSetupWriteFailure,
  setupNothingSaved,
  WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY,
} from './lib/organization-setup-gate';
import { fetchAllRows } from './lib/paginate';
import { WarehouseChartersService } from './warehouse-charters';

/** Each field of an edit and the column it is stored in, for the audit row's before. */
const CHARTER_PATCH_COLUMNS: Readonly<Record<string, string>> = {
  name: 'name',
  code: 'code',
  description: 'description',
  notes: 'notes',
  status: 'status',
  address: 'address',
  contactName: 'contact_name',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
};

/**
 * The charter as it stands, for the audit row's before in update(): without
 * it a cleared field read "—" on both sides and the Audit log's drawer did not
 * list it (B158 d). It only describes the row; update() proves the charter is
 * of this organization by asking its own write's row back and refusing a miss
 * (S41), so a miss here is left to that write. Kept out of update() so the S41
 * guard keeps holding update() to that proof rather than to this read.
 */
async function readCharterBefore(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  id: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await ctx.supabase
    .from('charters')
    .select(
      'id, name, code, description, notes, status, address, contact_name, contact_email, contact_phone',
    )
    .eq('organization_id', ctx.organizationId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new ServiceError('internal_error', error.message);
  return (data as Record<string, unknown> | null) ?? null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Structured mailing address for a charter campus. Mirrors `WarehouseAddress`
 * (warehouses.ts) so the shipping `to_address` and the shared
 * `formatAddressLines` renderer treat both the same way. Persisted to the
 * `charters.address` jsonb column added in migration 0149.
 */
export const charterAddressSchema = z.object({
  line1: z.string().max(200).optional(),
  line2: z.string().max(200).optional(),
  city: z.string().max(120).optional(),
  region: z.string().max(120).optional(),
  postalCode: z.string().max(32).optional(),
  country: z.string().max(120).optional(),
});
export type CharterAddress = z.infer<typeof charterAddressSchema>;

export const createCharterSchema = z.object({
  name: z.string().min(1).max(120).trim(),
  code: z.string().max(32).trim().optional(),
  description: z.string().max(2000).optional(),
  notes: z.string().max(2000).optional(),
  status: z.enum(['active', 'inactive', 'archived']).default('active'),
  /** Mailing address used as the shipping destination for delivery orders. */
  address: charterAddressSchema.optional(),
  contactName: z.string().max(120).optional(),
  contactEmail: z.string().email().max(254).optional().or(z.literal('')),
  contactPhone: z.string().max(40).optional(),
});
export type CreateCharterInput = z.infer<typeof createCharterSchema>;

export const updateCharterSchema = createCharterSchema.partial();
export type UpdateCharterInput = z.infer<typeof updateCharterSchema>;

export interface CharterRow {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  notes: string | null;
  status: 'active' | 'inactive' | 'archived';
  address: CharterAddress | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  /** Warehouses linked. Only with `withCounts`; null when not known. */
  warehouse_count: number | null;
  /** Distinct people assigned. Only with `withCounts`; null when not known. */
  user_count: number | null;
  created_at: string;
  updated_at: string;
}

/** A charter's name and status, for a label (namesByIds). */
export interface CharterNameRow {
  id: string;
  name: string;
  status: CharterRow['status'];
}

/** A charter's name, short code and status, for a list's Charter cell (listLabels). */
export interface CharterLabelRow {
  id: string;
  name: string;
  code: string | null;
  status: CharterRow['status'];
}

/**
 * Trims an address down to the non-empty fields. Returns `null` when every
 * field is blank so we persist a clean `null` (not `{}`) — keeping the
 * partial `charters_org_with_address_idx` accurate and the "missing address"
 * hint reliable.
 */
function normalizeAddress(address: CharterAddress | undefined): CharterAddress | null {
  if (!address) return null;
  const entries = Object.entries(address)
    .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v] as const)
    .filter(([, v]) => typeof v === 'string' && v.length > 0);
  if (entries.length === 0) return null;
  return Object.fromEntries(entries) as CharterAddress;
}

export class ChartersService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new ChartersService(await withContext());
  }

  /**
   * Lists charters for the manager view. By default returns rows with
   * `status = 'active'`. When `opts.includeArchived` is true, returns
   * ONLY rows with `status = 'archived'`. Inactive rows don't appear in
   * either view by design.
   *
   * Every row, page by page (fetchAllRows), ordered by name and then id so the
   * pages are stable (only the code is unique). It was one read, so
   * PostgREST's 1000-row max_rows cut it off with no error: past 1000
   * charters, every charter whose name sorts after them was missing from the
   * Charter filter, the item forms, Team's member Charters dialog,
   * Admin > Warehouses and the Charters page (B47). One request still answers
   * an organization under 1000 charters. It stops at LOOKUP_ROW_CEILING rows
   * (the first by name, then id), reported once.
   *
   * COUNTS (docket B90, part 2): only `withCounts` (Admin > Charters) reads
   * them; every other caller gets null counts and pays for no count read.
   * They were to-many embeds counted here, cut at max_rows (1000) like any
   * PostgREST response. Warehouses now comes from every link (listPairs) and
   * Users from every assignment (readAssignmentUserCounts). A read that fails
   * or reaches its ceiling makes that column's cells null (reported); the
   * page still renders.
   */
  async list(
    opts: { includeArchived?: boolean; withCounts?: boolean } = {},
  ): Promise<CharterRow[]> {
    const targetStatus = opts.includeArchived ? 'archived' : 'active';
    const rows = await fetchAllRows(
      (from, to) =>
        this.ctx.supabase
          .from('charters')
          .select(
            `id, name, code, description, notes, status, created_at, updated_at,
             address, contact_name, contact_email, contact_phone`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .eq('status', targetStatus)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    );
    if (rows.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('charters.list', { organizationId: this.ctx.organizationId });
    }

    const counts = opts.withCounts ? await this.readCounts() : null;

    return rows.map((r) => {
      return {
        id: r.id as string,
        name: r.name as string,
        code: (r.code as string | null) ?? null,
        description: (r.description as string | null) ?? null,
        notes: (r.notes as string | null) ?? null,
        status: r.status as 'active' | 'inactive' | 'archived',
        address: (r.address as CharterAddress | null) ?? null,
        contact_name: (r.contact_name as string | null) ?? null,
        contact_email: (r.contact_email as string | null) ?? null,
        contact_phone: (r.contact_phone as string | null) ?? null,
        warehouse_count: counts?.warehouses ? (counts.warehouses.get(r.id as string) ?? 0) : null,
        user_count: counts?.users ? (counts.users.get(r.id as string) ?? 0) : null,
        created_at: r.created_at as string,
        updated_at: r.updated_at as string,
      };
    });
  }

  /**
   * The Warehouses and Users counts of list({ withCounts }), per charter.
   * Each column is null as a whole when its read fails or reaches its
   * ceiling (listPairs stops at LOOKUP_ROW_CEILING links and reports it; at
   * that many a charter's count may be short). No read fans out per charter:
   * two paged reads, each bounded by the ceiling, and both stop at one shared
   * ADMIN_COUNTS_TIME_LIMIT_MS limit (a stopped read is a null column, a
   * dash). Other callers of listPairs pass no signal and are unchanged.
   */
  private async readCounts(): Promise<{
    warehouses: Map<string, number> | null;
    users: Map<string, number> | null;
  }> {
    const report = (tag: string) => (e: unknown) => {
      void reportError(e, { tag, level: 'warning', organizationId: this.ctx.organizationId });
      return null;
    };
    const signal = AbortSignal.timeout(ADMIN_COUNTS_TIME_LIMIT_MS);
    const [pairs, users] = await Promise.all([
      new WarehouseChartersService(this.ctx)
        .listPairs({ signal })
        .catch(report('admin_counts.charter_warehouses')),
      readAssignmentUserCounts(this.ctx, 'charters.list.assignments', signal).catch(
        report('admin_counts.charter_users'),
      ),
    ]);
    let warehouses: Map<string, number> | null = null;
    if (pairs && pairs.length < LOOKUP_ROW_CEILING) {
      const sets = new Map<string, Set<string>>();
      for (const p of pairs) {
        const set = sets.get(p.charter_id) ?? new Set<string>();
        set.add(p.warehouse_id);
        sets.set(p.charter_id, set);
      }
      warehouses = new Map([...sets].map(([k, v]) => [k, v.size] as const));
    }
    return { warehouses, users: users?.byCharter ?? null };
  }

  /**
   * The organization's charters as a list's Charter cell names them: id, name,
   * short code and status, AT ANY STATUS (or, with `exceptActive`, only the
   * archived and inactive ones, beside list()'s active ones). Items and Books
   * named a record tagged to an archived charter "Generic" because their
   * lookup held active charters only (B97); archiving only sets the status,
   * so the records keep the charter. A LABEL read: what is offered in a
   * filter or a form still comes from list(). charters_select admits every
   * member at any status.
   *
   * Every row, page by page, by name and then id, stopping at
   * LOOKUP_ROW_CEILING rows (reported), as list() does. Throws on a failed
   * read; the pages catch it and name none (a label, never the page).
   */
  async listLabels(opts: { exceptActive?: boolean } = {}): Promise<CharterLabelRow[]> {
    const rows = await fetchAllRows<CharterLabelRow>(
      (from, to) => {
        let q = this.ctx.supabase
          .from('charters')
          .select('id, name, code, status')
          .eq('organization_id', this.ctx.organizationId);
        if (opts.exceptActive) q = q.neq('status', 'active');
        return q
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);
      },
      { cap: LOOKUP_ROW_CEILING },
    );
    if (rows.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('charters.list_labels', { organizationId: this.ctx.organizationId });
    }
    return rows.map((r) => ({ id: r.id, name: r.name, code: r.code ?? null, status: r.status }));
  }

  /**
   * Owner or admin only, checked before any write: charters_admin_write asks
   * the admin role (B99). An INSERT the policy refuses says nothing was saved.
   */
  async create(input: CreateCharterInput) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data, error } = await this.ctx.supabase
      .from('charters')
      .insert({
        organization_id: this.ctx.organizationId,
        name: input.name,
        // A code is unique per organization when present, so a blank one is null.
        code: input.code || null,
        description: input.description ?? null,
        notes: input.notes ?? null,
        status: input.status,
        address: normalizeAddress(input.address),
        contact_name: input.contactName ?? null,
        contact_email: input.contactEmail ? input.contactEmail.toLowerCase() : null,
        contact_phone: input.contactPhone ?? null,
        created_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) {
      if (isPolicyRefusal(error)) {
        reportSetupWriteFailure('charter insert', error.code);
        throw setupNothingSaved();
      }
      throwCodeWriteError(error);
    }
    await audit({ event: 'charter.created', entityType: 'charter', entityId: data.id as string, after: input }, this.ctx);
    return { id: data.id as string };
  }

  /**
   * Owner or admin only, checked before any read or write (B99):
   * charters_admin_write asks the admin role, so a member below admin given
   * organization:update is refused here, in plain words.
   */
  async update(id: string, patch: UpdateCharterInput) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    // A key left out keeps its column; an emptied field ('') is stored as null
    // (a code is unique per organization when present, so never '').
    const updates: Record<string, unknown> = {};
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.code !== undefined) updates.code = patch.code || null;
    if (patch.description !== undefined) updates.description = patch.description || null;
    if (patch.notes !== undefined) updates.notes = patch.notes || null;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.address !== undefined) updates.address = normalizeAddress(patch.address);
    if (patch.contactName !== undefined) updates.contact_name = patch.contactName || null;
    if (patch.contactEmail !== undefined)
      updates.contact_email = patch.contactEmail ? patch.contactEmail.toLowerCase() : null;
    if (patch.contactPhone !== undefined) updates.contact_phone = patch.contactPhone || null;
    if (Object.keys(updates).length > 0) {
      const prior = await readCharterBefore(this.ctx, id);
      // The changed row is asked back, as archive() and restore() below do
      // (S41): a filtered update that matches no row is not an error, so only
      // the returned row proves a charter of this organization changed. No row
      // answers not_found and records nothing.
      const { data: row, error } = await this.ctx.supabase
        .from('charters')
        .update(updates)
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .select('id')
        .maybeSingle();
      if (error) throwCodeWriteError(error);
      if (!row) throw new ServiceError('not_found', 'Charter not found.');
      await audit(
        {
          event: 'charter.updated',
          entityType: 'charter',
          entityId: id,
          before: storedUnderPatchKeys(prior, patch, CHARTER_PATCH_COLUMNS),
          after: patch,
        },
        this.ctx,
      );
      return;
    }
    // Nothing to change. An update with no columns writes no row, so the
    // charter is read instead: a miss still answers not_found, and nothing is
    // recorded because nothing changed.
    const { data: current, error: readError } = await this.ctx.supabase
      .from('charters')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (readError) throw new ServiceError('internal_error', readError.message);
    if (!current) throw new ServiceError('not_found', 'Charter not found.');
  }

  async archive(id: string) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data: row, error } = await this.ctx.supabase
      .from('charters')
      .update({ status: 'archived' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Charter not found.');
    await audit({ event: 'charter.archived', entityType: 'charter', entityId: id }, this.ctx);
  }

  /**
   * Restore an archived charter — sets status back to 'active'. Same
   * owner-or-admin gate as archive(). Restoring goes to 'active' (not
   * 'inactive') because that's the inverse of archive.
   */
  async restore(id: string) {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    const { data: row, error } = await this.ctx.supabase
      .from('charters')
      .update({ status: 'active' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Charter not found.');
    await audit({ event: 'charter.restored', entityType: 'charter', entityId: id }, this.ctx);
  }

  /**
   * The names and statuses of the given charters, AT ANY STATUS, read by id
   * (batched `.in()`, each batch paged: no organization-wide list and no
   * PostgREST row cap, pattern #3). For a LABEL of a charter a member or a
   * record already holds that list() does not return: archived and inactive
   * charters keep their warehouse links and members' assignments, so Team's
   * member Charters dialog and the item forms name them '(archived)' or
   * '(inactive)' instead of leaving them out or showing the id (S44).
   *
   * A label only: what a member or a record holds is never decided from it.
   * charters_select admits every member at any status. Ids that are not uuids
   * are dropped before the read. Throws on a failed read (readCharterLabels
   * reports it and answers none).
   */
  async namesByIds(ids: readonly string[]): Promise<CharterNameRow[]> {
    const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return [];
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<{ id: string; name: string; status: string }>(
      wanted,
      (batch) => (from, to) =>
        ctx.supabase
          .from('charters')
          .select('id, name, status')
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status as CharterRow['status'],
    }));
  }
}
