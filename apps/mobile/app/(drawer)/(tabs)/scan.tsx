import { CameraView, useCameraPermissions } from 'expo-camera';
// `/legacy` is load-bearing: expo-file-system 19 (SDK 54) moved the URI-string
// API (readAsStringAsync, EncodingType) to this subpath. The same names on the
// default export are still typed but THROW at runtime. See
// src/lib/maintenance-upload.ts for the full note.
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { useIsFocused, useRouter, type Href } from 'expo-router';
import { useDrawerStatus } from 'expo-router/drawer';
import { StatusBar } from 'expo-status-bar';
import { Camera, X } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useAnimatedValue,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  formatPlacementLabel,
  getCrateColor,
  holdingsContradictRack,
  readDisplayStorage,
  resolvePlacement,
  type ItemElsewhere,
  type RackHoldingLike,
} from '@stockpilot/core';

import { AddBookCard, type IsbnLookupResult } from '@/components/AddBookCard';
import { AddItemCard, type UpcLookupResult } from '@/components/AddItemCard';
import { ManualAdjustSheet } from '@/components/manual-adjust-sheet';
import { SignaturePadModal } from '@/components/signature-pad-modal';
import { Button } from '@/components/ui/button';
import { CachedImage } from '@/components/ui/cached-image';
import { CameraGround } from '@/components/ui/glass/camera-ground';
import { withGlass } from '@/components/ui/glass/merge-styles';
import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GLASS_RETICLE,
  glassReticleCorner,
  glassScanStyles,
} from '@/components/ui/glass/screens/scan';
import { useGlass } from '@/components/ui/glass/use-glass';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { showWriteCta } from '@/lib/cta-gating';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { readItemElsewhere } from '@/lib/holdings-elsewhere';
import { signItemImage } from '@/lib/image-cache';
import { departureConfirmButtons } from '@/lib/order-departure';
import { resizeForUpload } from '@/lib/image-resize';
import {
  submitItemAdjust,
  type ItemAdjustOutcome,
  type StockReasonChoice,
} from '@/lib/item-adjust';
import { uploadItemPhoto } from '@/lib/item-photo-upload';
import {
  elsewhereRow,
  elsewhereUnavailableNote,
  holdingsKnownInFull,
} from '@/lib/placement-rows';
import { parseItemId } from '@/lib/scan-item-label';
import {
  resolveScanMatches,
  sanitizeScanCode,
  scanCandidatePlacementLabel,
  scanHoldingsByItem,
  scanPickerSubtitle,
  type ScanHoldingRow,
} from '@/lib/scan-resolve';
import { readSignatureOrder, scanSignatureDeparture } from '@/lib/scan-signature-departure';
import { supabase } from '@/lib/supabase';
import {
  unconfirmedStock,
  useUnconfirmedStock,
  type UnconfirmedStock,
} from '@/lib/unconfirmed-stock';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useRole } from '@/lib/use-role';
import {
  photoCodes,
  SCAN_CODE_NOT_FOUND,
  SCAN_LOOKUP_FAILED,
  SCAN_PHOTO_LOOKUP_FAILED,
  SCAN_PHOTO_NOT_FOUND,
} from '@/lib/scan-add-gate';
import { useCreateControlOffer } from '@/lib/use-screen-access';
import { FONT, TYPE_CEILING, capTo, palette, space, type Palette } from '@/lib/theme';
import { useHoldAppearanceAdoptionWhileFocused } from '@/lib/appearance/use-adoption-hold';
import { useTheme } from '@/lib/use-theme';

/** A read made before the workspace is known: said, never dropped. */
const SCAN_NO_WORKSPACE_MESSAGE =
  'Could not load your workspace. Check your connection and try again.';

interface FoundItem {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  quantity_on_hand: number;
  /** 'active' | 'archived' (or null on an old row). Carried ONLY so the
   *  quick-adjust buttons can hide on an archived item: the service refuses
   *  the adjustment outright ("Cannot adjust stock on an archived item.
   *  Unarchive it first."), and this screen used to offer the tap anyway
   *  because it filtered on deleted_at alone. */
  status: string | null;
  reorder_point: number;
  retail_price: number;
  unit_cost: number;
  primary_location_name: string | null;
  bin_location: string | null;
  /** Decides which custom_fields key family names the rack — the `book_rack_*`
   *  twins for a book, the neutral `rack_*` pair for everything else. This
   *  screen used to read the book keys for EVERY item, so a non-book's rack was
   *  invisible here while every other surface showed it. */
  item_type: string | null;
  custom_fields: Record<string, unknown> | null;
  image_url: string | null;
  /** Rack/crate HOLDINGS (item_stock_levels, qty > 0) this item's stock
   *  actually sits on. When there's more than one, `bin_location` above
   *  is potentially misleading (it names one rack while stock sits on
   *  several) — the location box prefers this breakdown in that case. */
  rackHoldings: RackHoldingLike[];
  /** Since 0371 `rackHoldings` are only the holdings this member can SEE. This
   *  is the rest, as totals from item_holdings_elsewhere: 'none' for a manager
   *  (no call is made), 'unavailable' when the read failed, which the sheet
   *  says rather than hiding. Same helper and words as the item screen. */
  elsewhere: ItemElsewhere;
}

/**
 * One placement row candidate for a scanned barcode/SKU. Under Model B the
 * same SKU can exist as multiple rows (one per charter/rack) — see
 * 0008_warehouse_charters + 0126_relax_sku_uniqueness_per_location. When a
 * scan resolves to more than one of these, the user picks which placement
 * to adjust instead of an arbitrary row being grabbed.
 */
interface ScanCandidate {
  id: string;
  sku: string;
  barcode: string | null;
  charterId: string | null;
  charterName: string | null;
  binLocation: string | null;
  itemType: string | null;
  customFields: Record<string, unknown> | null;
  /** Where the record's stock is, for the picker's line
   *  (scanCandidatePlacementLabel). Filled in only when the picker shows. */
  placementLabel: string | null;
  quantityOnHand: number;
}

/**
 * Pulls the signature token out of a scanned WAREHOUSE PACKING-SLIP QR.
 * That QR encodes `<origin>/orders/sign/<token>` — a public, token-scoped
 * proof-of-delivery signature page. Returns the token, or null for any other
 * scanned value (item labels, plain barcodes, ISBNs). Without this, the URL
 * fell through to the UPC lookup and opened the "add item" card by mistake.
 */
function parseSignToken(scanned: string): string | null {
  const match = scanned.match(/\/orders\/sign\/([A-Za-z0-9._~-]+)/);
  return match?.[1] ?? null;
}

/** ISBN-10 (with optional 'X' check digit) or ISBN-13. */
function looksLikeIsbn(raw: string): boolean {
  const cleaned = raw.replace(/[^0-9X]/gi, '');
  return cleaned.length === 10 || cleaned.length === 13;
}

/** Lightweight uuid for storage path uniqueness. */
function formatCurrency(n: number): string {
  return `$${n.toFixed(2)}`;
}

