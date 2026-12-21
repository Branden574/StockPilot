import {
  can,
  checkPoNumber,
  isUuid,
  lineNeedsMappingConfirmation,
  poImportUploaderLabel,
  resolveOrgTimezone,
  type CharterScopeAssignment,
  type Role,
} from '@stockpilot/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { CutShortNote } from '@/components/cut-short-note';
import { Card } from '@/components/ui/card';
import { Modal } from '@/components/ui/modal';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { Chip } from '@/components/ui/chip';
import { GlassHeading, GlassSheetBackdrop, GlassSubline } from '@/components/ui/glass/parts';
import {
  GLASS_SHEET_CARD,
  glassFieldBox,
  glassFieldInput,
  glassScrim,
} from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_ITEM } from '@/components/ui/glass/screens/item';
import { GLASS_LIST, glassListTitle } from '@/components/ui/glass/screens/list';
import {
  GLASS_ACTION_BAR,
  GLASS_ACTION_BAR_LIFT,
  GLASS_ACTION_BAR_NOTE,
  GLASS_OPS,
  GlassFootBackdrop,
} from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { listWarehouses, type CachedWarehouse } from '@/lib/db-reads';
import { footerReservation } from '@/lib/dynamic-type-layout';
import {
  actionsForStatus,
  buildApproveCharterFields,
  buildLineOverrides,
  createLineIds,
  isSiteLocation,
  lineMatchLabel,
  normalizeExpectedAt,
  ownershipCharterForCreate,
  unmatchedLineIds,
  validateApprove,
  type LineDecision,
  type MatchCandidate,
} from '@/lib/po-import-approve';
import {
  approvePoImport,
  cancelPoImport,
  createItemsFromLines,
  fetchLineMatches,
  parsePoImport,
} from '@/lib/po-imports-api';
import { settleIdBatchRead, type PageResult } from '@/lib/id-batches';
import { readAllLookupPages } from '@/lib/lookup-pages';
import { readItemRefs } from '@/lib/id-reads';
import { scanDroppedNotice } from '@/lib/po-import-scan-dropped';
import {
  PO_IMPORT_LINES_PAGE,
  appendLinePage,
  formatLineCount,
  lineCursor,
  linesCutSentence,
  moreLinesExist,
  showMoreLabel,
} from '@/lib/po-import-lines';
import { readOrgTimeZone } from '@/lib/order-readiness';
import { formatPoImportDate } from '@/lib/org-zone-times';
import { readPoImportUploaders } from '@/lib/po-import-uploaders';
import { nextKnownOrgZone, type KnownOrgZone } from '@/lib/receive-overdue';
import { chartersForNewItem } from '@/lib/new-item-charters';
import { readOwnCharterAssignments } from '@/lib/own-charter-assignments';
import { supabase } from '@/lib/supabase';
import { FONT, SHADOW } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useAuth } from '@/lib/auth-context';
import { useRole } from '@/lib/use-role';
import { useTheme } from '@/lib/use-theme';

// Same partition the PO List screen uses — keep the two in sync.
const STATUS_META: Record<string, { label: string; status: 'ok' | 'warn' | 'crit' | 'default' }> = {
  uploaded: { label: 'UPLOADED', status: 'default' },
  parsing: { label: 'PARSING', status: 'warn' },
  parsed: { label: 'PARSED', status: 'ok' },
  needs_review: { label: 'REVIEW', status: 'warn' },
  approved: { label: 'APPROVED', status: 'ok' },
  failed: { label: 'FAILED', status: 'crit' },
  duplicate: { label: 'DUPLICATE', status: 'crit' },
  canceled: { label: 'CANCELLED', status: 'default' },
};

interface ImportHeader {
  id: string;
  status: string;
  source_type: string;
  file_name: string;
  parse_error: string | null;
  approved_po_id: string | null;
  vendor_id: string | null;
  warehouse_id: string | null;
  created_at: string;
  vendor_name: string | null;
  /** Re-import lineage (mig 0286): the earlier import of this same file whose PO was cancelled. */
  reimported_from_id: string | null;
  /** Set when a LATER import re-used this file (mig 0287) — "no longer the live import". */
  superseded_at: string | null;
  /** Defensive extract of parsed_json's header block (may be entirely null). */
  po_number: string | null;
  /** PO number typed before the scan; wins over po_number (read off the document). */
  entered_po_number: string | null;
  /** The document's PO number failed the check, so it counts as unread. */
  po_number_rejected: boolean;
  po_date: string | null;
  total_amount: number | null;
  /** The sentence for a scan that kept only part of the document; null for every other import. */
  dropped_notice: string | null;
}

interface ImportLine {
  id: string;
  line_number: number;
  line_type: string;
  qty: number | null;
  uom: string | null;
  description: string | null;
  unit_cost: number | null;
  line_total: number | null;
  vendor_item_number: string | null;
  item_id: string | null;
  suggested_item_id: string | null;
  exception_reason: string | null;
  /** Variant attributes read off the document (mig 0301). Null on every
   *  non-sports line, which is every line in an org that has not configured a
   *  Sports subcategory. */
  variant_size: string | null;
  variant_size_system: string | null;
  variant_color: string | null;
  /** TEXT with leading zeroes intact. NEVER shown or labelled as a serial. */
  jersey_number: string | null;
  player_name: string | null;
  group_hint: string | null;
  /** The serial the DOCUMENT printed, or null. Read here so the shared
   *  mapping-confirmation predicate sees the same fields the server does. */
  serial_hint: string | null;
  /** Confidence in the FIELD MAPPING. Below the shared threshold, and only on
   *  a line that carries a sports field mapping, the line is flagged here and
   *  BLOCKS approval — exactly as it does on web. */
  mapping_confidence: number | null;
}

const PO_IMPORT_LINE_COLUMNS = `id, line_number, line_type, qty_ordered_original, uom_original,
           description, unit_cost, line_total, vendor_item_number, item_id,
           suggested_item_id, exception_reason,
           variant_size, variant_size_system, variant_color, jersey_number,
           player_name, group_hint, serial_hint, mapping_confidence`;

function toImportLine(row: unknown): ImportLine {
  const lr = row as Record<string, unknown>;
  return {
    id: lr.id as string,
    line_number: Number(lr.line_number) || 0,
    line_type: (lr.line_type as string) ?? 'unknown',
    qty: lr.qty_ordered_original == null ? null : Number(lr.qty_ordered_original),
    uom: (lr.uom_original as string | null) ?? null,
    description: (lr.description as string | null) ?? null,
    unit_cost: lr.unit_cost == null ? null : Number(lr.unit_cost),
    line_total: lr.line_total == null ? null : Number(lr.line_total),
    vendor_item_number: (lr.vendor_item_number as string | null) ?? null,
    item_id: (lr.item_id as string | null) ?? null,
    suggested_item_id: (lr.suggested_item_id as string | null) ?? null,
    exception_reason: (lr.exception_reason as string | null) ?? null,
    variant_size: (lr.variant_size as string | null) ?? null,
    variant_size_system: (lr.variant_size_system as string | null) ?? null,
    variant_color: (lr.variant_color as string | null) ?? null,
    jersey_number: (lr.jersey_number as string | null) ?? null,
    player_name: (lr.player_name as string | null) ?? null,
    group_hint: (lr.group_hint as string | null) ?? null,
    serial_hint: (lr.serial_hint as string | null) ?? null,
    mapping_confidence: lr.mapping_confidence == null ? null : Number(lr.mapping_confidence),
  };
}

interface ItemRef {
  id: string;
  name: string;
  sku: string;
}

/** One end of a re-import chain (migs 0286/0287) — parity with the web
 *  PoImportLineage type. Linked by import id, never by PO number: cancelling a
 *  purchase order releases its number, so the number is a recognition aid only. */
interface LineageRef {
  id: string;
  fileName: string;
  poNumber: string | null;
  poStatus: string | null;
}

