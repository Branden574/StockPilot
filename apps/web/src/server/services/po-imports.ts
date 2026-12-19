import 'server-only';
import { reportError } from '@/lib/error-reporter';

import { createHash, randomUUID } from 'node:crypto';

import { audit, auditMany, type AuditPayload } from './audit';
import { InventoryService } from './inventory';
import {
  fetchAllRowsByIds,
  rawErrorText,
  reportDegradedRead,
  writeInIdBatches,
} from './lib/fetch-by-ids';
import { assertCanWorkInCharters, charterRuleApplies } from './lib/charter-scope';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { fetchAllRows, PAGE_SIZE } from './lib/paginate';
import { listRows } from './lib/list-rows';
import { postgrestErrorText } from './lib/postgrest-error';
import { VendorItemMappingsService } from './vendor-item-mappings';
import { matchByVendorNumber, type MappingRow } from './vendor-item-mappings-match';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
  permissionRefusal,
} from './context';
import {
  createItemsFromPoLines,
  findDuplicatesForPoLines,
  type CreateItemsFromPoLinesInput,
  type DuplicateCandidate,
} from './po-imports-lines';
import {
  asSizeSystem,
  resolveLinesForReview,
  toVariantLine,
  type LineResolution,
  type PoImportVariantLine,
  type ResolveLineVariantDeps,
} from './po-imports-variants';
import { ProductGroupsService } from './product-groups';
import { assertPoApprovalThreshold } from './purchase-orders';
import {
  resolveTrackingProfile,
  type ResolvedTrackingProfile,
  type TrackingProfileCache,
} from './sports-profiles';
import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { buildPoCharges } from '@/lib/po-imports/charges';
import {
  chooseImportPoNumber,
  ENTERED_PO_NUMBER_KEY,
  poNumberRefusal,
  readImportPoNumbers,
  withoutOurKeys,
} from '@/lib/po-imports/po-number';
import { PO_IMPORT_PDF_HEADER, PO_SCAN_KINDS, poImportFileCheck } from '@/lib/po-imports/file-check';
import {
  isAllowedPoImportUploadMime,
  PO_IMPORT_SCAN_MIME_TYPES,
  PO_IMPORT_UPLOAD_MIME_ERROR,
  poImportUploadExtensionFor,
} from '@/lib/po-imports/mime';
import { parsePoFile, type ParseSourceType } from '@/lib/po-parser';
import { extractPoFromMedia, SCAN_MODEL_NAME } from '@/lib/po-scan/extract';
import { isValidStoragePath, poImportPathShape } from '@/lib/storage-path';
import { withOwnSignal } from '@/lib/storage-steps';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  auditRemoval,
  checkUploadBytes,
  holdOrRemoveRefused,
  type UploadRemovalWhy,
} from '@/server/security/upload-checks';
import { scanStoredUploadLater } from '@/server/security/upload-scan';
import {
  encodedInValueLength,
  IN_FILTER_MAX_ENCODED_CHARS,
  IN_FILTER_MAX_VALUES,
} from '@/lib/supabase/in-filter';

import {
  checkPoNumber,
  flaggedSportsMappings,
  isManagerOrAbove,
  lineNeedsMappingConfirmation,
  meaningKeepsFlaggedValues,
  optionalPoImportDisplayNameSchema,
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
  poImportDisplayNameSchema,
} from '@stockpilot/core';

import type {
  ApprovePoImportInput,
  CanonicalPo,
  ConfirmLineMappingsInput,
  PoImportLineType,
  PoImportMatchStatus,
  PoImportStatus,
  PoImportUploaderProfile,
} from '@stockpilot/core';
import { aal2DatabaseRefusal } from './lib/aal2-database-refusal';

/**
 * Approving an import into a warehouse where the caller may not change
 * purchase orders: below manager only staff assigned to it may (never a
 * viewer).
 */
export const PO_IMPORT_WAREHOUSE_REFUSED_COPY =
  "You can't approve this import into that warehouse: your access there doesn't let you change purchase orders. Ask a manager.";

export interface PoImportRow {
  id: string;
  organization_id: string;
  /** null once the uploader deleted their account (0393; see deleted_users). */
  uploaded_by: string | null;
  /** 0393: {uploaded_by|approved_by: when} for people who deleted their
   *  account; poImportUploaderLabel reads it ("Deleted user"). */
  deleted_users?: unknown;
  source_type: ParseSourceType | 'xlsx' | 'manual' | 'scan';
  extraction_confidence: number | null;
  extraction_model: string | null;
  vendor_id: string | null;
  warehouse_id: string | null;
  file_name: string;
  /**
   * Optional human name for this import (mig 0333). NULL on every historical
   * row and on any import nobody named — every reader is
   * `display_name ?? file_name`, so an unnamed import looks exactly like it
   * always has. DISPLAY ONLY: it is never part of a storage path, an
   * identifier, or the sha256 duplicate identity.
   */
  display_name: string | null;
  file_mime_type: string;
  file_size: number;
  storage_path: string;
  sha256: string;
  status: PoImportStatus;
  parse_error: string | null;
  approved_po_id: string | null;
  /** Re-import lineage (mig 0286): the earlier import of this same file whose
   *  purchase order was cancelled. Null for a first import. */
  reimported_from_id: string | null;
  /** Set when a LATER import re-used this file (mig 0287). Means ONLY "no
   *  longer the live import for this hash" — status, approved_po_id, lines and
   *  the stored document are all deliberately left intact. */
  superseded_at: string | null;
  created_at: string;
  updated_at: string;
}

/** One end of a re-import chain, resolved for display. */
export interface PoImportLineageRef {
  id: string;
  fileName: string;
  /** The human name, when the predecessor/successor has one. Renders as
   *  `displayName ?? fileName` everywhere, same rule as the list and detail
   *  pages - otherwise the lineage notice is the one surface still printing
   *  the raw `image.jpg` this feature exists to eliminate. */
  displayName: string | null;
  createdAt: string;
  status: PoImportStatus;
  /** The purchase order this import produced (imports only gain one at approve). */
  poId: string | null;
  poNumber: string | null;
  /** purchase_orders.status. 'cancelled' is the case the notice exists to explain. */
  poStatus: string | null;
}

/**
 * Re-import lineage for ONE import, both directions (migs 0286/0287).
 * `predecessor` mirrors reimported_from_id: the earlier import of this same
 * file whose purchase order was cancelled. `successors` mirrors the reverse
 * edge — later imports that re-used this file. An import in the middle of a
 * chain has both, and both notices are correct: it is simultaneously a redo
 * and itself stale.
 */
export interface PoImportLineage {
  predecessor: PoImportLineageRef | null;
  /** Oldest first. In practice at most one — the FK is not unique, so this stays a list. */
  successors: PoImportLineageRef[];
}

/**
 * Normalizes ONE extracted/parsed source string for a po_import_lines column.
 *
 * '' is how both the AI extractor and an empty CSV cell say "the document did
 * not print this". Writing that through would store a blank value that reads
 * as a real, deliberate empty — and the requirement is that MISSING STAYS
 * MISSING. Whitespace is trimmed; the characters themselves are never altered
 * (no case folding, no size conversion, no leading-zero stripping), because
 * these columns are the record of what the document said.
 */
function sourceValue(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed === '' ? null : trimmed;
}

export interface PoImportLineRow {
  id: string;
  po_import_id: string;
  line_number: number;
  line_type: PoImportLineType;
  qty_ordered_original: number | null;
  uom_original: string | null;
  description: string | null;
  unit_cost: number | null;
  line_total: number | null;
  vendor_item_number: string | null;
  vendor_product_number: string | null;
  auxiliary_number: string | null;
  coa_code: string | null;
  item_id: string | null;
  /** Advisory "possible existing match" (barcode/ISBN/vendor mapping).
      Informational only — never auto-linked; the user must explicitly
      accept it (decision use_existing) to set item_id. */
  suggested_item_id: string | null;
  match_status: PoImportMatchStatus;
  match_confidence: number | null;
  /** OCR/extraction confidence (0-1). Populated for source_type='scan';
      null for deterministic-parsed CSV/PDF imports (those are 100%). */
  extraction_confidence: number | null;
  exception_reason: string | null;

  // ── Sports variant fields (migration 0301) ────────────────────────────────
  // What the DOCUMENT said, verbatim. Null means the document said nothing —
  // never an empty string, and never a guess.
  variant_size: string | null;
  /** The size string exactly as printed. Never overwritten by a normalized form. */
  variant_size_original: string | null;
  variant_size_system: string | null;
  variant_width: string | null;
  variant_fit: string | null;
  variant_color: string | null;
  /** TEXT with leading zeroes intact. NEVER a serial, never an identity key. */
  jersey_number: string | null;
  player_name: string | null;
  /** Free-text style/product identity, used to resolve a size run to ONE product. */
  group_hint: string | null;
  /** The serial the DOCUMENT printed, verbatim, or null. Never invented, never
      a placeholder, and never the jersey number. Settles the `serial_required`
      verdict at review; post_receipt_v2 still enforces serials at receipt. */
  serial_hint: string | null;
  /** Advisory "possible existing product group" — mirrors suggested_item_id;
      never auto-linked, the user must accept it in review. */
  suggested_group_id: string | null;
  /** Confidence in the FIELD MAPPING (0-1), distinct from extraction_confidence. */
  mapping_confidence: number | null;
}

/**
 * A file the upload check refused at parse (MED-22, part 6): the person's
 * file, not a fault. Carries the check's sentence, which is stored as it is.
 */
class RefusedImportFileError extends Error {
  constructor(
    readonly sentence: string,
    /** True once the import row already says failed with this sentence (review S8). */
    readonly marked: boolean,
  ) {
    super('refused by the upload check');
    this.name = 'RefusedImportFileError';
  }
}

/**
 * A refused import file is removed with the service role (its path was
 * shape-checked when the row was recorded), UNLESS another import in the
 * organization names the same object (a scan's file is keyed by its hash and
 * shared with a cancelled earlier import of the same document). Removing it
 * then would break that other import's document link, so it is kept, and it
 * is kept when that look fails too. Each leaves one audit line: removed (as
 * storage answered), or kept and why.
 * Best-effort: the refusal stands either way, and nothing serves this bucket.
 *
 * Stage 6b: once that look clears it, a file the check refused (one of its
 * four verdicts) is held rather than only deleted (holdOrRemoveRefused, with
 * the whole file already in hand from the parse's download); its import row
 * still names the key, so the console may Release it back for a retry.
 */
async function removeRefusedImportFile(
  ctx: Pick<ServiceContext, 'organizationId' | 'userId'>,
  importId: string,
  path: string,
  why: UploadRemovalWhy,
  bytes: Uint8Array,
): Promise<void> {
  try {
    const admin = createAdminClient();
    const { data: others, error } = await admin
      .from('po_imports')
      .select('id')
      .eq('organization_id', ctx.organizationId)
      .eq('storage_path', path)
      .neq('id', importId)
      .limit(1);
    const by = { organizationId: ctx.organizationId, userId: ctx.userId };
    if (error || !Array.isArray(others)) {
      await auditRemoval('po_import_file', why, { done: 'kept', objects: 1, because: 'look_failed' }, by);
      return;
    }
    if (others.length > 0) {
      await auditRemoval('po_import_file', why, { done: 'kept', objects: 1, because: 'still_named' }, by);
      return;
    }
    await holdOrRemoveRefused(
      admin.storage.from('po-imports'),
      [path],
      'po_import_file',
      why,
      by,
      { path, size: bytes.byteLength, bytes },
      PO_IMPORT_PDF_HEADER,
    );
  } catch {
    // Deliberately swallowed.
  }
}

const GENERATED_NUMBER_TRIES = 50;

/** A parse that finds its import no longer open (approved, cancelled or gone since it was read). */
const IMPORT_CHANGED_COPY =
  'This import just changed (it may have been approved or cancelled). Reload it to see where it stands.';

/** Stored on an import whose parse read the file but could not save what it found. */
const PARSE_NOT_SAVED_COPY =
  'The file was read but the result could not be saved. Re-parse the import to try again.';

function poNumberTakenError(poNumber: string): ServiceError {
  return new ServiceError(
    'conflict',
    `PO number ${poNumber} is already on another purchase order. Change the PO number on this import, or cancel the other purchase order, and approve again.`,
    { code: 'PO_NUMBER_TAKEN' },
  );
}

