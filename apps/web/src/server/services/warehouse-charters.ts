import 'server-only';

import { pairsMemberMayPick, type CharterChooser } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';

import { audit } from './audit';
import { ServiceError, withContext, type ServiceContext } from './context';
import { charterRuleApplies, readOwnCharterAssignments } from './lib/charter-scope';
import { readInActiveOrg } from './lib/in-active-org';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from './lib/lookup-ceiling';
import {
  assertCanEditOrganizationSetup,
  isPolicyRefusal,
  reportSetupWriteFailure,
  setupNothingSaved,
  setupPartlySaved,
  WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY,
} from './lib/organization-setup-gate';
import { fetchAllRows } from './lib/paginate';
import { postgrestErrorText } from './lib/postgrest-error';

export interface WarehouseCharterPair {
  warehouse_id: string;
  charter_id: string;
}

/** The ceiling as people read it: "10,000". */
function ceilingText(): string {
  return LOOKUP_ROW_CEILING.toLocaleString('en-US');
}

export class WarehouseChartersService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new WarehouseChartersService(await withContext());
  }

  /**
   * Lists every (warehouse, charter) pairing in the current org. Used by the
   * item form to filter charter options once a warehouse is picked. Pairs are
   * already constrained by RLS to the user's visible orgs.
   *
   * Every row, page by page (fetchAllRows), ordered by warehouse and then
   * charter: the table has no id column, and (warehouse_id, charter_id) is its
   * key. It was one read with no order, so past 1000 links (four warehouses
   * that each serve 251 charters; archived charters keep their links) PostgREST
   * answered an arbitrary 1000 with no error, and the item forms, Team's member
   * Charters dialog and the warehouse page could not offer the rest (B47).
   *
   * It stops at LOOKUP_ROW_CEILING links (the first by warehouse, then
   * charter), reported once. The pages that save from this list do not act on
   * a list cut there: Team's member Charters save refuses
   * (TeamService.setMemberCharterAssignments), and the item and Books edit
   * forms leave the charter to the server's own check.
   *
   * `signal` (optional; only Admin > Charters' counts pass one, B90) stops
   * every page at the caller's time limit: an aborted page fails the read.
   */
  async listPairs(opts: { signal?: AbortSignal } = {}): Promise<WarehouseCharterPair[]> {
    const pairs = await fetchAllRows<WarehouseCharterPair>(
      (from, to) => {
        const q = this.ctx.supabase
          .from('warehouse_charters')
          .select('warehouse_id, charter_id')
          .eq('organization_id', this.ctx.organizationId)
          .order('warehouse_id', { ascending: true })
          .order('charter_id', { ascending: true })
          .range(from, to);
        return opts.signal ? q.abortSignal(opts.signal) : q;
      },
      { cap: LOOKUP_ROW_CEILING },
    );
    if (pairs.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('warehouse_charters.list_pairs', {
        organizationId: this.ctx.organizationId,
      });
    }
    return pairs;
  }

  /**
   * The links an item form works from: listPairs, narrowed to the charters
   * this person may save an item under (@stockpilot/core pairsMemberMayPick,
   * the rule assertCanWorkInCharters applies on every save), so the form does
   * not offer a charter the save would refuse. A manager, admin or owner
   * works in every charter: nothing is read and nothing is narrowed. If the
   * person's own assignments cannot be read, nothing is narrowed either: the
   * save's own check still decides.
   *
   * `keep` is the record being edited: its own link stays, so its stored
   * charter stays visible and selected. `capped` says whether the whole list
   * stopped at the lookup ceiling (it is read before narrowing: the narrowed
   * list is shorter, and the edit forms must still know the list was cut).
   */
  async listPairsMayPick(
    opts: { keep?: { warehouseId: string | null; charterId: string | null } | null } = {},
  ): Promise<{ pairs: WarehouseCharterPair[]; capped: boolean }> {
    const all = await this.listPairs();
    const capped = all.length >= LOOKUP_ROW_CEILING;
    if (!charterRuleApplies(this.ctx)) return { pairs: all, capped };
    const assignments = await readOwnCharterAssignments(this.ctx);
    if (assignments === null) return { pairs: all, capped };
    return {
      pairs: pairsMemberMayPick(all, { role: this.ctx.role, assignments }, opts.keep ?? null),
      capped,
    };
  }

  /**
   * Who is choosing, for a charter list that is not built from the links (the
   * PO import's item-charter choice): the person's role and own warehouse
   * assignments. Null when the charter rule does not apply to them (manager,
   * admin, owner) or their assignments cannot be read: the form then offers
   * every charter and the save's own check decides.
   */
  async charterChooser(): Promise<CharterChooser | null> {
    if (!charterRuleApplies(this.ctx)) return null;
    const assignments = await readOwnCharterAssignments(this.ctx);
    return assignments === null ? null : { role: this.ctx.role, assignments };
  }

  /**
   * Replaces the full charter list a warehouse services. Sends an audit event
   * with the diff (added / removed). Admin-only.
   *
   * Checks everything first and writes after (prepareSetForWarehouse), so a
   * refusal writes nothing.
   */
  async setForWarehouse(warehouseId: string, charterIds: string[]) {
    const apply = await this.prepareSetForWarehouse(warehouseId, charterIds);
    await apply();
  }

  /**
   * Every read and every refusal of a charter save, before any write. Returns
   * the writes, to run once the caller has nothing left to refuse:
   * WarehousesService.update calls this BEFORE it writes the warehouse row, so
   * a refused save leaves the row, the links and the staff charter
   * assignments as they were (B47 decisions round).
   *
   * Refuses, in plain words:
   * - when this warehouse's current links reach LOOKUP_ROW_CEILING: the
   *   comparison would run on part of them;
   * - when the save would remove a link and the organization has
   *   LOOKUP_ROW_CEILING links or more: the editor's list
   *   (WarehousesService.list) stops at the ceiling too, so a link it could
   *   not show would be removed though nobody unticked it;
   * - when items, deleted ones included, are still tagged to a removed
   *   charter here (inventory_items_warehouse_charter_fk is ON DELETE
   *   RESTRICT and sees deleted rows too);
   * - when either count cannot be read.
   *
   * Owner or admin only, checked before the first read: wc_admin_write (0321)
   * asks the admin role, so a member below admin given organization:update
   * had every INSERT refused and every DELETE remove nothing, and the save
   * said it was done (B99). The writes say what landed (see the closure).
   */
  async prepareSetForWarehouse(
    warehouseId: string,
    charterIds: string[],
  ): Promise<() => Promise<void>> {
    assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);
    // S41: the warehouse is read in THIS organization first, and a miss
    // refuses. The links below are read, inserted and deleted by warehouse id,
    // and the audit row names it.
    await readInActiveOrg(this.ctx, 'warehouses', warehouseId, 'Warehouse not found.');

    // Every current link, page by page, ordered by charter (B47 part C). One
    // read with no range stopped at 1000 links on the warehouse, so a save
    // that changed nothing re-inserted links that already existed and failed
    // on the primary key; and its error was ignored, so a failed read was "no
    // links". A failed page now throws before any insert, count or delete.
    // The editor's list comes from WarehousesService.list, which reads every
    // link too, so both sides of this comparison are complete.
    const current = await fetchAllRows<{ charter_id: string }>(
      (from, to) =>
        this.ctx.supabase
          .from('warehouse_charters')
          .select('charter_id')
          .eq('organization_id', this.ctx.organizationId)
          .eq('warehouse_id', warehouseId)
          .order('charter_id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    );
    if (current.length >= LOOKUP_ROW_CEILING) {
      reportLookupCeiling('warehouse_charters.set_for_warehouse', { warehouseId });
      throw new ServiceError(
        'conflict',
        `This warehouse is linked to ${ceilingText()} or more charters, more than this page can check, so nothing was saved.`,
      );
    }

    const existing = new Set(current.map((r) => r.charter_id));
    const desired = new Set(charterIds);

    const toAdd = [...desired].filter((id) => !existing.has(id));
    const toRemove = [...existing].filter((id) => !desired.has(id));

    if (toRemove.length > 0) {
      await this.assertEditorListComplete(warehouseId);
      await this.assertNoItemsOnRemovedCharters(warehouseId, toRemove);
    }

    // The writes, in order: the INSERT, then the DELETE, then one audit row
    // naming the links in place. A refusal says whether part of the list
    // landed (W4, with the audit row for it) or none of it (W3, no audit row);
    // WarehousesService.update turns either into W4 when the row change
    // before it landed.
    return async () => {
      const auditLinks = (after: string[]) =>
        audit(
          {
            event: 'warehouse_charters.updated',
            entityType: 'warehouse',
            entityId: warehouseId,
            before: { charterIds: [...existing] },
            after: { charterIds: after },
          },
          this.ctx,
        );

      if (toAdd.length > 0) {
        const { error: insErr } = await this.ctx.supabase.from('warehouse_charters').insert(
          toAdd.map((charter_id) => ({
            organization_id: this.ctx.organizationId,
            warehouse_id: warehouseId,
            charter_id,
          })),
        );
        if (insErr) {
          if (isPolicyRefusal(insErr)) {
            reportSetupWriteFailure('warehouse charter links insert', insErr.code);
            throw setupNothingSaved();
          }
          throw new ServiceError('internal_error', insErr.message);
        }
      }
      const added = toAdd.length > 0;

      if (toRemove.length > 0) {
        // The rows it removed come back: a DELETE the policy refuses removes
        // nothing and answers no error.
        const {
          data: gone,
          error: delErr,
          status,
          statusText,
        } = await this.ctx.supabase
          .from('warehouse_charters')
          .delete()
          .eq('organization_id', this.ctx.organizationId)
          .eq('warehouse_id', warehouseId)
          // in-list-bound: charters removed from one warehouse (the org's charters, a few dozen at most)
          .in('charter_id', toRemove)
          .select('charter_id');
        if (delErr) {
          // The database's own words go to the server report only; the
          // person reads what was saved.
          void reportError(
            new Error(
              `warehouse charter links delete failed: ${postgrestErrorText(delErr, { status, statusText })}`,
            ),
            { tag: 'warehouse_charters.save', extra: { warehouseId, write: 'delete' } },
          );
          if (!added) throw setupNothingSaved();
          await auditLinks([...desired, ...toRemove]);
          throw setupPartlySaved();
        }
        const removed = new Set(
          (Array.isArray(gone) ? (gone as Array<{ charter_id: string }>) : []).map(
            (r) => r.charter_id,
          ),
        );
        if (removed.size < toRemove.length) {
          const stillLinked = await this.linksStillThere(warehouseId, toRemove, removed);
          if (stillLinked.length > 0) {
            if (!added && removed.size === 0) throw setupNothingSaved();
            await auditLinks([...desired, ...stillLinked]);
            throw setupPartlySaved();
          }
        }
      }

      await auditLinks([...desired]);
    };
  }

  /**
   * After a link DELETE that answered fewer rows than it was asked to remove:
   * which of them are still there. Another admin may have removed the others
   * first, and that save is not refused (B99). A read that fails cannot tell,
   * so every link the DELETE did not answer for counts as still there.
   */
  private async linksStillThere(
    warehouseId: string,
    toRemove: string[],
    removed: ReadonlySet<string>,
  ): Promise<string[]> {
    const res = await this.ctx.supabase
      .from('warehouse_charters')
      .select('charter_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('warehouse_id', warehouseId)
      // in-list-bound: charters removed from one warehouse (the org's charters, a few dozen at most)
      .in('charter_id', toRemove);
    if (res.error || !Array.isArray(res.data)) {
      void reportError(
        new Error(
          `warehouse charter links re-read failed: ${res.error ? postgrestErrorText(res.error, res) : 'no list in the answer'}`,
        ),
        { tag: 'warehouse_charters.save_check', extra: { warehouseId, check: 'removed' } },
      );
      return toRemove.filter((id) => !removed.has(id));
    }
    return (res.data as Array<{ charter_id: string }>).map((r) => r.charter_id);
  }

  /**
   * The Admin > Warehouses editor starts from WarehousesService.list, whose
   * links read stops at LOOKUP_ROW_CEILING for the whole organization. At
   * that many links a warehouse's list in the editor may be cut, and every
   * link it could not show would be in this save's removals. So a save that
   * removes a link refuses then. A failed count refuses too: it cannot tell.
   */
  private async assertEditorListComplete(warehouseId: string): Promise<void> {
    const res = await this.ctx.supabase
      .from('warehouse_charters')
      .select('charter_id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId);
    if (res.error || typeof res.count !== 'number') {
      void reportError(
        new Error(
          `warehouse charter links count failed: ${res.error ? postgrestErrorText(res.error, res) : 'no count in the answer'}`,
        ),
        { tag: 'warehouse_charters.save_check', extra: { warehouseId, check: 'links' } },
      );
      throw new ServiceError(
        'conflict',
        "Could not check this organization's warehouse charter links, so nothing was saved. Try again.",
      );
    }
    if (res.count >= LOOKUP_ROW_CEILING) {
      throw new ServiceError(
        'conflict',
        `This organization has ${ceilingText()} or more warehouse charter links, more than this page can list, so a charter cannot be removed from a warehouse here. Nothing was saved.`,
      );
    }
  }

  /**
   * The friendly form of inventory_items_warehouse_charter_fk (ON DELETE
   * RESTRICT): removing a link that items use is refused. It counts what the
   * key sees, deleted items included: deleting an item only sets deleted_at
   * and archiving one only sets its status, and the key holds both. The
   * count used to skip deleted items, so a link that only deleted items held
   * ran the delete into the key and the toast said "An internal error
   * occurred"; and its advice to archive the items never cleared it. A
   * failed count refuses too, instead of counting as none (B47 decisions
   * round, lead L-7).
   */
  private async assertNoItemsOnRemovedCharters(
    warehouseId: string,
    toRemove: string[],
  ): Promise<void> {
    const res = await this.ctx.supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('warehouse_id', warehouseId)
      // in-list-bound: charters removed from one warehouse (the org's charters, a few dozen at most)
      .in('charter_id', toRemove);
    if (res.error || typeof res.count !== 'number') {
      void reportError(
        new Error(
          `items on removed charters count failed: ${res.error ? postgrestErrorText(res.error, res) : 'no count in the answer'}`,
        ),
        { tag: 'warehouse_charters.save_check', extra: { warehouseId, check: 'items' } },
      );
      throw new ServiceError(
        'conflict',
        'Could not check which items use the charters you removed, so nothing was saved. Try again.',
      );
    }
    const count = res.count;
    if (count > 0) {
      throw new ServiceError(
        'conflict',
        `Cannot remove a charter: ${count} ${count === 1 ? 'item' : 'items'} at this warehouse, deleted ones included, ${count === 1 ? 'is' : 'are'} still tagged to it. Move ${count === 1 ? 'it' : 'them'} to another charter or warehouse, or restore deleted ones from Settings > Recovery and retag them. Nothing was saved.`,
      );
    }
  }
}