/** parsed_json is untrusted (AI/parser output) — read the header fields defensively. */
function readParsedHeader(raw: unknown): {
  poNumber: string | null;
  /** The document had a PO number the app cannot use (hidden characters, too long). */
  poNumberRejected: boolean;
  enteredPoNumber: string | null;
  poDate: string | null;
  totalAmount: number | null;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { poNumber: null, poNumberRejected: false, enteredPoNumber: null, poDate: null, totalAmount: null };
  }
  const r = raw as Record<string, unknown>;
  // The same check the server applies, so the sheet shows the number it will use.
  const scanned = checkPoNumber(r.poNumber);
  const entered = checkPoNumber(r.enteredPoNumber);
  return {
    poNumber: scanned.ok ? scanned.value : null,
    poNumberRejected: !scanned.ok,
    enteredPoNumber: entered.ok ? entered.value : null,
    poDate: typeof r.poDate === 'string' && r.poDate.trim() ? r.poDate.trim() : null,
    totalAmount:
      typeof r.totalAmount === 'number' && Number.isFinite(r.totalAmount) ? r.totalAmount : null,
  };
}

function money(v: number): string {
  return `$${v.toFixed(2)}`;
}

/** The approve sheet's date field: its label, and its name for VoiceOver. */
const EXPECTED_DATE_LABEL = 'EXPECTED DATE (OPTIONAL · YYYY-MM-DD)';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Native PO-import detail — parity for the web review page at
 * /dashboard/purchase-orders/imports/[id]. READS via Supabase under RLS
 * (org-scoped, same convention as every detail screen); WRITES via the
 * Bearer /api/v1/po-imports/[id]/* routes (po-imports-api.ts), which
 * re-assert 'purchase_orders:manage' server-side — the can() gate here is
 * cosmetic, exactly like the item screen's transfer/restore gates.
 */