export default function Scan() {
  const router = useRouter();
  // A Design adopted from the account waits while this tab is focused, so the
  // look never switches in the middle of a scan (Liquid Glass item 32).
  useHoldAppearanceAdoptionWhileFocused('scan');
  const { user } = useAuth();
  // Decides whether the stock-in-other-warehouses read is needed at all:
  // managers and above see every holding and skip it (0371).
  const { role } = useRole();
  const enabledModules = useEnabledModules();
  const permissions = useEffectivePermissions();
  // "Report a problem" launch point (Task 20, master brief §8/§25) — the
  // SAME two-part gate as web's ReportProblemButton
  // (report-problem-button.tsx: `moduleEnabled && canSubmit`), so a viewer
  // who cannot submit never sees a button that only dead-ends on the
  // destination screen's own re-gate.
  const maintenanceEnabled = enabledModules.has('maintenance_requests');
  const canReportProblem =
    maintenanceEnabled && showWriteCta(permissions, 'maintenance_requests:submit');
  const [permission, requestPermission] = useCameraPermissions();
  // The cards and sheets follow the device's mode; the camera chrome is dark
  // in both (CAMERA, below). `colors` is the mode's palette, for icons.
  const { mode: themeMode, c: colors } = useTheme();
  // Liquid Glass (iOS-Scan.dc.html): the camera chrome as the board's dark
  // glass over the camera, the result and add sheets as glass sheets, every
  // element in its place with Classic's style keys (the glass values laid
  // over them); every control, figure and message Classic shows stays.
  const lg = useGlass();
  const styles = lg
    ? withGlass(SCAN_STYLES[themeMode], glassScanStyles(lg))
    : SCAN_STYLES[themeMode];
  // The light status bar goes with the dark camera bar, and only while this
  // tab is the one on screen (tabs stay mounted behind each other) with
  // nothing over the bar. The drawer and the packing-slip signature pad cover
  // it without taking this tab's focus, and both are near white in light
  // mode, so the root's own status bar takes over while either is up.
  const focused = useIsFocused();
  const drawerOpen = useDrawerStatus() === 'open';
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const [scanning, setScanning] = React.useState(true);
  const [mode, setMode] = React.useState<'lookup' | 'cover'>('lookup');
  const { orgId } = useOrg();
  const [item, setItem] = React.useState<FoundItem | null>(null);
  const [addBook, setAddBook] = React.useState<IsbnLookupResult | null>(null);
  const [addItem, setAddItem] = React.useState<UpcLookupResult | null>(null);
  // The add cards create items: offered by the one rule for create controls
  // (screen-access.ts createControlOffer), as the server requires
  // items:create. Finding this workspace's own items is for everyone.
  const createOffer = useCreateControlOffer('items:create');
  const canCreateItems = createOffer === 'offered';
  const [busy, setBusy] = React.useState(false);
  // The change a quick-adjust button stands for while its reason sheet is
  // open (ManualAdjustSheet); null when the sheet is closed.
  const [adjustDelta, setAdjustDelta] = React.useState<number | null>(null);
  const [lastCode, setLastCode] = React.useState<string | null>(null);
  const [signatureToken, setSignatureToken] = React.useState<string | null>(null);
  const [signatureModalVisible, setSignatureModalVisible] = React.useState(false);
  // Set when a scanned code resolves to MORE THAN ONE placement row (same
  // SKU under different charters/racks) — the picker sheet renders while
  // this is non-null, and is cleared once the user picks one or cancels.
  const [placementChoices, setPlacementChoices] = React.useState<ScanCandidate[] | null>(null);
  /**
   * ONLY THE NEWEST READ MAY PAINT THE CARD. Bumped by every write (adjust)
   * and every fresh scan; a re-read paints only if nothing bumped it since it
   * started (rereadShownItem).
   */
  const rereadSeq = React.useRef(0);
  /**
   * Show a freshly scanned (or just created) item. Every such paint goes
   * through here, because it is NEWER than any re-read still in flight: scan
   * an item, adjust it with no answer, tap "Scan next" and scan it again, and
   * the re-read from the first card could otherwise land after the new scan
   * and repaint its older on-hand total over it.
   */
  function showScannedItem(found: FoundItem) {
    rereadSeq.current++;
    setItem(found);
  }


  /** Loads an item's rich detail (with image + location name) by id. */
  async function loadItemById(id: string): Promise<FoundItem | null | 'failed'> {
    // No workspace known yet: nothing can be looked up in it, which is a
    // failed lookup (said as one), never "not in this workspace".
    if (!orgId) return 'failed';
    // STOCK IN WAREHOUSES THIS MEMBER CANNOT SEE (0371). It needs only the id,
    // so it starts NOW, alongside the item read, never chained after the
    // holdings read below. It never rejects; a failure resolves 'unavailable'.
    const elsewhereRead = readItemElsewhere(supabase, id, role);
    // Marks when this read was SENT, which is what unconfirmed-stock.ts
    // judges it on.
    const reportRead = unconfirmedStock.beginRead(id);
    const { data: row, error: rowError } = await supabase
      .from('inventory_items')
      .select(
        `id, name, sku, barcode, quantity_on_hand, status, reorder_point,
         retail_price, unit_cost, bin_location, item_type, custom_fields,
         primary_location:locations!primary_location_id (name)`,
      )
      .eq('organization_id', orgId)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle();
    // A read that failed is said as failed, never as "not in inventory".
    if (rowError) return 'failed';
    if (!row) return null;
    // Every read of the total reports to the unconfirmed-stock store, whichever
    // path asked for it (a scan, a placement pick, the re-read after an
    // adjustment): a read that shows an unconfirmed write, or was sent after it
    // could no longer land, clears that item's "Not confirmed".
    reportRead(Number((row as { quantity_on_hand?: unknown }).quantity_on_hand) || 0);

    // Primary image (or first image) — the path lives in item_images,
    // we sign a URL for the storage object.
    const { data: imgRow } = await supabase
      .from('item_images')
      .select('storage_path')
      .eq('item_id', (row as { id: string }).id)
      .order('is_primary', { ascending: false })
      .order('sort_order', { ascending: true })
      .limit(1)
      .maybeSingle();
    let imageUrl: string | null = null;
    if (imgRow?.storage_path) {
      imageUrl = await signItemImage(imgRow.storage_path as string);
    }

    // Rack/crate HOLDINGS for this item (item_stock_levels, qty > 0) — a
    // scanned item's stock can be split across more than one rack, which
    // makes the single bin_location label above potentially misleading
    // (it names one rack while stock sits on several, and can go stale).
    // No single-warehouse context on this screen (staff scan from
    // anywhere) — list every holding wherever it physically sits, same
    // as the web scanner/lookup API (apps/web/src/app/api/v1/items/lookup).
    const { data: holdingRows } = await supabase
      .from('item_stock_levels')
      .select('quantity, locations!inner(name, kind)')
      .eq('organization_id', orgId)
      .eq('item_id', id)
      .in('locations.kind', ['rack', 'crate'])
      .gt('quantity', 0);
    const rackHoldings: RackHoldingLike[] = ((holdingRows ?? []) as unknown as {
      quantity: number;
      locations: { name: string; kind: string } | { name: string; kind: string }[] | null;
    }[])
      .map((h): RackHoldingLike | null => {
        const l = Array.isArray(h.locations) ? h.locations[0] : h.locations;
        // `kind` was already being SELECTed above and thrown away right here.
        // Carrying it is what lets resolvePlacement tell "the stock is in a
        // crate" from "the stock is on a rack" — without it the crate rule
        // cannot fire and this screen keeps printing the rack the item's
        // custom_fields still (deliberately) name after a position-less
        // put-away. See packages/core/src/inventory/placement-resolution.ts.
        return l?.name
          ? { name: l.name, quantity: Number(h.quantity) || 0, kind: l.kind ?? null }
          : null;
      })
      .filter((h): h is RackHoldingLike => h !== null);
    const elsewhere = await elsewhereRead;

    const r = row as Record<string, unknown>;
    const loc = r.primary_location as { name?: string } | { name?: string }[] | null;
    const locName = Array.isArray(loc) ? loc[0]?.name : loc?.name;
    return {
      id: r.id as string,
      name: r.name as string,
      sku: r.sku as string,
      barcode: (r.barcode as string | null) ?? null,
      quantity_on_hand: Number(r.quantity_on_hand) || 0,
      status: (r.status as string | null) ?? null,
      reorder_point: Number(r.reorder_point) || 0,
      retail_price: Number(r.retail_price) || 0,
      unit_cost: Number(r.unit_cost) || 0,
      primary_location_name: locName ?? null,
      bin_location: (r.bin_location as string | null) ?? null,
      item_type: (r.item_type as string | null) ?? null,
      custom_fields: (r.custom_fields as Record<string, unknown> | null) ?? null,
      image_url: imageUrl,
      rackHoldings,
      elsewhere,
    };
  }

  /**
   * Loads an item by scanned bare value (matches barcode or SKU). Under
   * Model B the same value can match MULTIPLE placement rows — this
   * resolves every match rather than grabbing an arbitrary one:
   *   - 0 matches → null (caller falls into the "not in inventory" flow).
   *   - 1 match → resolved directly, same as before.
   *   - >1 matches → sets `placementChoices` so the picker sheet renders,
   *     and returns 'ambiguous' so the caller does NOT treat this as a
   *     miss (it very much exists — the user just needs to say which row).
   *   - the read failed → 'failed': said as a failed lookup, never as "not
   *     in inventory" (which would offer to add what may well exist).
   */
  async function loadItemByValue(
    value: string,
  ): Promise<FoundItem | null | 'ambiguous' | 'failed'> {
    // No workspace known yet: a failed lookup, as in loadItemById.
    if (!orgId) return 'failed';
    // Strip characters that would break the `.or(...)` filter string (a
    // stray `,`/`()`/`%` in a scanned barcode would otherwise be parsed as
    // extra filter clauses) — mirrors the web lookup route's sanitization.
    const safe = sanitizeScanCode(value);
    const { data: rows, error } = await supabase
      .from('inventory_items')
      .select(
        `id, sku, barcode, charter_id, bin_location, quantity_on_hand, item_type, custom_fields,
         charter:charters!charter_id (name)`,
      )
      .eq('organization_id', orgId)
      .or(`barcode.eq.${safe},sku.eq.${safe}`)
      .is('deleted_at', null);
    if (error) return 'failed';

    const candidates: ScanCandidate[] = ((rows ?? []) as Record<string, unknown>[]).map((r) => {
      const charterRaw = r.charter as { name?: string | null } | { name?: string | null }[] | null;
      const charterObj = Array.isArray(charterRaw) ? charterRaw[0] : charterRaw;
      return {
        id: r.id as string,
        sku: r.sku as string,
        barcode: (r.barcode as string | null) ?? null,
        charterId: (r.charter_id as string | null) ?? null,
        charterName: charterObj?.name ?? null,
        binLocation: (r.bin_location as string | null) ?? null,
        itemType: (r.item_type as string | null) ?? null,
        customFields: (r.custom_fields as Record<string, unknown> | null) ?? null,
        placementLabel: null,
        quantityOnHand: Number(r.quantity_on_hand) || 0,
      };
    });

    const resolution = resolveScanMatches(candidates, safe);
    if (resolution.kind === 'not_found') return null;
    if (resolution.kind === 'multiple') {
      setPlacementChoices(await withPlacementLabels(orgId, resolution.matches));
      return 'ambiguous';
    }
    return loadItemById(resolution.match.id);
  }

  /**
   * The picker's rows, each with where its stock is (B26): the rack and crate
   * holdings of the rows in one read (the first 100, which bounds the URL; a
   * code shared by more records is not seen in practice), the same read
   * loadItemById makes for one item, then the one placement rule
   * (scanCandidatePlacementLabel). A failed read, or a row past the first 100,
   * leaves the line to the record's own rack keys and text, as before; it
   * never holds the picker back.
   */
  async function withPlacementLabels(org: string, rows: ScanCandidate[]): Promise<ScanCandidate[]> {
    let holdings = new Map<string, RackHoldingLike[]>();
    try {
      const { data, error } = await supabase
        .from('item_stock_levels')
        .select('item_id, quantity, locations!inner(name, kind)')
        .eq('organization_id', org)
        // in-list-bound: the records one scanned code matches, at most 100
        .in(
          'item_id',
          rows.slice(0, 100).map((r) => r.id),
        )
        .in('locations.kind', ['rack', 'crate'])
        .gt('quantity', 0);
      if (!error) holdings = scanHoldingsByItem((data ?? []) as unknown as ScanHoldingRow[]);
    } catch {
      // The rack keys and text still say something true enough to choose by.
    }
    return rows.map((r) => ({
      ...r,
      placementLabel: scanCandidatePlacementLabel({
        itemType: r.itemType,
        customFields: r.customFields,
        binLocation: r.binLocation,
        holdings: holdings.get(r.id) ?? [],
      }),
    }));
  }

  /** User picked a specific placement from the disambiguation sheet. */
  async function choosePlacement(candidate: ScanCandidate) {
    setPlacementChoices(null);
    setBusy(true);
    const found = await loadItemById(candidate.id);
    setBusy(false);
    if (found === 'failed') {
      Alert.alert(SCAN_LOOKUP_FAILED.title, SCAN_LOOKUP_FAILED.message, [
        { text: 'OK', onPress: reset },
      ]);
    } else if (found) showScannedItem(found);
    else reset();
  }

  function cancelPlacementChoice() {
    reset();
  }

  async function onBarCodeScanned({ data }: { data: string }) {
    if (busy || data === lastCode) return;
    setLastCode(data);
    setBusy(true);
    setScanning(false);

    // Warehouse packing-slip QR → in-app native signature pad.
    // Extract the token from the scanned URL and open the SignaturePadModal
    // instead of the system browser. Spoofed QRs can't inject a different host
    // because parseSignToken only extracts the token path segment.
    // F2-2: the signature hands the order over, so first ask, as the order
    // screen's Collect signature does, when a line was not fully picked (core
    // describeDepartureRisk over the slip's order). An order that cannot be
    // read here opens the pad as before: never blocked for want of facts.
    const signToken = parseSignToken(data);
    if (signToken) {
      // Through the server (0389): the order row holds the token's sha256,
      // so the lookup hashes the scanned token. In the active workspace.
      const scanned = await readSignatureOrder(
        (path, body) => api(path, { method: 'POST', body, orgId }),
        signToken,
      );
      const risk = scanSignatureDeparture(scanned);
      setBusy(false);
      if (!risk) {
        openSignaturePad(signToken);
        return;
      }
      Alert.alert(risk.title, risk.message, departureConfirmButtons(risk, {
        // "Fix the order" opens the order, where its line fixes are; "Go
        // back" (out for delivery, lines final) just returns to scanning.
        onFix: (lineId) => {
          reset();
          if (lineId && scanned) router.push(`/order/${scanned.orderId}` as Href);
        },
        onProceed: () => openSignaturePad(signToken),
      }));
      return;
    }

    // QR code from a printed StockPilot label encodes a URL with
    // /dashboard/inventory/<id> — pull the id out and load by id
    // directly. Plain barcodes (Code 128 / EAN / UPC) don't carry the
    // URL prefix, so they fall through to barcode/sku lookup.
    // No workspace known (offline at first launch, nothing cached): said,
    // and nothing is looked up.
    if (!orgId) {
      Alert.alert(
        SCAN_LOOKUP_FAILED.title,
        SCAN_NO_WORKSPACE_MESSAGE,
        [{ text: 'OK', onPress: reset }],
      );
      setBusy(false);
      return;
    }

    const directId = parseItemId(data);
    const found = directId
      ? await loadItemById(directId)
      : await loadItemByValue(data);

    if (found === 'ambiguous') {
      // loadItemByValue already populated `placementChoices` — the picker
      // sheet renders below; wait for the user to choose (or cancel).
      setBusy(false);
      return;
    }

    if (found === 'failed') {
      // The workspace could not be asked (offline, a timeout): said as such,
      // for everyone, and nothing else is looked up or offered.
      Alert.alert(SCAN_LOOKUP_FAILED.title, SCAN_LOOKUP_FAILED.message, [
        { text: 'OK', onPress: reset },
      ]);
      setBusy(false);
      return;
    }

    if (!found) {
      // Not in inventory yet. Where no create control is offered, that is
      // said, and neither lookup below is sent: they exist to prefill a new
      // item (and the product one requires items:create on the server).
      // Otherwise, if the code looks like an ISBN, try the book-lookup
      // pipeline and offer one-tap add.
      if (!canCreateItems) {
        Alert.alert(SCAN_CODE_NOT_FOUND.title, SCAN_CODE_NOT_FOUND.message, [
          { text: 'OK', onPress: reset },
        ]);
        setBusy(false);
        return;
      }
      if (looksLikeIsbn(data)) {
        try {
          const res = await api<IsbnLookupResult>(
            `/api/v1/books/isbn-lookup?isbn=${encodeURIComponent(data)}`,
          );
          setAddBook(res);
        } catch (e) {
          Alert.alert(
            'ISBN lookup failed',
            e instanceof Error ? e.message : 'Network error',
            [{ text: 'OK', onPress: reset }],
          );
        }
      } else {
        // Not an ISBN — try the UPC enrichment chain so we can offer
        // one-tap add for non-book products too. The endpoint handles
        // local-DB short-circuit + UPCitemdb + Gemini description-only.
        try {
          const res = await api<{
            source: 'local' | 'upcitemdb' | 'ai-fallback';
            existsInInventory: boolean;
            itemId?: string;
            enrichment: {
              name: string;
              description: string | null;
              brand: string | null;
              modelNumber: string | null;
              imageUrl: string | null;
            };
          }>(`/api/v1/items/upc-lookup?upc=${encodeURIComponent(data)}`);
          setAddItem({
            upc: data,
            source: res.source,
            existingItem: res.existsInInventory && res.itemId
              ? { id: res.itemId, name: res.enrichment.name }
              : null,
            enrichment: res.enrichment,
          });
        } catch (e) {
          // 404 / network — offer the manual-entry path with just the
          // barcode pre-populated.
          const is404 = e instanceof Error && /404|not_found/i.test(e.message);
          if (is404) {
            setAddItem({
              upc: data,
              source: 'not_found',
              existingItem: null,
              enrichment: null,
            });
          } else {
            Alert.alert(
              'Lookup failed',
              e instanceof Error ? e.message : 'Network error',
              [{ text: 'OK', onPress: reset }],
            );
          }
        }
      }
      setBusy(false);
      return;
    }
    showScannedItem(found);
    setBusy(false);
  }

  /** The in-app signature pad for a scanned packing slip's token. */
  function openSignaturePad(token: string) {
    setSignatureToken(token);
    setSignatureModalVisible(true);
  }

  function reset() {
    setItem(null);
    setAddBook(null);
    setAddItem(null);
    setPlacementChoices(null);
    setLastCode(null);
    setScanning(true);
  }

  /**
   * Re-read the card's item after an adjustment whose total is in doubt. Only
   * the newest read may paint, and only onto the same item: the operator may
   * have scanned something else, or tapped again, while it was in flight.
   */
  async function rereadShownItem(itemId: string) {
    const seq = ++rereadSeq.current;
    const found = await loadItemById(itemId);
    // A failed read (null) keeps the card; loadItemById has already reported
    // any total it did read to the unconfirmed-stock store.
    if (seq !== rereadSeq.current || !found || found === 'failed') return;
    setItem((prev) => (prev && prev.id === itemId ? found : prev));
  }

  /**
   * Quick adjust (±1 / +5 / +25).
   *
   * ═══ WHY THIS IS AN API CALL AND NOT THE adjust-stock RPC ═══
   * (spelled out here rather than as the literal call, because the wiring
   *  guard in src/lib/scan-quick-adjust-wiring.test.ts greps this file for
   *  that exact call shape and a quoted example would defeat it)
   *
   * It used to be the raw RPC with `p_location_id: null`. That RPC checks only
   * the staff-ROLE floor (`has_org_role(org,'staff')`, 0327) while the web
   * adjustment runs through InventoryService.adjustStock, which asserts the
   * 'stock:adjust' PERMISSION — and the stock_movements write policy is
   * ADDITIVE (staff-role OR the permission, 0321), so an admin revoking
   * stock:adjust from a staffer (a 0207 override) bound on web and bound at RLS
   * nowhere: every tap on this screen still succeeded. It is the exact hole the
   * remove-stock route's own header warns about ("Mobile MUST go through the
   * service, or a member without stock:adjust could remove stock by calling the
   * RPC directly").
   *
   * Three more things the service does and the RPC does not:
   *   • a null-location POSITIVE delta lands in STAGING (0341), so a manual +1
   *     from the phone showed up in the put-away worklist as if it were an
   *     unprocessed receipt; the service resolves the item's rack/Unplaced.
   *   • a null-location REMOVAL needs draw mode 'any' or it raises
   *     `insufficient_placed_stock` for an item whose only unit sits in Staging
   *     after a return (L4L, 2026-08-17) — and the phone showed that raw string.
   *   • it refuses ARCHIVED items, writes the audit row and fires stock.low.
   *
   * The route returns the AUTHORITATIVE new quantity from the atomic RPC, and
   * that is the only number painted: never local arithmetic, which drifts when
   * two people adjust the same item and made a write whose answer carried no
   * total look confirmed.
   *
   * ═══ A TIMEOUT IS NOT A FAILURE ═══
   *
   * This used to be its own inline POST that reported every error as "Could
   * not adjust" — including a timeout or a 5xx, where the write may well have
   * committed. "Could not" reads as "nothing happened, tap again", and the
   * second tap moves the stock twice. It now sends through submitItemAdjust,
   * the item screen's sender: a 4xx is a refusal (nothing was written), and a
   * network failure, timeout or 5xx is UNCONFIRMED — said so, never retried,
   * and the on-hand is labelled until a read shows the write or the write can
   * no longer land (src/lib/unconfirmed-stock.ts). The one 5xx that is a
   * refusal is the 503 the server marks as refused before any write, when it
   * could not check the caller's access (docket S26): "Adjustment not saved",
   * shown like any refusal, with no label.
   *
   * Reload cost per SAVED tap is still zero reads: the answer carries the
   * total. Only an unconfirmed outcome (or a saved one without a total) re-reads
   * the card: once right away, and once more when the bound passes if the
   * label is still up.
   */
  async function adjust(
    delta: number,
    reason: StockReasonChoice,
    acknowledgedPurchaseOrderIds: readonly string[] = [],
  ): Promise<ItemAdjustOutcome | null> {
    if (!item) return null;
    const itemId = item.id;
    // Any re-read already in flight started before this write: its total must
    // not repaint over this write's answer.
    rereadSeq.current++;
    setBusy(true);
    const outcome = await submitItemAdjust(itemId, delta, {
      reason,
      acknowledgedPurchaseOrderIds,
      shownTotal: item.quantity_on_hand,
    });
    setBusy(false);
    // The open purchase order warning: nothing was written, and the sheet
    // shows the orders.
    if (outcome.kind === 'open_po') return outcome;
    // 'queued' cannot happen here: this tab passes no `offline`, so a tap with
    // no connection is attempted and reported like any other failure. It is
    // handled with the refusal only so the type stays exhaustive.
    if (outcome.kind === 'refused' || outcome.kind === 'queued') {
      Alert.alert(outcome.alert.title, outcome.alert.message);
      return outcome;
    }
    // Saved or unconfirmed: the sheet closes (a sheet still holding the same
    // change after an unconfirmed write is one tap from applying it twice).
    setAdjustDelta(null);
    if (outcome.kind === 'unconfirmed') {
      Alert.alert(outcome.alert.title, outcome.alert.message);
      void rereadShownItem(itemId);
      return outcome;
    }
    const q = outcome.quantityOnHand;
    if (q === null) {
      // Written, but no total came back: the store labels the number as old
      // until this read replaces it.
      void rereadShownItem(itemId);
      return outcome;
    }
    // State updated only AFTER the write lands — an optimistic update next to
    // a failed write hides the failure completely (recurring pattern #22).
    setItem((prev) => (prev && prev.id === itemId ? { ...prev, quantity_on_hand: q } : prev));
    return outcome;
  }

  // The shown item's doubt, and one re-read when its bound passes (that read
  // is sent after nothing can still land, so it settles the label).
  const unconfirmed = useUnconfirmedStock(item?.id);
  const shownItemId = item?.id ?? null;
  const onBoundPassed = React.useEffectEvent((itemId: string) => {
    void rereadShownItem(itemId);
  });
  React.useEffect(() => {
    if (!shownItemId) return;
    return unconfirmedStock.onBoundPassed(shownItemId, () => onBoundPassed(shownItemId));
  }, [shownItemId]);

  /**
   * A photo, where no create control is offered: the codes it carried
   * (scan-add-gate.ts photoCodes), looked up in this workspace's own items.
   * A match is shown (several placements open the picker), a failed lookup is
   * said, and "Nothing in this workspace matches this photo." only when
   * nothing matched.
   */
  async function showPhotoMatchInWorkspace(codes: string[]) {
    for (const value of codes) {
      const found = await loadItemByValue(value);
      if (found === 'failed') {
        Alert.alert(SCAN_PHOTO_LOOKUP_FAILED.title, SCAN_PHOTO_LOOKUP_FAILED.message, [
          { text: 'OK', onPress: reset },
        ]);
        return;
      }
      if (found === 'ambiguous') return;
      if (found) {
        showScannedItem(found);
        return;
      }
    }
    // OK goes back to scanning, as a code's "Not found" does.
    Alert.alert(SCAN_PHOTO_NOT_FOUND.title, SCAN_PHOTO_NOT_FOUND.message, [
      { text: 'OK', onPress: reset },
    ]);
  }

  /**
   * Cover-ID flow. Opens the camera, captures a cover photo, uploads it
   * to /api/v1/ai/identify-from-photo (Gemini Vision), and seeds
   * AddBookCard with whatever Vision returned. The user always
   * confirms before anything is added to inventory — Vision can be
   * confidently wrong on weird editions.
   */
  async function captureCoverId() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Camera access needed', 'Allow camera to capture a cover.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      quality: 0.8,
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];

    setBusy(true);
    try {
      // Read the image and ship it as base64 — multipart from RN to
      // Next.js can be flaky across runtimes; JSON-base64 just works.
      // Resize before encoding — a full-res cover base64-encodes to several MB
      // of JS string held in memory during the request. Vision is just as
      // accurate at <=1600px; this slashes the in-memory payload + upload time.
      const { uri: resizedUri, ext } = await resizeForUpload(asset.uri, {
        maxEdge: 1600,
        quality: 0.8,
      });
      // Read the resized file straight to base64 with expo-file-system (the
      // same idiom document-scanner.ts uses). The previous
      // fetch(uri).blob() + FileReader.readAsDataURL chain allocated a native
      // blob and read it back through RCTFileReaderModule — the fragile
      // native module behind a production EXC_BAD_ACCESS (Sentry a8109a24,
      // 2026-08-02, blob read racing blob deallocation). Reading the file
      // directly never creates a native blob at all.
      const base64 = await FileSystem.readAsStringAsync(resizedUri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const vision = await api<{
        kind?: string;
        title?: string;
        author?: string;
        isbn?: string;
        publisher?: string;
        upc?: string;
        brand?: string;
        modelNumber?: string;
        category?: string;
        confidence?: string;
        notes?: string;
      }>('/api/v1/ai/identify-from-photo', {
        method: 'POST',
        body: {
          imageBase64: base64,
          // resizeForUpload normalizes the extension to 'jpg', whose real
          // MIME type is image/jpeg ('image/jpg' is not a registered type).
          mimeType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`,
        },
      });

      // Where no create control is offered, the code the photo carried is
      // looked up in this workspace's own items only (the cards below, and
      // the lookups that prefill them, are for creating an item).
      if (!canCreateItems) {
        await showPhotoMatchInWorkspace(photoCodes(vision));
        return;
      }

      // GENERAL PRODUCT (not a book): flow into the UPC/new-item pipeline
      // instead of the book one. If Vision read a UPC off the packaging,
      // re-chain through the authoritative upc-lookup first (enrichment +
      // exists-in-inventory), exactly like the ISBN re-chain below; fall back
      // to Vision's own fields so the user still gets a one-tap add card.
      if (vision.kind === 'product') {
        const visionUpc = (vision.upc ?? '').replace(/\D/g, '');
        if (visionUpc.length >= 11 && visionUpc.length <= 14) {
          try {
            const res = await api<{
              source: 'local' | 'upcitemdb' | 'ai-fallback';
              existsInInventory: boolean;
              itemId?: string;
              enrichment: {
                name: string;
                description: string | null;
                brand: string | null;
                modelNumber: string | null;
                imageUrl: string | null;
              };
            }>(`/api/v1/items/upc-lookup?upc=${encodeURIComponent(visionUpc)}`);
            setAddItem({
              upc: visionUpc,
              source: res.source,
              existingItem:
                res.existsInInventory && res.itemId
                  ? { id: res.itemId, name: res.enrichment.name }
                  : null,
              enrichment: res.enrichment,
            });
            return;
          } catch {
            /* ignore — fall back to Vision's own fields below */
          }
        }
        setAddItem({
          // Empty when Vision couldn't read a real code — AddItemCard treats
          // an empty upc as "no barcode" (never persist a placeholder string).
          upc: visionUpc,
          source: 'ai-fallback',
          existingItem: null,
          enrichment: vision.title
            ? {
                name: vision.brand && !vision.title.toLowerCase().includes(vision.brand.toLowerCase())
                  ? `${vision.brand} ${vision.title}`
                  : vision.title,
                description: vision.notes ?? null,
                brand: vision.brand ?? null,
                modelNumber: vision.modelNumber ?? null,
                imageUrl: asset.uri,
              }
            : null,
        });
        return;
      }

      // If Vision pulled an ISBN, prefer the official lookup pipeline —
      // it's more reliable than Vision's title-only guess and surfaces
      // an existingItem flag if the book is already in inventory.
      if (vision.isbn && /^[0-9X]{10,13}$/i.test(vision.isbn.replace(/[^0-9X]/gi, ''))) {
        try {
          const lookup = await api<IsbnLookupResult>(
            `/api/v1/books/isbn-lookup?isbn=${encodeURIComponent(vision.isbn)}`,
          );
          // If lookup resolved metadata, use that; otherwise fall back to
          // Vision's data so the user still gets a one-tap add card.
          if (lookup.existingItem || lookup.metadata) {
            setAddBook(lookup);
            return;
          }
        } catch {
          /* ignore — fall back to Vision result below */
        }
      }

      // Synthesize an IsbnLookupResult from Vision's payload so
      // AddBookCard can render it the same way.
      setAddBook({
        isbn: (vision.isbn ?? '').replace(/[^0-9X]/gi, '') || 'unknown',
        existingItem: null,
        metadata: vision.title
          ? {
              title: vision.title,
              authors: vision.author ? [vision.author] : null,
              publisher: vision.publisher ?? null,
              description: null,
              coverUrl: asset.uri,
              grade: null,
            }
          : null,
      });
    } catch (e) {
      Alert.alert('Photo ID failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Open the camera, capture a photo, and send it through the server
   * (lib/item-photo-upload.ts: the server checks it, makes its thumbnail and
   * writes its item_images row). Replaces the displayed thumb so the user
   * sees their capture immediately.
   */
  async function capturePhoto() {
    if (!item || !orgId) return;
    const itemId = item.id;
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Camera access needed', 'Allow camera to take photos.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      quality: 0.7,
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
    });
    if (result.canceled || !result.assets[0]) return;

    setBusy(true);
    try {
      const asset = result.assets[0];
      // The item's main photo only when it has none yet, as before.
      const { data: existing } = await supabase
        .from('item_images')
        .select('id')
        .eq('organization_id', orgId)
        .eq('item_id', itemId)
        .limit(1);
      const isFirst = !existing || existing.length === 0;

      // Resized on the device (~400 KB JPEGs instead of multi-megapixel phone
      // photos), then mint, upload and finalize: the server checks the photo,
      // makes its thumbnail and writes its row. A refusal reads as the
      // server's own sentence.
      const upload = await uploadItemPhoto({
        itemId,
        uri: asset.uri,
        placement: { kind: 'add', primary: isFirst },
      });
      if (!upload.ok) throw new Error(upload.error);
      const path = upload.path;

      const signedUrl = await signItemImage(path);
      if (signedUrl) {
        // ONLY the photo, merged into the card as it is NOW and only if it
        // still shows this item. A spread of the copy taken when the upload
        // started repainted any on-hand total a re-read painted meanwhile
        // (the bound re-read of an unconfirmed adjustment runs on a timer).
        setItem((prev) => (prev && prev.id === itemId ? { ...prev, image_url: signedUrl } : prev));
      }
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setBusy(false);
    }
  }

  if (!permission) return <CenterMessage>Loading camera permission…</CenterMessage>;
  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.page} edges={['top']}>
        {lg ? <SceneBackground /> : null}
        <View style={styles.permission}>
          <Text style={styles.permTitle}>Camera access needed</Text>
          <Text style={styles.permBody}>
            {permission.canAskAgain
              ? 'StockPilot uses the camera to scan barcodes and QR codes.'
              : 'Camera access is off for StockPilot. Turn it on in Settings to scan barcodes and QR codes.'}
          </Text>
          {/* App Store 5.1.1(iv): a pre-permission prompt must use a NEUTRAL
              button ("Continue"), never directive text ("Grant"/"Allow") — the
              OS dialog makes the actual ask. If the user previously denied
              (canAskAgain=false), iOS won't re-prompt, so we link to Settings
              instead of a button that silently does nothing. */}
          {permission.canAskAgain ? (
            <Button onPress={requestPermission} style={styles.cta}>
              Continue
            </Button>
          ) : (
            <Button onPress={() => Linking.openSettings()} style={styles.cta}>
              Open Settings
            </Button>
          )}
        </View>
      </SafeAreaView>
    );
  }

  // Shared reader, not a local copy: this screen used to hand-roll a
  // canonical-only version, so a book recorded under a legacy key showed a
  // blank rack here while the item screen showed it.
  const storage = item ? readDisplayStorage(item.custom_fields, item.item_type) : null;
  // WHERE THE STOCK IS, decided once by the shared resolver rather than by
  // this screen. Drives the holdings row and the Bin/shelf row it displaces.
  // The Chromebook this fix was for — moved wholly into "Blue Shelf" while its
  // `rack_number` pair still says 38-A — is caught by the refutation predicate
  // below, not here; before either existed the sheet printed "Bin/shelf: Blue
  // Shelf" directly above "Rack: 38-A" and contradicted itself on one screen.
  const placement = item
    ? resolvePlacement({
        itemType: item.item_type ?? null,
        customFields: item.custom_fields,
        binLocation: item.bin_location,
        holdings: item.rackHoldings,
      })
    : null;
  // WHAT THE ITEM REMEMBERS, as opposed to where the stock is. Same resolver,
  // holdings deliberately WITHHELD: a caller that carries none gets the item's
  // own structured pair back (see "WHY `holdings` AND `kind` ARE BOTH OPTIONAL"
  // in placement-resolution.ts), read through the resolver's key-family rule —
  // `book_rack_*` for a book, the neutral `rack_*` pair for everything else —
  // so a non-book's rack renders here instead of nothing, and this screen owns
  // no second copy of which keys to read.
  const summary = item
    ? resolvePlacement({ itemType: item.item_type ?? null, customFields: item.custom_fields })
    : null;
  const summaryRack = summary?.source === 'structured' ? summary.rackLabel : null;
  // A SPLIT IS NOT A CONTRADICTION. This sheet gated its Rack and Crate rows on
  // `placement.source === 'structured'`, which is false for every split — so a
  // book split across two racks scanned with NO Rack and NO Crate row beside
  // its "Split stock: 39-B x4 · 5-A x5" line. main showed both unconditionally,
  // for stock whose summary was perfectly true, and the same fold has now been
  // undone twice already (web item-detail.tsx, app/item/[id].tsx). This sheet
  // has room for the summary AND the holdings, so it hides a summary only when
  // the holdings REFUTE it, which is a different question and has its own
  // predicate. Nothing here refutes a CRATE note, so that row is gated on
  // nothing at all.
  //
  // `summaryRack` is a STRUCTURED value, never a rendered label: the predicate
  // canonicalises both sides through parseRackLabel, which splits a rack on its
  // last DASH. Hand it a display string joined any other way ("38 · A") and it
  // parses as a row-less number that matches no holding, quietly reporting
  // every true label as refuted.
  //
  // 0371: holdings known to be incomplete (stock placed in a warehouse this
  // member cannot see, or a failed read of it) refute nothing. The rule is
  // shared with the item screen's card: holdingsKnownInFull.
  const structuredRack =
    summaryRack &&
    !(
      holdingsKnownInFull(item?.elsewhere) &&
      holdingsContradictRack(summaryRack, item?.rackHoldings)
    )
      ? summaryRack
      : null;
  // The rest of the stock, beside the part this member can see (0371): a row
  // when the read found some, a plain note when the read failed.
  const elsewhereLoc = item ? elsewhereRow(item.elsewhere) : null;
  const elsewhereNote = item ? elsewhereUnavailableNote(item.elsewhere) : null;
  // Resolved through the shared CRATE_COLORS registry, not a local hex map.
  // The map this replaces was keyed lower-case and looked up the RAW stored
  // value, so a row holding "Blue" (a real legacy spelling) matched nothing and
  // lost its swatch. `getCrateColor` lower-cases before matching, and its hexes
  // are the same ten values the local copy carried.
  const crateHex = getCrateColor(storage?.crateColor)?.hex ?? null;
  const lowStock =
    item && item.reorder_point > 0 && item.quantity_on_hand <= item.reorder_point;
  /**
   * The quick-adjust row's gate — COSMETIC only (the /adjust route asserts
   * 'stock:adjust' server-side), but a button that can only ever 403 is a
   * support ticket. Two conditions, matching web exactly:
   *   • the member actually holds stock:adjust (showWriteCta falls back to
   *     SHOWING while permissions are still loading, same as every other CTA
   *     on this screen — the API is the real gate);
   *   • the item is not ARCHIVED. The service refuses an archived item
   *     ("Unarchive it first"), and this screen's lookup filters on
   *     deleted_at only, so an archived item scans fine and used to offer
   *     four adjustment buttons that could never succeed.
   */
  const canQuickAdjust =
    showWriteCta(permissions, 'stock:adjust') && item?.status !== 'archived';
  /**
   * ONE CARD AT A TIME. While the result sheet, an add card or the placement
   * picker is up, the mode switch, the Photo ID card and the camera stay away.
   * The Add item card was missing from those tests, where the Add book card
   * (its twin) was in them: after a Photo ID found a product, the Photo ID
   * card stayed under the new card, the switch stayed on the bar, and a tap on
   * Scan started the camera under the card, where a scan opened the result
   * sheet on top of it. The placement picker left the switch and the Photo ID
   * card up the same way.
   */
  const cardUp = Boolean(item || addBook || addItem || placementChoices);

  return (
    <View style={styles.container}>
      {/* Liquid Glass: this page is dark in every scheme, and the tab bar
          over it draws its Night look while this page is mounted (LG-1). */}
      {lg ? <CameraGround /> : null}
      {/* The camera bar is dark in both modes, so the clock and battery over
          it are light while this tab is the one on screen and neither the
          drawer nor the signature pad covers the bar. */}
      {focused && !drawerOpen && !signatureModalVisible ? <StatusBar style="light" /> : null}

      {/* THE CAMERA BAR: solid, and dark in both modes, so the close button
          and the mode switch read the same over any scene. */}
      <SafeAreaView edges={['top']} style={styles.cameraBar}>
        <View style={styles.barRow}>
          <Pressable
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace('/');
            }}
            style={styles.closeBtn}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Close scanner"
          >
            <X size={20} color={CAMERA.ink} strokeWidth={1.8} />
          </Pressable>

          {/* The reference's mode switch, carrying the two modes this tab has.
              Each 36pt segment reaches the track's 44pt edge for a finger. */}
          {!cardUp ? (
            <View style={styles.modeTrack}>
              <Pressable
                onPress={() => setMode('lookup')}
                style={[styles.modeSegment, mode === 'lookup' && styles.modeSegmentOn]}
                hitSlop={SEGMENT_SLOP}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === 'lookup' }}
              >
                <Text
                  style={[styles.modeLabel, mode === 'lookup' && styles.modeLabelOn]}
                  maxFontSizeMultiplier={MODE_CAP}
                >
                  Scan
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setMode('cover')}
                style={[styles.modeSegment, mode === 'cover' && styles.modeSegmentOn]}
                hitSlop={SEGMENT_SLOP}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === 'cover' }}
              >
                <Text
                  style={[styles.modeLabel, mode === 'cover' && styles.modeLabelOn]}
                  maxFontSizeMultiplier={MODE_CAP}
                >
                  Photo ID
                </Text>
              </Pressable>
            </View>
          ) : null}

          {/* Balances the close button, so the switch sits in the middle. */}
          <View style={styles.barSpacer} />
        </View>
      </SafeAreaView>

      <View style={styles.viewfinder}>
        {scanning && !cardUp && mode === 'lookup' ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'code93', 'codabar', 'pdf417'],
            }}
            onBarcodeScanned={onBarCodeScanned}
          />
        ) : null}

        <View style={styles.overlay} pointerEvents="box-none">
          {mode === 'lookup' ? (
            <View style={styles.finder} pointerEvents="none">
              <ScanReticle />
              <View style={styles.caption}>
                <Text style={styles.reticleLabel} maxFontSizeMultiplier={EYEBROW_CAP}>
                  {lg ? 'ALIGN BARCODE' : '— ALIGN BARCODE'}
                </Text>
                {scanning && !item ? (
                  <Text style={styles.hint}>Point at a barcode or QR code</Text>
                ) : null}
              </View>
            </View>
          ) : !cardUp ? (
            <View style={styles.coverCta} pointerEvents="auto">
              {lg ? <GlassSheetBackdrop /> : null}
              <Text style={styles.coverHint}>
                Snap a clear photo of the front cover. Vision will read the
                title and author.
              </Text>
              <Button
                onPress={captureCoverId}
                disabled={busy}
                block
                leading={busy ? undefined : <Camera size={18} color={colors.paper} strokeWidth={1.8} />}
              >
                {busy ? 'Identifying…' : 'Capture cover'}
              </Button>
            </View>
          ) : null}
        </View>

        {item && (
          <View style={styles.sheet}>
            {lg ? <GlassSheetBackdrop /> : null}
            {lg ? <View style={glassScanStyles(lg).grabber} /> : null}
            <ScrollView contentContainerStyle={styles.sheetContent}>
              <View style={styles.headerRow}>
                {item.image_url ? (
                  <CachedImage uri={item.image_url} style={styles.thumb} recyclingKey={item.id} />
                ) : (
                  <View style={[styles.thumb, styles.thumbPlaceholder]}>
                    <Text style={styles.thumbPlaceholderText} maxFontSizeMultiplier={PLACEHOLDER_CAP}>
                      No image
                    </Text>
                  </View>
                )}
                <View style={styles.headerText}>
                  <Text style={styles.sheetName} numberOfLines={2}>
                    {item.name}
                  </Text>
                  <Text style={styles.sheetSku} numberOfLines={1}>
                    {item.sku}
                    {item.barcode ? ` · ${item.barcode}` : ''}
                  </Text>
                </View>
              </View>

              <View style={[styles.statRow, stacked && styles.statRowStacked]}>
                <View style={styles.stat}>
                  <Text style={styles.statLabel} maxFontSizeMultiplier={LABEL_CAP}>
                    On hand
                  </Text>
                  <Text style={[styles.statValue, lowStock && styles.statValueLow]}>
                    {item.quantity_on_hand}
                  </Text>
                  {unconfirmed ? (
                    <Text style={styles.unconfirmedNote}>{unconfirmedScanLabel(unconfirmed)}</Text>
                  ) : null}
                </View>
                <View style={styles.stat}>
                  <Text style={styles.statLabel} maxFontSizeMultiplier={LABEL_CAP}>
                    Reorder at
                  </Text>
                  <Text style={styles.statValueMuted}>{item.reorder_point}</Text>
                </View>
                <View style={styles.stat}>
                  <Text style={styles.statLabel} maxFontSizeMultiplier={LABEL_CAP}>
                    Price
                  </Text>
                  <Text style={styles.statValueMuted}>
                    {formatCurrency(item.retail_price)}
                  </Text>
                </View>
              </View>

              {(item.primary_location_name ||
                item.bin_location ||
                placement?.source === 'holdings' ||
                elsewhereLoc ||
                elsewhereNote ||
                structuredRack ||
                storage?.crateNumber ||
                storage?.grade) && (
                <View style={styles.locationBox}>
                  {item.primary_location_name && (
                    <LocRow label="Location" value={item.primary_location_name} />
                  )}
                  {placement?.source === 'holdings' ? (
                    // The HOLDINGS contradict any single label, and the resolver
                    // says which way: 'split' = stock on more than one rack/crate
                    // (one label names only one of them); 'crate' = every holding
                    // is a crate, so the item's rack keys survive naming a rack
                    // the stock has left (mig 0335 preserves them on purpose).
                    <LocRow
                      label={placement.reason === 'split' ? 'Split stock' : 'In crate'}
                      value={formatPlacementLabel(placement) ?? ''}
                    />
                  ) : (
                    item.bin_location && (
                      <LocRow label="Bin/shelf" value={item.bin_location} />
                    )
                  )}
                  {elsewhereLoc && <LocRow label="Elsewhere" value={elsewhereLoc.value} />}
                  {elsewhereNote && <Text style={styles.locNote}>{elsewhereNote}</Text>}
                  {structuredRack && <LocRow label="Rack" value={structuredRack} mono />}
                  {storage?.crateNumber && (
                    <View style={[styles.locRow, stacked && styles.locRowStacked]}>
                      <Text style={styles.locLabel}>Crate</Text>
                      <View style={styles.crateValue}>
                        {/* Number identifies the crate; the color is optional.
                            A hollow dot (bordered, no fill) means "no color set". */}
                        <View
                          style={[
                            styles.crateDot,
                            crateHex ? { backgroundColor: crateHex } : null,
                          ]}
                        />
                        <Text style={styles.locValue}>{storage.crateNumber}</Text>
                      </View>
                    </View>
                  )}
                  {storage?.grade && (
                    <LocRow
                      label="Grade"
                      value={
                        /^\d{1,2}$/.test(storage.grade)
                          ? `Grade ${storage.grade}`
                          : storage.grade
                      }
                    />
                  )}
                </View>
              )}

              {/* Quick adjust, the reference's stepper buttons. Each opens the
                  adjust sheet with its change filled in: every by-hand change
                  needs a reason. The save is a write the server answers before
                  the number moves. */}
              {canQuickAdjust && (
                <View style={styles.actions}>
                  <ActionBtn label="−1" onPress={() => setAdjustDelta(-1)} disabled={busy} />
                  <ActionBtn label="+1" onPress={() => setAdjustDelta(1)} disabled={busy} />
                  <ActionBtn label="+5" onPress={() => setAdjustDelta(5)} disabled={busy} />
                  <ActionBtn label="+25" onPress={() => setAdjustDelta(25)} disabled={busy} />
                </View>
              )}

              {/* One full-width button under the other at every text size: a
                  button's words stay on one line, and two side by side (about
                  161pt each on a 6.1in phone) cut "Take photo" short from the
                  largest standard text size, and at the default size under
                  Display Zoom. */}
              <View style={styles.secondaryActions}>
                <Button
                  variant="outline"
                  onPress={capturePhoto}
                  disabled={busy}
                  leading={<Camera size={18} color={colors.ink} strokeWidth={1.8} />}
                >
                  Take photo
                </Button>
                <Button variant="ghost" onPress={reset}>
                  Scan another
                </Button>
              </View>

              {canReportProblem ? (
                <Button
                  variant="outline"
                  style={styles.reportProblemBtn}
                  onPress={() =>
                    router.push({
                      pathname: '/maintenance/new',
                      // Deep-link HINT only (mirrors web's ReportProblemButton
                      // doc comment) — the create route re-derives and
                      // validates this id server-side (uuid shape + THIS org)
                      // before it is ever attached to a request. Only the id
                      // crosses the boundary; sku/name stay client-local
                      // display data the server never trusts or re-reads from
                      // here (binding constraint 6).
                      params: { itemId: item.id },
                      // .expo/types/router.d.ts is stale (regenerated only by
                      // the Expo dev server) and predates Task 19's route —
                      // same cast maintenance.tsx's own 'New' button already
                      // needs for this identical reason (see that file). The
                      // double cast (TS's own suggested escape hatch) is
                      // required because an unregistered pathname doesn't
                      // structurally overlap any registered route's object
                      // shape, unlike the plain-string form.
                    } as unknown as Href)
                  }
                >
                  Report a problem
                </Button>
              ) : null}
            </ScrollView>
          </View>
        )}

        {/* The add cards are forms. While the keyboard is up it covers the
            card's lower half, where the Warehouse chips and Add to inventory
            are, and the number pad of Initial qty has no key that puts it
            away; insetting the scroll by the keyboard (iOS) lets the form
            scroll clear of it and brings the focused box into view. */}
        {addBook && (canCreateItems || addBook.existingItem) && (
          <View style={styles.addWrap}>
            <ScrollView contentContainerStyle={styles.addContent} automaticallyAdjustKeyboardInsets>
              <AddBookCard
                user={user}
                result={addBook}
                onCancel={reset}
                onCreated={(id) => {
                  setAddBook(null);
                  void (async () => {
                    const found = await loadItemById(id);
                    if (found && found !== 'failed') showScannedItem(found);
                    else reset();
                  })();
                }}
              />
            </ScrollView>
          </View>
        )}

        {addItem && (canCreateItems || addItem.existingItem) && (
          <View style={styles.addWrap}>
            <ScrollView contentContainerStyle={styles.addContent} automaticallyAdjustKeyboardInsets>
              <AddItemCard
                user={user}
                result={addItem}
                onCancel={reset}
                onCreated={(id) => {
                  setAddItem(null);
                  void (async () => {
                    const found = await loadItemById(id);
                    if (found && found !== 'failed') showScannedItem(found);
                    else reset();
                  })();
                }}
              />
            </ScrollView>
          </View>
        )}

        {placementChoices && (
          <View style={styles.sheet}>
            {lg ? <GlassSheetBackdrop /> : null}
            {lg ? <View style={glassScanStyles(lg).grabber} /> : null}
            <ScrollView contentContainerStyle={styles.sheetContent}>
              <Text style={styles.pickerTitle}>Multiple placements found</Text>
              <Text style={styles.pickerSubtitle}>{scanPickerSubtitle(placementChoices)}</Text>
              {placementChoices.map((c) => (
                <Pressable
                  key={c.id}
                  style={({ pressed }) => [styles.pickerRow, pressed && styles.pressed]}
                  onPress={() => void choosePlacement(c)}
                  disabled={busy}
                  accessibilityRole="button"
                >
                  <Text style={styles.pickerRowTitle} numberOfLines={1}>
                    {c.charterName ?? 'Unassigned charter'}
                  </Text>
                  <Text style={styles.pickerRowSku} numberOfLines={1}>
                    SKU {c.sku}
                  </Text>
                  <Text style={styles.pickerRowSubtitle} numberOfLines={1}>
                    {c.placementLabel ?? 'No rack set'} · {c.quantityOnHand} on hand
                  </Text>
                </Pressable>
              ))}
              <Button variant="ghost" onPress={cancelPlacementChoice} disabled={busy}>
                Cancel
              </Button>
            </ScrollView>
          </View>
        )}

        {busy && !cardUp && (
          <View style={styles.spinnerWrap} pointerEvents="none">
            <ActivityIndicator color={CAMERA.ink} size="large" />
          </View>
        )}
      </View>

      {item ? (
        <ManualAdjustSheet
          visible={adjustDelta !== null}
          itemName={item.name}
          unitOfMeasure={null}
          quantityOnHand={item.quantity_on_hand}
          delta={adjustDelta ?? 1}
          busy={busy}
          onClose={() => setAdjustDelta(null)}
          onSubmit={adjust}
          onOpenOrder={(purchaseOrderId) => {
            setAdjustDelta(null);
            router.push({ pathname: '/po/[id]', params: { id: purchaseOrderId } } as never);
          }}
        />
      ) : null}

      {signatureToken ? (
        <SignaturePadModal
          visible={signatureModalVisible}
          onClose={() => {
            setSignatureModalVisible(false);
            setSignatureToken(null);
            reset();
          }}
          onSuccess={() => {
            setSignatureModalVisible(false);
            setSignatureToken(null);
            reset();
          }}
          signatureToken={signatureToken}
        />
      ) : null}
    </View>
  );
}

/**
 * Whether iOS's Reduce Motion is on: null until the first answer, then kept
 * current while the screen is up. The Scan tab stays mounted behind the other
 * tabs, so a setting changed in the meantime must still reach it.
 */
function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (active) setReduce(on);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
      if (active) setReduce(on);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/**
 * The finder: the reference's four corner brackets in the dark-mode mint, and
 * a scan line that sweeps top to bottom and back while the scanner is open.
 * With Reduce Motion on (and until iOS has said whether it is), the line rests
 * across the middle, as the reference draws it, and nothing moves.
 */
function ScanReticle() {
  const styles = useScanStyles();
  const lg = useGlass();
  const reduceMotion = useReduceMotion();
  // 0 = top, 1 = bottom — interpolated to translateY across the reticle's
  // interior so the line never crosses the corner brackets.
  const t = useAnimatedValue(0.5);
  React.useEffect(() => {
    if (reduceMotion !== false) {
      t.setValue(0.5);
      return;
    }
    t.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(t, {
          toValue: 1,
          duration: 1600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(t, {
          toValue: 0,
          duration: 1600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [t, reduceMotion]);
  const translateY = t.interpolate({
    inputRange: [0, 1],
    // Liquid Glass: the board's 150pt-tall finder, the same 10 / 12 insets.
    outputRange: lg
      ? [SCAN_LINE_TOP, GLASS_RETICLE.height - 12]
      : [SCAN_LINE_TOP, SCAN_LINE_BOTTOM],
  });
  // Liquid Glass: the board's finder (white corners, the mint beam).
  return (
    <View style={[styles.reticle, lg && glassScanStyles(lg).reticle]}>
      <View style={[styles.corner, styles.cornerTL, lg && glassReticleCorner(lg, 'TL')]} />
      <View style={[styles.corner, styles.cornerTR, lg && glassReticleCorner(lg, 'TR')]} />
      <View style={[styles.corner, styles.cornerBL, lg && glassReticleCorner(lg, 'BL')]} />
      <View style={[styles.corner, styles.cornerBR, lg && glassReticleCorner(lg, 'BR')]} />
      <Animated.View
        style={[
          styles.scanLine,
          lg && glassScanStyles(lg).scanLine,
          { transform: [{ translateY }] },
        ]}
      />
    </View>
  );
}

/**
 * One row of the location box. Reflow, not a cap: the label names the value
 * beside it (LOCATION / a rack name), so both are content and both grow with
 * the user's text size. Past the stacking scale the row becomes label over
 * value, as the item screen's MetaRow does, and the value takes the full width.
 */
function LocRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const styles = useScanStyles();
  const lg = useGlass();
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  return (
    <View style={[styles.locRow, stacked && styles.locRowStacked]}>
      <Text style={[styles.locLabel, lg && glassScanStyles(lg).locLabel]}>{label}</Text>
      {/* locValueFit: a value longer than the row ("+12 in other warehouses",
          a long rack name, or any value at a large text size) wraps inside
          the row instead of running past the sheet's edge. */}
      <Text
        style={[
          styles.locValue,
          lg && glassScanStyles(lg).locValue,
          styles.locValueFit,
          stacked && styles.locValueStacked,
          mono && styles.locValueMono,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

/** One quick-adjust stepper: the reference's 52pt outline button. */
function ActionBtn({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const styles = useScanStyles();
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [
        styles.actionBtn,
        lg && glassScanStyles(lg).actionBtn,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text
        style={[styles.actionLabel, lg && glassScanStyles(lg).actionLabel]}
        maxFontSizeMultiplier={STEP_CAP}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function CenterMessage({ children }: { children: React.ReactNode }) {
  const styles = useScanStyles();
  const lg = useGlass();
  return (
    <View style={[styles.page, styles.center, lg && glassScanStyles(lg).page]}>
      {lg ? <SceneBackground /> : null}
      <Text style={[styles.centerText, lg && glassScanStyles(lg).centerText]}>{children}</Text>
    </View>
  );
}

/**
 * The on-hand note while an adjustment is unconfirmed. This card has no pull
 * to refresh; it re-reads by itself when the bound passes, and scanning the
 * item again is the fallback when that read fails.
 */
function unconfirmedScanLabel(u: UnconfirmedStock): string {
  return u.mayStillLand ? 'Not confirmed · may still be saving' : 'Not confirmed · scan again to check';
}

/**
 * THE CAMERA CHROME IS DARK IN BOTH MODES. The bar, the viewfinder and the
 * finder sit over a live camera, which does not change with the device's
 * mode, so they draw from the dark palette whatever the mode is
 * (DESIGN-SPEC 10: the viewfinder and the reticle are fixed colours). The
 * cards and sheets over it, and the permission screen, follow the device.
 * The count scanner (app/cycle-count/scan/[id].tsx) draws the same values.
 */
const CAMERA_PALETTE = palette('dark');
const CAMERA = {
  /** The bar and the ground behind the camera: the reference viewfinder. */
  surface: '#0a0b09',
  ink: CAMERA_PALETTE.ink,
  ink2: CAMERA_PALETTE.ink2,
  ink3: CAMERA_PALETTE.ink3,
  /** A control on the bar: the raised fill with an outline at 3:1. */
  chip: CAMERA_PALETTE.card,
  chipBorder: CAMERA_PALETTE.ink4,
  /** The mode switch's track, and the fill of its selected half. */
  track: CAMERA_PALETTE.hair2,
  segment: CAMERA_PALETTE.hair,
  /** Corner brackets and scan line: the reference's dark-mode mint. */
  reticle: CAMERA_PALETTE.accent,
  /** Behind the finder's words over the live picture, so they read over a white shelf. */
  scrim: 'rgba(10, 11, 9, 0.72)',
} as const;

/** The finder's size, and how far its scan line travels inside the brackets. */
const RETICLE_WIDTH = 260;
const RETICLE_HEIGHT = 220;
const SCAN_LINE_TOP = 10;
const SCAN_LINE_BOTTOM = RETICLE_HEIGHT - 12;

/** The bottom tab bar is drawn over this screen; sheets end above it. */
const TAB_BAR_CLEARANCE = 90;

/** A mode segment is 36pt; this takes its target to the track's 44pt edge. */
const SEGMENT_SLOP = { top: 4, bottom: 4 } as const;

/**
 * Dynamic Type: chrome caps in points (lib/theme.ts TYPE_CEILING). The mode
 * switch and the steppers are controls; the three stat labels (On hand,
 * Reorder at, Price) are capped like the item screen's ON HAND eyebrow; the
 * placeholder sits in a fixed 56pt square. Names, SKUs, numbers, notes and
 * hints are content and are not capped, and neither are the location box's
 * labels: each names the value beside it, so those rows reflow past the
 * stacking scale instead (LocRow).
 */
const MODE_CAP = capTo(12.5, TYPE_CEILING.control);
const STEP_CAP = capTo(18, TYPE_CEILING.control);
const EYEBROW_CAP = capTo(11, TYPE_CEILING.eyebrow);
const LABEL_CAP = capTo(10.5, TYPE_CEILING.eyebrow);
const PLACEHOLDER_CAP = capTo(10, TYPE_CEILING.chrome);

/** The tab's styles in one mode (the camera chrome is the same in both). */
function makeStyles(c: Palette) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: CAMERA.surface },
    page: { flex: 1, backgroundColor: c.paper },
    center: { justifyContent: 'center', alignItems: 'center' },
    centerText: { color: c.ink3, fontFamily: FONT.displayRegular, fontSize: 14.5 },
    cameraBar: { backgroundColor: CAMERA.surface },
    barRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: space.sm,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    closeBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: CAMERA.chipBorder,
      backgroundColor: CAMERA.chip,
      alignItems: 'center',
      justifyContent: 'center',
    },
    barSpacer: { width: 40 },
    modeTrack: {
      flexDirection: 'row',
      flexShrink: 1,
      gap: 2,
      padding: 3,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: CAMERA.track,
    },
    modeSegment: {
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: 'transparent',
      alignItems: 'center',
      justifyContent: 'center',
    },
    // The selected half carries an outline at 3:1 as well as its fill, so
    // which mode is on never rests on a 1.2:1 fill or the words' weight alone.
    modeSegmentOn: { backgroundColor: CAMERA.segment, borderColor: CAMERA.chipBorder },
    modeLabel: { color: CAMERA.ink3, fontFamily: FONT.display, fontWeight: '500', fontSize: 12.5 },
    modeLabelOn: { color: CAMERA.ink, fontFamily: FONT.displaySemi, fontWeight: '600' },
    viewfinder: { flex: 1, backgroundColor: CAMERA.surface },
    overlay: { flex: 1, justifyContent: 'center', alignItems: 'center' },
    // Centred in the part of the viewfinder the tab bar leaves showing.
    finder: { alignItems: 'center', marginBottom: TAB_BAR_CLEARANCE / 2 },
    reticle: { width: RETICLE_WIDTH, height: RETICLE_HEIGHT },
    corner: { position: 'absolute', width: 26, height: 26, borderColor: CAMERA.reticle },
    cornerTL: { top: 0, left: 0, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 8 },
    cornerTR: { top: 0, right: 0, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 8 },
    cornerBL: {
      bottom: 0,
      left: 0,
      borderBottomWidth: 3,
      borderLeftWidth: 3,
      borderBottomLeftRadius: 8,
    },
    cornerBR: {
      bottom: 0,
      right: 0,
      borderBottomWidth: 3,
      borderRightWidth: 3,
      borderBottomRightRadius: 8,
    },
    scanLine: {
      position: 'absolute',
      left: '8%',
      right: '8%',
      top: 0,
      height: 2,
      borderRadius: 1,
      backgroundColor: CAMERA.reticle,
      opacity: 0.7,
    },
    caption: {
      marginTop: space.lg,
      marginHorizontal: space.lg,
      paddingVertical: 8,
      paddingHorizontal: 14,
      borderRadius: 10,
      backgroundColor: CAMERA.scrim,
      alignItems: 'center',
      gap: 4,
    },
    reticleLabel: {
      color: CAMERA.ink2,
      fontFamily: FONT.mono,
      fontSize: 11,
      letterSpacing: 11 * 0.18,
    },
    hint: {
      color: CAMERA.ink,
      fontFamily: FONT.display,
      fontWeight: '500',
      fontSize: 13,
      textAlign: 'center',
    },
    sheet: {
      position: 'absolute',
      bottom: TAB_BAR_CLEARANCE,
      left: space.lg,
      right: space.lg,
      maxHeight: '75%',
      padding: 14,
      backgroundColor: c.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.hair,
    },
    sheetContent: { paddingBottom: space.xs },
    headerRow: { flexDirection: 'row', gap: 14, alignItems: 'center' },
    thumb: {
      width: 56,
      height: 56,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.hair,
      backgroundColor: PHOTO_BACKGROUND,
    },
    thumbPlaceholder: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: 4,
      backgroundColor: c.sunk,
    },
    thumbPlaceholderText: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 10,
      textAlign: 'center',
    },
    headerText: { flex: 1, minWidth: 0 },
    sheetName: {
      color: c.ink,
      fontFamily: FONT.displaySemi,
      fontWeight: '600',
      fontSize: 15,
      lineHeight: 20,
    },
    sheetSku: { color: c.ink3, fontFamily: FONT.mono, fontSize: 12, marginTop: 4 },
    statRow: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
    statRowStacked: { flexDirection: 'column', gap: space.sm },
    stat: { flex: 1, minWidth: 0 },
    statLabel: {
      color: c.ink3,
      fontFamily: FONT.mono,
      fontSize: 10.5,
      letterSpacing: 10.5 * 0.12,
      textTransform: 'uppercase',
    },
    statValue: {
      color: c.ink,
      fontFamily: FONT.display,
      fontWeight: '500',
      fontSize: 28,
      marginTop: 2,
    },
    // At or under the reorder point: the warning ink of this mode (5.40:1 on
    // the light card, 9.33:1 on the dark one; the single-mode amber it
    // replaces was 3.58:1 on the light card).
    statValueLow: { color: c.warnText },
    unconfirmedNote: {
      color: c.warnText,
      fontFamily: FONT.displaySemi,
      fontWeight: '600',
      fontSize: 11.5,
      marginTop: 2,
    },
    statValueMuted: { color: c.ink, fontFamily: FONT.mono, fontSize: 15, marginTop: 8 },
    locationBox: {
      marginTop: space.md,
      padding: space.md,
      backgroundColor: c.sunk,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.hair,
      gap: 8,
    },
    locRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    // Past the stacking scale: the label over its value, both from the left.
    locRowStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 4 },
    locLabel: {
      color: c.ink3,
      fontFamily: FONT.mono,
      fontSize: 10.5,
      letterSpacing: 10.5 * 0.12,
      textTransform: 'uppercase',
    },
    locValue: { color: c.ink, fontFamily: FONT.display, fontWeight: '500', fontSize: 13.5 },
    locValueFit: { flexShrink: 1, marginLeft: 12, textAlign: 'right' },
    locValueStacked: { marginLeft: 0, textAlign: 'left' },
    locValueMono: { fontFamily: FONT.mono, fontWeight: '500' },
    locNote: { color: c.ink3, fontFamily: FONT.displayRegular, fontSize: 12, lineHeight: 17 },
    crateValue: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    // The ring shows even with no colour set (hollow): muted ink, 6:1 or more
    // on the recessed box in both modes.
    crateDot: { width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: c.ink3 },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.lg },
    actionBtn: {
      flex: 1,
      minHeight: 52,
      paddingVertical: 6,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.hair2,
      backgroundColor: c.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionLabel: { color: c.ink, fontFamily: FONT.display, fontWeight: '500', fontSize: 18 },
    pressed: { opacity: 0.7 },
    disabled: { opacity: 0.4 },
    secondaryActions: { flexDirection: 'column', gap: space.sm, marginTop: space.md },
    reportProblemBtn: { marginTop: space.sm },
    pickerTitle: { color: c.ink, fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 17 },
    pickerSubtitle: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 13.5,
      lineHeight: 19,
      marginTop: 4,
      marginBottom: space.md,
    },
    pickerRow: {
      paddingVertical: 12,
      paddingHorizontal: space.md,
      borderRadius: 12,
      backgroundColor: c.sunk,
      borderWidth: 1,
      borderColor: c.hair,
      marginBottom: space.sm,
    },
    pickerRowTitle: { color: c.ink, fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 15 },
    pickerRowSku: { color: c.ink3, fontFamily: FONT.mono, fontSize: 12, marginTop: 4 },
    pickerRowSubtitle: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 12.5,
      marginTop: 2,
    },
    permission: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: space.xl },
    permTitle: {
      color: c.ink,
      fontFamily: FONT.displaySemi,
      fontWeight: '600',
      fontSize: 20,
      textAlign: 'center',
    },
    permBody: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 14.5,
      lineHeight: 21,
      textAlign: 'center',
      marginTop: space.sm,
    },
    cta: { marginTop: space.lg, minWidth: 200 },
    spinnerWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
    addWrap: {
      position: 'absolute',
      top: space.lg,
      left: space.lg,
      right: space.lg,
      bottom: TAB_BAR_CLEARANCE,
    },
    addContent: { paddingBottom: space.lg },
    coverCta: {
      position: 'absolute',
      bottom: 120,
      left: space.lg,
      right: space.lg,
      padding: space.lg,
      borderRadius: 16,
      backgroundColor: c.card,
      borderWidth: 1,
      borderColor: c.hair,
      alignItems: 'center',
    },
    coverHint: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 13.5,
      lineHeight: 19,
      textAlign: 'center',
      marginBottom: space.md,
    },
  });
}

/** Both modes' styles, made once; a screen takes the one for the device's mode. */
const SCAN_STYLES = { light: makeStyles(palette('light')), dark: makeStyles(palette('dark')) };

function useScanStyles() {
  return SCAN_STYLES[useTheme().mode];
}
