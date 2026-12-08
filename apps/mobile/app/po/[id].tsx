import { CameraView, useCameraPermissions } from 'expo-camera';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, Camera, Check, ScanLine } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { isUuid } from '@stockpilot/core';

import { PoAttachments } from '@/components/po-attachments';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { IconChip } from '@/components/ui/row';
import { glassRecipe } from '@/components/ui/glass/merge-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GLASS_PO_SCROLL,
  GlassActionBarBackdrop,
  GlassNavSpacer,
  GlassPoHeaderGroup,
  GlassPoNavTitle,
  GlassReceiptSummary,
  GlassSizeRunCard,
  glassPoShape,
  receiptTotals,
} from '@/components/ui/glass/screens/po';
import { useGlass } from '@/components/ui/glass/use-glass';
import { api, ApiError } from '@/lib/api';
import { receiveNoticeFor, showReceiveCta } from '@/lib/cta-gating';
import { receiverText } from '@/lib/deleted-user-labels';
import { mapPostReceiptError } from '@/lib/receipt-post-error';
import { settleIdBatchRead } from '@/lib/id-batches';
import { readPoRunGroups, readReceiptTotals } from '@/lib/id-reads';
import { useEnabledModules } from '@/lib/enabled-modules';
import {
  buildPoBlocks,
  poOutstanding,
  poRunSubtotal,
  poRunSubtotalLabel,
  poSizeLabel,
  type PoRunGroup,
} from '@/lib/po-size-run';
import { supabase } from '@/lib/supabase';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useRole } from '@/lib/use-role';
import { PO_DRAFT_REVIEW_COPY, poIsReviewOnly } from '@/lib/po-draft-review';
import { poBillToLine, readPoBillToCharter, type BillToCharterRead } from '@/lib/po-bill-to';
import { poStatusLabel } from '@/lib/po-status';
import {
  OVER_RECEIPT_CONFIRM_LABEL,
  OVER_RECEIPT_CONFIRM_TITLE,
  overReceiptConfirmMessage,
  overReceiptUnits,
  RECEIPT_NOTES_LABEL,
  receiptNotesForPost,
  varianceCaption,
} from '@/lib/po-receive';
import {
  FONT,
  RADIUS,
  SPACE,
  TYPE_CEILING,
  capTo,
  palette,
  type Palette,
  type ThemeMode,
} from '@/lib/theme';
import { useHoldUpdatePrompt } from '@/lib/update-prompt-holds';
import { useTheme } from '@/lib/use-theme';

interface PoLine {
  id: string;
  item_id: string;
  quantity_ordered: number;
  quantity_received: number;
  unit_cost: number;
  /** Sports variant identity (0298). NULL on every line in every non-sports org. */
  groupId: string | null;
  variantSize: string | null;
  item: {
    id: string;
    sku: string;
    name: string;
    barcode: string | null;
  } | null;
}

interface PoHeader {
  id: string;
  po_number: string;
  status: string;
  destination_warehouse_id: string | null;
  supplier_name: string | null;
  /** The charter the order is billed to (purchase_orders.charter_id), B56. */
  charter_id: string | null;
}

interface DraftLine {
  /** Quantity received in this session — may differ from accepted/rejected. */
  received: string;
  rejected: string;
}

interface ReceiptHistoryItem {
  id: string;
  receipt_number: string;
  status: string;
  received_at: string | null;
  received_by_name: string;
  accepted: number;
  rejected: number;
}