export default function PoImportDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { orgId } = useOrg();
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of the iOS-PO board): the scene,
  // Back in the glass nav, the title block, the parsed lines under an iOS
  // heading, the actions on the floating glass bar and Approve on the glass
  // sheet. Every action, gate and word stays.
  const lg = useGlass();
  const insets = useSafeAreaInsets();
  const { role } = useRole();
  const permissions = useEffectivePermissions();

  const isManager = role !== null && ['owner', 'admin', 'manager'].includes(role);
  const canManage =
    isManager ||
    (role !== null && can({ role: role as Role, permissions }, 'purchase_orders:manage'));

  const [header, setHeader] = React.useState<ImportHeader | null>(null);
  // The organization's time zone, read the way the Schedule reads it; until it
  // is read the created date uses the phone's own zone, as it did.
  const [knownZone, setKnownZone] = React.useState<KnownOrgZone | null>(null);
  const zone =
    knownZone !== null && knownZone.orgId === orgId ? resolveOrgTimezone(knownZone.zone) : null;
  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void readOrgTimeZone(supabase, orgId).then((zoneRead) => {
      if (cancelled) return;
      setKnownZone((prev) => nextKnownOrgZone(prev, orgId, zoneRead));
    });
    return () => {
      cancelled = true;
    };
  }, [orgId]);
  const [lines, setLines] = React.useState<ImportLine[]>([]);
  // The import's exact line count (the read below asks for it), and whether
  // lines are left to show. `lines` holds the pages shown so far (F9).
  const [lineTotal, setLineTotal] = React.useState<number | null>(null);
  const [moreLines, setMoreLines] = React.useState(false);
  const [moreBusy, setMoreBusy] = React.useState(false);
  const [moreError, setMoreError] = React.useState<string | null>(null);
  // A load or a pull ends every page read still out (its lines are another read's).
  const linesGen = React.useRef(0);
  const moreBusyRef = React.useRef(false);
  const [itemsById, setItemsById] = React.useState<Record<string, ItemRef>>({});
  // Why the linked/suggested item names did not load (null when they did).
  // The lookup used to ignore its error: matched lines lost their item, and
  // the approve sheet offered a suggestion named only "Suggested item" with a
  // blank SKU, so a PO line could be mapped to an item nobody could identify.
  // While set, Approve is withheld. Set by every load that reaches the lookup.
  const [itemNamesError, setItemNamesError] = React.useState<string | null>(null);
  // Who uploaded it (poImportUploaderLabel): null until the first load reads it.
  const [uploadedBy, setUploadedBy] = React.useState<string | null>(null);
  const [predecessor, setPredecessor] = React.useState<LineageRef | null>(null);
  const [replacement, setReplacement] = React.useState<LineageRef | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionBusy, setActionBusy] = React.useState<'parse' | 'cancel' | null>(null);
  const [approveOpen, setApproveOpen] = React.useState(false);
  // The pinned footer's measured height (null until it lays out): the lines
  // scroll clear of it however tall its notes and buttons grow.
  const [footerHeight, setFooterHeight] = React.useState<number | null>(null);

  /**
   * Re-import lineage (migs 0286/0287) — parity with the web detail page.
   * Skipped entirely unless one of the two columns is set, so a normal import
   * pays nothing; capped at two queries, both org-scoped under RLS. Errors
   * degrade to "no lineage shown": lineage is context, and it must never turn
   * a readable import into an error screen on a phone.
   */
  const loadLineage = React.useCallback(
    async (predId: string | null, isSuperseded: boolean) => {
      if (!id || !orgId || (!predId && !isSuperseded)) {
        setPredecessor(null);
        setReplacement(null);
        return;
      }
      let q = supabase
        .from('po_imports')
        .select('id, file_name, created_at, approved_po_id, reimported_from_id')
        .eq('organization_id', orgId);
      // Only a proven-bare uuid is ever interpolated into a raw PostgREST
      // .or() string — a malformed or-tree is a hard 400.
      const predUsable = predId != null && UUID_RE.test(predId);
      if (predUsable && isSuperseded) q = q.or(`id.eq.${predId},reimported_from_id.eq.${id}`);
      else if (predUsable) q = q.eq('id', predId);
      else q = q.eq('reimported_from_id', id);

      const { data: sib, error } = await q.order('created_at', { ascending: true });
      if (error || !sib) {
        setPredecessor(null);
        setReplacement(null);
        return;
      }
      const rows = sib as Record<string, unknown>[];
      const poIds = Array.from(
        new Set(
          rows
            .map((r) => (r.approved_po_id as string | null) ?? null)
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const poById: Record<string, { po_number: string | null; status: string | null }> = {};
      if (poIds.length > 0) {
        const { data: pos } = await supabase
          .from('purchase_orders')
          .select('id, po_number, status')
          .eq('organization_id', orgId)
          // in-list-bound: the POs of one import's reimport lineage, a handful
          .in('id', poIds);
        for (const p of (pos ?? []) as Record<string, unknown>[]) {
          poById[p.id as string] = {
            po_number: (p.po_number as string | null) ?? null,
            status: (p.status as string | null) ?? null,
          };
        }
      }
      const toRef = (r: Record<string, unknown>): LineageRef => {
        const poId = (r.approved_po_id as string | null) ?? null;
        const po = poId ? poById[poId] : undefined;
        return {
          id: r.id as string,
          fileName: (r.file_name as string) ?? '',
          poNumber: po?.po_number ?? null,
          poStatus: po?.status ?? null,
        };
      };
      const predRow = predId ? rows.find((r) => (r.id as string) === predId) : undefined;
      // Newest successor is the live import for this file.
      const successors = rows.filter(
        (r) => (r.id as string) !== predId && (r.reimported_from_id as string | null) === id,
      );
      const newest = successors.length > 0 ? successors[successors.length - 1] : undefined;
      setPredecessor(predRow ? toRef(predRow) : null);
      setReplacement(newest ? toRef(newest) : null);
    },
    [id, orgId],
  );

  // NOTE: `loadError` starts null, so load() needs no synchronous pre-await
  // reset on mount; refresh() clears it itself before re-invoking load().
  const load = React.useCallback(async () => {
    if (!id || !orgId) return;
    // A link id that is not a uuid (mistyped or cut off; B65) names no
    // import: the not-found sentence at once, with nothing read and no Try
    // again (Postgres refuses it, so a read could only fail).
    if (!isUuid(id)) {
      setHeader(null);
      setLines([]);
      setPredecessor(null);
      setReplacement(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const gen = ++linesGen.current;
    const [{ data: head, error: hErr }, { data: lineRows, error: lErr, count: lineCount }] = await Promise.all([
      supabase
        .from('po_imports')
        .select(
          `id, status, source_type, file_name, parse_error, approved_po_id,
           vendor_id, warehouse_id, created_at, parsed_json, uploaded_by, deleted_users,
           reimported_from_id, superseded_at,
           vendor:suppliers!vendor_id (name)`,
        )
        .eq('organization_id', orgId)
        .eq('id', id)
        .maybeSingle(),
      supabase
        .from('po_import_lines')
        .select(PO_IMPORT_LINE_COLUMNS, { count: 'exact' })
        .eq('po_import_id', id)
        .order('line_number', { ascending: true })
        .limit(PO_IMPORT_LINES_PAGE),
    ]);
    // A newer load began while this one was out: it owns the screen.
    if (gen !== linesGen.current) return;

    if (hErr || lErr) {
      // `||`, not `??`: an empty gateway error body gives an empty message,
      // which would render as a blank screen instead of the failure.
      setLoadError(hErr?.message || lErr?.message || 'Could not load this import.');
      setLoading(false);
      return;
    }
    // Every load that reads cleanly clears the flag (runParse and the cancel
    // path call load() directly, without refresh()'s pre-clear).
    setLoadError(null);
    if (!head) {
      // Not found OR not visible under RLS — same message either way.
      setHeader(null);
      setLines([]);
      setPredecessor(null);
      setReplacement(null);
      setLoading(false);
      return;
    }

    const r = head as Record<string, unknown>;
    const vendorField = r.vendor as { name: string | null } | { name: string | null }[] | null;
    const vendor = Array.isArray(vendorField) ? (vendorField[0] ?? null) : vendorField;
    const parsed = readParsedHeader(r.parsed_json);
    setHeader({
      id: r.id as string,
      status: (r.status as string) ?? 'uploaded',
      source_type: (r.source_type as string) ?? 'pdf',
      file_name: (r.file_name as string) ?? '',
      parse_error: (r.parse_error as string | null) ?? null,
      approved_po_id: (r.approved_po_id as string | null) ?? null,
      vendor_id: (r.vendor_id as string | null) ?? null,
      warehouse_id: (r.warehouse_id as string | null) ?? null,
      created_at: (r.created_at as string) ?? '',
      vendor_name: vendor?.name ?? null,
      reimported_from_id: (r.reimported_from_id as string | null) ?? null,
      superseded_at: (r.superseded_at as string | null) ?? null,
      po_number: parsed.poNumber,
      entered_po_number: parsed.enteredPoNumber,
      po_number_rejected: parsed.poNumberRejected,
      po_date: parsed.poDate,
      total_amount: parsed.totalAmount,
      dropped_notice: scanDroppedNotice(r.source_type as string, r.parsed_json),
    });

    // Who uploaded it (web parity), read beside the lineage rather than after
    // it. A failed lookup is warned about and reads "—"; it never fails the
    // screen.
    const uploaderId = (r.uploaded_by as string | null) ?? null;
    const [uploaders] = await Promise.all([
      readPoImportUploaders(supabase, [uploaderId]),
      loadLineage(
        (r.reimported_from_id as string | null) ?? null,
        (r.superseded_at as string | null) != null,
      ),
    ]);
    // The import's stamp reads "Deleted user" (0393).
    setUploadedBy(poImportUploaderLabel(uploaders, uploaderId, r.deleted_users));

    const flat: ImportLine[] = (lineRows ?? []).map(toImportLine);
    setLines(flat);
    setLineTotal(typeof lineCount === 'number' ? lineCount : null);
    setMoreLines(
      moreLinesExist({
        total: typeof lineCount === 'number' ? lineCount : null,
        shown: flat.length,
        lastPageSize: flat.length,
      }),
    );
    setMoreError(null);

    // Resolve linked + suggested item names, org-scoped and batched: two ids a
    // line over up to 500 lines is up to 1000 ids, far past one `.in()` URL.
    // A failure is shown (and blocks Approve), never an empty map passed off
    // as "no names".
    const refIds = Array.from(
      new Set(
        flat
          .flatMap((l) => [l.item_id, l.suggested_item_id])
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const refs = await settleIdBatchRead(readItemRefs(supabase, orgId, refIds));
    if (refs.ok) {
      setItemsById(refs.value);
      setItemNamesError(null);
    } else {
      console.warn('po import item names', refs.message);
      setItemsById({});
      setItemNamesError(refs.message);
    }
    setLoading(false);
  }, [id, orgId, loadLineage]);

  // Show more: the next page of lines, after the last line shown (by line
  // number, so no line repeats or is skipped), and the names of its items.
  const showMoreLines = React.useCallback(async () => {
    if (!id || !orgId || moreBusyRef.current) return;
    const gen = linesGen.current;
    const after = lineCursor(lines);
    moreBusyRef.current = true;
    setMoreBusy(true);
    setMoreError(null);
    try {
      let query = supabase
        .from('po_import_lines')
        .select(PO_IMPORT_LINE_COLUMNS)
        .eq('po_import_id', id);
      if (after !== null) query = query.gt('line_number', after);
      const { data, error } = await query
        .order('line_number', { ascending: true })
        .limit(PO_IMPORT_LINES_PAGE);
      if (gen !== linesGen.current) return;
      if (error) {
        setMoreError(error.message || 'Could not load more lines.');
        return;
      }
      const page = (data ?? []).map(toImportLine);
      const next = appendLinePage(lines, page);
      const refIds = Array.from(
        new Set(
          page
            .flatMap((l) => [l.item_id, l.suggested_item_id])
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const refs = await settleIdBatchRead(readItemRefs(supabase, orgId, refIds));
      if (gen !== linesGen.current) return;
      if (refs.ok) {
        setItemsById((prev) => ({ ...prev, ...refs.value }));
      } else {
        console.warn('po import item names', refs.message);
        setItemNamesError(refs.message);
      }
      setLines(next);
      setMoreLines(moreLinesExist({ total: lineTotal, shown: next.length, lastPageSize: page.length }));
    } catch (e) {
      if (gen === linesGen.current) {
        setMoreError(e instanceof Error && e.message ? e.message : 'Could not load more lines.');
      }
    } finally {
      moreBusyRef.current = false;
      setMoreBusy(false);
    }
  }, [id, orgId, lines, lineTotal]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: a link id that is not a uuid sets the not-found state at once (no read); every other set is post-await; the effect synchronizes with the server
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    setLoadError(null);
    await load();
    setRefreshing(false);
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(drawer)/po-imports' as never);
  };

  // Approve checks every line against its item; lines not shown yet cannot be
  // checked here, so Approve waits for them (the server approves ALL the
  // import's lines, up to the database's 1,000-row read).
  const everyLineShown = !moreLines;
  const actions =
    header && canManage
      ? actionsForStatus(header.status).filter((a) => a !== 'approve' || everyLineShown)
      : [];
  const approveWaits =
    header && canManage && !everyLineShown && actionsForStatus(header.status).includes('approve');
  const cutSentence = linesCutSentence(lines.length, lineTotal);
  const unmatched = React.useMemo(() => unmatchedLineIds(lines), [lines]);
  // Stable identity: this is a dep of ApproveSheet's load effect — an inline
  // `.filter()` would be a NEW array every parent render, and any context
  // re-render while the sheet is open (theme/permission refresh) would reset
  // the in-progress approve form and refetch suggestions (review finding).
  const unmatchedLines = React.useMemo(
    () => lines.filter((l) => unmatched.includes(l.id)),
    [lines, unmatched],
  );

  // Fallback total when the parser didn't extract one: sum of line totals.
  const lineTotalSum = React.useMemo(() => {
    let sum = 0;
    let any = false;
    // Only over every line: a sum of the lines shown so far is not the total.
    if (moreLines) return null;
    for (const l of lines) {
      if (l.line_total != null && Number.isFinite(l.line_total)) {
        sum += l.line_total;
        any = true;
      }
    }
    return any ? sum : null;
  }, [lines, moreLines]);

  async function runParse() {
    if (!header || actionBusy) return;
    setActionBusy('parse');
    setActionError(null);
    try {
      await parsePoImport(header.id);
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not re-parse this import.');
    } finally {
      setActionBusy(null);
    }
  }

  function confirmCancel() {
    if (!header || actionBusy) return;
    Alert.alert(
      'Cancel this import?',
      'The import is discarded and any items it auto-created (still unused) are archived. This cannot be undone.',
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Cancel import',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setActionBusy('cancel');
              setActionError(null);
              try {
                await cancelPoImport(header.id);
                await load();
              } catch (e) {
                setActionError(e instanceof Error ? e.message : 'Could not cancel this import.');
              } finally {
                setActionBusy(null);
              }
            })();
          },
        },
      ],
    );
  }

  function handleApproved(poId: string) {
    setApproveOpen(false);
    Alert.alert('Approved', 'Purchase order created — it now expects receiving.', [
      {
        text: 'View PO',
        onPress: () => router.replace({ pathname: '/po/[id]', params: { id: poId } }),
      },
    ]);
  }

  const meta = header
    ? (STATUS_META[header.status] ?? {
        label: header.status.toUpperCase(),
        status: 'default' as const,
      })
    : null;

  return (
    <View style={{ flex: 1, backgroundColor: lg ? 'transparent' : c.paper }}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        {/* The back chip's 44pt frame (IconChip minTap) is 3pt wider than the
            38pt chip on every side, so the bar takes 3pt off each padding
            (12, 8, 4): the chip and the title sit where they did. */}
        <View
          style={
            lg
              ? GLASS_LIST.nav
              : {
                  paddingHorizontal: 9,
                  paddingTop: 5,
                  paddingBottom: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                }
          }
        >
          <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
        </View>
        <View
          style={
            lg
              ? [{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 }, GLASS_OPS.recordHead]
              : { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 4 }
          }
        >
          {/* Liquid Glass: the record head (iOS-Item): the title at 26/31 with
              no emphasis and no full stop, the eyebrow's words under it. */}
          {lg ? null : <Eyebrow>PROCUREMENT · PO IMPORT</Eyebrow>}
          <Display
            size={lg ? 26 : 28}
            style={lg ? GLASS_ITEM.name : { marginTop: 10 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            {lg ? glassListTitle('Review', 'import.') : 'Review '}
            {lg ? null : <Em>import.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Procurement · PO import</GlassSubline> : null}
        </View>
      </SafeAreaView>

      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={c.ink} />
        </View>
      ) : !header ? (
        // A first read that failed says why and offers another read, as the
        // receive screen does (it said the error with no way to load again
        // but going back); an import that is not there says so.
        <View style={{ padding: 24, alignItems: 'center', gap: 14 }}>
          <Body muted style={{ textAlign: 'center' }} accessibilityRole="alert">
            {loadError ?? 'This import was not found, or you no longer have access to it.'}
          </Body>
          {loadError !== null ? (
            <Button
              variant="outline"
              onPress={() => {
                setLoading(true);
                setLoadError(null);
                void load();
              }}
            >
              Try again
            </Button>
          ) : null}
        </View>
      ) : (
        <>
          <ScrollView
            contentContainerStyle={{
              paddingHorizontal: lg ? 16 : 20,
              paddingTop: 12,
              // The footer's own height, measured, with 160 as the floor: an
              // error and the approve note above the buttons made it taller
              // than the fixed 160, and the last parsed line sat under it.
              // Liquid Glass: plus the floating bar's lift.
              paddingBottom: lg
                ? footerReservation(actions.length > 0 ? footerHeight : null, 160) +
                  GLASS_ACTION_BAR_LIFT
                : footerReservation(actions.length > 0 ? footerHeight : null, 160),
              gap: 10,
            }}
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.ink} />
            }
          >
            {loadError !== null ? (
              // A refresh that failed while an earlier load is on screen: say
              // so, rather than leave the older copy looking current.
              <Body size={12} color={c.warnText} accessibilityRole="alert">
                Could not refresh this import: {loadError}. Pull down to try again.
              </Body>
            ) : null}
            <Card padding={14}>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Mono size={9.5} tracking={0.2} upper color={c.ink3}>
                    — {header.source_type}
                  </Mono>
                  <Body size={15} color={c.ink} style={{ marginTop: 6, fontFamily: FONT.display }}>
                    {header.entered_po_number ?? header.po_number ?? header.file_name}
                  </Body>
                  <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                    {header.vendor_name ? `${header.vendor_name} · ` : ''}
                    {header.created_at
                      ? formatPoImportDate(new Date(header.created_at), zone)
                      : ''}
                  </Mono>
                  {uploadedBy !== null ? (
                    <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
                      Uploaded by {uploadedBy}
                    </Mono>
                  ) : null}
                </View>
                {meta ? (
                  meta.status === 'default' ? (
                    <Pill>{meta.label}</Pill>
                  ) : (
                    <Pill status={meta.status}>{meta.label}</Pill>
                  )
                ) : null}
              </View>

              <View style={{ flexDirection: 'row', gap: 18, marginTop: 12 }}>
                <HeaderStat label="LINES" value={formatLineCount(lineTotal ?? lines.length)} />
                <HeaderStat label="PO DATE" value={header.po_date ?? '—'} />
                <HeaderStat
                  label="TOTAL"
                  value={
                    header.total_amount != null
                      ? money(header.total_amount)
                      : lineTotalSum != null
                        ? money(lineTotalSum)
                        : '—'
                  }
                />
              </View>

              {header.parse_error ? (
                <Mono size={11.5} color={c.critText} style={{ marginTop: 10, lineHeight: 16 }}>
                  {header.parse_error}
                </Mono>
              ) : null}
            </Card>

            {/* Re-import lineage — placed directly under the header card so a
                stale import is flagged before the user starts reading lines.
                Both can show at once: an import mid-chain is simultaneously a
                redo and itself superseded. */}
            {replacement ? (
              <Card padding={14}>
                <Mono size={9.5} tracking={0.2} upper color={c.warnText}>
                  — SUPERSEDED
                </Mono>
                <Body size={13} color={c.ink} style={{ marginTop: 6 }}>
                  Replaced by a later import of this file.
                </Body>
                {/* Lineage resolves ONE hop (reimported_from_id = this id), so
                    on a chain of three or more the import linked below is
                    itself superseded — it cannot be called "the live one". Web
                    carries the identical wording. */}
                <Body muted size={12} style={{ marginTop: 4 }}>
                  Open the newer import to see where it stands — if it was replaced in turn, it says
                  so too. This import and the purchase order it created are kept unchanged for the
                  record.
                </Body>
                <Button
                  block
                  variant="outline"
                  style={{ marginTop: 10 }}
                  onPress={() =>
                    router.push({ pathname: '/po-import/[id]', params: { id: replacement.id } })
                  }
                >
                  Open the newer import
                </Button>
              </Card>
            ) : header.superseded_at ? (
              // Stamped, but the successor row is gone or not visible under
              // RLS. State the fact rather than offer a link that would fail.
              <Card padding={14}>
                <Mono size={9.5} tracking={0.2} upper color={c.warnText}>
                  — SUPERSEDED
                </Mono>
                <Body muted size={12} style={{ marginTop: 6 }}>
                  This file was imported again later, so this is no longer the live import for it.
                </Body>
              </Card>
            ) : null}

            {predecessor ? (
              <Card padding={14}>
                <Mono size={9.5} tracking={0.2} upper color={c.ink3}>
                  — RE-IMPORT
                </Mono>
                <Body size={13} color={c.ink} style={{ marginTop: 6 }}>
                  {predecessor.poStatus === 'cancelled' && predecessor.poNumber
                    ? `Re-import of ${predecessor.poNumber}, which was cancelled.`
                    : 'This file was imported once before.'}
                </Body>
                <Body muted size={12} style={{ marginTop: 4 }}>
                  The earlier import of {predecessor.fileName} is kept for the record.
                </Body>
                <Button
                  block
                  variant="outline"
                  style={{ marginTop: 10 }}
                  onPress={() =>
                    router.push({ pathname: '/po-import/[id]', params: { id: predecessor.id } })
                  }
                >
                  View the earlier import
                </Button>
              </Card>
            ) : null}

            {header.status === 'approved' && header.approved_po_id ? (
              <Button
                block
                variant="outline"
                onPress={() =>
                  router.push({ pathname: '/po/[id]', params: { id: header.approved_po_id! } })
                }
              >
                View created PO
              </Button>
            ) : null}

            {header.dropped_notice ? (
              <Body size={12.5} color={c.warnText} accessibilityRole="alert">
                {header.dropped_notice}
              </Body>
            ) : null}

            <View style={{ marginTop: 8 }}>
              {lg ? <GlassHeading>Parsed lines</GlassHeading> : <Eyebrow>PARSED LINES</Eyebrow>}
            </View>
            {itemNamesError !== null ? (
              <Body size={12} color={c.warnText}>
                Item names did not load. Pull down to try again.
              </Body>
            ) : null}
            {lines.length === 0 ? (
              <Body muted size={13} style={{ marginTop: 4 }}>
                {header.status === 'uploaded' || header.status === 'parsing'
                  ? 'No lines yet — parse the file to extract them.'
                  : 'No lines were extracted from this file.'}
              </Body>
            ) : (
              <>
                {lines.map((l) => (
                  <LineCard
                    key={l.id}
                    line={l}
                    itemsById={itemsById}
                    namesFailed={itemNamesError !== null}
                  />
                ))}
                {cutSentence ? <CutShortNote line={cutSentence} /> : null}
                {approveWaits ? (
                  <Body size={12} color={c.warnText}>
                    Approve appears once every line is shown, so every line can be checked against its
                    item.
                  </Body>
                ) : null}
                {moreError ? (
                  <Body size={12} color={c.warnText}>
                    Could not load more lines. {moreError}
                  </Body>
                ) : null}
                {moreLines ? (
                  <Button
                    block
                    variant="outline"
                    disabled={moreBusy}
                    onPress={() => void showMoreLines()}
                  >
                    {moreBusy ? 'Loading lines…' : showMoreLabel(lines.length, lineTotal)}
                  </Button>
                ) : null}
              </>
            )}
          </ScrollView>

          {actions.length > 0 ? (
            <View
              onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
              style={[
                {
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: 0,
                  paddingHorizontal: 20,
                  paddingTop: 12,
                  // Clear of the home indicator on a phone that has one.
                  paddingBottom: Math.max(28, insets.bottom),
                  backgroundColor: c.paper,
                  borderTopWidth: 1,
                  borderTopColor: c.hair,
                  gap: 8,
                },
                // Liquid Glass: the floating glass action bar.
                lg && GLASS_ACTION_BAR,
              ]}
            >
              {lg ? <GlassFootBackdrop /> : null}
              {actionError ? (
                <Mono
                  size={11.5}
                  color={c.critText}
                  style={lg ? [{ lineHeight: 16 }, GLASS_ACTION_BAR_NOTE] : { lineHeight: 16 }}
                >
                  {actionError}
                </Mono>
              ) : null}
              {actions.includes('approve') && itemNamesError !== null ? (
                <Mono
                  size={11.5}
                  color={c.warnText}
                  style={lg ? [{ lineHeight: 16 }, GLASS_ACTION_BAR_NOTE] : { lineHeight: 16 }}
                >
                  Approve is unavailable until item names load, so every line can be checked against
                  its item. Pull down to try again.
                </Mono>
              ) : null}
              {/* One full-width button under the other at every text size:
                  side by side, "Cancel import" lost its words to an ellipsis
                  from the larger text sizes, and on a small phone at the
                  default one. Same order, same actions. Cancel import is the
                  refusal-red words (it discards the import); Parse file or
                  Approve… is the one ink button. */}
              {actions.includes('cancel') ? (
                <Button
                  block
                  variant="destructive"
                  disabled={actionBusy !== null}
                  onPress={confirmCancel}
                >
                  {actionBusy === 'cancel' ? 'Cancelling…' : 'Cancel import'}
                </Button>
              ) : null}
              {actions.includes('parse') ? (
                <Button block disabled={actionBusy !== null} onPress={() => void runParse()}>
                  {actionBusy === 'parse'
                    ? 'Parsing…'
                    : header.status === 'failed'
                      ? 'Retry parse'
                      : 'Parse file'}
                </Button>
              ) : null}
              {actions.includes('approve') ? (
                <Button
                  block
                  disabled={actionBusy !== null || itemNamesError !== null}
                  onPress={() => {
                    if (itemNamesError !== null) return;
                    setActionError(null);
                    setApproveOpen(true);
                  }}
                >
                  Approve…
                </Button>
              ) : null}
            </View>
          ) : null}

          {orgId ? (
            <ApproveSheet
              visible={approveOpen}
              importId={header.id}
              orgId={orgId}
              defaultWarehouseId={header.warehouse_id}
              defaultVendorId={header.vendor_id}
              defaultPoNumber={header.entered_po_number ?? header.po_number}
              scannedPoNumber={header.po_number}
              enteredPoNumber={header.entered_po_number}
              scannedPoNumberRejected={header.po_number_rejected}
              unmatchedLines={unmatchedLines}
              itemsById={itemsById}
              namesFailed={itemNamesError !== null}
              onClose={() => setApproveOpen(false)}
              onApproved={handleApproved}
            />
          ) : null}
        </>
      )}
    </View>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  // Module scope, not inside ApproveSheet: components created during render
  // get a new identity every render and remount their subtree (compiler rule
  // react-hooks/static-components).
  const { c } = useTheme();
  // Muted ink (ink3): the label names the field, so it is information (the
  // faint ink4 held it under AA).
  return (
    <Mono size={10} tracking={0.12} upper color={c.ink3}>
      {children}
    </Mono>
  );
}

function HeaderStat({ label, value }: { label: string; value: string }) {
  const { c } = useTheme();
  return (
    <View>
      <Mono size={9.5} tracking={0.12} upper color={c.ink3}>
        {label}
      </Mono>
      <Body size={14} color={c.ink} style={{ marginTop: 3, fontFamily: FONT.display }}>
        {value}
      </Body>
    </View>
  );
}

function LineCard({
  line,
  itemsById,
  namesFailed,
}: {
  line: ImportLine;
  itemsById: Record<string, ItemRef>;
  namesFailed: boolean;
}) {
  const { c } = useTheme();
  const isInventory = line.line_type === 'inventory';
  // What the DOCUMENT said about this variant. The uniform number is prefixed
  // with '#' and never labelled a serial — the requirements forbid that field
  // ever reading as one.
  const variantText = [
    line.jersey_number ? `#${line.jersey_number}` : null,
    line.variant_size
      ? [line.variant_size, line.variant_size_system].filter(Boolean).join(' ')
      : null,
    line.variant_color,
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' · ');
  // ONE predicate with the web review table and with approve(): a bare
  // confidence test flagged every AI-scanned non-sports line here too.
  const needsMapping = lineNeedsMappingConfirmation(line);
  // Linked item, else suggestion, else exception. A linked line whose name
  // did not load still says it is linked (lineMatchLabel).
  const match = lineMatchLabel(line, itemsById, namesFailed);

  const qtyText = line.qty != null && Number.isFinite(line.qty) ? String(line.qty) : '—';
  const costText =
    line.unit_cost != null && Number.isFinite(line.unit_cost) ? money(line.unit_cost) : '—';
  const totalText =
    line.line_total != null && Number.isFinite(line.line_total) ? money(line.line_total) : null;

  return (
    <Card padding={14}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 12,
        }}
      >
        <View style={{ flex: 1, minWidth: 0 }}>
          <Mono size={9.5} tracking={0.12} upper color={c.ink3}>
            LINE {line.line_number}
            {!isInventory ? ` · ${line.line_type}` : ''}
          </Mono>
          <Body size={14} color={c.ink} style={{ marginTop: 5 }} numberOfLines={3}>
            {line.description?.trim() || 'No description'}
          </Body>
          <Mono size={11} tracking={0.02} color={c.ink3} style={{ marginTop: 4 }}>
            {qtyText}
            {line.uom ? ` ${line.uom}` : ''} × {costText}
            {totalText ? ` · ${totalText}` : ''}
            {line.vendor_item_number ? ` · #${line.vendor_item_number}` : ''}
          </Mono>
          {variantText ? (
            <Mono size={11} tracking={0.02} color={c.ink3} style={{ marginTop: 4 }}>
              {variantText}
            </Mono>
          ) : null}
          {needsMapping ? (
            // Parity with the web review table: a line the extractor could not
            // map confidently is never silently treated as fine. Confirming the
            // meaning is a web-review action, so say so rather than offering a
            // control that is not here.
            <Mono size={10.5} tracking={0.04} upper color={c.warnText} style={{ marginTop: 6 }}>
              Confirm column mapping in web review
            </Mono>
          ) : null}
          {isInventory && match.kind !== 'none' ? (
            // A linked item reads stronger (ink2) than a suggestion (ink3);
            // both are information, so neither is the faint ink4 any more.
            <Mono
              size={11}
              color={match.kind === 'matched' ? c.ink2 : c.ink3}
              style={{ marginTop: 6 }}
            >
              {match.text}
            </Mono>
          ) : null}
        </View>
        {isInventory ? (
          line.item_id ? (
            <Pill status="ok">MATCHED</Pill>
          ) : (
            <Pill status="warn">UNMATCHED</Pill>
          )
        ) : (
          <Pill>{line.line_type.toUpperCase()}</Pill>
        )}
      </View>
    </Card>
  );
}