export class PoImportsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new PoImportsService(await withContext());
  }

  /**
   * Lists imports for the imports index page: optional tab-status filter,
   * free-text search, and pagination. Mirrors MovementsService's list()/
   * count() split (same filters, two separate queries) rather than a
   * purpose-built RPC like the purchase-orders page's — po_imports is a
   * desktop-upload workflow (nowhere near PO-ledger scale), so a plain
   * filtered Supabase query is enough and needs no migration.
   *
   * The lineage columns (reimported_from_id, superseded_at) are in the lean
   * column list on purpose: they are a uuid and a timestamptz already ON the
   * row being read, and they let the list mark a stale row without a second
   * query. Leaving them out would force an N+1 (or an aggregate) to answer
   * "was this superseded?" — exactly what the lean list exists to avoid.
   */
  async list(
    params: {
      /** Tab statuses (e.g. the Active/Approved/Cancelled partition). Omitted/empty = no status filter. */
      statuses?: PoImportStatus[] | null;
      /** Free-text search — see searchOrFilter() for exactly what it matches. */
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PoImportRow[]> {
    assertModuleEnabled(this.ctx, 'po_imports');
    let query = this.ctx.supabase
      .from('po_imports')
      .select(
        `id, organization_id, uploaded_by, source_type, vendor_id, warehouse_id,
         file_name, display_name, file_mime_type, file_size, storage_path, sha256, status,
         parse_error, approved_po_id, created_at, updated_at,
         extraction_confidence, extraction_model,
         reimported_from_id, superseded_at, deleted_users`,
      )
      .eq('organization_id', this.ctx.organizationId);
    if (params.statuses && params.statuses.length > 0) {
      // in-list-bound: import statuses are a fixed enum of a few values
      query = query.in('status', params.statuses);
    }
    const orFilter = await this.searchOrFilter(params.q ?? '');
    if (orFilter) query = query.or(orFilter);
    query = query.order('created_at', { ascending: false });
    if (params.limit != null) {
      const offset = Math.max(0, params.offset ?? 0);
      query = query.range(offset, offset + Math.max(1, params.limit) - 1);
    }
    const { data, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return (data ?? []) as PoImportRow[];
  }

  /**
   * Total count for the SAME statuses/q filters `list()` uses — powers the
   * imports page's numbered pagination and per-tab pill counts. Head-only
   * (no rows).
   */
  async count(params: { statuses?: PoImportStatus[] | null; q?: string } = {}): Promise<number> {
    assertModuleEnabled(this.ctx, 'po_imports');
    let query = this.ctx.supabase
      .from('po_imports')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId);
    if (params.statuses && params.statuses.length > 0) {
      // in-list-bound: import statuses are a fixed enum of a few values
      query = query.in('status', params.statuses);
    }
    const orFilter = await this.searchOrFilter(params.q ?? '');
    if (orFilter) query = query.or(orFilter);
    const { count, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * The profiles of the people who uploaded imports, keyed by user id, for the
   * "Uploaded by" on the list and detail pages (label: poImportUploaderLabel).
   * Read with the caller's client, under user_profiles_select_orgmates (0003):
   * a member's profile comes back, a former member's does not, and the label
   * says so. Same lookup as the receipt history's receiver names
   * (ReceivingService.listForPurchaseOrder).
   *
   * Batched: the ids come off a page of imports, and one `.in()` past ~215
   * uuids fails. A name is cosmetic, so a failed lookup does not take the page
   * down: it is reported and comes back as null, which the label shows as "—"
   * rather than calling every uploader a former member.
   */
  async uploaderProfiles(
    uploaderIds: readonly (string | null | undefined)[],
  ): Promise<Map<string, PoImportUploaderProfile> | null> {
    assertModuleEnabled(this.ctx, 'po_imports');
    type ProfileRow = { id: string; full_name: string | null; email: string | null };
    const ctx = this.ctx;
    try {
      const profiles = await fetchAllRowsByIds<ProfileRow>(
        uploaderIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('user_profiles')
            .select('id, full_name, email')
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      return new Map(profiles.map((p) => [p.id, { full_name: p.full_name, email: p.email }]));
    } catch (err) {
      reportDegradedRead('po_imports.uploader_names', err, {
        users: new Set(uploaderIds.filter(Boolean)).size,
      });
      return null;
    }
  }

  /**
   * Builds the `.or()` filter string for a search term: always the human name
   * AND the file name (ilike, escaped). Plus two CHEAP supplementary lookups for the "supplier/
   * PO-number metadata" the owner asked for — both are plain FK columns
   * already on po_imports (vendor_id, approved_po_id), each resolved via one
   * small id lookup on a normally-sized, indexed table. Deliberately does
   * NOT search parsed_json (jsonb) — that would need a GIN index (a
   * migration) to stay cheap at any scale, which the ask explicitly said not
   * to do speculatively.
   */
  /**
   * Memoized per (instance, q): the imports page calls list() and count()
   * concurrently with the SAME q, and each needs the resolved filter —
   * caching the PROMISE (not the value) means the second caller reuses the
   * in-flight resolution instead of re-running both lookups (2026-07-16
   * perf sweep: a searched render paid 4 lookup queries instead of 2).
   * Instances are per-request (forCurrentUser), so no staleness.
   */
  private searchOrFilterCache = new Map<string, Promise<ResolvedSearch>>();

  private resolvedSearch(q: string): Promise<ResolvedSearch> {
    const key = q.trim();
    let p = this.searchOrFilterCache.get(key);
    if (!p) {
      p = this.resolveSearchOrFilter(key);
      this.searchOrFilterCache.set(key, p);
    }
    return p;
  }

  private async searchOrFilter(q: string): Promise<string | null> {
    return (await this.resolvedSearch(q)).filter;
  }

  /**
   * True when the search matched more suppliers or POs than one filter can
   * carry, so list() and count() searched only the most recent of them. The
   * imports page says so ("Showing matches for the most recent suppliers and
   * POs. Refine the search.") instead of presenting a partial list as complete.
   * Shares the memoized resolution, so it costs no extra query.
   */
  async searchCapped(q: string): Promise<boolean> {
    assertModuleEnabled(this.ctx, 'po_imports');
    return (await this.resolvedSearch(q)).capped;
  }

  private async resolveSearchOrFilter(trimmed: string): Promise<ResolvedSearch> {
    if (!trimmed) return { filter: null, capped: false };
    // Strip PostgREST .or()-structural metacharacters (,()%*) BEFORE the
    // wildcard escape — a comma/paren in the term ("Smith, Inc") otherwise
    // malforms the .or() logic tree → PostgREST 400 → the whole list page
    // shows the retry banner. Mirrors BundlesService.list / InventoryService
    // .list (audit 2026-06-09). escapeIlike alone only covers LIKE wildcards.
    const esc = escapeIlike(
      trimmed
        .slice(0, 120)
        .replace(/[,()%*]/g, ' ')
        .trim(),
    );
    if (!esc) return { filter: null, capped: false };
    // display_name (mig 0333) sits ALONGSIDE file_name, never in place of it:
    // the name is what a person searches for, the filename is what they
    // remember when the import was never named. Both go through the SAME
    // `esc` — the metacharacter strip + escapeIlike above — so adding this
    // term introduces no new interpolation surface. `.or()` is OR, and a NULL
    // display_name simply doesn't match its ilike, so unnamed rows keep being
    // found by their filename exactly as before.
    const orParts = [`display_name.ilike.%${esc}%`, `file_name.ilike.%${esc}%`];

    // Both id-lookups are independent — resolve them in parallel. Each takes
    // the MOST RECENT matches, one more than a filter can carry so the cap is
    // detectable. A short search term ("a") used to match every supplier and
    // PO in the org and put them all in the URL, which failed outright (414
    // locally, "fetch failed" in production after ~7 s of retries). Their
    // errors are bound now: an unread lookup would silently drop matches.
    const [suppliersRes, posRes] = await Promise.all([
      this.ctx.supabase
        .from('suppliers')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .ilike('name', `%${esc}%`)
        .order('created_at', { ascending: false })
        .order('id')
        .limit(IN_FILTER_MAX_VALUES + 1),
      this.ctx.supabase
        .from('purchase_orders')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .ilike('po_number', `%${esc}%`)
        .order('created_at', { ascending: false })
        .order('id')
        .limit(IN_FILTER_MAX_VALUES + 1),
    ]);
    if (suppliersRes.error) throw new ServiceError('internal_error', suppliersRes.error.message);
    if (posRes.error) throw new ServiceError('internal_error', posRes.error.message);
    const supplierIds = ((suppliersRes.data ?? []) as Array<{ id: string }>).map((r) => r.id);
    const poIds = ((posRes.data ?? []) as Array<{ id: string }>).map((r) => r.id);

    // BOTH lists ride in the SAME `or=` parameter, beside the two ilike terms
    // and list()'s long select, so they share ONE character budget: whatever
    // the ilike terms leave of IN_FILTER_MAX_ENCODED_CHARS. Taking the two
    // lists in turns keeps the split fair and hands one list's unused share to
    // the other. (Capping each list at 100 on its own still put ~8.4 KB in
    // list()'s URL, over the local gateway's limit.)
    const termChars = orParts.reduce((n, part) => n + encodedInValueLength(part) + 3, 0);
    const { taken, capped } = takeInTurns(
      [supplierIds, poIds],
      Math.max(0, IN_FILTER_MAX_ENCODED_CHARS - termChars),
    );
    const suppliersTaken = taken[0] ?? [];
    const posTaken = taken[1] ?? [];
    if (suppliersTaken.length > 0) {
      // in-list-bound: packed into a shared character budget by takeInTurns above
      orParts.push(`vendor_id.in.(${suppliersTaken.join(',')})`);
    }
    if (posTaken.length > 0) {
      // in-list-bound: packed into a shared character budget by takeInTurns above
      orParts.push(`approved_po_id.in.(${posTaken.join(',')})`);
    }

    return { filter: orParts.join(','), capped };
  }

  async get(id: string): Promise<{
    header: PoImportRow;
    lines: PoImportLineRow[];
    lineage: PoImportLineage;
  }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('po_imports')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'PO import not found');
    // EVERY line, page by page. The data API answers at most 1,000 rows to one
    // read (max_rows, supabase/config.toml), so a single select cut an import
    // of 1,001 lines or more without a word: the review page, the export and
    // approve() all worked from the cut list, and approve wrote a purchase
    // order of only the lines it had seen. Keyset on line_number (unique per
    // import, so no line lands on two pages or none); a page that fails, or
    // answers no list, fails the whole read, never a partial list.
    const lines = await this.readAllLines(id);
    const row = header as unknown as PoImportRow;
    return {
      header: row,
      lines,
      // Always present so callers never branch on undefined — the COST is
      // gated inside resolveLineage, not here.
      lineage: await this.resolveLineage(row),
    };
  }

  /** Every line of one import in line_number order (see get()). */
  private async readAllLines(importId: string): Promise<PoImportLineRow[]> {
    const lines: PoImportLineRow[] = [];
    let after = 0;
    for (;;) {
      let query = this.ctx.supabase
        .from('po_import_lines')
        .select('*')
        .eq('po_import_id', importId);
      if (lines.length > 0) query = query.gt('line_number', after);
      const res = await query.order('line_number', { ascending: true }).limit(PAGE_SIZE);
      if (res.error) throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
      let page: PoImportLineRow[];
      try {
        page = listRows<PoImportLineRow>('po_import_lines', res);
      } catch (err) {
        throw new ServiceError('internal_error', err instanceof Error ? err.message : String(err));
      }
      for (const l of page) lines.push(l);
      if (page.length < PAGE_SIZE) return lines;
      const last = page[page.length - 1]!.line_number;
      // line_number is unique per import and each page starts after the last,
      // so it must grow; a page that does not move would read forever.
      if (typeof last !== 'number' || last <= after) {
        throw new ServiceError('internal_error', 'po_import_lines paging did not advance');
      }
      after = last;
    }
  }

  /** PostgREST .or() takes a raw filter string, so only a value proven to be a
   *  bare uuid is ever interpolated into one — mirrors the metacharacter
   *  stripping in resolveSearchOrFilter, which exists because a malformed
   *  .or() tree is a hard 400. */
  private static readonly UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /**
   * Resolves the re-import chain around one import for display (migs 0286/0287).
   *
   * Costs NOTHING for a normal import: both columns null means no queries at
   * all, which is the overwhelming majority of rows. When there IS lineage it
   * is capped at two queries — one po_imports read covering BOTH directions
   * (predecessor by id, successors by the reverse FK), then one purchase_orders
   * read resolving every referenced PO number/status in a single .in(). Both
   * are org-scoped, so another org's identical file stays invisible.
   *
   * Only ONE hop each way is resolved. A longer chain (the production
   * 4db2d72c → 90f9fc56 → 568a0712) is walked by clicking through, which keeps
   * this to a fixed query budget.
   */
  private async resolveLineage(header: PoImportRow): Promise<PoImportLineage> {
    const predId = header.reimported_from_id;
    const isSuperseded = header.superseded_at != null;
    if (!predId && !isSuperseded) return { predecessor: null, successors: [] };

    let query = this.ctx.supabase
      .from('po_imports')
      .select('id, file_name, display_name, created_at, status, approved_po_id, reimported_from_id')
      .eq('organization_id', this.ctx.organizationId);

    // Three shapes, one query. .or() is only reached when BOTH directions are
    // live, so the far more common single-direction case never exercises
    // PostgREST's or-tree parsing at all.
    const predUsable = predId != null && PoImportsService.UUID_RE.test(predId);
    if (predUsable && isSuperseded) {
      query = query.or(`id.eq.${predId},reimported_from_id.eq.${header.id}`);
    } else if (predUsable) {
      query = query.eq('id', predId);
    } else {
      query = query.eq('reimported_from_id', header.id);
    }

    const { data, error } = await query.order('created_at', { ascending: true });
    // Lineage is CONTEXT, not the record. A failure here must never 500 the
    // detail page — degrade to "no lineage shown" and log (recurring pattern #1).
    if (error) {
      console.error('[po-imports] lineage lookup failed', {
        importId: header.id,
        message: error.message,
      });
      return { predecessor: null, successors: [] };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      file_name: string;
      display_name: string | null;
      created_at: string;
      status: PoImportStatus;
      approved_po_id: string | null;
      reimported_from_id: string | null;
    }>;
    if (rows.length === 0) return { predecessor: null, successors: [] };

    const poIds = [...new Set(rows.map((r) => r.approved_po_id).filter((v): v is string => !!v))];
    const poById = new Map<string, { id: string; po_number: string | null; status: string }>();
    if (poIds.length > 0) {
      const { data: pos, error: poErr } = await this.ctx.supabase
        .from('purchase_orders')
        .select('id, po_number, status')
        .eq('organization_id', this.ctx.organizationId)
        // in-list-bound: the POs of one import's direct predecessor and successors (a handful)
        .in('id', poIds);
      // Same reasoning: a missing PO number degrades the copy, it does not
      // break the page.
      if (poErr) {
        console.error('[po-imports] lineage purchase-order lookup failed', {
          importId: header.id,
          message: poErr.message,
        });
      } else {
        for (const p of (pos ?? []) as Array<{
          id: string;
          po_number: string | null;
          status: string;
        }>) {
          poById.set(p.id, p);
        }
      }
    }

    const toRef = (r: (typeof rows)[number]): PoImportLineageRef => {
      const po = r.approved_po_id ? poById.get(r.approved_po_id) : undefined;
      return {
        id: r.id,
        fileName: r.file_name,
        displayName: r.display_name ?? null,
        createdAt: r.created_at,
        status: r.status,
        poId: r.approved_po_id,
        poNumber: po?.po_number ?? null,
        poStatus: po?.status ?? null,
      };
    };

    // The predecessor is matched by id; successors by the reverse FK. The
    // `r.id !== predId` guard keeps a (nonsensical) self-reference from being
    // counted on both sides.
    const predRow = predId ? rows.find((r) => r.id === predId) : undefined;
    return {
      predecessor: predRow ? toRef(predRow) : null,
      successors: rows
        .filter((r) => r.id !== predId && r.reimported_from_id === header.id)
        .map(toRef),
    };
  }

  /**
   * Presigns a direct-to-Storage PUT url for a PO import file (the client
   * uploads the file itself — server actions have a 1MB body cap). The gate
   * lives HERE (po_imports module + purchase_orders:manage) so the web action
   * and any future Bearer surface share one authz posture: minting a signed
   * upload url into the po-imports bucket is the first step of an import and
   * must not be reachable by a member without import rights.
   *
   * MED-22 — the declared content type is now an EXPLICIT ALLOWLIST checked
   * here, not only at the web action's boundary. Two things were wrong before:
   *
   *  1. The allowlist lived in `server/actions/po-imports.ts` alone, so any
   *     other caller of this service (the Bearer surface this method's own doc
   *     comment anticipates) got a signed upload url for an arbitrary content
   *     type. The po-imports bucket has NO `allowed_mime_types` pin (0021
   *     created it without one; 0047 set only `file_size_limit`), so nothing
   *     downstream refused the PUT either — an HTML or SVG document could be
   *     parked in the bucket and later handed out under a signed URL.
   *  2. The stored extension came from `fileName.split('.').pop()`, entirely
   *     caller-controlled and UNSANITIZED — unlike its sibling
   *     `ItemImagesService.createUploadUrl`, which strips non-alphanumerics.
   *     A `fileName` of `po.csv/../../item-images/x` yields an `ext` of
   *     `csv/../../item-images/x`, i.e. a MINTED path containing a traversal:
   *     the org prefix is intact, but storage-js resolves the `..` segments
   *     into the fetch() URL, so the signed upload url could point outside the
   *     org folder and outside the bucket. The extension is now chosen by the
   *     SERVER from the allowlisted MIME, so `fileName` no longer reaches the
   *     path at all.
   */
  async presignUpload(input: {
    fileName: string;
    fileMimeType: string;
  }): Promise<{ uploadUrl: string; storagePath: string }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    const ext = poImportUploadExtensionFor(input.fileMimeType);
    if (!ext) {
      throw new ServiceError('validation_error', PO_IMPORT_UPLOAD_MIME_ERROR);
    }
    const storagePath = `${this.ctx.organizationId}/po-imports/${randomUUID()}.${ext}`;
    const { data, error } = await this.ctx.supabase.storage
      .from('po-imports')
      .createSignedUploadUrl(storagePath);
    if (error) throw new ServiceError('internal_error', error.message);
    return { uploadUrl: data.signedUrl, storagePath };
  }

  /**
   * Caller has already PUT the file to Storage (presigned URL).
   * This persists the metadata row at status='uploaded' and trusts the
   * caller-computed sha256.
   */
  async createFromUpload(input: {
    sourceType: ParseSourceType | 'xlsx' | 'manual';
    storagePath: string;
    fileName: string;
    fileMimeType: string;
    fileSize: number;
    sha256: string;
    /**
     * Optional human name (mig 0333). Persisted to display_name and NOTHING
     * else: it never reaches storagePath, sha256, or the duplicate decision.
     * Absent/blank → null, which is what an older client sends.
     */
    displayName?: string | null;
  }): Promise<{
    id: string;
    duplicateOf: string | null;
    /** Set when this upload re-uses a file whose previous import produced a
     *  CANCELLED purchase order — the UI shows the reimport notice instead of
     *  bouncing the user to the dead predecessor. */
    reimportOfCancelled: {
      predecessorImportId: string;
      cancelledPoId: string | null;
      cancelledPoNumber: string | null;
    } | null;
  }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');

    // HI-8: the action schema validates storagePath as a bare string. The
    // presign step builds a per-org path, but the client can call
    // recordPoUploadAction with any path it likes, and the old check was
    // `startsWith(`${orgId}/`)` — satisfied by
    // `${orgId}/../../order-attachments/<victim-org>/<order>/proof.jpg`,
    // because @supabase/storage-js interpolates the path into a fetch() URL
    // and the WHATWG parser resolves `..` before the request leaves Node. The
    // row would then be parsed by `parseImport`, which DOWNLOADS whatever
    // `storage_path` names — turning this into an arbitrary-object read whose
    // extracted text lands in this org's import for anyone to read.
    //
    // `poImportPathShape` pins the whole string to `{org}/po-imports/{file}`,
    // which is what both mints produce (presignUpload's uuid filename and
    // createFromScan's sha256 one).
    if (!isValidStoragePath(input.storagePath, poImportPathShape(this.ctx.organizationId))) {
      throw new ServiceError(
        'validation_error',
        'Invalid storage path — wrong org prefix.',
      );
    }
    // MED-22 — the SAME allowlist the presign is bound to. Without this, a
    // caller could presign a legitimate `text/csv` upload and then record the
    // row with an arbitrary `file_mime_type`, which is the value the detail UI
    // and every export read back as the document's type.
    if (!isAllowedPoImportUploadMime(input.fileMimeType)) {
      throw new ServiceError('validation_error', PO_IMPORT_UPLOAD_MIME_ERROR);
    }
    // Validated BEFORE the duplicate lookup on purpose: a rejected name must
    // not consume the "someone just imported this file" decision.
    const displayName = this.parseDisplayName(input.displayName);

    // Duplicate decision — see resolveDuplicateBySha256 for the full rule.
    const decision = await this.resolveDuplicateBySha256(input.sha256);
    if (decision.kind === 'blocked') {
      return {
        id: decision.importId,
        duplicateOf: decision.importId,
        reimportOfCancelled: null,
      };
    }

    // Free the hash for exactly one new live import (mig 0287) — without this
    // the insert below hits po_imports_org_sha_uniq (23505).
    if (decision.kind === 'reimport_after_cancelled') {
      await this.supersedePriorImports(input.sha256);
    }

    const { data, error } = await this.ctx.supabase
      .from('po_imports')
      .insert({
        organization_id: this.ctx.organizationId,
        uploaded_by: this.ctx.userId,
        source_type: input.sourceType,
        file_name: input.fileName,
        // Independent of file_name — the uploaded file keeps its real name.
        display_name: displayName,
        file_mime_type: input.fileMimeType,
        file_size: input.fileSize,
        storage_path: input.storagePath,
        sha256: input.sha256,
        status: 'uploaded',
        // Lineage (mig 0286): preserve the cancelled predecessor, don't mutate it.
        reimported_from_id: decision.kind === 'reimport_after_cancelled'
          ? decision.predecessorImportId
          : null,
      })
      .select('id')
      .single();
    if (error) {
      if (PoImportsService.isLiveImportCollision(error)) {
        throw new ServiceError(
          'conflict',
          'Someone just imported this same file. Refresh to see their import.',
        );
      }
      throw new ServiceError('internal_error', error.message);
    }
    await audit(
      {
        event: 'po_import.uploaded',
        entityType: 'po_import',
        entityId: data.id as string,
        after: {
          fileName: input.fileName,
          displayName,
          sha256: input.sha256,
          ...(decision.kind === 'reimport_after_cancelled'
            ? {
                reimportOfCancelled: true,
                predecessorImportId: decision.predecessorImportId,
                cancelledPoId: decision.cancelledPoId,
                cancelledPoNumber: decision.cancelledPoNumber,
              }
            : {}),
        },
      },
      this.ctx,
    );
    return {
      id: data.id as string,
      duplicateOf: null,
      reimportOfCancelled:
        decision.kind === 'reimport_after_cancelled'
          ? {
              predecessorImportId: decision.predecessorImportId,
              cancelledPoId: decision.cancelledPoId,
              cancelledPoNumber: decision.cancelledPoNumber,
            }
          : null,
    };
  }

  /**
   * THE authoritative same-file duplicate decision, shared by every import
   * path (CSV/PDF upload AND the AI scan) so they can never drift.
   *
   * A file is fingerprinted by sha256 per org. A prior import blocks a re-upload
   * UNLESS every prior import of that file is dead — i.e. it produced a purchase
   * order that has since been CANCELLED. That is the real-world case this
   * exists for: a PO approved against the wrong charter gets cancelled, and the
   * same document must be importable again to redo it. Cancelling a PO does NOT
   * touch the po_imports row (it stays 'approved'), which is exactly why the
   * naive `status not in (failed,canceled,duplicate)` check blocked forever.
   *
   * Deliberately NOT relaxed for: an in-flight import that never produced a PO
   * (re-uploading should resume that one, not spawn a twin), or an import whose
   * PO is active / partially received / completed — those keep blocking, so
   * duplicate protection for live purchasing is untouched.
   *
   * Returns the NEWEST cancelled predecessor for lineage. Org-scoped throughout,
   * so another organization's identical file is irrelevant.
   */
  private async resolveDuplicateBySha256(sha256: string): Promise<
    | { kind: 'no_duplicate' }
    | { kind: 'blocked'; importId: string }
    | {
        kind: 'reimport_after_cancelled';
        predecessorImportId: string;
        cancelledPoId: string | null;
        cancelledPoNumber: string | null;
      }
  > {
    // NOT maybeSingle(): once a reimport is allowed, several imports legitimately
    // share a hash, and maybeSingle() throws on >1 row (PGRST116) — that would
    // break the SECOND reimport of the same file.
    // Consider only the LIVE import of this file — exactly the row set the
    // po_imports_org_sha_uniq index covers (live status AND not superseded).
    //
    // `superseded_at IS NULL` is NOT optional. A superseded import keeps its
    // status ('approved'), so without this filter it still looked like a
    // blocking prior, while supersedePriorImports (which correctly skips
    // already-superseded rows) matched nothing — the zero-row guard then threw
    // "Could not re-open this file for import" on a file that had no live
    // import at all. A superseded row is history: it neither blocks nor needs
    // re-stamping.
    const { data: priors, error } = await this.ctx.supabase
      .from('po_imports')
      .select('id, status, approved_po_id, created_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('sha256', sha256)
      .not('status', 'in', '(failed,canceled,duplicate)')
      .is('superseded_at', null)
      .order('created_at', { ascending: false });
    if (error) throw new ServiceError('internal_error', error.message);

    const rows = (priors ?? []) as Array<{
      id: string;
      status: string;
      approved_po_id: string | null;
      created_at: string;
    }>;
    if (rows.length === 0) return { kind: 'no_duplicate' };

    // An import that never produced a PO still blocks — re-uploading should land
    // the user back on that in-flight import rather than create a twin.
    const inFlight = rows.find((r) => !r.approved_po_id);
    if (inFlight) return { kind: 'blocked', importId: inFlight.id };

    const poIds = [...new Set(rows.map((r) => r.approved_po_id).filter((v): v is string => !!v))];
    const { data: pos, error: poErr } = await this.ctx.supabase
      .from('purchase_orders')
      .select('id, status, po_number')
      .eq('organization_id', this.ctx.organizationId)
      // in-list-bound: POs of earlier imports of this exact file (a handful)
      .in('id', poIds);
    if (poErr) throw new ServiceError('internal_error', poErr.message);
    const poById = new Map(
      ((pos ?? []) as Array<{ id: string; status: string; po_number: string | null }>).map((p) => [
        p.id,
        p,
      ]),
    );

    // Any prior whose PO is still alive (active / ordered / partially or fully
    // received / completed) keeps blocking. Only 'cancelled' frees the file.
    for (const r of rows) {
      const po = r.approved_po_id ? poById.get(r.approved_po_id) : undefined;
      // A missing/foreign PO row is treated as still-blocking (fail closed).
      if (!po || po.status !== 'cancelled') {
        return { kind: 'blocked', importId: r.id };
      }
    }

    const newest = rows[0]!;
    const po = newest.approved_po_id ? poById.get(newest.approved_po_id) : undefined;
    return {
      kind: 'reimport_after_cancelled',
      predecessorImportId: newest.id,
      cancelledPoId: po?.id ?? null,
      cancelledPoNumber: po?.po_number ?? null,
    };
  }

  /**
   * Frees a file's hash for exactly one new live import by stamping every prior
   * import of it `superseded_at` (mig 0287). REQUIRED before inserting a
   * reimport: the partial unique index po_imports_org_sha_uniq covers live,
   * non-superseded rows, so without this the insert dies with 23505 (that was
   * the 500 on the scan route).
   *
   * Only ever called after resolveDuplicateBySha256 has confirmed EVERY prior
   * import's purchase order is cancelled. Deliberately does NOT touch status,
   * approved_po_id, lines, documents or the cancelled PO — the predecessor stays
   * fully intact for audit; this flag only means "no longer the live import".
   */
  private async supersedePriorImports(sha256: string): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('po_imports')
      .update({ superseded_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('sha256', sha256)
      .is('superseded_at', null)
      // Same status set the index (and resolveDuplicateBySha256) uses. Already
      // failed/canceled/duplicate rows are outside the index, so stamping them
      // would change nothing except muddy what superseded_at means.
      .not('status', 'in', '(failed,canceled,duplicate)')
      // .select() so a silent no-op can't fail OPEN into a 23505 on the
      // insert (recurring pattern: .update().eq() reports success even when
      // RLS matched zero rows).
      .select('id');
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data || data.length === 0) {
      // resolveDuplicateBySha256 only returns reimport_after_cancelled when a
      // LIVE, non-superseded prior exists — the exact rows this update targets.
      // Zero rows therefore means someone else superseded it between the two
      // statements, i.e. a genuine race, not the "no live import" case that
      // used to land here.
      throw new ServiceError(
        'conflict',
        'Someone else just re-imported this file. Refresh to see their import.',
      );
    }
  }

  /**
   * Maps the live-import uniqueness collision (23505 on
   * po_imports_org_sha_uniq) to a clean conflict. Two people reimporting the
   * same cancelled PO at once: one wins, the other gets this instead of a 500.
   */
  private static isLiveImportCollision(err: { code?: string; message?: string } | null): boolean {
    if (!err) return false;
    return (
      err.code === '23505' ||
      (err.message ?? '').includes('po_imports_org_sha_uniq')
    );
  }

  /**
   * Phone-scanned PO end-to-end. Accepts raw image/PDF buffers (one or
   * more — multi-page POs supported), uploads them to the po-imports
   * bucket, runs Gemini Flash extraction, persists the header + lines
   * with extraction_confidence per line, applies vendor-mapping
   * resolution, and returns the import id ready for review.
   *
   * Single transaction-ish flow that mirrors createFromUpload +
   * parseImport, except we never call the deterministic parsers.
   */
  async createFromScan(input: {
    files: Array<{ bytes: Uint8Array; mimeType: string; fileName: string }>;
    vendorId?: string | null;
    warehouseId?: string | null;
    /**
     * Optional human name (mig 0333) for the import this call creates. The
     * scan path is the whole reason the column exists — phone captures arrive
     * as `image.jpg` — but it stays OPTIONAL so an older mobile build that
     * sends no name keeps working and simply falls back to the filename.
     * Persisted to display_name only; the sha256 is still hashed from the file
     * BYTES alone, so naming a scan can never change its duplicate identity.
     */
    displayName?: string | null;
    /**
     * Optional PO number the person typed BEFORE the scan. It wins over the
     * number the scan reads; both are kept (parsed_json.enteredPoNumber and
     * parsed_json.poNumber) so review can show the difference.
     */
    poNumber?: string | null;
  }): Promise<{ id: string; duplicateOf: string | null; lowConfidenceLines: number }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    const displayName = this.parseDisplayName(input.displayName);
    const typedCheck = checkPoNumber(input.poNumber);
    if (!typedCheck.ok) {
      throw new ServiceError('validation_error', poNumberRefusal(typedCheck.reason));
    }
    const enteredPoNumber = typedCheck.value;
    if (input.files.length === 0) {
      throw new ServiceError('validation_error', 'No files provided.');
    }
    if (input.files.length > 5) {
      throw new ServiceError(
        'validation_error',
        'Limit is 5 frames per scan — split larger POs into separate scans.',
      );
    }
    // ═══ THE BYTES GET THE LAST WORD, NOT `mimeType` ═══
    //
    // MED-22 checked every frame's DECLARED type against the accepted set, and
    // a declared type is the caller's word for it. That word then decided
    // three things: the Content-Type written into the po-imports object (via
    // the SERVICE-ROLE client, which the bucket's own RLS cannot second-guess),
    // the media type handed to the vision model, and the `file_mime_type`
    // recorded on the row. Nothing anywhere opened the file.
    //
    // Every other upload surface was closed against this in the byte-
    // verification wave; this one was missed, and it is the worst one to miss:
    // the bytes go to storage AND to an external AI provider. So the declared
    // type is now discarded entirely — `sniffFile` decides what this is, and
    // `scanDocumentBytes` decides whether it is safe to have opened.
    //
    // Sniffing happens BEFORE the dedup hash and the upload, so a rejected
    // frame leaves no object, no row and no vision spend.
    //
    // Both are the one upload check (server/security/upload-checks.ts, part
    // 6), which records a refused frame as a security event. The first frame
    // refused ends the scan, as before.
    const files: typeof input.files = [];
    for (const f of input.files) {
      const checked = await checkUploadBytes(f.bytes, {
        surface: 'po_scan',
        accept: PO_SCAN_KINDS,
        organizationId: this.ctx.organizationId,
        wrongTypeMessage: `${f.fileName} is not a file we can read as a purchase order. Use JPEG/PNG/WEBP/HEIC or PDF.`,
      });
      if (!checked.ok || !PO_IMPORT_SCAN_MIME_TYPES.has(checked.mime)) {
        throw new ServiceError(
          'validation_error',
          checked.ok
            ? `${f.fileName} is not a file we can read as a purchase order. Use JPEG/PNG/WEBP/HEIC or PDF.`
            : checked.message,
        );
      }
      // `mimeType` is REPLACED, not merely validated. Leaving the declared
      // value on the object would let it keep flowing downstream past a check
      // it never satisfied.
      files.push({ ...f, mimeType: checked.mime });
    }

    // Hash the concatenated bytes for dedup.
    const hash = createHash('sha256');
    let totalSize = 0;
    for (const f of files) {
      hash.update(f.bytes);
      totalSize += f.bytes.byteLength;
    }
    const sha256 = hash.digest('hex');

    // Duplicate check on the same scan (re-uploading the same bytes). Uses the
    // SAME authoritative decision as the CSV/PDF upload path, so a cancelled
    // PO's source document can be re-scanned to redo it while a live PO's
    // document still blocks. See resolveDuplicateBySha256.
    const scanDecision = await this.resolveDuplicateBySha256(sha256);
    if (scanDecision.kind === 'blocked') {
      return {
        id: scanDecision.importId,
        duplicateOf: scanDecision.importId,
        lowConfidenceLines: 0,
      };
    }
    const reimportedFromId =
      scanDecision.kind === 'reimport_after_cancelled'
        ? scanDecision.predecessorImportId
        : null;

    // Upload each file to storage. Use the admin client because the
    // standard po-imports bucket policy expects user-uploaded paths;
    // service-role bypasses RLS for the bulk-upload case.
    const admin = createAdminClient();
    const baseFileName = files[0]!.fileName;
    const baseFile = files[0]!;
    const ext = baseFile.mimeType === 'application/pdf' ? 'pdf' : 'jpg';
    const storagePath = `${this.ctx.organizationId}/po-imports/${sha256}.${ext}`;

    // Upload only the FIRST file as the canonical record (used for re-display
    // / re-extraction). Multi-frame uploads send all to Gemini but we keep
    // one file tracked. Gemini's extraction merges them.
    const { error: upErr } = await admin.storage
      .from('po-imports')
      .upload(storagePath, baseFile.bytes, {
        contentType: baseFile.mimeType,
        upsert: true,
      });
    if (upErr) {
      throw new ServiceError('internal_error', `Storage upload failed: ${upErr.message}`);
    }
    // The stored frame (the bytes the upload check passed above), sent to the
    // known-malware scanner after the response; record only (stage 6e-2).
    scanStoredUploadLater({
      store: admin.storage.from('po-imports'),
      path: storagePath,
      sizeBytes: baseFile.bytes.byteLength,
      surface: 'po_scan',
      organizationId: this.ctx.organizationId,
    });

    // Run extraction over every frame.
    const extracted = await extractPoFromMedia(
      files.map((f) => ({
        base64: Buffer.from(f.bytes).toString('base64'),
        mimeType: f.mimeType,
      })),
    );

    // Insert the po_imports row at status='needs_review' if any line is
    // low-confidence, else 'parsed'. The review UI surfaces both.
    const lowConfidenceCount = extracted.lines.filter((l) => l.confidence < 0.85).length;
    const status: PoImportStatus =
      lowConfidenceCount > 0 ? 'needs_review' : 'parsed';

    // Free the hash for exactly one new live import (mig 0287) — mirrors the
    // upload path; without it this insert hits po_imports_org_sha_uniq (23505),
    // which is what 500'd the scan route.
    if (scanDecision.kind === 'reimport_after_cancelled') {
      await this.supersedePriorImports(sha256);
    }

    const { data: imp, error: impErr } = await this.ctx.supabase
      .from('po_imports')
      .insert({
        organization_id: this.ctx.organizationId,
        uploaded_by: this.ctx.userId,
        source_type: 'scan',
        vendor_id: input.vendorId ?? null,
        warehouse_id: input.warehouseId ?? null,
        file_name: baseFileName,
        // Independent of file_name — the stored object keeps the camera's name.
        display_name: displayName,
        file_mime_type: baseFile.mimeType,
        file_size: totalSize,
        storage_path: storagePath,
        sha256,
        status,
        reimported_from_id: reimportedFromId,
        // The model's output never carries our keys; only the person's typed value does.
        parsed_json: enteredPoNumber
          ? { ...withoutOurKeys(extracted), [ENTERED_PO_NUMBER_KEY]: enteredPoNumber }
          : withoutOurKeys(extracted),
        extraction_confidence: extracted.overallConfidence,
        extraction_model: SCAN_MODEL_NAME,
      })
      .select('id')
      .single();
    if (impErr || !imp) {
      // The DB row insert failed AFTER we already uploaded the scan
      // bytes to the po-imports bucket. Remove the orphaned file
      // best-effort so we don't accumulate storage cost over time.
      // EXCEPT on a reimport: storage_path is keyed by sha256, so the
      // cancelled predecessor's row points at this exact same object —
      // deleting it would break that import's document link.
      if (scanDecision.kind !== 'reimport_after_cancelled') {
        try {
          await admin.storage.from('po-imports').remove([storagePath]);
        } catch {
          // swallow — original DB error is the one the user needs to see.
        }
      }
      if (PoImportsService.isLiveImportCollision(impErr)) {
        throw new ServiceError(
          'conflict',
          'Someone just imported this same document. Refresh to see their import.',
        );
      }
      throw new ServiceError(
        'internal_error',
        `Could not record the scan: ${impErr?.message ?? 'unknown'}`,
      );
    }
    const importId = imp.id as string;

    // Apply vendor-mapping resolution if a vendor was specified.
    const mappings: MappingRow[] = input.vendorId
      ? await new VendorItemMappingsService(this.ctx).listForVendor(input.vendorId)
      : [];

    const linesPayload = extracted.lines.map((l) => {
      const isInventory = l.lineType === 'inventory';
      let suggested_item_id: string | null = null;
      let match_status: PoImportMatchStatus = isInventory ? 'needs_review' : 'non_inventory';
      let exception_reason: string | null = isInventory
        ? 'No mapping for vendor item number'
        : null;

      if (isInventory && l.vendorSku) {
        const m = matchByVendorNumber(mappings, {
          vendorItemNumber: l.vendorSku,
          vendorProductNumber: null,
          auxiliaryNumber: null,
        });
        if (m) {
          // Advisory only — a vendor-number match is a SUGGESTION, never an
          // auto-link. item_id stays null until the user explicitly accepts
          // it (decision use_existing) in the review UI.
          suggested_item_id = m.itemId;
          match_status = 'suggested';
          exception_reason = null;
        }
      }

      return {
        po_import_id: importId,
        line_number: l.lineNumber,
        line_type: l.lineType,
        qty_ordered_original: l.quantity,
        uom_original: l.uom,
        description: l.description,
        unit_cost: l.unitPrice,
        line_total: l.lineTotal,
        vendor_item_number: l.vendorSku || null,
        item_id: null,
        suggested_item_id,
        match_status,
        match_confidence: null,
        extraction_confidence: l.confidence,
        exception_reason,
        // ── Sports variant fields (0301) ────────────────────────────────
        // The extractor returns '' for "the document did not print this";
        // sourceValue turns that into a real NULL so a blank never reads as
        // a value the vendor actually printed. Nothing is inferred here:
        // variant_fit and suggested_group_id have no extractor input at all
        // and stay null rather than being guessed from the description.
        variant_size: sourceValue(l.size),
        // No separate "original" comes off a scan — the extracted size IS
        // what was printed, so both columns carry it and Task 14's
        // normalization has an untouched copy to fall back to.
        variant_size_original: sourceValue(l.size),
        variant_size_system: sourceValue(l.sizeSystem),
        variant_width: sourceValue(l.width),
        variant_fit: null,
        variant_color: sourceValue(l.colorway),
        jersey_number: sourceValue(l.jerseyNumber),
        player_name: sourceValue(l.playerName),
        group_hint: sourceValue(l.groupHint),
        // COPIED off the document or NULL. The extractor is instructed to
        // return '' rather than guess, and sourceValue turns that into a real
        // NULL — a serialized line with no printed serial then blocks in
        // review instead of importing a fabricated one.
        serial_hint: sourceValue(l.serialNumber),
        suggested_group_id: null,
        mapping_confidence: l.mappingConfidence ?? null,
        parsed_json: l,
      };
    });

    if (linesPayload.length > 0) {
      const { error: linesErr } = await this.ctx.supabase
        .from('po_import_lines')
        .insert(linesPayload);
      if (linesErr) throw new ServiceError('internal_error', linesErr.message);
    }

    await audit(
      {
        event: 'po_import.uploaded',
        entityType: 'po_import',
        entityId: importId,
        after: {
          sourceType: 'scan',
          fileName: baseFileName,
          sha256,
          overallConfidence: extracted.overallConfidence,
          lineCount: extracted.lines.length,
          lowConfidenceLines: lowConfidenceCount,
        },
      },
      this.ctx,
    );

    return { id: importId, duplicateOf: null, lowConfidenceLines: lowConfidenceCount };
  }

  /**
   * Parses an uploaded import: downloads the file from Storage, runs the
   * parser, persists header fields + lines + initial line classifications +
   * SKU match attempts, transitions status to 'parsed' or 'needs_review'
   * (or 'failed').
   */
  async parseImport(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');

    const { data: header, error: hErr } = await this.ctx.supabase
      .from('po_imports')
      .select('id, source_type, storage_path, vendor_id, status, parsed_json')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'PO import not found');

    // Terminal-status guard: re-parsing wipes and rebuilds the line set. On an
    // already-approved import that would orphan its created PO (approved_po_id
    // still points at it) and re-open the import so it could be approved AGAIN,
    // minting a duplicate inbound PO. A canceled import must stay closed too.
    if (header.status === 'approved' || header.status === 'canceled') {
      throw new ServiceError(
        'conflict',
        `This import is ${header.status} and can no longer be re-parsed.`,
      );
    }

    // The claim. The read above and this write are two requests, so an approval
    // (or a cancel) can commit between them; a write that named only the id
    // would put that import back to 'parsing' and the parse would then rebuild
    // the lines of an import that already has its purchase order. The claim
    // names the statuses a parse starts from (every one but approved and
    // cancelled: the same set the read refuses and cancel() leaves alone), and
    // when it claimed no row nothing below runs: no file is read and no line
    // is deleted.
    const { data: claimed, error: claimErr } = await this.ctx.supabase
      .from('po_imports')
      .update({ status: 'parsing' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .not('status', 'in', '(approved,canceled)')
      .select('id')
      .maybeSingle();
    // Nothing was written: the import is as it was, and the person tries again.
    if (claimErr) throw new ServiceError('internal_error', claimErr.message);
    if (!claimed) throw new ServiceError('conflict', IMPORT_CHANGED_COPY);

    const enteredBeforeParse = readImportPoNumbers(header.parsed_json).entered;
    let canonical: CanonicalPo;
    let rawText: string | null = null;
    const sourceType: ParseSourceType = (header.source_type as string) === 'pdf' ? 'pdf' : 'csv';
    try {
      // With a signal of its own, so Next's fetch keeps no second copy of
      // the file (review round 3, R3-6).
      const { data: blob, error: dlErr } = await withOwnSignal((signal) =>
        this.ctx.supabase.storage
          .from('po-imports')
          .download(header.storage_path as string, undefined, { signal }),
      );
      if (dlErr || !blob) {
        throw new Error(dlErr?.message ?? 'storage download failed');
      }
      const ab = await blob.arrayBuffer();
      const buffer = Buffer.from(ab);
      // MED-22, byte leg. `createSignedUploadUrl` cannot carry a content type
      // (storage-js accepts only `{ upsert }`), so the PUT's Content-Type
      // header stays client-chosen even though the presign is now bound to an
      // allowlisted MIME. This is where the bytes get the last word: a source
      // recorded as `pdf` must actually BE a PDF before it reaches the PDF
      // parser, so arbitrary bytes cannot be fed to it by presigning a
      // legitimate type and uploading something else.
      //
      // `%PDF-` is searched for in the first 1024 bytes rather than pinned to
      // offset 0 on purpose: the spec puts the header first, but real-world
      // PDFs carry leading junk and every reader tolerates it inside that
      // window — pinning offset 0 would reject files that parse fine today.
      //
      // Part 6: the one upload check reads it now. A PDF keeps the first-
      // kilobyte rule above and is scanned for active content before the
      // parser opens it; a CSV must be text (no NUL byte, no stray control
      // byte), never a binary file called .csv. A refusal is recorded as a
      // security event, the file is removed (it is never served, and nothing
      // but this parse reads it), and the import fails with the check's
      // sentence.
      //
      // A scan's stored picture or PDF passed the scan's own check (the same
      // kinds) when it came in, before it was stored; Re-parse is offered on
      // a scan import too, so it is read with those kinds here, and a clean
      // scan reaches the parser exactly as before rather than being called
      // the wrong type.
      const isScan = (header.source_type as string) === 'scan';
      const fileBytes = new Uint8Array(buffer);
      const fileCheck = poImportFileCheck(header.source_type as string);
      const checked = await checkUploadBytes(fileBytes, {
        surface: 'po_import_file',
        accept: fileCheck.accept,
        pdfHeader: fileCheck.pdfHeader,
        organizationId: this.ctx.organizationId,
        wrongTypeMessage: isScan
          ? 'This file is not a picture or PDF we can read as a purchase order.'
          : sourceType === 'pdf'
            ? 'This file is not a PDF.'
            : 'This file is not a CSV text file. Save it as CSV and upload it again.',
      });
      if (!checked.ok) {
        // Removed only at the first parse of a CSV or PDF upload: a file an
        // earlier parse already read is kept (the refusal stands).
        const firstParse =
          header.status === 'uploaded' &&
          ((header.source_type as string) === 'csv' || (header.source_type as string) === 'pdf');
        // Failed FIRST, with the check's sentence (review S8): the hold below
        // can take tens of seconds, and a run cut off during it must never
        // leave the import in 'parsing'.
        let marked = false;
        try {
          const { error: markErr } = await this.ctx.supabase
            .from('po_imports')
            .update({ status: 'failed', parse_error: checked.message })
            .eq('id', id)
            .eq('status', 'parsing');
          marked = !markErr;
        } catch {
          // Not marked: the catch below writes it, as before.
        }
        if (firstParse) {
          // An empty file has no family: it is removed as empty, as a
          // stored upload's empty object is (lab walk 6, W6-F1).
          await removeRefusedImportFile(
            this.ctx,
            id,
            header.storage_path as string,
            checked.family ?? 'empty',
            fileBytes,
          );
        }
        throw new RefusedImportFileError(checked.message, marked);
      }
      // At the first parse of an uploaded CSV or PDF: the stored file these
      // bytes were read from, which the check just passed, is sent to the
      // known-malware scanner after the response; record only (stage 6e-2).
      // A re-parse sends nothing again; a scan's frame was sent when stored.
      if (
        header.status === 'uploaded' &&
        ((header.source_type as string) === 'csv' || (header.source_type as string) === 'pdf')
      ) {
        scanStoredUploadLater({
          store: this.ctx.supabase.storage.from('po-imports'),
          path: header.storage_path as string,
          sizeBytes: fileBytes.byteLength,
          surface: 'po_import_file',
          organizationId: this.ctx.organizationId,
        });
      }
      const parsed = await parsePoFile(buffer, sourceType);
      canonical = parsed;
      // Persist the raw extracted text so the UI can surface it for
      // debugging when the parser yields zero lines on a real-world PO.
      rawText = parsed.rawText ?? null;
    } catch (e) {
      // S31: parse_error is shown as it is, on the web and the phone. It
      // stored Storage's words or a PDF library's; it is the app's sentence
      // now, and the error's own text is reported.
      const refused = e instanceof RefusedImportFileError;
      const msg = refused
        ? e.sentence
        : 'The file could not be read. Upload it again as a PDF or CSV.';
      if (!refused) {
        void reportError(e instanceof Error ? e : new Error(String(e)), {
          tag: 'po_import.parse',
          organizationId: this.ctx.organizationId,
          level: 'warning',
          extra: { importId: id, sourceType },
        });
      }
      if (!(refused && e.marked)) {
        // Only an import still being parsed is marked: one cancelled meanwhile stays cancelled.
        const { error: failErr } = await this.ctx.supabase
          .from('po_imports')
          .update({ status: 'failed', parse_error: msg })
          .eq('id', id)
          .eq('status', 'parsing');
        if (failErr) {
          void reportError(new Error(failErr.message), {
            tag: 'po_import.parse',
            organizationId: this.ctx.organizationId,
            level: 'warning',
            extra: { importId: id, step: 'mark_failed' },
          });
        }
      }
      await audit(
        {
          event: 'po_import.failed',
          entityType: 'po_import',
          entityId: id,
          after: { reason: msg },
        },
        this.ctx,
      );
      return;
    }

    // Pull mappings to attempt SKU resolution for each inventory line.
    const vendorId = (header.vendor_id as string | null) ?? null;
    const mappings: MappingRow[] = vendorId
      ? await new VendorItemMappingsService(this.ctx).listForVendor(vendorId)
      : [];

    const linesPayload = canonical.lines.map((l) => {
      const isInventory = l.lineType === 'inventory';
      let suggested_item_id: string | null = null;
      let match_status: PoImportMatchStatus = isInventory ? 'needs_review' : 'non_inventory';
      let exception_reason: string | null = isInventory
        ? 'No mapping for vendor item number'
        : null;

      if (isInventory) {
        const m = matchByVendorNumber(mappings, {
          vendorItemNumber: l.vendorItemNumber,
          vendorProductNumber: l.vendorProductNumber,
          auxiliaryNumber: l.auxiliaryNumber,
        });
        if (m) {
          // Advisory only — a vendor-number match is a SUGGESTION, never an
          // auto-link. item_id stays null until the user explicitly accepts
          // it (decision use_existing) in the review UI.
          suggested_item_id = m.itemId;
          match_status = 'suggested';
          exception_reason = null;
        }
      }

      return {
        po_import_id: id,
        line_number: l.lineNumber,
        line_type: l.lineType,
        qty_ordered_original: l.qtyOrderedOriginal,
        uom_original: l.uomOriginal,
        description: l.description,
        unit_cost: l.unitCost,
        line_total: l.lineTotal,
        vendor_item_number: l.vendorItemNumber,
        vendor_product_number: l.vendorProductNumber,
        auxiliary_number: l.auxiliaryNumber,
        coa_code: l.coaCode,
        item_id: null,
        suggested_item_id,
        match_status,
        exception_reason,
        // ── Sports variant fields (0301) ────────────────────────────────
        // Same columns as the scan path, so a document uploaded as CSV/PDF
        // and the same document photographed produce the same line. The
        // deterministic parsers do not emit these yet (every value is
        // undefined → NULL), which is exactly the "missing stays missing"
        // behaviour a non-sports import needs.
        variant_size: sourceValue(l.variantSize),
        variant_size_original: sourceValue(l.variantSizeOriginal ?? l.variantSize),
        variant_size_system: sourceValue(l.variantSizeSystem),
        variant_width: sourceValue(l.variantWidth),
        variant_fit: sourceValue(l.variantFit),
        variant_color: sourceValue(l.variantColor),
        jersey_number: sourceValue(l.jerseyNumber),
        player_name: sourceValue(l.playerName),
        group_hint: sourceValue(l.groupHint),
        serial_hint: sourceValue(l.serialHint),
        suggested_group_id: null,
        mapping_confidence: l.mappingConfidence ?? null,
        parsed_json: l,
      };
    });

    // Re-parse: wipe any prior lines first so we don't accumulate dupes
    // when the user hits Re-parse after a parser fix.
    const { error: delErr } = await this.ctx.supabase
      .from('po_import_lines')
      .delete()
      .eq('po_import_id', id);
    if (delErr) throw new ServiceError('internal_error', delErr.message);

    if (linesPayload.length > 0) {
      const { error: insErr } = await this.ctx.supabase
        .from('po_import_lines')
        .insert(linesPayload);
      if (insErr) throw new ServiceError('internal_error', insErr.message);
    }

    const hasOpenException = linesPayload.some((l) => l.match_status === 'needs_review');
    const newStatus: PoImportStatus = hasOpenException ? 'needs_review' : 'parsed';

    // The closing write lands only on an import still being parsed (a cancel
    // that came in meanwhile stays), and its result is read.
    const { data: closed, error: closeErr } = await this.ctx.supabase
      .from('po_imports')
      .update({
        status: newStatus,
        raw_text: rawText,
        // A number typed before the import survives the re-read of the file.
        parsed_json: enteredBeforeParse
          ? { ...withoutOurKeys(canonical), [ENTERED_PO_NUMBER_KEY]: enteredBeforeParse }
          : withoutOurKeys(canonical),
        // A parse that succeeded: the text of an earlier failed try no longer applies.
        parse_error: null,
      })
      .eq('id', id)
      .eq('status', 'parsing')
      .select('id')
      .maybeSingle();
    if (closeErr) {
      // The lines are rebuilt but the import still says 'parsing'. Put it back
      // to 'failed' with a sentence the page shows, so Re-parse is the clear
      // next step; if that write fails too the import stays 'parsing' (Re-parse
      // is still offered on the web) and the cause is kept server-side.
      const { error: putBackErr } = await this.ctx.supabase
        .from('po_imports')
        .update({ status: 'failed', parse_error: PARSE_NOT_SAVED_COPY })
        .eq('id', id)
        .eq('status', 'parsing');
      if (putBackErr) {
        void reportError(new Error(putBackErr.message), {
          tag: 'po_import.parse',
          organizationId: this.ctx.organizationId,
          level: 'warning',
          extra: { importId: id, step: 'put_back_failed' },
        });
      }
      throw new ServiceError('internal_error', closeErr.message);
    }
    if (!closed) throw new ServiceError('conflict', IMPORT_CHANGED_COPY);

    await audit(
      {
        event: 'po_import.parsed',
        entityType: 'po_import',
        entityId: id,
        after: { lineCount: linesPayload.length, status: newStatus },
      },
      this.ctx,
    );
  }

  /** Is this number on a live (not cancelled) purchase order of this organization? */
  private async isPoNumberLive(poNumber: string): Promise<boolean> {
    // A CANCELLED PO is void and does not reserve its number (mig 0181), so a
    // re-import of a cancelled PO's document keeps the same number.
    const { data, error } = await this.ctx.supabase
      .from('purchase_orders')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('po_number', poNumber)
      .neq('status', 'cancelled')
      .limit(1)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    return Boolean(data);
  }

  /**
   * A generated number for an import that has none. next_po_number is the
   * organization's PO count plus one, which can land on a number a document
   * already brought in, so step forward to the next free PO-<year>-<n> (at most
   * GENERATED_NUMBER_TRIES looks). The unique index still has the last word.
   */
  private async drawFreeGeneratedPoNumber(): Promise<string> {
    const { data, error: nextNumErr } = await this.ctx.supabase.rpc('next_po_number', {
      p_org_id: this.ctx.organizationId,
    });
    if (nextNumErr) {
      void reportError(new Error(`next_po_number failed: ${nextNumErr.message}`), {
        tag: 'po-imports.next_po_number',
        organizationId: this.ctx.organizationId,
      });
    }
    const base = (data as string | null) ?? `PO-${Date.now()}`;
    const m = /^(PO-\d{4}-)(\d+)$/.exec(base);
    if (!m) return base;
    const width = m[2]!.length;
    let candidate = base;
    for (let i = 0; i < GENERATED_NUMBER_TRIES; i += 1) {
      candidate = i === 0 ? base : `${m[1]}${String(Number(m[2]) + i).padStart(width, '0')}`;
      if (!(await this.isPoNumberLive(candidate))) return candidate;
    }
    return candidate;
  }

  /**
   * Approves a parsed import: creates a real purchase_orders row in
   * status='expected_inbound' and copies inventory lines into
   * purchase_order_items. Tax / freight / service / fee / discount lines are
   * persisted as FINANCIAL-ONLY purchase_order_charges (they appear on the PO
   * PDF and roll into total, but never become items and never touch stock).
   * Inventory stock is NOT touched.
   */
  async approve(input: ApprovePoImportInput): Promise<{ poId: string }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    // Approving drafts a purchase order, so it asks what drafting one asks:
    // View purchase orders, and the destination's warehouse writable. Asked
    // before anything is read or written; resolveDestinationLocation asks the
    // same of the place it settles on.
    await this.assertCanDraftInto(input.warehouseId);

    const { header, lines } = await this.get(input.poImportId);
    // A read-then-act check: it gives the common case a clear message and
    // avoids doing the expensive line/charter work for nothing. It is NOT the
    // guard against a double approval — two overlapping calls both read
    // 'parsed'. The real gate is the claim inside approve_po_import_commit
    // below, which locks the import row and refuses a second approval.
    if (header.status !== 'parsed' && header.status !== 'needs_review') {
      throw new ServiceError(
        'conflict',
        `Cannot approve import in status '${header.status}'`,
      );
    }

    const overrideMap = new Map(input.lineOverrides.map((o) => [o.lineId, o]));
    const finalLines = lines
      .map((l) => {
        const o = overrideMap.get(l.id);
        return o
          ? {
              ...l,
              item_id: o.itemId !== undefined ? o.itemId : l.item_id,
              line_type: o.lineType ?? l.line_type,
              skip: o.skip === true,
            }
          : { ...l, skip: false };
      })
      .filter((l) => !l.skip);

    const inventoryLines = finalLines.filter(
      (l) => l.line_type === 'inventory' && l.item_id !== null,
    );
    const stillUnresolved = finalLines.find(
      (l) => l.line_type === 'inventory' && l.item_id === null,
    );
    if (stillUnresolved) {
      throw new ServiceError(
        'validation_error',
        `Line ${stillUnresolved.line_number} has no mapped item. Resolve in the exception queue or skip the line.`,
      );
    }

    // An unconfirmed COLUMN MAPPING blocks approval, server-side (Task 14).
    //
    // The web review table already refuses this, but a UI-only gate is not a
    // gate: the Bearer /api/v1 approve route and the mobile screen funnel
    // through here, and this is the last point every path shares. The other
    // blocking verdicts are enforced where they can do damage — at item
    // CREATION, in createItemsFromPoLines — but a mis-mapped column is a
    // property of the LINE, so it has to be caught before the PO exists.
    //
    // SCOPED (review fix). The predicate is the shared
    // `lineNeedsMappingConfirmation`, not a bare confidence test: the
    // extractor emits mappingConfidence on EVERY scanned line, so testing
    // confidence alone made an ordinary non-sports PO with one awkward column
    // header unapprovable — a regression on a chassis that shipped long before
    // sports. A line that carries no sports field mapping has nothing to
    // confirm and approves exactly as it always did.
    const unconfirmed = finalLines.find((l) => lineNeedsMappingConfirmation(l));
    if (unconfirmed) {
      throw new ServiceError(
        'validation_error',
        `Line ${unconfirmed.line_number} has an ambiguous column mapping. Confirm what it means in review, or skip the line.`,
        { code: 'IMPORT_MAPPING_REVIEW_REQUIRED' },
      );
    }

    // THE PO NUMBER. The number typed at review, typed before the scan, or read
    // off the document is the purchase order's number and is never replaced by
    // a generated one; next_po_number is only for an import with none of them
    // (or when the person cleared the review box on purpose). A field left out
    // keeps the stored number. Checked BEFORE any item is created, so a clash
    // strands nothing.
    const choice = chooseImportPoNumber({
      typedAtReview: input.poNumber,
      parsedJson: (header as unknown as { parsed_json?: unknown }).parsed_json,
    });
    if (choice.refused !== null) {
      throw new ServiceError('validation_error', poNumberRefusal(choice.refused));
    }
    const chosenNumber = choice.number;
    if (chosenNumber !== null && (await this.isPoNumberLive(chosenNumber))) {
      throw poNumberTakenError(chosenNumber);
    }

    // TWO CHARTERS, TWO JOBS — never one value aliased into both.
    //
    // billToCharterId is BILLING metadata: it lands on purchase_orders.charter_id
    // and is read only by the PO PDF's "Bill to" block.
    // ownershipCharterId is OPERATIONAL: it is the only thing allowed to decide
    // which inventory_items row (and therefore which charter's stock) a line
    // receives against.
    //
    // Until 2026-07-22 `input.charterId` fed BOTH, so picking a bill-to charter
    // silently re-chartered inventory — contradicting this schema's own docs and
    // the web form's own help text. They are now resolved independently and
    // neither is ever substituted for the other.
    const billToCharterId = await this.resolveOrgCharterId(input.charterId, 'bill-to');
    // Tri-state: absent means "the caller expressed no ownership intent", which
    // is NOT the same as null ("Generic"). Absent must leave ownership alone —
    // guessing from billing is precisely the defect (owner rule B3).
    const ownershipIntent = input.itemCharterId !== undefined;
    const ownershipCharterId = ownershipIntent
      ? await this.resolveOrgCharterId(input.itemCharterId, 'ownership')
      : null;

    // SELECTED OWNERSHIP CHARTER WINS (owner decision 2026-07-09, re-sourced
    // 2026-07-22): when — and only when — the caller states an ownership
    // charter, it governs which ITEM INSTANCE each line receives against. A
    // line can arrive pointing at an item under a DIFFERENT charter via the
    // review combobox override (its dropdown dedupes options by SKU — oldest
    // wins) or a stale prior resolution. resolveLines re-resolves its own
    // use_existing decisions, but approve() is the LAST gate every path funnels
    // through, so enforce it here too: swap in (or create, qty 0) the same-SKU
    // sibling under the ownership charter. The mismatched item is left
    // untouched. With no stated intent the whole block is skipped and ownership
    // stays exactly as createItemsFromPoLines / resolveLines set it.
    if (ownershipIntent) {
      const linkedIds = [...new Set(inventoryLines.map((l) => l.item_id as string))];
      if (linkedIds.length > 0) {
        // Batched: an import's lines have no cap, and this select alone is
        // ~400 characters of URL. A failed batch throws before any write.
        const ctx = this.ctx;
        const linkedItems = await fetchAllRowsByIds(
          linkedIds,
          (batch) => (from, to) =>
            ctx.supabase
              .from('inventory_items')
              // Same reason as the createItemsFromPoLines sibling branch: an
              // ownership-charter sibling is the SAME product, so its group and
              // variant attributes must travel with it or the copy lands ungrouped
              // and the next import creates a second variant for the same size.
              // Its ordering visibility (0413) travels too: see the create below.
              .select(
                'id, sku, name, barcode, charter_id, unit_cost, retail_price, category_id, supplier_id, warehouse_id, unit_of_measure, item_type, tracking_type, group_id, variant_size, variant_size_original, variant_size_system, variant_width, variant_fit, variant_color, jersey_number, player_name, order_catalog_visible',
              )
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .is('deleted_at', null)
              .order('id')
              .range(from, to),
        );
        type LinkedItem = {
          id: string;
          sku: string;
          name: string;
          barcode: string | null;
          charter_id: string | null;
          unit_cost: number | null;
          retail_price: number | null;
          category_id: string | null;
          supplier_id: string | null;
          warehouse_id: string | null;
          unit_of_measure: string | null;
          item_type: string | null;
          tracking_type: string | null;
          group_id: string | null;
          variant_size: string | null;
          variant_size_original: string | null;
          variant_size_system: string | null;
          variant_width: string | null;
          variant_fit: string | null;
          variant_color: string | null;
          jersey_number: string | null;
          player_name: string | null;
          order_catalog_visible?: boolean | null;
        };
        const byId = new Map(
          ((linkedItems ?? []) as LinkedItem[]).map((i) => [i.id, i]),
        );
        // Items THIS import just created (0 qty, no history). For these we
        // RE-CHARTER in place rather than spawn a sibling — otherwise the
        // create-items-then-approve flow leaves a Generic orphan next to the
        // charter instance (the duplicate the owner caught 2026-07-10). Only a
        // PRE-EXISTING item under a different charter gets a sibling (the GRV
        // "use existing" case — never re-charter stock we didn't just create).
        const importCreatedItemIds = new Set(
          inventoryLines
            .filter((l) => (l as { item_created?: boolean }).item_created === true)
            .map((l) => l.item_id as string),
        );
        const remap = new Map<string, string>();
        const orphanIds: string[] = [];
        const inventorySvc = new InventoryService(this.ctx);
        // Is there already a sibling under the selected charter? One question,
        // asked by the check below and again by each write, in the order the
        // writes happen (an earlier re-charter can become a later item's
        // sibling).
        const findSibling = async (it: LinkedItem): Promise<{ id: unknown } | null> => {
          let sibQuery = this.ctx.supabase
            .from('inventory_items')
            .select('id')
            .eq('organization_id', this.ctx.organizationId)
            .eq('sku', it.sku)
            .is('bin_location', null)
            .is('deleted_at', null);
          sibQuery =
            ownershipCharterId === null
              ? sibQuery.is('charter_id', null)
              : sibQuery.eq('charter_id', ownershipCharterId);
          const { data: sibling, error: sibErr } = await sibQuery.maybeSingle();
          if (sibErr) throw new ServiceError('internal_error', sibErr.message);
          return sibling ?? null;
        };
        // CHECK FIRST (reads only): a re-charter writes into the PO's charter
        // and leaves the item's own; a new sibling writes into the PO's
        // charter; a link writes no item. Each must be a charter the person
        // works in (the rule of an item edit), asked once for the whole step
        // so a refusal leaves it untouched.
        const placements: Array<{ warehouseId: string | null; charterId: string | null }> = [];
        // A manager or above works in every charter: nothing to ask, nothing to read.
        if (charterRuleApplies(this.ctx)) {
          for (const [id, it] of byId) {
            const itemCharter = it.charter_id ?? null;
            if (itemCharter === ownershipCharterId) continue;
            if (await findSibling(it)) continue;
            if (importCreatedItemIds.has(id)) {
              placements.push(
                { warehouseId: it.warehouse_id, charterId: ownershipCharterId },
                { warehouseId: it.warehouse_id, charterId: itemCharter },
              );
            } else {
              placements.push({
                warehouseId: it.warehouse_id ?? input.warehouseId ?? null,
                charterId: ownershipCharterId,
              });
            }
          }
        }
        await assertCanWorkInCharters(this.ctx, placements);
        for (const [id, it] of byId) {
          const itemCharter = it.charter_id ?? null;
          if (itemCharter === ownershipCharterId) continue;
          const createdHere = importCreatedItemIds.has(id);
          const sibling = await findSibling(it);

          if (sibling) {
            // Link to the existing sibling. If the mismatched item was a fresh
            // import creation, it's now a superseded orphan → archive it.
            remap.set(id, sibling.id as string);
            if (createdHere) orphanIds.push(id);
          } else if (createdHere) {
            // Re-charter the just-created item in place — no duplicate, no
            // remap (the line keeps pointing at it). Safe: 0 qty, no movements,
            // and no sibling exists to collide with the (org,sku,charter,bin)
            // uniqueness (0234).
            const { error: rcErr } = await this.ctx.supabase
              .from('inventory_items')
              .update({ charter_id: ownershipCharterId })
              .eq('organization_id', this.ctx.organizationId)
              .eq('id', id)
              .select('id')
              .maybeSingle();
            if (rcErr) throw new ServiceError('internal_error', rcErr.message);
            // A later line can still throw; invalidate as soon as the first
            // re-charter commits (Next expires the tag at request end, so this
            // one call also covers the rest of approve's writes).
            invalidateInventoryListAfterWrite(this.ctx.organizationId, 'po_import.approve');
          } else {
            // Pre-existing item under a different charter → create a qty-0
            // sibling under the selected charter (receiving posts the stock).
            const created = await inventorySvc.create({
              name: it.name,
              sku: it.sku,
              barcode: it.barcode ?? undefined,
              unitCost: Number(it.unit_cost ?? 0) || 0,
              retailPrice: Number(it.retail_price ?? 0) || 0,
              quantityOnHand: 0,
              reorderPoint: 0,
              reorderQuantity: 0,
              unitOfMeasure: it.unit_of_measure ?? 'unit',
              supplierId: it.supplier_id ?? input.vendorId,
              warehouseId: it.warehouse_id ?? input.warehouseId,
              charterId: ownershipCharterId,
              categoryId: it.category_id ?? null,
              primaryLocationId: null,
              trackingType: (it.tracking_type as 'none' | 'lot' | 'serial' | 'serial_optional' | null) ?? 'none',
              itemType:
                (it.item_type as 'product' | 'book' | 'asset' | 'consumable' | null) ?? 'product',
              customFields: {},
              status: 'active',
              // Identity travels with the sibling. `variant_key` is NOT copied
              // — create() recomputes it from these attributes, so the key
              // stays server-derived on every path.
              groupId: it.group_id ?? null,
              variantSize: it.variant_size ?? null,
              variantSizeOriginal: it.variant_size_original ?? null,
              variantSizeSystem: asSizeSystem(it.variant_size_system),
              variantWidth: it.variant_width ?? null,
              variantFit: it.variant_fit ?? null,
              variantColor: it.variant_color ?? null,
              jerseyNumber: it.jersey_number ?? null,
              playerName: it.player_name ?? null,
              // Born FROM this PO at qty 0 — mark it Expected (awaiting first
              // receipt) like every other PO-driven creation path
              // (createItemsFromPoLines, purchase-orders.create). Without this
              // the charter sibling — the common case for a book that already
              // exists under a different charter — showed up as a real
              // "Out of stock" row instead of hiding under the Expected chip.
            }, {
              awaitingFirstReceipt: true,
              // A clone of a product hidden from new ordering stays hidden
              // (0413, design 2.3): it becomes orderable on its first receipt,
              // which clears only awaiting_first_receipt, so a default of shown
              // would republish the product with nobody choosing that. Only a
              // hidden source sends the option; a shown one takes the default.
              ...(it.order_catalog_visible === false ? { orderCatalogVisible: false } : {}),
            });
            remap.set(id, created.id as string);
          }
        }
        // Archive fresh orphans superseded by a sibling link (0 qty, unused).
        // A refused archive is reported, never silent (small fixes slice 2
        // review): the orphan would stay active and Expected with nobody told.
        // Since 0395 the delete guard can refuse it too (an item holding
        // stock), though a fresh orphan holds none. The approval goes on: its
        // lines already point at the sibling.
        for (const oid of orphanIds) {
          const { error: archiveErr } = await this.ctx.supabase
            .from('inventory_items')
            .update({ status: 'archived', deleted_at: new Date().toISOString() })
            .eq('organization_id', this.ctx.organizationId)
            .eq('id', oid);
          if (archiveErr) {
            void reportError(new Error(`orphan archive failed: ${archiveErr.message}`), {
              tag: 'po_import.approve.archive_orphan',
              organizationId: this.ctx.organizationId,
              extra: { itemId: oid, code: archiveErr.code ?? null, poImportId: input.poImportId },
            });
          }
        }
        if (orphanIds.length > 0) {
          // The orphans were Expected rows: the instant dataset and the
          // Expected-chip count both carry them until this is invalidated.
          invalidateInventoryListAfterWrite(this.ctx.organizationId, 'po_import.approve');
        }
        if (remap.size > 0) {
          for (const l of inventoryLines) {
            const target = remap.get(l.item_id as string);
            if (!target) continue;
            l.item_id = target;
            // Keep the import line's record pointing at what was ACTUALLY
            // received against, and mark created siblings for cancel-cleanup.
            const { error: updErr } = await this.ctx.supabase
              .from('po_import_lines')
              .update({ item_id: target })
              .eq('id', l.id)
              .select('id')
              .maybeSingle();
            if (updErr) throw new ServiceError('internal_error', updErr.message);
          }
        }
      }
    }

    // Only an import with no typed or scanned number draws a generated one.
    // The RPC error is reported rather than discarded; the fallback stays (an
    // approve must never fail for want of a number).
    const poNumber = chosenNumber ?? (await this.drawFreeGeneratedPoNumber());

    const subtotal = inventoryLines.reduce(
      (sum, l) => sum + (l.line_total ?? 0),
      0,
    );

    // Non-inventory lines (tax / freight / White Glove service / e-waste fee /
    // discount / unmatched-but-priced) are FINANCIAL-ONLY: they belong on the PO
    // document and roll into its total, but they NEVER become items and NEVER
    // touch stock (owner requirement). Persisted as purchase_order_charges (a
    // table with no item_id and no FK to inventory_items → no path to a stock
    // movement). Everything in finalLines that is not inventory is a charge, so
    // nothing priced is dropped.
    const { chargeRows, chargeTotal } = buildPoCharges(finalLines, this.ctx.organizationId);

    // Spend governance parity with PurchaseOrdersService.updateStatus: approving
    // an import INSERTS a receivable purchase_orders row (status
    // 'expected_inbound'), which is a spend-committing act. Without this gate a
    // manager could place a PO of ANY size through the import flow while the
    // manual "Mark as ordered" path enforced the org's approval threshold — the
    // exact bypass the threshold exists to prevent. Same shared, fail-closed
    // gate; owner/admin are exempt inside it. Checked against the TRUE invoice
    // value (goods + charges) — the value that lands on purchase_orders.total.
    await assertPoApprovalThreshold(this.ctx, subtotal + chargeTotal);

    // Receiving posts against a destination location. The user MUST have
    // chosen one at import review — there is deliberately no fallback (the
    // old auto-pick/auto-create path silently spawned junk locations).
    const destinationLocationId = await this.resolveDestinationLocation(
      input.warehouseId,
      input.locationId ?? null,
    );

    // ONE TRANSACTION — the claim, the PO, its lines, its charges and the
    // import's approved_po_id (approve_po_import_commit, migration 0360).
    //
    // These used to be five requests. The claim was the serialization point
    // against double approval (two in-flight approvals for one import are an
    // ordinary Tuesday: the mobile client gives up at 20s and lets the user
    // retry), and a failure after the PO insert deliberately kept the claim so
    // no re-approval could mint a second PO, which left a PO with no lines.
    // Now a failure inside the call rolls back the claim, the PO, its lines
    // and charges together, so the import is simply approvable again. The
    // ownership work ABOVE (re-chartering, qty-0 siblings, orphan archiving,
    // po_import_lines remaps) is not part of that transaction and stays, as
    // it always did when an approval failed after it.
    //
    // The RPC reads quantities, costs and totals from the stored import lines
    // and takes only this review's decisions (each kept line's final item and
    // type). Its approval threshold counts spend only (goods and positive
    // charges), so re-typing a line as a discount cannot net a large import
    // under it; the friendly check above stays for the message.
    const { data: poId, error: commitErr } = await this.ctx.supabase.rpc(
      'approve_po_import_commit',
      {
        p_import_id: input.poImportId,
        p_po_number: poNumber,
        p_supplier_id: input.vendorId,
        p_destination_location_id: destinationLocationId,
        p_charter_id: billToCharterId,
        p_expected_at: input.expectedAt ?? null,
        p_notes: `Imported from PO file (po_import ${input.poImportId})`,
        p_lines: finalLines.map((l) => ({
          line_id: l.id,
          item_id: l.line_type === 'inventory' ? l.item_id : null,
          line_type: l.line_type,
        })),
      },
    );
    if (commitErr) {
      // A session that owes its authenticator code: the step-up refusal.
      const owesCode = aal2DatabaseRefusal(commitErr);
      if (owesCode) throw owesCode;
      const message = commitErr.message ?? '';
      if (message.includes('po_import_not_claimable')) {
        throw new ServiceError(
          'conflict',
          'This import was just approved (or cancelled) by another request. Refresh to see its purchase order.',
        );
      }
      if (message.includes('po_over_approval_threshold')) {
        throw new ServiceError(
          'forbidden',
          'This import meets the approval threshold. Ask an owner or admin to approve it.',
        );
      }
      if (message.includes('po_import_not_found')) {
        throw new ServiceError('not_found', 'PO import not found.');
      }
      if (message.includes('destination_warehouse_forbidden')) {
        // The database asks the warehouse rule too (migration 0493); the same
        // sentence as the check above, for an access change in between.
        throw new ServiceError('forbidden', PO_IMPORT_WAREHOUSE_REFUSED_COPY);
      }
      if (message.trim() === 'forbidden') {
        // The function's own permission check (membership, Manage and View
        // purchase orders, migration 0493). The web asked Manage and View
        // above, so this is an access change in between: the same words as
        // the View check in assertCanDraftInto.
        throw permissionRefusal('purchase_orders:read');
      }
      if (message.includes('line_amount_invalid')) {
        throw new ServiceError(
          'validation_error',
          'An item line needs a quantity above 0 and a cost and total of 0 or more. Correct it in review, or skip the line.',
        );
      }
      if (message.includes('line_item_invalid')) {
        throw new ServiceError(
          'validation_error',
          'A line is mapped to an item that no longer exists in this organization. Re-map it in review, or skip the line.',
        );
      }
      if (
        message.includes('lines_invalid') ||
        message.includes('destination_invalid') ||
        message.includes('header_reference_invalid')
      ) {
        throw new ServiceError(
          'validation_error',
          'This import changed while it was being reviewed. Reload it and approve again.',
        );
      }
      if (
        (commitErr as { code?: string }).code === '23505' &&
        message.includes('purchase_orders_org_ponumber_active_key')
      ) {
        // Another PO took the number between the check and the save. A typed
        // or scanned number is never swapped for a generated one.
        throw poNumberTakenError(poNumber);
      }
      throw new ServiceError('internal_error', message);
    }
    if (typeof poId !== 'string' || poId.length === 0) {
      throw new ServiceError('internal_error', 'The purchase order was not created.');
    }
    const po = { id: poId };

    // Stamp the items THIS import created (not pre-existing items the user
    // linked) with their origin PO, so cancelling the PO archives the unused
    // ones via the normal cleanup (archiveOrphanedCustomItems) — otherwise an
    // imported-then-cancelled PO would strand its auto-created items in stock.
    //
    // The PO has already committed, so neither step may fail the approve; both
    // used to ignore their errors, which silently left items unstamped (and
    // so never cleaned up on a later cancel). Now the lines read pages past
    // 1000 and binds its error, the stamp is batched, and any shortfall is
    // reported with how many items were left unstamped.
    const ctx = this.ctx;
    let createdItemIds: string[] = [];
    try {
      const createdLines = await fetchAllRows<{ item_id: string | null }>((from, to) =>
        ctx.supabase
          .from('po_import_lines')
          .select('item_id')
          .eq('po_import_id', input.poImportId)
          .eq('item_created', true)
          .not('item_id', 'is', null)
          .order('id')
          .range(from, to),
      );
      createdItemIds = createdLines.map((r) => r.item_id).filter((v): v is string => Boolean(v));
    } catch (err) {
      void reportError(new Error(rawErrorText(err)), {
        tag: 'po_import.approve.stamp_created_items',
        organizationId: this.ctx.organizationId,
        extra: { step: 'lines' },
      });
    }
    if (createdItemIds.length > 0) {
      const stamp = await writeInIdBatches(createdItemIds, (batch) =>
        ctx.supabase
          .from('inventory_items')
          .update({ created_from_purchase_order_id: po.id as string })
          .eq('organization_id', ctx.organizationId)
          .in('id', batch),
      );
      if (stamp.error !== null) {
        void reportError(new Error(stamp.error), {
          tag: 'po_import.approve.stamp_created_items',
          organizationId: this.ctx.organizationId,
          extra: { stamped: stamp.written.length, unstamped: stamp.notWritten.length },
        });
      }
      // No list view reads this column, but every inventory_items UPDATE
      // bumps updated_at (tg_inventory_items_set_updated_at, 0242 only spares
      // embedding/search_vector), and updated_at is the default sort key.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'po_import.approve');
    }

    await audit(
      {
        event: 'po_import.approved',
        entityType: 'po_import',
        entityId: input.poImportId,
        after: {
          poId: po.id,
          lineCount: inventoryLines.length,
          chargeCount: chargeRows.length,
          chargeTotal,
          total: subtotal + chargeTotal,
          // OPERATIONAL placement, recorded separately from billing so history
          // can prove which one an approval actually set.
          warehouseId: input.warehouseId,
          destinationLocationId,
          itemCharterId: ownershipIntent ? ownershipCharterId : undefined,
          ownershipApplied: ownershipIntent,
          // BILLING metadata. Same shape, different job — never the same value
          // by construction.
          billToCharterId,
        },
      },
      this.ctx,
    );

    return { poId: po.id as string };
  }

  /**
   * Resolves a charter id against THIS org. Returns the id when it is a live
   * charter of the caller's org, else null — a spoofed / cross-tenant / stale
   * id is silently dropped rather than written (mirrors
   * PurchaseOrdersService.resolveCharterId). Dropping is a tenancy defence, not
   * a fallback: it never substitutes some OTHER charter's id.
   *
   * Used for BOTH the bill-to and the item-ownership charter, independently.
   * Sharing the resolver is safe — sharing a resolved VALUE is what caused the
   * billing→ownership conflation.
   */
  /**
   * Resolves a charter id against THIS org, or refuses.
   *
   * It used to return null for anything it could not resolve, which is safe for
   * a billing value (no bill-to block on the PDF) but destructive for the
   * ownership value: null there is not "unknown", it is the explicit "Generic"
   * choice, so an id that failed to resolve silently became an instruction to
   * re-charter every line to Generic. It also swallowed the query error, so a
   * transient failure produced the same destruction. Both are the silent
   * substitution of an operational value that rule B3 forbids.
   *
   * Undefined and null still mean "not stated" and "explicitly Generic"
   * respectively — those are legitimate inputs. Only a STATED id that does not
   * belong to this org is an error now, and the message names which of the two
   * fields was wrong so the user is not left guessing between two charter
   * pickers.
   */
  private async resolveOrgCharterId(
    charterId: string | null | undefined,
    field: 'bill-to' | 'ownership',
  ): Promise<string | null> {
    if (charterId === undefined || charterId === null || charterId === '') return null;
    const { data: charter, error } = await this.ctx.supabase
      .from('charters')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', charterId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!charter) {
      throw new ServiceError(
        'validation_error',
        field === 'ownership'
          ? 'That charter for items is not in this organization. Pick one from the list.'
          : 'That bill-to charter is not in this organization. Pick one from the list.',
      );
    }
    return charter.id as string;
  }

  /**
   * The purchase order insert rule, for a purchase order an approval drafts:
   * View purchase orders, and below manager write access to the warehouse
   * (user_can_access_warehouse 'write': staff assigned to it, never a
   * viewer). Managers and above write in every warehouse of the
   * organization, so the role is the whole rule for them (the destination's
   * own read keeps it to this organization's warehouse). Refused in words; a
   * failed read of the caller's own access refuses as retryable, with
   * nothing changed.
   */
  private async assertCanDraftInto(warehouseId: string): Promise<void> {
    assertPermission(this.ctx, 'purchase_orders:read');
    if (isManagerOrAbove(this.ctx.role)) return;
    try {
      await assertWarehouseAccess(warehouseId, 'write', this.ctx);
    } catch (e) {
      if (!(e instanceof ForbiddenError)) throw e;
      if (e.accessUnreadable) {
        throw new ServiceError('conflict', ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, {
          reason: 'failed',
          retryable: true,
        });
      }
      throw new ServiceError('forbidden', PO_IMPORT_WAREHOUSE_REFUSED_COPY);
    }
  }

  /**
   * Validates the caller's chosen destination location and returns its id.
   * The location must exist, belong to this org AND the given warehouse, and
   * not be deleted, and the caller must be able to draft a purchase order
   * into that warehouse (assertCanDraftInto). There is deliberately NO
   * fallback: a missing or foreign id throws instead of silently receiving
   * into an auto-picked — or, worse, auto-created — location. Approval
   * requires an explicit location choice.
   */
  private async resolveDestinationLocation(
    warehouseId: string,
    preferredLocationId: string | null = null,
  ): Promise<string> {
    await this.assertCanDraftInto(warehouseId);
    if (preferredLocationId) {
      const { data: chosen, error } = await this.ctx.supabase
        .from('locations')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', preferredLocationId)
        .eq('warehouse_id', warehouseId)
        .is('deleted_at', null)
        .maybeSingle();
      if (error) throw new ServiceError('internal_error', error.message);
      if (chosen?.id) return chosen.id as string;
    }
    throw new ServiceError(
      'validation_error',
      'Pick a destination location for this warehouse.',
    );
  }

  /**
   * Duplicate-candidate lookup for the given import's lines (all lines when
   * `lineIds` is omitted). Bearer-route entry point for the SAME
   * implementation `findDuplicatesForPoLinesAction` uses on web — the shared
   * function org-scopes the import id (foreign/unknown → not_found). The web
   * action reaches the shared implementation directly (cookie context); this
   * wrapper adds the service's module + permission asserts for the /api/v1
   * surface, matching every other import mutation gate.
   */
  async findDuplicatesForLines(input: {
    poImportId: string;
    lineIds?: string[];
  }): Promise<{ matches: Record<string, DuplicateCandidate[]> }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    return findDuplicatesForPoLines(
      { supabase: this.ctx.supabase, organizationId: this.ctx.organizationId },
      input,
    );
  }

  /**
   * Create-or-link items for the given import lines. Bearer-route entry
   * point for the SAME implementation `createItemsFromPoLinesAction` uses on
   * web (selected-charter-wins, advisory-only barcode/ISBN matching,
   * item_created bookkeeping, vendor-mapping upserts). The shared function
   * org-scopes the import id (foreign/unknown → not_found); this wrapper adds
   * the service's module + permission asserts for the /api/v1 surface.
   * InventoryService.create re-asserts its own item-create gate internally —
   * same defense-in-depth the web action relies on.
   */
  async createItemsFromLines(
    input: CreateItemsFromPoLinesInput,
  ): Promise<{ created: number; mapped: number; linked: number; skipped: number }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    return createItemsFromPoLines(
      {
        supabase: this.ctx.supabase,
        organizationId: this.ctx.organizationId,
        inventorySvc: new InventoryService(this.ctx),
        mappingsSvc: new VendorItemMappingsService(this.ctx),
        ctx: this.ctx,
      },
      input,
    );
  }

  /**
   * The review-table verdict for every line of an import.
   *
   * The tracking profile is per LINE, not per import. Which category a line is
   * read against, in priority order:
   *
   *   1. The line's own internal item — once a line points at one, that item's
   *      category is the authority on how the line should be read.
   *   2. `options.categoryId` — the category the reviewer picked in the
   *      create-items modal, for the lines that will CREATE items.
   *   3. The line's SUGGESTED item's category — advisory only, and used here
   *      only to decide how to READ the line. It never links anything (0233).
   *
   * Step 2 and 3 are the review fix. A create-mode line has `item_id = null`
   * by definition, so deriving the profile from `item_id` alone meant every
   * sports line resolved 'ready': the Group and Result columns rendered
   * nothing, the reviewer saw no verdict to answer, and the first sign of
   * trouble was a raw server throw from `createItemsFromPoLines`. The whole
   * point of the review table is that the verdict is visible BEFORE approval.
   *
   * Read-only. Nothing here writes, links or merges.
   */
  async resolveLineResults(
    poImportId: string,
    options: { categoryId?: string | null } = {},
  ): Promise<Record<string, LineResolution>> {
    assertModuleEnabled(this.ctx, 'po_imports');
    const { lines } = await this.get(poImportId);

    // One query for every mapped OR suggested line's category, rather than one
    // per line.
    const itemIds = [
      ...new Set(
        lines
          .flatMap((l) => [l.item_id, l.suggested_item_id])
          .filter((v): v is string => !!v),
      ),
    ];
    const categoryByItem = new Map<string, string | null>();
    if (itemIds.length > 0) {
      // Batched: an import's lines have no cap. A failed batch throws.
      const ctx = this.ctx;
      const data = await fetchAllRowsByIds<{ id: string; category_id: string | null }>(
        itemIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('inventory_items')
            .select('id, category_id')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .is('deleted_at', null)
            .order('id')
            .range(from, to),
      );
      for (const r of data) {
        categoryByItem.set(r.id, r.category_id);
      }
    }

    const cache: TrackingProfileCache = new Map();
    const deps: ResolveLineVariantDeps = {
      groups: new ProductGroupsService(this.ctx),
      supabase: this.ctx.supabase,
      organizationId: this.ctx.organizationId,
      sportsEnabled: this.ctx.enabledModules.has('sports'),
    };

    const withProfiles: Array<{
      line: PoImportVariantLine;
      profile: ResolvedTrackingProfile;
    }> = [];
    for (const line of lines) {
      const categoryId = line.item_id
        ? (categoryByItem.get(line.item_id) ?? null)
        : (options.categoryId ??
          (line.suggested_item_id ? (categoryByItem.get(line.suggested_item_id) ?? null) : null));
      withProfiles.push({
        // Normalized through the SAME mapper the create path uses, so a
        // document that printed "us mens" cannot read as having a size system
        // here and as missing one at creation.
        line: toVariantLine(line as unknown as Record<string, unknown>),
        profile: await resolveTrackingProfile(this.ctx, categoryId, cache),
      });
    }
    return resolveLinesForReview(deps, withProfiles);
  }

  /**
   * Record the reviewer's answer to an ambiguous COLUMN mapping.
   *
   * The AI never resolves this itself: a bare "Number" column could be a jersey
   * number, a quantity, a serial, a style number or a line number, and the
   * requirements forbid a silent guess. Confirming here does three things and
   * nothing else — it applies the stated meaning to the line's own fields, it
   * lifts `mapping_confidence` to 1 so the gate stops firing, and it writes an
   * audit event naming the value that was reinterpreted.
   *
   * SOURCE VALUES ARE NEVER DESTROYED SILENTLY. The pre-confirmation values are
   * written into the audit `before` block, so a wrong confirmation is always
   * recoverable from the log.
   *
   * THE DECISION COVERS EVERY FLAGGED FIELD (final-review fix). This used to
   * move or clear `jersey_number` and nothing else, while
   * `lineNeedsMappingConfirmation` flags a line on ANY of the ten sports
   * fields — so a low-confidence size, colour or style hint was invisible in the
   * modal and then survived an explicit "Ignore" with `mapping_confidence` set
   * to 1, i.e. was silently applied to the created item. Now:
   *   • `ignore` CLEARS every flagged value on the line — an unconfirmed AI
   *     mapping is never applied, and missing stays missing (a field the
   *     document said nothing about is not touched, not written as '');
   *   • every other meaning KEEPS them, because the modal lists each flagged
   *     value beside the choice, so keeping them is a human decision;
   *   • the number column's value is still only ever MOVED to a field that
   *     means the same thing (style number, or the serial the reviewer says it
   *     is), never rewritten into a quantity.
   */
  async confirmLineMappings(input: ConfirmLineMappingsInput): Promise<{ confirmed: number }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');

    const { header, lines } = await this.get(input.poImportId);
    if (header.status === 'approved' || header.status === 'canceled') {
      throw new ServiceError(
        'conflict',
        `This import is ${header.status} and its column mappings can no longer be changed.`,
      );
    }

    const byId = new Map(lines.map((l) => [l.id, l]));
    let confirmed = 0;
    // One row per confirmed line, written in batches (auditMany) after the
    // loop instead of one awaited request per line. The finally writes the
    // rows of every line that was saved even when a later line throws.
    const auditRows: AuditPayload[] = [];
    try {
      for (const [lineId, meaning] of Object.entries(input.decisions)) {
        const line = byId.get(lineId);
        if (!line)
          throw new ServiceError('not_found', `Line ${lineId} is not part of this import.`);

        const sourceValue = line.jersey_number;
        // EVERY field the extractor mapped on this line — the exact set the modal
        // renders, from the one shared helper, so a value the reviewer never saw
        // can never be the one that survives.
        const flagged = flaggedSportsMappings(line);
        // 'jersey_number' / 'confirm' confirm what was read; every other meaning
        // says the value is NOT a number, so it leaves the number field. It is
        // only ever MOVED to a field that means the same thing — the style
        // number, or the serial the reviewer says it is — never rewritten into a
        // quantity. Inventing a quantity is exactly what the requirements forbid.
        const patch: Record<string, unknown> = { mapping_confidence: 1 };
        if (!meaningKeepsFlaggedValues(meaning)) {
          // IGNORE: drop every flagged value. Only the fields that actually
          // CARRY a value are written, so a field the document said nothing
          // about stays untouched rather than being re-asserted as null.
          for (const f of flagged) patch[f.field] = null;
        } else if (meaning !== 'jersey_number' && meaning !== 'confirm') {
          patch.jersey_number = null;
        }
        if (meaning === 'style_number' && sourceValue && !line.vendor_product_number) {
          patch.vendor_product_number = sourceValue;
        }
        // A reviewer declaring the column to BE a serial is one of the three
        // ways serial_hint is populated, and the one that makes the
        // `serial_required` verdict settleable from the review screen. The value
        // still comes from the DOCUMENT — this only says which field it belongs
        // in. Nothing is fabricated when there was no value to move.
        if (meaning === 'serial' && sourceValue && !line.serial_hint) {
          patch.serial_hint = sourceValue;
        }

        const { data: updated, error } = await this.ctx.supabase
          .from('po_import_lines')
          .update(patch)
          .eq('po_import_id', input.poImportId)
          .eq('id', lineId)
          .select('id')
          .maybeSingle();
        if (error) throw new ServiceError('internal_error', error.message);
        // FAIL CLOSED. `.update().eq()` reports no error when it matches zero
        // rows, so ignoring the result meant a confirmation that RLS refused —
        // or that raced a cancel — still counted as confirmed, told the reviewer
        // so, and wrote an audit entry for a change that never happened. The
        // line would then hit the approval gate again with no explanation.
        if (!updated) {
          throw new ServiceError(
            'conflict',
            `Line ${line.line_number}'s column mapping could not be saved. Reload the import and try again.`,
          );
        }

        auditRows.push({
          event: 'sports.import.mapping_confirmed',
          entityType: 'po_import_line',
          entityId: lineId,
          before: {
            jerseyNumber: sourceValue,
            mappingConfidence: line.mapping_confidence,
            // Every value the decision was made about, not just the number —
            // this block is what a wrong confirmation is recovered from.
            flagged: Object.fromEntries(flagged.map((f) => [f.field, f.value])),
          },
          after: { meaning, appliedTo: patch },
        });
        confirmed++;
      }
    } finally {
      await auditMany(auditRows, this.ctx);
    }
    return { confirmed };
  }

  /**
   * THE one place an inbound display name is validated, for every write path
   * (createFromUpload, createFromScan, rename). Server-side and unconditional —
   * the scan route and the forms validate too, but those are edges, not gates.
   *
   * Absent / null / blank all normalize to null ("no name — fall back to
   * file_name"), which is exactly what an older client that knows nothing about
   * this column sends, so the create paths stay backward-compatible.
   */
  private parseDisplayName(raw: string | null | undefined): string | null {
    const parsed = optionalPoImportDisplayNameSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ServiceError(
        'validation_error',
        parsed.error.issues[0]?.message ?? 'That import name is not valid.',
      );
    }
    return parsed.data;
  }

  /**
   * Give an import a human name — or change the one it has. This is a pure
   * LABEL edit: it writes display_name and nothing else.
   *
   * Allowed at ANY status, deliberately. Naming exists so a stack of
   * `image.jpg` scans is findable, and the imports that most need a name are
   * the finished ones sitting in the Approved tab. Mirrors
   * PurchaseOrdersService.renamePoNumber (services/purchase-orders.ts:1006) —
   * "the PO NUMBER is just a label" — except there is nothing here to reserve,
   * so there is no uniqueness pre-check and no cancelled-state carve-out: two
   * imports may share a name, because the name is not identity. Identity is
   * sha256, and this method never touches it.
   *
   * Explicitly untouched: file_name (the real uploaded filename stays visible
   * for troubleshooting), sha256/storage_path (duplicate identity + the stored
   * document), reimported_from_id/superseded_at (lineage), status, and
   * approved_po_id — so renaming an approved import cannot reach the purchase
   * order it produced, let alone its po_number.
   */
  async rename(id: string, displayName: string): Promise<{ id: string; displayName: string }> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');

    const parsed = poImportDisplayNameSchema.safeParse(displayName);
    if (!parsed.success) {
      throw new ServiceError(
        'validation_error',
        parsed.error.issues[0]?.message ?? 'That import name is not valid.',
      );
    }
    const next = parsed.data;

    // Read the CURRENT label first so the audit row carries a real before→after
    // pair (renamePoNumber does the same via get()). Org-scoped, so a foreign id
    // is "not found" here rather than leaking that it exists.
    const { data: current, error: readErr } = await this.ctx.supabase
      .from('po_imports')
      .select('id, display_name, file_name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    if (!current) throw new ServiceError('not_found', 'PO import not found.');
    const before = (current as { display_name: string | null }).display_name;
    if (before === next) return { id, displayName: next }; // no-op, nothing to audit

    const { data: row, error } = await this.ctx.supabase
      .from('po_imports')
      .update({ display_name: next })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Recurring pattern #2: a filtered .update().eq() that matches zero rows
    // reports SUCCESS. Without this guard a rename aimed at another org's
    // import id (or one deleted between the read and the write) would return ok
    // and audit an edit that never happened. The org filter above is what makes
    // the miss possible; this is what makes it visible.
    if (!row) throw new ServiceError('not_found', 'PO import not found.');

    await audit(
      {
        event: 'po_import.renamed',
        entityType: 'po_import',
        entityId: id,
        before: { displayName: before },
        after: { displayName: next },
        // The filename never changes here; recording it makes the trail
        // readable for the common case where `before` is null.
        extra: { fileName: (current as { file_name: string }).file_name },
      },
      this.ctx,
    );
    return { id, displayName: next };
  }

  async cancel(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'po_imports');
    assertPermission(this.ctx, 'purchase_orders:manage');
    const { data: row, error } = await this.ctx.supabase
      .from('po_imports')
      .update({ status: 'canceled' })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .not('status', 'in', '(approved,canceled)')
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail closed: a 0-row update means the import is gone or already
    // approved/canceled — don't audit a cancellation that didn't happen.
    if (!row) throw new ServiceError('conflict', 'Import not found or already finalized.');

    // Cancelling a not-yet-approved import: archive the items it auto-created
    // (during review) that were never used, so they don't linger in inventory.
    await this.archiveImportCreatedItems(id);

    await audit(
      {
        event: 'po_import.canceled',
        entityType: 'po_import',
        entityId: id,
      },
      this.ctx,
    );
  }

  /**
   * Archive catalog items THIS import auto-created (item_created lines) that are
   * still unused — active, zero on-hand, not referenced by any non-cancelled PO.
   * Used when an import is cancelled before approval (no PO exists to hang the
   * created_from marker on). Only touches items the import created, never
   * pre-existing items the user linked. Reversible (archive, not delete) and
   * best-effort — never fails the cancel.
   *
   * Every read here decides what gets archived, so an unreadable one archives
   * NOTHING (reported, cancel still succeeds). The keep-check matters most: its
   * error used to be discarded, so a failed read (statement timeout, pooler
   * hiccup) looked like "no live PO references these items" and archived items
   * an open PO still expects, dropping them from the Items list until a receipt
   * auto-unarchives them (ReceivingService.maybeAutoUnarchive) or someone
   * restores them by hand. Leaving an unused item active costs nothing; a
   * manual archive can still take it.
   */
  private async archiveImportCreatedItems(importId: string): Promise<void> {
    const skip = (step: string, message: string) => {
      void reportError(new Error(message), {
        tag: `po_import.cancel.archive_created_items.${step}`,
        organizationId: this.ctx.organizationId,
      });
    };
    try {
      // Every read below is paged and batched: an import's lines have no cap,
      // an unpaged keep-check was cut at 1000 rows (dropping the very line
      // that said "keep"), and one `.in()` past ~215 ids failed outright. A
      // failed read or batch still archives NOTHING.
      const ctx = this.ctx;
      let lines: Array<{ item_id: string | null }>;
      try {
        lines = await fetchAllRows<{ item_id: string | null }>((from, to) =>
          ctx.supabase
            .from('po_import_lines')
            .select('item_id')
            .eq('po_import_id', importId)
            .eq('item_created', true)
            .not('item_id', 'is', null)
            .order('id')
            .range(from, to),
        );
      } catch (err) {
        return skip('lines', rawErrorText(err));
      }
      const ids = Array.from(
        new Set(lines.map((l) => l.item_id).filter((v): v is string => Boolean(v))),
      );
      if (ids.length === 0) return;

      let cand: Array<{ id: string; name: string }>;
      try {
        cand = await fetchAllRowsByIds<{ id: string; name: string }>(
          ids,
          (batch) => (from, to) =>
            ctx.supabase
              .from('inventory_items')
              .select('id, name')
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .eq('status', 'active')
              .eq('quantity_on_hand', 0)
              .is('deleted_at', null)
              .order('id')
              .range(from, to),
        );
      } catch (err) {
        return skip('candidates', rawErrorText(err));
      }
      if (cand.length === 0) return;

      // Keep any item still referenced by a non-cancelled PO (it may yet receive
      // stock there). The just-cancelled import has no PO, so nothing to exclude
      // on that account. A LEFT embed, and a line whose PO the keep-check
      // cannot read keeps its item (fail closed). This read must see EVERY line
      // of the organization (the member's own warehouse scope would hide another
      // warehouse's live PO), so it runs as the service role, scoped by
      // organization_id below, and only decides what NOT to archive.
      let poLines: Array<Record<string, unknown>>;
      try {
        poLines = await fetchAllRowsByIds<Record<string, unknown>>(
          cand.map((c) => c.id),
          (batch) => (from, to) =>
            createAdminClient()
              .from('purchase_order_items')
              .select('item_id, po:purchase_orders(status)')
              .eq('organization_id', ctx.organizationId) // defense-in-depth: keep the keep-check single-org
              .in('item_id', batch)
              .order('id')
              .range(from, to),
        );
      } catch (err) {
        // Unreadable keep-check: we cannot tell which items a live PO still
        // needs, so archive none of them (see the doc comment).
        return skip('keep_check', rawErrorText(err));
      }
      const keep = new Set<string>();
      for (const row of poLines) {
        const poField = row.po as { status?: string } | { status?: string }[] | null;
        const poStatus = Array.isArray(poField) ? poField[0]?.status : poField?.status;
        // No status: a PO the caller cannot read. Keep (fail closed).
        if (poStatus !== 'cancelled') keep.add(row.item_id as string);
      }
      const toArchive = cand.filter((c) => !keep.has(c.id));
      if (toArchive.length === 0) return;

      // One batch at a time; a failure stops the rest. Whatever committed is
      // still invalidated and audited before the failure is reported.
      const flip = await writeInIdBatches<string, { id: string; name: string }>(
        toArchive.map((c) => c.id),
        (batch) =>
          ctx.supabase
            .from('inventory_items')
            .update({ status: 'archived' })
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .eq('status', 'active') // race guard
            .select('id, name'),
      );
      // Unconditional: an errored response does not prove nothing committed.
      // cancelPoImportAction and the v1 cancel route revalidated only the
      // import pages, so these rows stayed in the cached views.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'po_import.cancel');
      // Batched INSERTs (auditMany), not one awaited request per item.
      await auditMany(
        flip.rows.map((item) => ({
          event: 'inventory.item.archived' as const,
          entityType: 'inventory_item',
          entityId: item.id,
          before: { status: 'active' },
          after: { status: 'archived' },
          extra: { reason: 'po_import_canceled', poImportId: importId, itemName: item.name },
        })),
        this.ctx,
      );
      if (flip.error !== null) return skip('archive', flip.error);
    } catch (e) {
      console.warn(
        '[po-import cancel] archive created items failed',
        e instanceof Error ? e.message : e,
      );
    }
  }
}

