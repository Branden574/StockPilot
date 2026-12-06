import 'server-only';

import { z } from 'zod';

import { audit } from './audit';
import { editBeforeAfter } from './lib/edit-audit';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from './lib/lookup-ceiling';
import { fetchAllRows } from './lib/paginate';
import {
  assertModuleEnabled,
  assertPermission,
  isModuleEnabled,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';

export const createSupplierSchema = z.object({
  name: z.string().min(1).max(120).trim(),
  contactName: z.string().max(120).optional(),
  email: z.string().email().max(254).optional().or(z.literal('')),
  phone: z.string().max(40).optional(),
  website: z.string().url().optional().or(z.literal('')),
  notes: z.string().max(2000).optional(),
});
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;

export const updateSupplierSchema = createSupplierSchema.partial();
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SuppliersService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new SuppliersService(await withContext());
  }

  /**
   * Active suppliers for a PICKER, FILTER or LABEL on a page that is not
   * itself about suppliers (item forms, the Items and Books filters, purchase
   * orders, rentals). Returns [] when the Suppliers module is off, where
   * `list()` throws.
   *
   * WHY. Suppliers is an optional module. Fourteen pages loaded their supplier
   * dropdown with `list()`, so switching the module off turned every one of
   * them into "Something broke loading this page". Measured on production on
   * 2026-09-22 in an organization with Suppliers off: Items, Books and
   * Rentals -> Items crashed for a member of staff (admins read the Items
   * lookups from a cache that already returned [] here). An empty picker is
   * the right answer for a module the organization does not use.
   *
   * NOT A WIDENING: off still means no supplier rows. The Suppliers screens
   * and the API keep `list()`, which refuses.
   */
  async listForLookups() {
    if (!isModuleEnabled(this.ctx, 'suppliers')) return [];
    return this.list();
  }

  /**
   * The names of the given suppliers, ARCHIVED ONES INCLUDED, read by id
   * (batched `.in()`, each batch paged: no organization-wide list and no
   * PostgREST row cap, pattern #3). For a LABEL of the supplier a record
   * already carries, where "archived" is part of the honest answer: F2-5's
   * shortfall rows name the supplier each draft will go to, which is the
   * item's supplier as recorded, archived or not (0385, as every PO path).
   *
   * Not gated on the Suppliers module, like PurchaseOrdersService's supplier
   * names for the reorder drafts and the phone's PO screen: the record names
   * its supplier whatever the module says (suppliers_select admits every
   * member). A picker still uses listForLookups(). Ids that are not uuids are
   * dropped before the read. Throws on a failed read.
   */
  async namesByIds(ids: readonly string[]): Promise<Array<{ id: string; name: string; deleted_at: string | null }>> {
    const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return [];
    const ctx = this.ctx;
    return fetchAllRowsByIds<{ id: string; name: string; deleted_at: string | null }>(wanted, (batch) => (from, to) =>
      ctx.supabase
        .from('suppliers')
        .select('id, name, deleted_at')
        .eq('organization_id', ctx.organizationId)
        .in('id', batch)
        .order('id')
        .range(from, to),
    );
  }

  /**
   * Lists active suppliers by default. When `opts.includeArchived` is true,
   * returns ONLY archived rows (rows with `deleted_at` set). The active
   * vs. archived view is a binary toggle — there's no combined "show all"
   * mode.
   *
   * Every row, page by page (fetchAllRows), ordered by name and then id so the
   * pages are stable (names are not unique). It was one read, so PostgREST's
   * 1000-row max_rows cut it off with no error: past 1000 suppliers (a Sage 50
   * import can create that many at once), every supplier whose name sorts
   * after them was missing from the Supplier pickers, the purchase orders and
   * the Suppliers page (B47). The module gate still refuses before any read.
   * It stops at LOOKUP_ROW_CEILING rows (the first by name, then id),
   * reported once.
   */
  async list(opts: { includeArchived?: boolean } = {}) {
    assertModuleEnabled(this.ctx, 'suppliers');
    const rows = await fetchAllRows(
      (from, to) => {
        const query = this.ctx.supabase
          .from('suppliers')
          .select(
            'id, name, contact_name, email, phone, website, notes, deleted_at, created_at, updated_at',
          )
          .eq('organization_id', this.ctx.organizationId);
        return (
          opts.includeArchived ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null)
        )
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);
      },
      { cap: LOOKUP_ROW_CEILING },
    );
    if (rows.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('suppliers.list', { organizationId: this.ctx.organizationId });
    }
    return rows;
  }

  async create(input: CreateSupplierInput) {
    assertModuleEnabled(this.ctx, 'suppliers');
    assertPermission(this.ctx, 'suppliers:manage');
    const { data, error } = await this.ctx.supabase
      .from('suppliers')
      .insert({
        organization_id: this.ctx.organizationId,
        name: input.name,
        contact_name: input.contactName ?? null,
        email: input.email ? input.email.toLowerCase() : null,
        phone: input.phone ?? null,
        website: input.website || null,
        notes: input.notes ?? null,
      })
      .select('*')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    return data;
  }

  async update(id: string, patch: UpdateSupplierInput) {
    assertModuleEnabled(this.ctx, 'suppliers');
    assertPermission(this.ctx, 'suppliers:manage');
    // A key left out keeps its column; an emptied field ('') is stored as null.
    const updates: Record<string, unknown> = {};
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.contactName !== undefined) updates.contact_name = patch.contactName || null;
    if (patch.email !== undefined) updates.email = patch.email ? patch.email.toLowerCase() : null;
    if (patch.phone !== undefined) updates.phone = patch.phone || null;
    if (patch.website !== undefined) updates.website = patch.website || null;
    if (patch.notes !== undefined) updates.notes = patch.notes || null;
    // The supplier as it stands, for the audit row's before (B158 b). A miss
    // is answered by the update below, which then matches no row.
    const { data: prior, error: readError } = await this.ctx.supabase
      .from('suppliers')
      .select('id, name, contact_name, email, phone, website, notes')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (readError) throw new ServiceError('internal_error', readError.message);
    const { data, error } = await this.ctx.supabase
      .from('suppliers')
      .update(updates)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // A filtered update that matches no row is not an error: only the
    // returned row proves a supplier of this organization changed (B158 c).
    if (!data) throw new ServiceError('not_found', 'Supplier not found.');
    // The Audit log words it "Supplier details changed" and lists each
    // written field as it was and as it is (lib/audit/format.ts).
    void audit(
      {
        event: 'supplier.updated',
        entityType: 'supplier',
        entityId: id,
        ...editBeforeAfter(
          Object.keys(updates),
          prior as Record<string, unknown> | null,
          data as Record<string, unknown>,
        ),
      },
      this.ctx,
    );
    return data;
  }

  async archive(id: string) {
    assertModuleEnabled(this.ctx, 'suppliers');
    assertPermission(this.ctx, 'suppliers:manage');
    const { data: row, error } = await this.ctx.supabase
      .from('suppliers')
      .update({ deleted_at: new Date().toISOString(), deleted_by: this.ctx.userId })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Supplier not found.');
    void audit({ event: 'supplier.archived', entityType: 'supplier', entityId: id }, this.ctx);
  }

  /**
   * Restore an archived supplier — flips `deleted_at` back to null so it
   * reappears in the active list. Same permission gate as archive().
   *
   * `deleted_by` is intentionally preserved: it's the historical fact of
   * who archived the record. The restore action itself is logged via the
   * audit pipeline below, so we never lose the chain of custody.
   */
  async restore(id: string) {
    assertModuleEnabled(this.ctx, 'suppliers');
    assertPermission(this.ctx, 'suppliers:manage');
    const { data: row, error } = await this.ctx.supabase
      .from('suppliers')
      .update({ deleted_at: null })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Supplier not found.');
    void audit({ event: 'supplier.restored', entityType: 'supplier', entityId: id }, this.ctx);
  }
}