// ── Approve sheet ───────────────────────────────────────────────────────────

interface PickerOption {
  id: string;
  name: string;
}

interface SiteLocationRow extends PickerOption {
  type: string | null;
  kind: string | null;
  warehouse_id: string | null;
}

/**
 * Bottom-sheet approve flow (MoveStockModal conventions). Collects the
 * REQUIRED warehouse / vendor / destination location (sites-only, scoped to
 * the chosen warehouse — approve's resolveDestinationLocation rejects any
 * location outside it), the optional item-OWNERSHIP charter, the optional
 * BILL-TO charter (billing metadata only) + expected date, then a
 * decision for every UNMATCHED inventory line (use a suggested existing item /
 * create a new one / skip). Submission batches the create decisions through
 * create-items first, then approves with the built lineOverrides.
 */
function ApproveSheet({
  visible,
  importId,
  orgId,
  defaultWarehouseId,
  defaultVendorId,
  defaultPoNumber,
  scannedPoNumber,
  enteredPoNumber,
  scannedPoNumberRejected,
  unmatchedLines,
  itemsById,
  namesFailed,
  onClose,
  onApproved,
}: {
  visible: boolean;
  importId: string;
  orgId: string;
  defaultWarehouseId: string | null;
  defaultVendorId: string | null;
  /** The PO number the purchase order will get: typed before the scan, else read off the document. */
  defaultPoNumber: string | null;
  scannedPoNumber: string | null;
  enteredPoNumber: string | null;
  scannedPoNumberRejected: boolean;
  unmatchedLines: ImportLine[];
  itemsById: Record<string, ItemRef>;
  /** The item-name lookup failed: approving is refused (see the screen). */
  namesFailed: boolean;
  onClose: () => void;
  onApproved: (poId: string) => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Reset-by-remount: keying the content on the open/closed flip gives
          every open a fresh draft (warehouse/vendor defaults, cleared
          decisions, cleared errors) — the reset the old visible-effect
          performed; the content's own effect re-fetches the pickers. */}
      <ApproveSheetContent
        key={String(visible)}
        visible={visible}
        importId={importId}
        orgId={orgId}
        defaultWarehouseId={defaultWarehouseId}
        defaultVendorId={defaultVendorId}
        defaultPoNumber={defaultPoNumber}
        scannedPoNumber={scannedPoNumber}
        enteredPoNumber={enteredPoNumber}
        scannedPoNumberRejected={scannedPoNumberRejected}
        unmatchedLines={unmatchedLines}
        itemsById={itemsById}
        namesFailed={namesFailed}
        onClose={onClose}
        onApproved={onApproved}
      />
    </Modal>
  );
}