export default function PoReceiveScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { c, mode } = useTheme();
  const lg = useGlass();
  // Liquid Glass: this screen's own recipe in the glass palette and faces,
  // with the iOS Receive board's shape over it (one pick; every element keeps
  // Classic's style key).
  const styles = lg ? glassRecipe(lg, makeStyles, glassPoShape) : PO_STYLES[mode];
  const insets = useSafeAreaInsets();
  // The root stack shows no header, so this screen carries its own Back (the
  // other card screens' chip). A draft opened from the order's "Draft PO for
  // what is short" result is read-only here, and was left only by the edge
  // swipe before (local walk 2026-09-30). Opened with nothing behind it (a
  // link), it goes home, as the order screen does.
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const { orgId } = useOrg();
  const [header, setHeader] = React.useState<PoHeader | null>(null);
  // The bill-to charter's read (B56): a label read apart from the order, never awaited.
  const [billTo, setBillTo] = React.useState<BillToCharterRead>({ state: 'none' });
  const billToRunRef = React.useRef(0);
  const [lines, setLines] = React.useState<PoLine[]>([]);
  const [groups, setGroups] = React.useState<Record<string, PoRunGroup>>({});
  const [receipts, setReceipts] = React.useState<ReceiptHistoryItem[]>([]);
  // The size-run read failed: lines render one by one (receiving still works,
  // it is the job), and a notice says why. Set by every size-run read.
  const [groupsDegraded, setGroupsDegraded] = React.useState(false);
  // The receipt history (or its totals) did not load: said in place of the
  // history, never shown as receipts with 0 accepted. Set by every read.
  const [receiptsError, setReceiptsError] = React.useState<string | null>(null);
  // A part-reload in flight ("Try again" on the size runs or the history).
  // Only that part re-reads: a full load() reseeds the draft and would wipe
  // the quantities being typed.
  const [retryingPart, setRetryingPart] = React.useState<'groups' | 'history' | null>(null);
  const [draft, setDraft] = React.useState<Record<string, DraftLine>>({});
  const [loading, setLoading] = React.useState(true);
  /** A READ that failed, surfaced in place of the screen. Never a silent empty
   *  list — see the fail-loud note in `load`. */
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [posting, setPosting] = React.useState(false);
  // The receipt's optional note (L21), sent with Post receipt.
  const [notes, setNotes] = React.useState('');
  // Quantities or a note typed and not yet posted: the phone update pop-up
  // waits (B44). The draft holds an empty entry for every line from the
  // start, so only typed text counts.
  useHoldUpdatePrompt(
    Object.values(draft).some((l) => l.received.trim() !== '' || l.rejected.trim() !== '') ||
      notes.trim() !== '',
    'receive',
  );
  // Synchronous re-entry guard: blocks a double-tap from firing a second
  // post before React re-renders the disabled button (each post would
  // otherwise carry its own key = a duplicate receipt = double-counted stock).
  const submittingRef = React.useRef(false);
  // The same guard for the over-receipt confirm, which asks BEFORE
  // sendReceipt runs: set while the alert is up, so a second tap cannot
  // queue a second confirm (the first post retires the key, and confirming
  // the second would post the over-receipt again under a new one).
  const confirmingRef = React.useRef(false);
  // One idempotency key per receive-intent, stable across retries so a network
  // blip after a server-side success doesn't post a second receipt. Reset only
  // after a successful post (the screen navigates away on success anyway).
  const idemKeyRef = React.useRef<string | null>(null);
  const [scannerOpen, setScannerOpen] = React.useState(false);
  // The scanner takes ONE read per opening. The camera reports a code on every
  // frame it stays in view, and the scanner takes a moment to slide away, so
  // the reports after the first are dropped here: before, an unmatched code
  // stacked a "Not on this PO" alert for each of them. Cleared each time the
  // scanner opens.
  const scanTakenRef = React.useRef(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [highlightLineId, setHighlightLineId] = React.useState<string | null>(null);

  const enabledModules = useEnabledModules();
  const sportsEnabled = enabledModules.has('sports');
  // Read via a ref inside `load`, not as a useCallback dependency (review
  // fix). `useEnabledModules()` starts with an empty set and flips this
  // boolean once its async fetch resolves — depending on the VALUE gave
  // `load` a new identity on that flip alone, re-ran the mount effect below,
  // and reseeded `draft`, wiping any receiving quantity the user had already
  // typed while modules were still loading. The ref always reads current
  // without making a module-list refresh a reason to reload.
  const sportsEnabledRef = React.useRef(sportsEnabled);
  React.useEffect(() => {
    sportsEnabledRef.current = sportsEnabled;
  });

  /**
   * Size-run grouping (Task 16), mirroring the web receive dialog. Only when
   * the org has the sports module AND a line actually carries a group; for
   * every other PO this is zero extra queries and the flat cards stay exactly
   * as they are.
   *
   * Read BY ID, at any status: these are the groups this PO's own lines
   * already point at, and a receipt in flight must keep rendering its size
   * runs even if someone archived the group meanwhile (web's displayByIds has
   * the same stance). Batched, and the size-scale values read is checked too
   * (it used to be ignored, so sizes could come back unordered). A failure
   * degrades to flat cards with a notice, never silently.
   */
  const loadRunGroups = React.useCallback(
    async (groupIds: string[]) => {
      if (!orgId) return;
      if (groupIds.length === 0 || !sportsEnabledRef.current) {
        setGroups({});
        setGroupsDegraded(false);
        return;
      }
      const read = await settleIdBatchRead(readPoRunGroups(supabase, orgId, groupIds));
      if (read.ok) {
        setGroups(read.value);
        setGroupsDegraded(false);
      } else {
        console.warn('[po] size-run group lookup failed', read.message);
        setGroups({});
        setGroupsDegraded(true);
      }
    },
    [orgId],
  );

  /**
   * Receipt history (who / when / qty): the audit log shown below the receive
   * form, mirroring the web PO detail page. Read-only and org-scoped. The
   * totals are paged (the `.limit(5000)` they replace was clamped to 1000 by
   * max_rows, so a big PO's totals came out short) and batched; a failed
   * receipts or totals read shows "did not load" instead of zero totals.
   */
  const loadReceiptHistory = React.useCallback(async () => {
    if (!id || !orgId) return;
    const { data: receiptRows, error: receiptsErr } = await supabase
      .from('receipts')
      .select('id, receipt_number, status, received_at, received_by, deleted_users')
      .eq('organization_id', orgId)
      .eq('purchase_order_id', id)
      .order('received_at', { ascending: false });
    if (receiptsErr) {
      console.warn('[po] receipt history failed', receiptsErr.message);
      setReceipts([]);
      setReceiptsError(receiptsErr.message);
      return;
    }
    const receiptIds = (receiptRows ?? []).map((r) => (r as Record<string, unknown>).id as string);
    const totals = await settleIdBatchRead(readReceiptTotals(supabase, receiptIds));
    if (!totals.ok) {
      console.warn('[po] receipt totals failed', totals.message);
      setReceipts([]);
      setReceiptsError(totals.message);
      return;
    }
    const totalsById = totals.value;
    const nameById = new Map<string, string>();
    const receiverIds = Array.from(
      new Set(
        (receiptRows ?? [])
          .map((r) => (r as Record<string, unknown>).received_by as string | null)
          .filter((v): v is string => Boolean(v)),
      ),
    );
    if (receiverIds.length > 0) {
      // Cosmetic (a name, 'Unknown' when unread), and small.
      const { data: profs } = await supabase
        .from('user_profiles')
        .select('id, full_name, email')
        // in-list-bound: the distinct people who received THIS PO, a handful
        .in('id', receiverIds);
      for (const p of profs ?? []) {
        const pr = p as Record<string, unknown>;
        nameById.set(
          pr.id as string,
          ((pr.full_name as string | null) || (pr.email as string | null) || 'Unknown').trim(),
        );
      }
    }
    setReceipts(
      (receiptRows ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        const t = totalsById.get(r.id as string) ?? { accepted: 0, rejected: 0 };
        return {
          id: r.id as string,
          receipt_number: r.receipt_number as string,
          status: r.status as string,
          received_at: (r.received_at as string | null) ?? null,
          // "Deleted user" when the receiver deleted their account (0393).
          received_by_name: receiverText(nameById, r),
          accepted: t.accepted,
          rejected: t.rejected,
        };
      }),
    );
    setReceiptsError(null);
  }, [id, orgId]);

  /** "Try again" on one part. Guarded so repeated taps do not stack reads. */
  async function retryPart(part: 'groups' | 'history') {
    if (retryingPart !== null) return;
    setRetryingPart(part);
    try {
      if (part === 'groups') {
        await loadRunGroups(
          Array.from(new Set(lines.map((l) => l.groupId).filter((v): v is string => Boolean(v)))),
        );
      } else {
        await loadReceiptHistory();
      }
    } finally {
      setRetryingPart(null);
    }
  }

  // NOTE: `loading` starts true and `loadError` starts null, so load() needs
  // no synchronous pre-await resets on mount; the "Try again" button resets
  // both itself before re-invoking load().
  const load = React.useCallback(async () => {
    if (!id || !orgId) return;
    // A link id that is not a uuid (mistyped or cut off; B65) names no PO:
    // the not-found state at once, with nothing read. Postgres refuses it,
    // so the reads could only fail, and the screen showed their raw text
    // with a Try again that could never work.
    if (!isUuid(id)) {
      setHeader(null);
      setLines([]);
      setGroups({});
      setReceipts([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const [{ data: po, error: poErr }, { data: lineRows, error: linesErr }] = await Promise.all([
      supabase
        .from('purchase_orders')
        .select(
          `id, po_number, status, charter_id,
           supplier:suppliers!supplier_id (name),
           destination:locations!destination_location_id (warehouse_id)`,
        )
        .eq('organization_id', orgId)
        .eq('id', id)
        .maybeSingle(),
      supabase
        .from('purchase_order_items')
        .select(
          `id, item_id, quantity_ordered, quantity_received, unit_cost,
           item:inventory_items!item_id (id, sku, name, barcode, group_id, variant_size)`,
        )
        .eq('purchase_order_id', id),
    ]);

    // FAIL LOUD (release-order rule). Both reads were destructured for `data`
    // alone, so any error rendered an EMPTY receiving screen that said "No lines
    // on this PO." — indistinguishable from a PO that genuinely has none. That
    // is not hypothetical: this branch WIDENED the line read with 0298's
    // `group_id` / `variant_size`, and against a database that has not taken
    // 0294+ yet PostgREST refuses the whole select. A receiving screen showing
    // nothing is how stock goes uncounted, so it must say what happened instead.
    if (poErr || linesErr) {
      setLoadError(
        `${(poErr ?? linesErr)!.message}. If the app was just updated, the server may still be catching up — pull to retry.`,
      );
      setLines([]);
      setGroups({});
      setLoading(false);
      return;
    }

    // No purchase order with this id in the workspace on screen (another
    // workspace's, a deleted one, or one this member cannot read): the screen
    // says so instead of an empty receiving form. It used to keep an earlier
    // read's header (a workspace switch) or show "PO · No supplier", the
    // lines its other read could still see, and a Post receipt that did
    // nothing when tapped.
    if (!po) {
      setHeader(null);
      setLines([]);
      setGroups({});
      setReceipts([]);
      setLoading(false);
      return;
    }

    const r = po as Record<string, unknown>;
    const supplier = r.supplier as { name: string } | { name: string }[] | null;
    const dest = r.destination as
      { warehouse_id: string | null } | { warehouse_id: string | null }[] | null;
    const supplierObj = Array.isArray(supplier) ? supplier[0] : supplier;
    const destObj = Array.isArray(dest) ? dest[0] : dest;
    const charterId = (r.charter_id as string | null) ?? null;
    setHeader({
      id: r.id as string,
      po_number: r.po_number as string,
      status: r.status as string,
      supplier_name: supplierObj?.name ?? null,
      destination_warehouse_id: destObj?.warehouse_id ?? null,
      charter_id: charterId,
    });
    // The bill-to charter (B56): started here and never awaited, so a failed or
    // slow read can neither fail nor delay the order. It never rejects and gives
    // up after 8 seconds; an answer for an earlier load is dropped.
    const billToRun = ++billToRunRef.current;
    setBillTo({ state: 'none' });
    void readPoBillToCharter(supabase, orgId, charterId).then((read) => {
      if (billToRun === billToRunRef.current) setBillTo(read);
    });

    type ItemEmbed = {
      id: string;
      sku: string;
      name: string;
      barcode: string | null;
      group_id?: string | null;
      variant_size?: string | null;
    };
    const flatLines: PoLine[] = (lineRows ?? []).map((row) => {
      const r = row as Record<string, unknown>;
      const itemField = r.item as ItemEmbed | ItemEmbed[] | null;
      const item = Array.isArray(itemField) ? (itemField[0] ?? null) : (itemField ?? null);
      return {
        id: r.id as string,
        item_id: r.item_id as string,
        quantity_ordered: Number(r.quantity_ordered) || 0,
        quantity_received: Number(r.quantity_received) || 0,
        unit_cost: Number(r.unit_cost) || 0,
        groupId: item?.group_id ?? null,
        variantSize: item?.variant_size ?? null,
        item: item ? { id: item.id, sku: item.sku, name: item.name, barcode: item.barcode } : null,
      };
    });
    setLines(flatLines);

    // Size runs (see loadRunGroups): batched, and a failure degrades to flat
    // cards with a notice.
    await loadRunGroups(
      Array.from(new Set(flatLines.map((l) => l.groupId).filter((v): v is string => Boolean(v)))),
    );

    // Seed draft with empty values; user fills in only the lines they
    // actually receive in this session.
    const seed: Record<string, DraftLine> = {};
    for (const l of flatLines) {
      seed[l.id] = { received: '', rejected: '' };
    }
    setDraft(seed);

    // Receipt history (see loadReceiptHistory): paged totals, and a failure
    // says "did not load" instead of zero totals.
    await loadReceiptHistory();

    setLoading(false);
    // sportsEnabled deliberately excluded — see sportsEnabledRef above. Only
    // the PO id / org context re-key the draft (the two part loaders are
    // keyed on the same values, so their identity never changes on their own).
  }, [id, orgId, loadRunGroups, loadReceiptHistory]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount AND dep-change re-run: the flag resets are pre-await by necessity (the spinner must show during the fetch; a workspace switch re-runs this with stale content otherwise); a link id that is not a uuid sets the not-found state at once (no read); everything else is post-await
    setLoading(true);
    setLoadError(null);
    void load();
  }, [load]);

  // Runs + loose rows, through the SAME core rule the web dialog uses. With no
  // groups (every non-sports PO) every block is loose and the flat cards below
  // render exactly as they always have.
  // A DRAFT is read-only here (po-draft-review.ts): no Scan, no quantities,
  // no Post receipt, and its lines one by one (no receiving runs).
  const reviewOnly = poIsReviewOnly(header?.status);
  // Null for an order billed to no charter, and for a read of another order's.
  const billToLine = poBillToLine(header?.charter_id ?? null, billTo);
  // Receiving follows the rule the database applies to a receipt (core
  // canPostReceipt through showReceiveCta: manager or above with
  // stock:adjust), the rule the receipt route asks. Otherwise the
  // PO reads like a draft does, and a notice says why: the missing permission
  // in the words the server's refusal maps to, or who receives. Not offered
  // while the role is unknown. Cosmetic: the route refuses on its own.
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  const canReceive = showReceiveCta(role, permissions);
  const receiveNotice = receiveNoticeFor(role, permissions);
  const readOnly = reviewOnly || !canReceive;
  const hasOutstanding = lines.some((l) => l.quantity_ordered - l.quantity_received > 0);
  // A receipt can be posted only while a line has something left to receive:
  // the footer's Post receipt, the Notes that go with a receipt and the
  // attachment hint about posting one all follow it (a fully received PO
  // showed a Notes field whose note could never be sent; review 2026-10-05).
  const receivable = !readOnly && lines.some((l) => l.quantity_ordered - l.quantity_received > 0);
  const blocks = React.useMemo(
    () => buildPoBlocks(lines, readOnly ? {} : groups),
    [lines, groups, readOnly],
  );

  function setField(lineId: string, field: keyof DraftLine, value: string) {
    setDraft((m) => ({
      ...m,
      [lineId]: { ...(m[lineId] ?? { received: '', rejected: '' }), [field]: value },
    }));
  }

  function fillRemaining(line: PoLine) {
    const remaining = Math.max(0, line.quantity_ordered - line.quantity_received);
    setField(line.id, 'received', String(remaining));
    setField(line.id, 'rejected', '0');
  }

  async function openScanner() {
    if (!permission?.granted) {
      const r = await requestPermission();
      if (!r.granted) {
        Alert.alert('Camera permission required', 'Allow camera access to scan barcodes.');
        return;
      }
    }
    scanTakenRef.current = false;
    setScannerOpen(true);
  }

  function onScanned({ data }: { data: string }) {
    const code = data.trim();
    if (!code) return;
    // One read per opening (scanTakenRef): the later reports of the same
    // opening never reach a line or an alert.
    if (scanTakenRef.current) return;
    scanTakenRef.current = true;
    const match = lines.find((l) => l.item?.barcode === code || l.item?.sku === code);
    setScannerOpen(false);
    if (!match) {
      Alert.alert('Not on this PO', `${code} doesn't match any line.`);
      return;
    }
    fillRemaining(match);
    setHighlightLineId(match.id);
    setTimeout(() => setHighlightLineId(null), 2000);
  }

  async function postReceipt() {
    if (!header) return;
    if (!header.destination_warehouse_id) {
      Alert.alert(
        'No destination',
        'Set a destination warehouse on the web first, then come back.',
      );
      return;
    }

    // Over-receipt ASKS, it does not refuse (L21). Vendors over-ship, so the
    // RPC no longer blocks it (migration 0285, owner decision 2026-07-21) and
    // the web receive dialog takes it; this used to be a MOBILE-ONLY refusal.
    // The RPC still refuses an already-'received' PO (po_already_closed).
    const over = overReceiptUnits(lines, draft);
    if (over > 0) {
      // Checked and set synchronously, before the alert is presented.
      if (confirmingRef.current || submittingRef.current) return;
      confirmingRef.current = true;
      Alert.alert(
        OVER_RECEIPT_CONFIRM_TITLE,
        overReceiptConfirmMessage(over),
        [
          {
            text: 'Cancel',
            style: 'cancel',
            onPress: () => {
              confirmingRef.current = false;
            },
          },
          {
            text: OVER_RECEIPT_CONFIRM_LABEL,
            onPress: () => void sendReceipt(),
          },
        ],
        {
          // Android only, should the alert ever be made cancelable: a tap
          // outside it would close it with no button pressed.
          onDismiss: () => {
            confirmingRef.current = false;
          },
        },
      );
      return;
    }
    await sendReceipt();
  }

  async function sendReceipt() {
    confirmingRef.current = false;
    if (!header?.destination_warehouse_id) return;

    // camelCase because this is the API route's body (the shared
    // postReceiptSchema), NOT the RPC's snake_case p_lines — see the post
    // below for why the phone no longer talks to the RPC.
    const payloadLines = lines
      .map((l) => {
        const d = draft[l.id] ?? { received: '', rejected: '' };
        const received = Number(d.received) || 0;
        if (received <= 0) return null;
        // unit_cost is typed number but arrives from PostgREST as
        // number | string | null. The schema refuses null/NaN/negative, so
        // normalise to 0 — which is exactly what the service defaults an
        // omitted cost to (`l.unitCost ?? 0`).
        const cost = Number(l.unit_cost);
        return {
          poLineId: l.id,
          qtyReceived: received,
          // Everything received goes into usable stock — no separate reject step.
          qtyAccepted: received,
          qtyRejected: 0,
          unitCost: Number.isFinite(cost) && cost >= 0 ? cost : 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (payloadLines.length === 0) {
      Alert.alert('Enter quantities', 'Receive at least one line first.');
      return;
    }

    // Re-entry guard — checked synchronously so a rapid double-tap can't fire
    // two posts before the button's disabled state re-renders.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setPosting(true);

    // Stable key for this intent: reused on retry so the server dedupes a
    // post that actually succeeded but failed to ack to the client. It is
    // `mobile-<po>-<ts>-<rand>`, NOT a uuid — idempotency_keys.key is text,
    // and the route's schema deliberately does not pin .uuid() (SP-007b).
    if (!idemKeyRef.current) {
      idemKeyRef.current = `mobile-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
    const idempotencyKey = idemKeyRef.current;

    // WHY THIS IS AN API CALL AND NOT A DIRECT post_receipt_v2 RPC
    // (SP-007b). This screen used to invoke the RPC directly. The receipt and
    // the stock landed correctly, so nothing looked broken — but every side
    // effect ReceivingService performs AROUND the RPC was skipped for any
    // delivery received on a phone: no `stock.receipt.posted` audit row (so
    // it never appeared in Activity or the Exception Center), no
    // `receipt.posted` outbox event (so the QuickBooks connector, which
    // subscribes to that topic, never heard about it), no `po.received`
    // webhook, no auto-unarchive, no inventory-list revalidation. The route
    // is the Bearer twin of the web receive action and runs all of them.
    //
    // The request hash moved SERVER-side with it (receiving.ts
    // hashReceiptRequest), which is why this file no longer builds one: the
    // 0013 contract — same key + same lines returns the earlier receipt, same
    // key + EDITED lines raises idempotency_conflict — is now enforced with
    // the same digest both clients use, and a key-as-hash cannot recur here.
    let failure: unknown = null;
    try {
      await api<{ receiptId: string; receiptNumber: string }>(`/api/v1/po/${id}/receipts`, {
        method: 'POST',
        body: {
          warehouseId: header.destination_warehouse_id,
          idempotencyKey,
          lines: payloadLines,
          // The optional note (L21); left out when nothing was typed.
          notes: receiptNotesForPost(notes),
        },
      });
    } catch (e) {
      failure = e;
    }
    setPosting(false);
    submittingRef.current = false;

    if (failure) {
      // A failure is NOT automatically retryable with this key.
      // `mapPostReceiptError` decides: `idempotency_conflict` means the FIRST
      // attempt committed server-side (its ack was lost) and these edited
      // lines were refused — keeping the key would raise that same conflict
      // forever, and clearing it without re-reading the PO would post the
      // already-received quantities a second time. So the conflict arm
      // retires the intent AND reloads, which also reseeds `draft`, leaving
      // the receiver looking at what is genuinely still outstanding. Every
      // other refusal rolls the whole RPC back, so the same key stays correct
      // for a straight retry.
      //
      // The mapper keys off the RAW token strings the RPC raises, and the
      // route answers with the service's HUMAN sentence instead — three
      // different refusals all arrive as HTTP 409. So the route tags the one
      // whose recovery differs with `details.reason`, and that token is what
      // gets fed to the mapper; anything else falls through to the mapper's
      // default arm, which shows the server's sentence and KEEPS the key.
      // Mapping on the sentence instead would be recurring pattern #28 all
      // over again (a sibling error class silently missing its arm).
      const reason =
        failure instanceof ApiError &&
        typeof (failure.details as { reason?: unknown } | undefined)?.reason === 'string'
          ? (failure.details as { reason: string }).reason
          : null;
      const action = mapPostReceiptError({
        message: reason ?? (failure instanceof Error ? failure.message : String(failure)),
      });
      if (action.resetIntent) idemKeyRef.current = null;
      if (action.reload) {
        setLoading(true);
        setLoadError(null);
        void load();
      }
      Alert.alert(action.title, action.body);
      return;
    }
    // Posted: retire the key so a later receive against this PO is a new intent.
    idemKeyRef.current = null;
    Alert.alert(
      'Posted',
      `Received ${payloadLines.length} line${payloadLines.length === 1 ? '' : 's'}.`,
      [{ text: 'OK', onPress: () => router.back() }],
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      {lg ? <SceneBackground /> : null}
      <Stack.Screen
        options={{
          title: header?.po_number ?? 'PO',
          headerStyle: { backgroundColor: c.paper },
          headerTintColor: c.ink,
        }}
      />
      {/* Above every state (loading, "Could not load this PO", the PO). */}
      <View style={styles.topbar}>
        <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
        {/* Liquid Glass (iOS-Receive.dc.html): the PO as the nav's title and
            Scan as the right-hand glass circle (Classic has it in the header). */}
        {lg ? (
          <GlassPoNavTitle
            lg={lg}
            title={header ? (readOnly ? header.po_number : `Receive ${header.po_number}`) : 'PO'}
          />
        ) : null}
        {lg ? (
          !loading && !loadError && header && !readOnly ? (
            <IconChip icon={ScanLine} onPress={openScanner} accessibilityLabel="Scan" minTap />
          ) : (
            <GlassNavSpacer />
          )
        ) : null}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={c.ink} />
        </View>
      ) : loadError ? (
        <View style={styles.center}>
          <Text style={styles.errorTitle} accessibilityRole="alert">
            Could not load this PO
          </Text>
          <Text style={styles.errorBody}>{loadError}</Text>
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
        </View>
      ) : !header ? (
        <View style={styles.center}>
          <Text style={styles.errorBody} accessibilityRole="alert">
            This PO was not found, or you no longer have access to it.
          </Text>
        </View>
      ) : (
        <>
          {/* Liquid Glass draws the PO's header as the first card in the list. */}
          {lg ? null : (
            <View style={styles.headerBar}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.title}>{header?.po_number ?? 'PO'}</Text>
                <Text style={styles.subtitle}>
                  {header?.supplier_name ?? 'No supplier'} · {poStatusLabel(header?.status)}
                </Text>
                {billToLine ? <Text style={styles.subtitle}>{billToLine}</Text> : null}
              </View>
              {readOnly ? null : (
                <Pressable
                  onPress={openScanner}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.scanBtn, pressed && { opacity: 0.7 }]}
                >
                  {/* The camera glyph was an emoji in the words ("📷 Scan"); it
                      is an icon now, so VoiceOver says "Scan, button". */}
                  <Camera size={16} color={c.ink} strokeWidth={1.75} />
                  <Text
                    style={styles.scanBtnText}
                    numberOfLines={1}
                    maxFontSizeMultiplier={SCAN_CAP}
                  >
                    Scan
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {/* The focused quantity or note scrolls clear of the keyboard: the
              decimal pad has no key that puts it away, and a box near the end
              of a long PO sat under it. */}
          <ScrollView
            contentContainerStyle={lg ? GLASS_PO_SCROLL : { padding: SPACE.md, paddingBottom: 140 }}
            automaticallyAdjustKeyboardInsets
          >
            {lg ? (
              <GlassPoHeaderGroup
                lg={lg}
                supplier={header?.supplier_name ?? 'No supplier'}
                status={poStatusLabel(header?.status)}
                guidance={receivable}
              />
            ) : null}
            {lg && billToLine ? <Text style={styles.subtitle}>{billToLine}</Text> : null}
            {reviewOnly ? (
              <View style={styles.partNotice}>
                <Text style={styles.partNoticeText}>{PO_DRAFT_REVIEW_COPY}</Text>
              </View>
            ) : null}
            {!reviewOnly && !canReceive && hasOutstanding ? (
              receiveNotice === null ? null : (
                <View style={styles.partNotice}>
                  <Text style={styles.partNoticeText}>{receiveNotice}</Text>
                </View>
              )
            ) : null}
            {groupsDegraded ? (
              <View style={styles.partNotice}>
                <Text style={styles.partNoticeText}>
                  Size runs did not load, so lines are shown one by one. Receiving still works.
                </Text>
                <Pressable
                  onPress={() => void retryPart('groups')}
                  disabled={retryingPart !== null}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: retryingPart !== null }}
                  style={({ pressed }) => [
                    styles.partRetry,
                    (pressed || retryingPart !== null) && { opacity: 0.6 },
                  ]}
                >
                  {retryingPart === 'groups' ? (
                    <ActivityIndicator color={c.ink} />
                  ) : (
                    <Text style={styles.partRetryText}>Try again</Text>
                  )}
                </Pressable>
              </View>
            ) : null}
            {lines.length === 0 ? (
              <Text style={styles.muted}>No lines on this PO.</Text>
            ) : (
              blocks.map((block) => {
                if (block.kind === 'run') {
                  const group = groups[block.groupId];
                  if (group) {
                    // Liquid Glass: the board's size-run grid over the same draft.
                    return lg ? (
                      <GlassSizeRunCard
                        key={block.groupId}
                        lg={lg}
                        group={group}
                        lines={block.lines}
                        draft={draft}
                        highlightLineId={highlightLineId}
                        onChangeReceived={(lineId, v) => setField(lineId, 'received', v)}
                        onReceiveAll={() => {
                          for (const l of block.lines) {
                            setField(l.id, 'received', String(poOutstanding(l)));
                            setField(l.id, 'rejected', '0');
                          }
                        }}
                      />
                    ) : (
                      <SizeRunCard
                        key={block.groupId}
                        group={group}
                        lines={block.lines}
                        draft={draft}
                        highlightLineId={highlightLineId}
                        onChangeReceived={(lineId, v) => setField(lineId, 'received', v)}
                        onReceiveAll={() => {
                          for (const l of block.lines) {
                            setField(l.id, 'received', String(poOutstanding(l)));
                            setField(l.id, 'rejected', '0');
                          }
                        }}
                      />
                    );
                  }
                }
                return block.lines.map((l) => {
                  const remaining = Math.max(0, l.quantity_ordered - l.quantity_received);
                  const d = draft[l.id] ?? { received: '', rejected: '' };
                  // Variance = what's still outstanding after this receipt.
                  const variance = remaining - (Number(d.received) || 0);
                  const isHighlighted = highlightLineId === l.id;
                  return (
                    <View
                      key={l.id}
                      style={[styles.lineCard, isHighlighted && styles.lineCardHighlighted]}
                    >
                      <Text style={styles.lineName} numberOfLines={2}>
                        {l.item?.name ?? 'Unknown item'}
                      </Text>
                      <Text style={styles.lineMeta}>
                        {l.item?.sku ?? '—'}
                        {l.item?.barcode ? ` · ${l.item.barcode}` : ''}
                      </Text>
                      <View style={styles.lineMetricsRow}>
                        <Metric label="Ordered" value={l.quantity_ordered} />
                        {reviewOnly ? null : (
                          <>
                            <Metric label="Already" value={l.quantity_received} />
                            {readOnly ? null : (
                              <Metric
                                label="Variance"
                                value={variance}
                                tone={variance < 0 ? 'danger' : 'primary'}
                                caption={remaining > 0 ? varianceCaption(variance) : undefined}
                              />
                            )}
                          </>
                        )}
                      </View>
                      {reviewOnly ? null : remaining === 0 ? (
                        <View style={styles.fullyReceivedRow}>
                          {/* The check mark was a glyph in the words; an icon
                              now, so VoiceOver reads only the sentence. */}
                          <Check
                            size={14}
                            color={c.accent}
                            strokeWidth={2}
                            style={styles.checkIcon}
                          />
                          <Text style={styles.fullyReceived}>
                            Fully received — nothing left to receive on this line.
                          </Text>
                        </View>
                      ) : readOnly ? null : (
                        <View style={styles.qtyRow}>
                          <View style={styles.qtyField}>
                            <Text style={styles.qtyLabel}>Received now</Text>
                            <TextInput
                              value={d.received}
                              onChangeText={(v) => setField(l.id, 'received', v)}
                              keyboardType="decimal-pad"
                              placeholder="0"
                              placeholderTextColor={c.ink3}
                              accessibilityLabel={`Received now: ${l.item?.name ?? 'Unknown item'}`}
                              style={styles.qtyInput}
                            />
                          </View>
                          <Pressable
                            onPress={() => fillRemaining(l)}
                            accessibilityRole="button"
                            style={({ pressed }) => [styles.allBtn, pressed && { opacity: 0.7 }]}
                          >
                            <Text style={styles.allBtnText} maxFontSizeMultiplier={ALL_CAP}>
                              All
                            </Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  );
                });
              })
            )}

            {receiptsError !== null ? (
              <View style={styles.historySection}>
                <Text style={styles.historyHeading} accessibilityRole="header">
                  Receipt history
                </Text>
                <View style={styles.partNotice}>
                  <Text style={styles.partNoticeText}>
                    Receipt history did not load, so past receipts and their totals are not shown.
                  </Text>
                  <Pressable
                    onPress={() => void retryPart('history')}
                    disabled={retryingPart !== null}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: retryingPart !== null }}
                    style={({ pressed }) => [
                      styles.partRetry,
                      (pressed || retryingPart !== null) && { opacity: 0.6 },
                    ]}
                  >
                    {retryingPart === 'history' ? (
                      <ActivityIndicator color={c.ink} />
                    ) : (
                      <Text style={styles.partRetryText}>Try again</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            ) : null}

            {receiptsError === null && receipts.length > 0 && (
              <View style={styles.historySection}>
                <Text style={styles.historyHeading} accessibilityRole="header">
                  Receipt history
                </Text>
                {receipts.map((r) => (
                  <View key={r.id} style={styles.historyCard}>
                    <View style={styles.historyTopRow}>
                      <Text style={styles.historyNumber}>
                        {r.receipt_number}
                        {r.status !== 'posted' ? ` · ${r.status}` : ''}
                      </Text>
                      <Text style={styles.historyDate}>{formatReceiptDate(r.received_at)}</Text>
                    </View>
                    <Text style={styles.historyMeta}>
                      by {r.received_by_name} · {r.accepted} accepted
                      {r.rejected > 0 ? ` · ${r.rejected} rejected` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {receivable ? (
              <View style={styles.notesBlock}>
                <Text style={styles.qtyLabel}>{RECEIPT_NOTES_LABEL}</Text>
                <TextInput
                  value={notes}
                  onChangeText={setNotes}
                  multiline
                  maxLength={2000}
                  placeholder="Anything to note about this delivery"
                  placeholderTextColor={c.ink3}
                  accessibilityLabel={RECEIPT_NOTES_LABEL}
                  style={[styles.qtyInput, styles.notesInput]}
                />
              </View>
            ) : null}

            {/* Only a PO that can be received has a receipt to post (L77): a
                draft is read-only here, and a fully received PO has nothing
                left to post. */}
            {receivable ? (
              <Text style={styles.attachHint}>
                Documents save as soon as you add them — you don&apos;t need to post a receipt to
                keep an attachment.
              </Text>
            ) : null}
            <PoAttachments poId={id} />
          </ScrollView>

          {readOnly ? null : (
            <View style={styles.footer}>
              {/* Liquid Glass: the floating glass bar (.item-actions) with
                  what this receipt takes beside the button. */}
              {lg ? <GlassActionBarBackdrop /> : null}
              {lg ? <GlassReceiptSummary lg={lg} {...receiptTotals(lines, draft)} /> : null}
              {/* Committing the receipt: the screen's one ink button. */}
              <Button
                block
                {...(lg ? { block: false } : null)}
                onPress={postReceipt}
                disabled={posting || !receivable}
              >
                {posting ? 'Posting…' : receivable ? 'Post receipt' : 'Fully received'}
              </Button>
              {/* Clear of the home indicator: the button sat in its strip. */}
              {lg ? null : <View style={{ height: Math.max(0, insets.bottom - SPACE.md) }} />}
            </View>
          )}
        </>
      )}

      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        {/* THE CAMERA CHROME IS DARK IN BOTH MODES (CAMERA, below), so the
            clock and battery over it are light; it was dark text on the black
            camera ground in light mode. */}
        <View style={cameraStyles.root}>
          <StatusBar style="light" />
          <SafeAreaView edges={['top']} style={cameraStyles.bar}>
            <View style={cameraStyles.barRow}>
              <Pressable
                onPress={() => setScannerOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                style={({ pressed }) => [cameraStyles.closeFrame, pressed && { opacity: 0.7 }]}
              >
                <View style={cameraStyles.closeBtn}>
                  <Text
                    style={cameraStyles.closeText}
                    numberOfLines={1}
                    maxFontSizeMultiplier={CLOSE_CAP}
                  >
                    Cancel
                  </Text>
                </View>
              </Pressable>
            </View>
          </SafeAreaView>
          <View style={cameraStyles.viewfinder}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              onBarcodeScanned={onScanned}
              barcodeScannerSettings={{
                barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr'],
              }}
            />
            {/* The reference finder: corner brackets and a resting line, no
                motion. Decoration only, so taps and VoiceOver pass through. */}
            <View style={cameraStyles.frameWrap} pointerEvents="none">
              <View style={cameraStyles.frame}>
                <View style={[cameraStyles.corner, cameraStyles.cornerTL]} />
                <View style={[cameraStyles.corner, cameraStyles.cornerTR]} />
                <View style={[cameraStyles.corner, cameraStyles.cornerBL]} />
                <View style={[cameraStyles.corner, cameraStyles.cornerBR]} />
                <View style={cameraStyles.scanLine} />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

/**
 * One size run: a heading, one row per size in scale order, and a subtotal in
 * the group's own counting unit — the native mirror of the web
 * `SizeRunReceiveGrid`.
 *
 * Each size still posts as its own receipt LINE, so the server (and the
 * `post_receipt_v2` call underneath it) sees exactly what it saw when this
 * screen spoke to the RPC directly — the SP-007b re-route to
 * `/api/v1/po/<id>/receipts` changed the transport, not the line shape.
 * Mobile never sends `lots` or `serials`, which is
 * fine for quantity variants and now also for `serial_optional` (0295/0296);
 * an item that is strictly `serial` still has to be received on the web, and
 * that is unchanged by this layout.
 */
function SizeRunCard({
  group,
  lines,
  draft,
  highlightLineId,
  onChangeReceived,
  onReceiveAll,
}: {
  group: PoRunGroup;
  lines: PoLine[];
  draft: Record<string, DraftLine>;
  highlightLineId: string | null;
  onChangeReceived: (lineId: string, value: string) => void;
  onReceiveAll: () => void;
}) {
  const { c, mode } = useTheme();
  const styles = PO_STYLES[mode];
  const received = React.useMemo(() => {
    const m: Record<string, string> = {};
    for (const l of lines) m[l.id] = draft[l.id]?.received ?? '';
    return m;
  }, [lines, draft]);
  const subtotal = poRunSubtotal(lines, received);
  const totalOrdered = lines.reduce((s, l) => s + l.quantity_ordered, 0);
  const anyOutstanding = lines.some((l) => poOutstanding(l) > 0);

  return (
    <View style={styles.runCard}>
      <View style={styles.runHeader}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.runName} numberOfLines={2}>
            {group.name}
          </Text>
          <Text style={styles.runMeta}>
            Size run · {lines.length} sizes · {totalOrdered} ordered
          </Text>
        </View>
        {anyOutstanding && (
          <Pressable
            onPress={onReceiveAll}
            accessibilityRole="button"
            style={({ pressed }) => [styles.allBtn, pressed && { opacity: 0.7 }]}
          >
            <Text style={styles.allBtnText} maxFontSizeMultiplier={ALL_CAP}>
              All
            </Text>
          </Pressable>
        )}
      </View>

      {lines.map((l) => {
        const outstanding = poOutstanding(l);
        const value = draft[l.id]?.received ?? '';
        return (
          <View
            key={l.id}
            style={[styles.runRow, highlightLineId === l.id && styles.runRowHighlighted]}
          >
            <Text style={styles.runSize}>{poSizeLabel(l.variantSize)}</Text>
            <Text style={styles.runOrdered}>
              {l.quantity_ordered} ord · {l.quantity_received} rec
            </Text>
            {outstanding === 0 ? (
              <View style={styles.runDoneRow}>
                <Check size={13} color={c.accent} strokeWidth={2} />
                <Text style={styles.runDone}>Full</Text>
              </View>
            ) : (
              <TextInput
                value={value}
                onChangeText={(v) => onChangeReceived(l.id, v)}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={c.ink3}
                style={styles.runInput}
                accessibilityLabel={`Receiving size ${poSizeLabel(l.variantSize)}`}
              />
            )}
          </View>
        );
      })}

      <Text style={styles.runSubtotal}>{poRunSubtotalLabel(subtotal, group.countingUnit)}</Text>
    </View>
  );
}

function Metric({
  label,
  value,
  tone,
  caption,
}: {
  label: string;
  value: number;
  tone?: 'primary' | 'danger';
  /** What the number means, under it (the Variance's web words). */
  caption?: string;
}) {
  const { c, mode } = useTheme();
  const lg = useGlass();
  // Liquid Glass: this screen's own recipe in the glass palette and faces,
  // with the iOS Receive board's shape over it (one pick; every element keeps
  // Classic's style key).
  const styles = lg ? glassRecipe(lg, makeStyles, glassPoShape) : PO_STYLES[mode];
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text
        style={[
          styles.metricValue,
          tone === 'primary' && { color: c.ink },
          tone === 'danger' && { color: c.critText },
        ]}
      >
        {value}
      </Text>
      {caption ? <Text style={styles.metricCaption}>{caption}</Text> : null}
    </View>
  );
}

function formatReceiptDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Dynamic Type: the chrome caps (lib/theme.ts TYPE_CEILING). Scan and the two
 * All buttons are controls in a row beside content they must not squeeze;
 * Cancel sits on the camera bar. Every name, SKU, quantity, label and note is
 * content and scales all the way, as before.
 */
const SCAN_CAP = capTo(14, TYPE_CEILING.control);
const ALL_CAP = capTo(14, TYPE_CEILING.control);
const CLOSE_CAP = capTo(13, TYPE_CEILING.chrome);

/**
 * The screen's styles for one mode's palette, built once per mode at load
 * (PO_STYLES), so a memoised row and a style array stay the same objects
 * from one render to the next. The screen was on the light-only legacy theme
 * alias and stayed light in dark mode; it follows the device now.
 */
function makeStyles(c: Palette) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: c.paper },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: SPACE.lg,
      gap: SPACE.sm,
    },
    // The order screen's top bar: the 44 pt chip frame, 3 pt outside the 38 pt chip.
    topbar: { paddingHorizontal: 9, paddingTop: 5, flexDirection: 'row' },
    headerBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACE.md,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.hair,
    },
    // The PO number is a code: the reference's mono face.
    title: { color: c.ink, fontFamily: FONT.mono, fontSize: 20, letterSpacing: 0.2 },
    subtitle: { color: c.ink3, fontFamily: FONT.displayRegular, fontSize: 13, marginTop: 4 },
    muted: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 14,
      padding: SPACE.lg,
      textAlign: 'center',
    },
    errorTitle: { color: c.ink, fontFamily: FONT.display, fontSize: 17, textAlign: 'center' },
    errorBody: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 13.5,
      lineHeight: 19,
      textAlign: 'center',
      paddingHorizontal: SPACE.lg,
    },
    fullyReceivedRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 6,
      marginTop: SPACE.sm,
    },
    checkIcon: { marginTop: 2 },
    fullyReceived: { flex: 1, color: c.accent, fontFamily: FONT.display, fontSize: 13 },
    notesBlock: { marginTop: SPACE.lg, gap: SPACE.xs },
    // A note is prose: the body face on the card fill (the boxes on a line
    // card are recessed; this one sits on the page).
    notesInput: {
      minHeight: 72,
      textAlignVertical: 'top',
      fontFamily: FONT.displayRegular,
      fontSize: 15,
      backgroundColor: c.card,
    },
    attachHint: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 12.5,
      lineHeight: 17,
      paddingHorizontal: SPACE.md,
      marginTop: SPACE.lg,
      marginBottom: SPACE.xs,
      textAlign: 'center',
    },
    // A secondary control beside the PO: outlined (the stronger border on the
    // card fill), 44pt, so Post receipt stays the one ink button.
    scanBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.hair2,
      backgroundColor: c.card,
      flexShrink: 0,
    },
    scanBtnText: { color: c.ink, fontFamily: FONT.display, fontSize: 14 },
    lineCard: {
      backgroundColor: c.card,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: c.hair,
      padding: 14,
      marginBottom: SPACE.sm,
    },
    // The line a scan just filled, for two seconds: the accent edge on the
    // accent wash (it was a green glow).
    lineCardHighlighted: { borderColor: c.accent, backgroundColor: c.accentWash },
    runCard: {
      backgroundColor: c.card,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: c.hair,
      padding: 14,
      marginBottom: SPACE.sm,
    },
    runHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACE.sm,
      marginBottom: SPACE.sm,
    },
    runName: { color: c.ink, fontFamily: FONT.display, fontSize: 15 },
    runMeta: { color: c.ink3, fontFamily: FONT.monoRegular, fontSize: 11.5, marginTop: 3 },
    runRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACE.sm,
      paddingVertical: SPACE.xs,
      borderRadius: 8,
    },
    runRowHighlighted: { borderWidth: 1, borderColor: c.accent, backgroundColor: c.accentWash },
    // Dynamic Type: all three of these were HARD widths. At 2x a 15pt size label
    // is ~39pt, so `XXXL` fractured inside the 64pt cell, and `runOrdered`
    // (flex: 1) was the only shrinkable child in the row, so it absorbed the
    // whole deficit and collapsed to nothing. minWidth lets each cell grow to its
    // own content while still column-aligning at default size.
    runSize: { color: c.ink, fontFamily: FONT.mono, fontSize: 15, minWidth: 64 },
    runOrdered: {
      color: c.ink3,
      fontFamily: FONT.monoRegular,
      fontSize: 11.5,
      flex: 1,
      minWidth: 0,
    },
    runDoneRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 4,
      minWidth: 96,
    },
    runDone: { color: c.accent, fontFamily: FONT.display, fontSize: 12.5 },
    // A quantity box: the reference's count input, recessed (sunk) with the
    // stronger border, mono figures, at least 44pt tall.
    runInput: {
      backgroundColor: c.sunk,
      color: c.ink,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.hair2,
      fontFamily: FONT.mono,
      fontSize: 16,
      minWidth: 96,
      minHeight: 44,
      textAlign: 'right',
    },
    runSubtotal: {
      color: c.ink,
      fontFamily: FONT.display,
      fontSize: 12.5,
      marginTop: SPACE.sm,
      paddingTop: SPACE.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.hair,
    },
    lineName: { color: c.ink, fontFamily: FONT.display, fontSize: 15, lineHeight: 20 },
    lineMeta: { color: c.ink3, fontFamily: FONT.monoRegular, fontSize: 11.5, marginTop: 3 },
    // Dynamic Type: Ordered / Already / Variance. The three uppercase labels need
    // ~336pt at 2x against ~345pt of card interior and overflow just past that,
    // and nothing in the row is shrinkable — so it wraps instead.
    lineMetricsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: SPACE.sm,
      gap: SPACE.md,
    },
    metric: {},
    metricLabel: {
      color: c.ink3,
      fontFamily: FONT.mono,
      fontSize: 10,
      textTransform: 'uppercase',
      letterSpacing: 1,
    },
    metricValue: { color: c.ink, fontFamily: FONT.mono, fontSize: 16, marginTop: 3 },
    metricCaption: {
      color: c.ink3,
      fontFamily: FONT.displayRegular,
      fontSize: 11.5,
      marginTop: 2,
    },
    qtyRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: SPACE.sm,
      marginTop: SPACE.md,
    },
    qtyField: { flex: 1 },
    qtyLabel: { color: c.ink3, fontFamily: FONT.display, fontSize: 12, marginBottom: 4 },
    qtyInput: {
      backgroundColor: c.sunk,
      color: c.ink,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.hair2,
      fontFamily: FONT.mono,
      fontSize: 16,
      minHeight: 44,
    },
    // "All" fills what is left to receive: an outlined control, 44pt square
    // at the least, beside the box it fills.
    allBtn: {
      minHeight: 44,
      minWidth: 52,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.hair2,
      backgroundColor: c.card,
    },
    allBtnText: { color: c.ink, fontFamily: FONT.display, fontSize: 14 },
    historySection: { marginTop: SPACE.lg },
    // A notice about this PO (a draft, a missing permission, a part that did
    // not load): the warning wash with its own words, as the lists' stale
    // banners (it was a light card with a warning-coloured hairline).
    partNotice: {
      backgroundColor: c.warnWash,
      borderRadius: 10,
      padding: 12,
      marginBottom: SPACE.sm,
      gap: SPACE.sm,
    },
    partNoticeText: {
      color: c.warnText,
      fontFamily: FONT.displayRegular,
      fontSize: 13.5,
      lineHeight: 19,
    },
    partRetry: {
      alignSelf: 'flex-start',
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.hair2,
      backgroundColor: c.card,
      justifyContent: 'center',
    },
    partRetryText: { color: c.ink, fontFamily: FONT.display, fontSize: 13.5 },
    historyHeading: {
      color: c.ink3,
      fontFamily: FONT.mono,
      fontSize: 11,
      textTransform: 'uppercase',
      letterSpacing: 1.5,
      marginBottom: SPACE.sm,
    },
    historyCard: {
      backgroundColor: c.card,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: c.hair,
      padding: 12,
      marginBottom: SPACE.sm,
    },
    historyTopRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: SPACE.sm,
    },
    historyNumber: { color: c.ink, fontFamily: FONT.mono, fontSize: 13, flexShrink: 1 },
    historyDate: { color: c.ink3, fontFamily: FONT.displayRegular, fontSize: 12 },
    historyMeta: { color: c.ink3, fontFamily: FONT.displayRegular, fontSize: 12.5, marginTop: 4 },
    footer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      padding: SPACE.md,
      backgroundColor: c.paper,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.hair,
    },
  });
}

const PO_STYLES: Record<ThemeMode, ReturnType<typeof makeStyles>> = {
  light: makeStyles(palette('light')),
  dark: makeStyles(palette('dark')),
};

/**
 * THE CAMERA CHROME IS DARK IN BOTH MODES. The scanner's bar and viewfinder
 * sit over a live camera, which does not change with the device's mode, so
 * they draw from the dark palette whatever the mode is: the same camera as
 * the Scan tab and the count scanner (DESIGN-SPEC 10: the viewfinder and the
 * reticle are fixed colours).
 */
const CAMERA_PALETTE = palette('dark');
const CAMERA = {
  /** The bar and the ground behind the camera: the reference viewfinder. */
  surface: '#0a0b09',
  ink: CAMERA_PALETTE.ink,
  /** A control on the bar: the raised fill with an outline at 3:1. */
  chip: CAMERA_PALETTE.card,
  chipBorder: CAMERA_PALETTE.ink4,
  /** Corner brackets and scan line: the reference's dark-mode mint. */
  reticle: CAMERA_PALETTE.accent,
} as const;

const cameraStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: CAMERA.surface },
  bar: { backgroundColor: CAMERA.surface },
  barRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
  },
  // Cancel is a button in a frame at least 44pt tall around the pill.
  closeFrame: { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  closeBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: CAMERA.chipBorder,
    backgroundColor: CAMERA.chip,
  },
  closeText: { color: CAMERA.ink, fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 13 },
  viewfinder: { flex: 1, backgroundColor: CAMERA.surface },
  frameWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  frame: { width: 260, height: 220 },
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
    top: '50%',
    marginTop: -1,
    height: 2,
    borderRadius: 1,
    backgroundColor: CAMERA.reticle,
    opacity: 0.7,
  },
});