/** A resolved search: the `.or()` filter, and whether it had to drop matches. */
interface ResolvedSearch {
  filter: string | null;
  capped: boolean;
}

/**
 * Take ids from several lists in turns (one from each, round and round)
 * while their encoded cost (`encodedInValueLength + 3` for the `%2C`
 * separator) fits `budget`. Returns what was taken per list and whether
 * anything was left behind. Exported for the URL-length test.
 */
export function takeInTurns(
  lists: readonly string[][],
  budget: number,
): { taken: string[][]; capped: boolean } {
  const taken = lists.map(() => [] as string[]);
  let spent = 0;
  let full = false;
  for (let i = 0; !full; i += 1) {
    let any = false;
    for (let l = 0; l < lists.length; l += 1) {
      const id = lists[l]?.[i];
      if (id === undefined) continue;
      any = true;
      const cost = encodedInValueLength(id) + 3;
      if (spent + cost > budget) {
        full = true;
        break;
      }
      spent += cost;
      taken[l]?.push(id);
    }
    if (!any) break;
  }
  const capped = lists.some((list, l) => (taken[l]?.length ?? 0) < list.length);
  return { taken, capped };
}

/** Escape ILIKE wildcards so a user's %/_/\ in search is literal (pattern #16). */
function escapeIlike(q: string): string {
  return q.replace(/[\\%_]/g, (m) => `\\${m}`);
}