function ApproveSheetContent({
  visible,
  importId,
  orgId,
  defaultWarehouseId,
  defaultVendorId,
  defaultPoNumber,
  scannedPoNumber,
  enteredPoNumber,
  scannedPoNumberRejected,
  unmatchedLines,
  itemsById,
  namesFailed,
  onClose,
  onApproved,
}: {
  visible: boolean;
  importId: string;
  orgId: string;
  defaultWarehouseId: string | null;
  defaultVendorId: string | null;
  /** The PO number the purchase order will get: typed before the scan, else read off the document. */
  defaultPoNumber: string | null;
  scannedPoNumber: string | null;
  enteredPoNumber: string | null;
  scannedPoNumberRejected: boolean;
  unmatchedLines: ImportLine[];
  itemsById: Record<string, ItemRef>;
  /** The item-name lookup failed: approving is refused (see the screen). */
  namesFailed: boolean;
  onClose: () => void;
  onApproved: (poId: string) => void;
}) {
  const { c, mode } = useTheme();
  // Liquid Glass: the glass sheet over the --scrim tint, the grabber in
  // --ios-sep and the date as a glass field.
  const lg = useGlass();
  const [loading, setLoading] = React.useState(true);
  const [warehouses, setWarehouses] = React.useState<CachedWarehouse[]>([]);
  const [vendors, setVendors] = React.useState<PickerOption[]>([]);
  const [charters, setCharters] = React.useState<PickerOption[]>([]);
  const [siteLocations, setSiteLocations] = React.useState<SiteLocationRow[]>([]);
  const [suggestions, setSuggestions] = React.useState<Record<string, MatchCandidate[]>>({});
  const [suggestionsNote, setSuggestionsNote] = React.useState<string | null>(null);
  // The vendor, charter or location choices did not load. Each read used to
  // ignore its error, so a failure read as "No suppliers yet", "No charters
  // configured" (the PO then billed Generic) or "No site locations". While
  // set, the choices are withheld and Approve is refused; the sheet re-reads
  // every time it opens.
  const [pickersError, setPickersError] = React.useState<string | null>(null);

  // Initial values are what the pre-remount-keying visible-effect used to
  // reset each field to on open: the header's warehouse/vendor as defaults,
  // everything else cleared.
  const [warehouseId, setWarehouseId] = React.useState<string | null>(defaultWarehouseId);
  const [vendorId, setVendorId] = React.useState<string | null>(defaultVendorId);
  const [locationId, setLocationId] = React.useState<string | null>(null);
  // TWO independent charters. Until 2026-07-22 this screen had ONE state,
  // labelled "BILL-TO CHARTER", wired into BOTH create-items (ownership) and
  // approve (billing) — so on mobile the billing field literally WAS the
  // ownership field. They are now separate and neither defaults from the other.
  //
  // itemCharterId is tri-state, matching approvePoImportSchema.itemCharterId:
  // undefined = keep every item's current charter (the default — approve()
  // touches no ownership), null = explicitly Generic, uuid = that charter.
  const [pickedItemCharterId, setItemCharterId] = React.useState<string | null | undefined>(
    undefined,
  );
  const [billToCharterId, setBillToCharterId] = React.useState<string | null>(null);
  // The ownership list offers only the charters this member may save items
  // under in the chosen warehouse (chartersForNewItem). The bill-to list below
  // is billing only and writes no item, so it keeps every charter.
  const { user: signedInUser } = useAuth();
  const { role: memberRole } = useRole();
  const signedInUserId = signedInUser?.id ?? null;
  const [ownAssignments, setOwnAssignments] = React.useState<CharterScopeAssignment[] | null>(null);
  React.useEffect(() => {
    if (!visible || !signedInUserId) return;
    let cancelled = false;
    void readOwnCharterAssignments(supabase, signedInUserId).then((rows) => {
      if (!cancelled) setOwnAssignments(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, signedInUserId]);
  const itemCharters = React.useMemo(
    () =>
      chartersForNewItem({ charters, role: memberRole, assignments: ownAssignments, warehouseId }),
    [charters, memberRole, ownAssignments, warehouseId],
  );
  // A warehouse change that leaves the picked charter unoffered goes back to
  // "Keep as-is" (no ownership change): what the list shows and what is sent
  // is this one value, never a charter the list does not offer.
  const itemCharterId =
    pickedItemCharterId && !itemCharters.some((ch) => ch.id === pickedItemCharterId)
      ? undefined
      : pickedItemCharterId;
  const [expectedAtText, setExpectedAtText] = React.useState('');
  // The PO number the purchase order gets. Empty means a generated number.
  const [poNumberText, setPoNumberText] = React.useState(defaultPoNumber ?? '');
  // The date box has focus: its border deepens to ink, as the shared Field's.
  const [dateFocused, setDateFocused] = React.useState(false);
  const [poNumberFocused, setPoNumberFocused] = React.useState(false);
  const [decisions, setDecisions] = React.useState<Record<string, LineDecision>>({});

  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Synchronous re-entry guard (double-tap can't fire two approves before the
  // disabled state re-renders) — same pattern as the PO receive screen.
  const submittingRef = React.useRef(false);

  React.useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const [whs, vendorsRes, chartersRes, locationsRes] = await Promise.all([
        listWarehouses(),
        readAllLookupPages<PickerOption>(
          (from, to) =>
            supabase
              .from('suppliers')
              .select('id, name')
              .eq('organization_id', orgId)
              .is('deleted_at', null)
              .order('name', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to) as PromiseLike<PageResult<PickerOption>>,
        ),
        readAllLookupPages<PickerOption>(
          (from, to) =>
            supabase
              .from('charters')
              .select('id, name')
              .eq('organization_id', orgId)
              .order('name', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to) as PromiseLike<PageResult<PickerOption>>,
        ),
        supabase
          .from('locations')
          .select('id, name, type, kind, warehouse_id')
          .eq('organization_id', orgId)
          .is('deleted_at', null)
          .order('name', { ascending: true }),
      ]);
      if (cancelled) return;
      const pickerFailure =
        vendorsRes.error?.message ?? chartersRes.error?.message ?? locationsRes.error?.message ?? null;
      setPickersError(pickerFailure);
      setWarehouses(whs);
      // Keep the header's warehouse when it exists, else default to the only/first.
      setWarehouseId((cur) => cur ?? (whs.length === 1 ? (whs[0]?.id ?? null) : null));
      setVendors((vendorsRes.data ?? []) as PickerOption[]);
      setCharters((chartersRes.data ?? []) as PickerOption[]);
      setSiteLocations(
        ((locationsRes.data ?? []) as SiteLocationRow[]).filter((l) => isSiteLocation(l)),
      );
      setLoading(false);

      // Suggestions load AFTER the pickers render — a slow/failed fetch only
      // degrades the "use existing" chips, never blocks the sheet.
      if (unmatchedLines.length > 0) {
        try {
          const matches = await fetchLineMatches(
            importId,
            unmatchedLines.map((l) => l.id),
          );
          if (!cancelled) setSuggestions(matches);
        } catch (e) {
          if (!cancelled) {
            setSuggestions({});
            setSuggestionsNote(
              e instanceof Error
                ? `Suggestions unavailable — ${e.message}`
                : 'Suggestions unavailable.',
            );
          }
        }
      } else {
        setSuggestions({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, importId, orgId, defaultWarehouseId, defaultVendorId, unmatchedLines]);

  // Destination must live inside the chosen warehouse (server-enforced).
  const locationChoices = React.useMemo(
    () => siteLocations.filter((l) => !warehouseId || l.warehouse_id === warehouseId),
    [siteLocations, warehouseId],
  );

  function pickWarehouse(id: string) {
    setWarehouseId(id);
    // A location from another warehouse would be rejected server-side — clear it.
    setLocationId((cur) => {
      if (!cur) return cur;
      const still = siteLocations.find((l) => l.id === cur);
      return still && still.warehouse_id === id ? cur : null;
    });
  }

  /** Candidates for one line: server matches + the line's own advisory suggestion. */
  function candidatesFor(line: ImportLine): MatchCandidate[] {
    const fromServer = suggestions[line.id] ?? [];
    const merged: MatchCandidate[] = [...fromServer];
    if (line.suggested_item_id && !merged.some((m) => m.id === line.suggested_item_id)) {
      const ref = itemsById[line.suggested_item_id];
      merged.push({
        id: line.suggested_item_id,
        name: ref?.name ?? 'Suggested item',
        sku: ref?.sku ?? '',
        barcode: null,
        quantityOnHand: 0,
        matchType: 'barcode',
      });
    }
    return merged;
  }

  const unmatchedIds = React.useMemo(() => unmatchedLines.map((l) => l.id), [unmatchedLines]);
  const validation = validateApprove(
    { warehouseId, vendorId, locationId },
    unmatchedIds,
    decisions,
  );
  const expected = normalizeExpectedAt(expectedAtText);
  // Never approve while the item names did not load: a candidate would be
  // an item nobody on this screen can identify.
  // Nor while the vendor, charter or location choices did not load.
  const canSubmit =
    validation.ok &&
    expected.ok &&
    !submitting &&
    !loading &&
    !namesFailed &&
    pickersError === null;

  const charterDraft = { billToCharterId, itemCharterId };

  async function submit() {
    if (!canSubmit || !validation.ok || !expected.ok) return;
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      // 1) Batch-create items for every "create" decision. The server maps
      //    those lines to the new items, so approve sees them resolved.
      const toCreate = createLineIds(decisions);
      if (toCreate.length > 0) {
        await createItemsFromLines(importId, {
          lineIds: toCreate,
          vendorId: vendorId!,
          warehouseId,
          // OWNERSHIP. Never billToCharterId.
          charterId: ownershipCharterForCreate(charterDraft),
          locationId: locationId ?? null,
        });
      }
      // 2) Approve with the remaining per-line overrides (use-existing/skip).
      const { poId } = await approvePoImport(importId, {
        warehouseId: warehouseId!,
        vendorId: vendorId!,
        locationId: locationId!,
        // charterId (BILLING) and itemCharterId (OWNERSHIP) — two independent
        // values, and itemCharterId is omitted entirely on "Keep as-is".
        ...buildApproveCharterFields(charterDraft),
        expectedAt: expected.value,
        // Always a string: empty means "generate a number"; an older build that
        // leaves the field out keeps the stored number.
        poNumber: poNumberText.trim(),
        lineOverrides: buildLineOverrides(decisions),
      });
      onApproved(poId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not approve this import.');
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      {/*
       * Backdrop is a SIBLING behind the sheet, not its parent. A Pressable
       * ancestor claims the touch on press-down and beats the ScrollView's
       * pan recogniser, so the parsed-lines list would not scroll until
       * something else took the responder first (focusing a text field).
       * Do not re-nest this card inside the scrim — taps outside still close
       * because the scrim fills the screen behind it. See
       * add-order-items-sheet.tsx for the measured detail.
       *
       * VoiceOver (the sheets' shape, sheet-a11y-structure.test.ts): the
       * container keeps VoiceOver inside the open sheet and its escape scrub
       * closes it; the scrim is its own element, so it says what it does
       * ("Close", a button), and a VoiceOver double-tap on it closes directly
       * rather than landing on the card at the screen's centre.
       */}
      <View
        style={{ flex: 1, justifyContent: 'flex-end' }}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
      >
        <Pressable
          onPress={onClose}
          onAccessibilityTap={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)',
            },
            lg && glassScrim(lg),
          ]}
        />
        <View
          style={[
            {
              backgroundColor: c.card,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              paddingTop: 12,
              paddingBottom: 36,
              paddingHorizontal: 22,
              maxHeight: '90%',
            },
            SHADOW.sheet,
            lg && GLASS_SHEET_CARD,
          ]}
        >
          {lg ? <GlassSheetBackdrop /> : null}
          <View style={{ alignItems: 'center', marginBottom: 18 }}>
            <View
              style={{
                width: 36,
                height: 5,
                borderRadius: 100,
                backgroundColor: lg
                  ? lg.ios.sep
                  : mode === 'dark'
                    ? 'rgba(250,250,247,0.22)'
                    : 'rgba(14,15,13,0.18)',
              }}
            />
          </View>

          <Eyebrow>APPROVE IMPORT</Eyebrow>
          <Display size={24} style={{ marginTop: 10 }} accessibilityRole="header">
            Create the PO
          </Display>

          {loading ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator color={c.ink3} />
            </View>
          ) : pickersError !== null ? (
            <View style={{ marginTop: 18, gap: 6 }}>
              <Body size={13} color={c.warnText}>
                Could not load the vendor, charter and location choices.
              </Body>
              <Mono size={11} color={c.ink3} style={{ lineHeight: 16 }}>
                {pickersError}
              </Mono>
              <Mono size={11} color={c.ink3} style={{ lineHeight: 16 }}>
                Close this sheet and open it again to try again.
              </Mono>
            </View>
          ) : (
            <ScrollView
              style={{ marginTop: 18 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>WAREHOUSE *</FieldLabel>
                {warehouses.length === 0 ? (
                  <Mono size={11} color={c.ink3}>
                    No warehouses — create one on the web first.
                  </Mono>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {warehouses.map((w) => (
                      <Chip
                        key={w.id}
                        label={w.name}
                        active={w.id === warehouseId}
                        onPress={() => pickWarehouse(w.id)}
                      />
                    ))}
                  </View>
                )}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>VENDOR *</FieldLabel>
                {vendors.length === 0 ? (
                  <Mono size={11} color={c.ink3}>
                    No suppliers yet — add the vendor on the web first.
                  </Mono>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {vendors.map((v) => (
                      <Chip
                        key={v.id}
                        label={v.name}
                        active={v.id === vendorId}
                        onPress={() => setVendorId(v.id)}
                      />
                    ))}
                  </View>
                )}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>RECEIVE INTO (SITE) *</FieldLabel>
                {!warehouseId ? (
                  <Mono size={11} color={c.ink3}>
                    Pick a warehouse first.
                  </Mono>
                ) : locationChoices.length === 0 ? (
                  <Mono size={11} color={c.ink3}>
                    No site locations in this warehouse — add one on the web first.
                  </Mono>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {locationChoices.map((l) => (
                      <Chip
                        key={l.id}
                        label={l.name}
                        active={l.id === locationId}
                        onPress={() => setLocationId(l.id)}
                      />
                    ))}
                  </View>
                )}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>CHARTER FOR ITEMS (OWNERSHIP)</FieldLabel>
                <Mono size={11} color={c.ink3}>
                  Who owns the stock. &quot;Keep as-is&quot; changes no item&apos;s charter.
                </Mono>
                {charters.length === 0 ? (
                  <Mono size={11} color={c.ink3}>
                    No charters configured — items stay generic.
                  </Mono>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {/* Default. Distinct from "Generic": this states NO
                        ownership intent, so approve() re-charters nothing. */}
                    <Chip
                      label="Keep as-is"
                      active={itemCharterId === undefined}
                      onPress={() => setItemCharterId(undefined)}
                    />
                    <Chip
                      label="Generic"
                      active={itemCharterId === null}
                      onPress={() => setItemCharterId(null)}
                    />
                    {itemCharters.map((ch) => (
                      <Chip
                        key={ch.id}
                        label={ch.name}
                        active={ch.id === itemCharterId}
                        onPress={() => setItemCharterId(ch.id)}
                      />
                    ))}
                  </View>
                )}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>BILL-TO CHARTER (BILLING ONLY)</FieldLabel>
                <Mono size={11} color={c.ink3}>
                  Printed on the PO document. Does not affect the warehouse, the destination
                  location, item ownership or access.
                </Mono>
                {charters.length === 0 ? (
                  <Mono size={11} color={c.ink3}>
                    No charters configured — the PO stays generic.
                  </Mono>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Chip
                      label="Generic"
                      active={billToCharterId === null}
                      onPress={() => setBillToCharterId(null)}
                    />
                    {charters.map((ch) => (
                      <Chip
                        key={ch.id}
                        label={ch.name}
                        active={ch.id === billToCharterId}
                        onPress={() => setBillToCharterId(ch.id)}
                      />
                    ))}
                  </View>
                )}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>PO NUMBER (EMPTY = GENERATED)</FieldLabel>
                <TextInput
                  value={poNumberText}
                  onChangeText={setPoNumberText}
                  placeholder="Example: ABC-000123"
                  placeholderTextColor={c.ink3}
                  maxLength={64}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  accessibilityLabel="PO number"
                  onFocus={() => setPoNumberFocused(true)}
                  onBlur={() => setPoNumberFocused(false)}
                  style={[
                    {
                      fontFamily: FONT.displayRegular,
                      fontSize: 15,
                      minHeight: 46,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderWidth: 1,
                      borderColor: poNumberFocused ? c.ink : c.hair2,
                      borderRadius: 8,
                      color: c.ink,
                      backgroundColor: c.card,
                    },
                    // Liquid Glass: the glass field, as the date box below.
                    lg && [glassFieldBox(lg, poNumberFocused), glassFieldInput(lg)],
                  ]}
                />
                {scannedPoNumberRejected ? (
                  <Body muted size={12.5}>
                    The number printed on the document could not be used (hidden characters or
                    longer than 64). Type the PO number, or leave this empty to generate one.
                  </Body>
                ) : null}
                {enteredPoNumber && scannedPoNumber && enteredPoNumber !== scannedPoNumber ? (
                  <Body muted size={12.5}>
                    You typed {enteredPoNumber}; the document says {scannedPoNumber}.
                  </Body>
                ) : null}
              </View>

              <View style={{ gap: 6, marginBottom: 16 }}>
                <FieldLabel>{EXPECTED_DATE_LABEL}</FieldLabel>
                {/* The shared Field's box: the card fill and the stronger
                    border, ink on focus, the refusal tone when the date is
                    not one. It grows with the text size (minHeight, no fixed
                    height: the typed date was clipped at the larger sizes),
                    and it is named for VoiceOver, which read only its
                    example date. */}
                <TextInput
                  value={expectedAtText}
                  onChangeText={setExpectedAtText}
                  placeholder="2026-08-01"
                  placeholderTextColor={c.ink3}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="numbers-and-punctuation"
                  accessibilityLabel={EXPECTED_DATE_LABEL}
                  onFocus={() => setDateFocused(true)}
                  onBlur={() => setDateFocused(false)}
                  style={[
                    {
                      fontFamily: FONT.displayRegular,
                      fontSize: 15,
                      minHeight: 46,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      borderWidth: 1,
                      borderColor: !expected.ok ? c.critText : dateFocused ? c.ink : c.hair2,
                      borderRadius: 8,
                      color: c.ink,
                      backgroundColor: c.card,
                    },
                    // Liquid Glass: the glass field, the refusal edge kept.
                    lg && [
                      glassFieldBox(lg, dateFocused),
                      glassFieldInput(lg),
                      !expected.ok && { borderColor: c.critText },
                    ],
                  ]}
                />
                {!expected.ok ? (
                  <Mono size={11} color={c.critText}>
                    Use YYYY-MM-DD (or leave blank).
                  </Mono>
                ) : null}
              </View>

              {unmatchedLines.length > 0 ? (
                <View style={{ gap: 6, marginBottom: 6 }}>
                  <FieldLabel>UNMATCHED LINES *</FieldLabel>
                  <Mono size={11} color={c.ink3} style={{ lineHeight: 16 }}>
                    Decide each line: link an existing item, create a new one, or skip it.
                  </Mono>
                  {suggestionsNote ? (
                    <Mono size={11} color={c.ink3} style={{ lineHeight: 16 }}>
                      {suggestionsNote}
                    </Mono>
                  ) : null}
                  {unmatchedLines.map((l) => {
                    const d = decisions[l.id];
                    const candidates = candidatesFor(l);
                    return (
                      <View
                        key={l.id}
                        style={{
                          borderWidth: 1,
                          borderColor: c.hair,
                          borderRadius: 10,
                          padding: 12,
                          marginTop: 6,
                          gap: 8,
                        }}
                      >
                        <Body size={13} color={c.ink} numberOfLines={2}>
                          {l.description?.trim() || `Line ${l.line_number}`}
                        </Body>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          {candidates.map((cand) => (
                            <Chip
                              key={cand.id}
                              label={`Use · ${cand.name}${cand.sku ? ` (${cand.sku})` : ''}`}
                              active={d?.mode === 'use_existing' && d.itemId === cand.id}
                              onPress={() =>
                                setDecisions((cur) => ({
                                  ...cur,
                                  [l.id]: { mode: 'use_existing', itemId: cand.id },
                                }))
                              }
                            />
                          ))}
                          <Chip
                            label="Create new"
                            active={d?.mode === 'create'}
                            onPress={() =>
                              setDecisions((cur) => ({ ...cur, [l.id]: { mode: 'create' } }))
                            }
                          />
                          <Chip
                            label="Skip"
                            active={d?.mode === 'skip'}
                            onPress={() =>
                              setDecisions((cur) => ({ ...cur, [l.id]: { mode: 'skip' } }))
                            }
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {error ? (
                <Mono size={11.5} color={c.critText} style={{ marginTop: 12, lineHeight: 16 }}>
                  {error}
                </Mono>
              ) : null}
              {!validation.ok && !error ? (
                <Mono size={11} color={c.ink3} style={{ marginTop: 12 }}>
                  {validation.reason}
                </Mono>
              ) : null}
            </ScrollView>
          )}

          {/* One full-width button under the other at every text size (side
              by side, "Approving…" ran out of room at the larger sizes);
              Approve, which commits, is the sheet's one ink button. */}
          <View style={{ gap: 8, marginTop: 18 }}>
            <Button block variant="ghost" onPress={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button block onPress={() => void submit()} disabled={!canSubmit}>
              {submitting ? 'Approving…' : 'Approve'}
            </Button>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
