import * as Network from 'expo-network';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Check, ChevronLeft } from 'lucide-react-native';
import * as React from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  COUNT_LINKED_EXCEPTIONS_UNAVAILABLE_COPY,
  COUNT_SHEET_PRINT_TOGETHER_COPY,
  CYCLE_COUNT_REFERENCE_UNAVAILABLE,
  countFilterLabel,
  countFromText,
  exceptionUnrecognizedCopy,
  offlineCaptureAt,
  offlineCaptureLabel,
  parseCountFilterCriteria,
  variantLabel,
  type CountFilterCriteria,
} from '@stockpilot/core';

import { CycleCountReassignSheet } from '@/components/cycle-count-reassign-sheet';
import { FinishedCountNotes, FinishedLineNote } from '@/components/cycle-count-finished-notes';
import { CycleCountReleaseSheet } from '@/components/cycle-count-release-sheet';
import { SyncStatusBadge } from '@/components/SyncStatusBadge';
import { Button } from '@/components/ui/button';
import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import {
  GlassCountTitle,
  GlassRowSeparator,
  glassCountBox,
  glassCountRowEdges,
  glassCountStyles,
} from '@/components/ui/glass/screens/count';
import { useGlass } from '@/components/ui/glass/use-glass';
import { IconChip } from '@/components/ui/row';
import { StockBar } from '@/components/ui/stock-bar';
import { BUTTON_RADIUS, buttonTone, pillTone } from '@/components/ui/tones';
import { useAuth } from '@/lib/auth-context';
import { aiScanModuleOff } from '@/lib/ai-scan-answer';
import { useEnabledModulesState } from '@/lib/enabled-modules';
import {
  countFooter,
  fetchCountCloseGate,
  rememberedCloseGate,
  type CloseGateState,
} from '@/lib/count-close-gate';
import {
  createLineGoneNotice,
  countNotClearedAlert,
  countNotSavedAlert,
} from '@/lib/count-save-refusal';
import { notACountMessage } from '@/lib/count-box-words';
import {
  countFooterNoteScrolls,
  fontScaleKey,
  footerReservation,
  countScanRowStacked,
  postLabelCapped,
  shouldCountHeaderScroll,
  shouldGlassCountHeaderScroll,
} from '@/lib/dynamic-type-layout';
import { scrollToClearKeyboard } from '@/lib/keyboard-clearance';
import {
  cacheCycleCount,
  cacheWriteScope,
  clearLocalLine,
  countStoredForLiveAccount,
  getCycleCount,
  pendingCountFor,
  updateLocalLine,
  type CachedCycleCountHeader,
  type CachedCycleCountLine,
} from '@/lib/cycle-count-cache';
import { cycleCountHeaderView, cycleCountIsOpen } from '@/lib/cycle-count-header';
import { partialCountSentence, POST_PARTIAL_LINES_SENTENCE } from '@/lib/lines-cut';
import { bookReportExportMode } from '@/lib/book-order-totals-view';
import { takeFilterStartNotice } from '@/lib/count-filter';
import {
  COUNT_SHEET_PRINT_ON_WEB_COPY,
  countSheetPartChoices,
  countSheetPrintFallbackName,
  countSheetPrintLabels,
  countSheetPrintPath,
  countSheetPrintTitle,
  describeCountSheetPrintError,
} from '@/lib/count-sheet-print';
import { exportAndShareReport } from '@/lib/report-export-download';
import { canAddCountNote, isFinishedCount } from '@/lib/cycle-count-notes';
import { fetchAllCycleCountLines } from '@/lib/cycle-count-lines-fetch';
import { readLandingPlaces, postConfirmMessage, postLandingLines } from '@/lib/count-post-landing';
import { postCycleCountErrorMessage } from '@/lib/cycle-count-post-errors';
import { cycleCountSync, useSyncStatus } from '@/lib/cycle-count-sync';
import { postCycleCount } from '@/lib/cycle-counts-api';
import {
  getCountLinkedExceptions,
  linkedLineDestination,
  type MobileCountLinkedException,
  type MobileCountLinkedExceptions,
} from '@/lib/exceptions-api';
import { LINKS_NONE, exceptionsByItem, findConflicts } from '@/lib/cycle-count-line-lookups';
import { createDraftDebouncer } from '@/lib/draft-debouncer';
import { reportPhoneSaveFailure } from '@/lib/phone-save-report';
import { supabase } from '@/lib/supabase';
import { useOrg } from '@/lib/use-org';
import {
  type CountLoadKey,
  countLoadClearsScreen,
  countAnswerStillShown,
  countLoadDraftAction,
  countReloadIsQuiet,
} from '@/lib/count-access-refresh';
import { countReadFailedView } from '@/lib/count-read-failed';
import {
  CYCLE_COUNTS_NOT_AVAILABLE,
  NOT_SYNCED_YET,
  SAVED_ACCESS_UNREADABLE,
} from '@/lib/screen-access';
import {
  retrySavedAccess,
  useCreateControlOffer,
  useDrawerEntryAccess,
} from '@/lib/use-screen-access';
import { retryWorkspace, useWorkspace } from '@/lib/use-workspace';
import { FONT, RADIUS, TYPE_CEILING, capTo, radius, space } from '@/lib/theme';
import { useHoldAppearanceAdoptionWhileFocused } from '@/lib/appearance/use-adoption-hold';
import { useTheme } from '@/lib/use-theme';

/** The joined item columns the variant label is built from. */
interface VariantItemRow {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  variant_size: string | null;
  jersey_number: string | null;
}

interface UiLine {
  id: string;
  itemId: string;
  itemName: string;
  itemSku: string;
  itemBarcode: string | null;
  /** "Size 10", "#12 · Size XL" — WHICH VARIANT this line is. Null for a
   *  non-sports item, where nothing extra renders. */
  itemVariantLabel: string | null;
  expected: number;
  counted: number | null;
  localDirty: boolean;
  /** When the server's count was physically taken, for a count synced from
   *  an offline phone (server 0369): measured against the book at that
   *  moment, so whoever posts sees when (owner default D7). */
  offlineCapturedAt: string | null;
}

const SAVE_DEBOUNCE_MS = 300;

/** Said when the copy of this count saved on the phone cannot be read. */
const COUNT_UNREADABLE_ON_PHONE = 'This count could not be read on this phone.';
/** A fetch the phone's cache discarded twice running (cycle-count-cache.ts
 *  cacheCycleCount): see load and the store in loadOnce. */
const COUNT_NOT_SAVED_AFTER_A_CHANGE =
  'This count could not be saved on this phone: the account, the workspace or the offline copy changed while it was loading.';
/** What one pass of the screen's load answers: 'discarded' when the cache
 *  discarded the count that pass fetched. */
type LoadPass = 'discarded' | undefined;

/** Whether a box holds nothing at all: emptied, or only spaces. */
function isEmptyBox(raw: string): boolean {
  return raw.trim() === '';
}

/**
 * The count a box holds, as the line saver reads it: a plain number of zero
 * or more, or null for an empty box and anything else (core countFromText,
 * the rule the web count screen and the AI review read a box by too). A lone
 * minus sign, a second point ("1.2.3") or a comma ("2,5") is not a count, and
 * is never read as the number before it: parseFloat saved "1.2.3" as 1.2 and
 * "2,5" as 2. The saver and Post both read a box through this one rule, so
 * they cannot disagree.
 */
function countFromBox(raw: string): number | null {
  if (isEmptyBox(raw)) return null;
  return countFromText(raw);
}

/**
 * Whether a box's edit has not finished saving. The line saver writes a box
 * SAVE_DEBOUNCE_MS after the last keystroke, and its save then waits its turn
 * among the phone's writes (a snapshot pull or the count's own caching can
 * hold that queue for a while); a box's draft is dropped only once its own
 * save has finished (withoutSavedDraft), and by then its outbox row is
 * queued. So any draft left is a save still waiting or running, and Post
 * waits for it ("Sync first").
 *
 * Every draft counts, whatever the line shows: the line's count on screen is
 * set only when its save finishes, so it can trail the phone's store. An
 * emptied box over a line still shown uncounted used to count as nothing to
 * save, while the count typed in it a moment before was still being written:
 * that count was then queued and sent after Post had said the line would be
 * skipped (B4a). A box that holds something that is not a count is never
 * saved; Post names those first (linesNotACount).
 */
function hasUnsavedEdit(draft: Readonly<Record<string, string>>): boolean {
  return Object.keys(draft).length > 0;
}

/**
 * The lines whose box holds something that is not a count of zero or more (a
 * lone minus sign, a stray point, a second point, a comma: countFromBox). The
 * saver saves nothing for such a box, so its line keeps the count saved
 * before, and a post would apply a number the box does not show. Post names
 * them and waits (B4a).
 */
function linesNotACount<L extends { id: string }>(
  draft: Readonly<Record<string, string>>,
  lines: readonly L[],
): L[] {
  return lines.filter((l) => {
    const raw = draft[l.id];
    return raw !== undefined && !isEmptyBox(raw) && countFromBox(raw) === null;
  });
}

/**
 * The drafts once a box's save has finished: its draft goes, so the box
 * shows what was saved, unless the person typed in the box again while the
 * save ran. That newer text is waiting for its own save, so it stays on
 * screen and still counts as unsaved (the box used to flick back to the
 * older value until the newer save landed).
 */
function withoutSavedDraft(
  draft: Record<string, string>,
  lineId: string,
  raw: string,
): Record<string, string> {
  if (draft[lineId] !== raw) return draft;
  const { [lineId]: _saved, ...rest } = draft;
  return rest;
}

export default function CycleCountDetail() {
  const router = useRouter();
  // A Design adopted from the account waits while a count is being entered
  // (Liquid Glass item 32).
  useHoldAppearanceAdoptionWhileFocused('count');
  // The device's palette (it was the light-only legacy alias, so the screen
  // stayed light in dark mode under a sync badge that followed the device).
  const { c } = useTheme();
  // Liquid Glass (iOS-Count.dc.html): the glass nav, the title block, the
  // lines as one grouped surface and the entry card at the foot; every
  // Classic control, box, gate and sentence stays where it is.
  const lg = useGlass();
  const { fontScale, height: windowHeight } = useWindowDimensions();
  // A live text-size change left the rows, the Expected note and the footer at
  // their old measured size with the text drawn at the new one, so it clipped
  // until the screen was opened again (walk E; the same stale measurement as
  // docket B10, React Native's, not this screen's styles). What is laid out at
  // one size carries this key, so a new size remounts and measures it afresh.
  // The scroll itself keeps its place; the finished count's notes keep their
  // unsent note.
  const scaleKey = fontScaleKey(fontScale);
  // The keyboard: the scroll's automaticallyAdjustKeyboardInsets brings only
  // the caret to the keyboard's edge, once, so a tall box at the larger sizes
  // ended part under the keyboard, and further under when typing grew its row.
  // The box being typed in is kept whole above the keyboard, with room
  // (lib/keyboard-clearance.ts), when the keyboard shows and when its row moves.
  const scrollRef = React.useRef<FlatList<UiLine>>(null);
  const scrollY = React.useRef(0);
  const keyboardTop = React.useRef<number | null>(null);
  const focusedLine = React.useRef<string | null>(null);
  const countInputs = React.useRef(new Map<string, TextInput>());
  const keepFocusedBoxClear = React.useCallback(() => {
    const top = keyboardTop.current;
    const lineId = focusedLine.current;
    const input = lineId ? countInputs.current.get(lineId) : undefined;
    if (top === null || !input) return;
    input.measureInWindow((_x, y, _w, h) => {
      const by = scrollToClearKeyboard(y + h, top);
      if (by > 0) {
        scrollRef.current?.scrollToOffset({ offset: scrollY.current + by, animated: true });
      }
    });
  }, []);
  React.useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const shown = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e.endCoordinates.screenY;
      keepFocusedBoxClear();
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [keepFocusedBoxClear]);
  const outline = buttonTone('outline', c);
  const post = buttonTone('primary', c);
  const insets = useSafeAreaInsets();
  // A cold-start link (a notification tap with the app closed) opens this
  // screen with no history under it, and going back is then a no-op that
  // leaves the person stuck here. Fall back to the cycle-count list.
  const leave = React.useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/cycle-counts');
  }, [router]);
  // Counting + posting are WRITES (stock:adjust). A cycle_counts:read-only
  // viewer gets a read-only view: inputs frozen, no post footer — mirroring
  // the web detail's canAdjust=false mode. The API enforces server-side.
  // Both follow the create-control rule (screen-access.ts createControlOffer):
  // the saved set when this account has one here; before the first sync, the
  // role's defaults once the role is known (a viewer's do not hold
  // stock:adjust). While that is not settled, entry stays enabled.
  const writeOffer = useCreateControlOffer('stock:adjust');
  const canWrite = writeOffer !== 'hidden';
  // Manager+ proxy: only manager/admin/owner hold cycle_counts:assign, and the
  // server 0282 lock lets managers override the assignee. Used below. Shown
  // only when offered: staff's defaults do not hold it, so a staff member is
  // never offered Reassign before the first sync.
  const assignOffer = useCreateControlOffer('cycle_counts:assign');
  const canManage = assignOffer === 'offered';
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const syncSnapshot = useSyncStatus();

  const { orgId, loading: workspaceLoading } = useOrg();
  // Only "no workspace yet, and its load still running" decides anything
  // here. The hook also reports loading while a workspace is shown (a token
  // refresh, another screen using it mounting): that must not make a new
  // load, which would blank the count to its spinner and fetch it twice.
  const waitingForWorkspace = !orgId && workspaceLoading;
  // Whether this member may see cycle counts (the side menu's rule, decided
  // once the saved permissions and modules are read: screen-access.ts). Asked
  // before the copy on this phone or the database is read.
  const access = useDrawerEntryAccess('/cycle-counts');
  // The organization's timezone for the "Counted offline <time>" label, so
  // the phone and the web review name the same moment. Fail-soft: without it
  // (offline, a refused read) the device's own zone is used.
  const [orgTimeZone, setOrgTimeZone] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void (async () => {
      try {
        const { data } = await supabase
          .from('organizations')
          .select('timezone')
          .eq('id', orgId)
          .maybeSingle();
        const tz = (data as { timezone?: unknown } | null)?.timezone;
        if (!cancelled && typeof tz === 'string' && tz) setOrgTimeZone(tz);
      } catch {
        // The label falls back to the device zone.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId]);
  const [header, setHeader] = React.useState<CachedCycleCountHeader | null>(null);
  const [lines, setLines] = React.useState<UiLine[]>([]);
  const [draft, setDraft] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(true);

  // Assignee lock (mirrors the server 0282 RLS + service guard): a count
  // assigned to another employee is READ-ONLY here for a non-manager —
  // inputs frozen and the Scan / AI Scan entry points hidden — so the count
  // screen matches what the server will actually allow. Unassigned counts
  // stay open (parity with the RLS `assigned_to IS NULL` predicate). Managers
  // override. Header not loaded yet → treat as writable so first paint isn't
  // wrongly frozen; the write itself is still server-enforced.
  const isAssignee = !header?.assignedTo || header.assignedTo === user?.id;
  const canAdjust = canWrite && (isAssignee || canManage);
  // AI Scan is drawn unless this workspace's saved module set says AI Shelf
  // Scan is off (ai-scan-answer.ts): never decided from the default set.
  const aiScanOff = aiScanModuleOff(useEnabledModulesState());
  // The scan buttons leave the title's row from the first accessibility size up (N158).
  const scanRowStacked = countScanRowStacked(fontScale);
  const [releaseOpen, setReleaseOpen] = React.useState(false);
  const [reassignOpen, setReassignOpen] = React.useState(false);
  const [posting, setPosting] = React.useState(false);
  // Measured height of the pinned post footer — its label is capped to one
  // line at accessibility text sizes, but the list's bottom reservation still
  // follows what is measured.
  const [footerHeight, setFooterHeight] = React.useState<number | null>(null);
  const [pendingForThis, setPendingForThis] = React.useState(0);
  const [emptyState, setEmptyState] = React.useState<'none' | 'offline-uncached' | 'read-failed'>(
    'none',
  );
  /** The server's own message for a refused read, shown instead of an empty
   *  count. Only ever set when there is no cached snapshot to fall back to. */
  const [readError, setReadError] = React.useState<string | null>(null);
  // The count's scope ('warehouse' | 'selection'), from the online read only:
  // the offline cache does not store it, so offline the subtitle falls back
  // to what the cache knows.
  const [scope, setScope] = React.useState<string | null>(null);
  // The filter the count was started from (F14), from the online read only, as the scope.
  const [criteria, setCriteria] = React.useState<CountFilterCriteria | null>(null);
  // Its warehouse is named by the filter's own id (the current name this phone knows), never by
  // the count's header warehouse; the name saved at start otherwise (core countFilterLabel).
  const { warehouses } = useWorkspace();
  const warehouseNameById = (whId: string) => warehouses.find((w) => w.id === whId)?.name ?? null;
  const [printing, setPrinting] = React.useState(false);
  // A second tap while the sheet downloads does nothing (the state would come too late).
  const printingRef = React.useRef(false);
  // The latest openPrint, for the start alert's button (it outlives the render that drew it).
  const printRef = React.useRef<(lineTotal: number) => void>(() => undefined);
  const [conflictBanner, setConflictBanner] = React.useState<string | null>(null);

  // WHO MAY POST (F1-2). Staff count; managers post (ledger.post_cycle_count
  // is manager-only). The Post footer follows core cycleCountCloseGate, fed
  // the role and effective permissions from /api/v1/me/permissions, read
  // when the screen opens online and remembered for this session. Never
  // guessed: before an answer the footer says so.
  const userId = user?.id ?? null;
  const [closeGate, setCloseGate] = React.useState<CloseGateState>(() => {
    const known = rememberedCloseGate(userId, orgId);
    return known ? { kind: 'known', gate: known } : { kind: 'loading' };
  });
  const [closeGateNonce, setCloseGateNonce] = React.useState(0);

  // THE EXCEPTIONS A RECOUNT LINKED TO THIS COUNT (F1-2): a chip on each
  // linked line and, while the phone's line matches what the server read,
  // where its difference lands when posted. Online only; a failed read says
  // so, never "none".
  const [linked, setLinked] = React.useState<
    { kind: 'none' } | { kind: 'ready'; data: MobileCountLinkedExceptions } | { kind: 'failed' }
  >({ kind: 'none' });
  // The server's counted_location_id per line, from the online read (the
  // phone's cache does not keep it): the destination is shown only while it
  // matches the one the linked answer was worked out from.
  const [serverLocations, setServerLocations] = React.useState<ReadonlyMap<string, string | null>>(
    () => new Map(),
  );

  // A finished count's reason and note per line, from the online read only (the
  // phone's cache does not keep them).
  const [lineNotes, setLineNotes] = React.useState<
    ReadonlyMap<string, { reason: string | null; notes: string | null }>
  >(() => new Map());

  // How many times OK was answered on "Count not saved" for a line no longer
  // on this phone (lineSaver below is created once and can only set state;
  // the effect after loadOnce reloads or leaves).
  const [lineGoneAnswered, setLineGoneAnswered] = React.useState(0);

  // What the last load ran for: the count, the workspace, the account and the
  // access (count-access-refresh.ts CountLoadKey), set by the load effect
  // below. Every answer on this screen that lands after an await notes the
  // key it started under and is dropped when the key has changed since
  // (countAnswerStillShown): the screen has cleared what it drew and reads
  // again for the key it has now, so an answer read for another account,
  // workspace or count is never drawn over it.
  const lastLoadKey = React.useRef<CountLoadKey | null>(null);

  // Debounced local saves (updateLocalLine + the outbox row), FLUSHED on
  // unmount: a count typed within SAVE_DEBOUNCE_MS of leaving the screen used
  // to be dropped (see draft-debouncer.ts). Created once; the save touches
  // only stable state setters, module functions and lastLoadKey, which it
  // reads when a save runs, never while the screen renders.
  const [lineGoneNotice] = React.useState(() =>
    createLineGoneNotice((title, message, buttons, options) =>
      Alert.alert(title, message, buttons, options),
    ),
  );
  // eslint-disable-next-line react-hooks/refs -- lastLoadKey is read inside the debounced save, after render, never during it
  const [lineSaver] = React.useState(() => {
    const saver = createDraftDebouncer(SAVE_DEBOUNCE_MS, (lineId, raw) => {
      void (async () => {
        // The key the save is made under: what it answers is drawn, or said,
        // only while the screen still shows it.
        const savedUnder = lastLoadKey.current;
        const stillHere = () => countAnswerStillShown(savedUnder, lastLoadKey.current);
        const num = countFromBox(raw);
        if (num === null) {
          // An emptied box clears the line's saved count, as the web count
          // screen does: the line is uncounted again and Post skips it. It
          // used to keep the count saved before, which Post then applied
          // while the box showed nothing (B4a). Anything else that is not a
          // count (a lone minus sign) saves nothing; Post waits on it.
          if (!isEmptyBox(raw)) return;
          let cleared: Awaited<ReturnType<typeof clearLocalLine>>;
          try {
            cleared = await clearLocalLine(lineId);
          } catch (e) {
            // Not cleared and nothing queued: the clear is queued by the same
            // writer as a count, so it is refused in the same cases, or the
            // phone's store failed. Said as a refused count is; the box stays
            // empty over a line that keeps its count, so Post still waits for
            // it, and Try again clears it again.
            reportPhoneSaveFailure(e, 'cycle-count.clear');
            if (!stillHere()) return;
            const { title, message } = countNotClearedAlert(e);
            Alert.alert(title, message, [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Try again', onPress: () => saver.schedule(lineId, raw) },
            ]);
            return;
          }
          if (!stillHere()) return;
          if (cleared) {
            setLines((curr) =>
              curr.map((l) =>
                l.id === lineId
                  ? { ...l, counted: null, localDirty: true, offlineCapturedAt: null }
                  : l,
              ),
            );
          }
          setDraft((d) => withoutSavedDraft(d, lineId, raw));
          if (!cleared) return;
          await cycleCountSync.refreshPendingCount();
          void cycleCountSync.forceSync();
          return;
        }

        let queued: Awaited<ReturnType<typeof updateLocalLine>>;
        try {
          queued = await updateLocalLine(lineId, num);
        } catch (e) {
          // Not saved and not queued: the outbox refused it (no account, or
          // the workspace still loading) or the phone's store failed. Said
          // (count-save-refusal.ts); the box keeps the number, so Post still
          // waits for it, and Try again saves it again. A store failure is
          // reported to the team (phone-save-report.ts), as it was when it
          // escaped unhandled.
          reportPhoneSaveFailure(e, 'cycle-count.save');
          if (!stillHere()) return;
          const { title, message } = countNotSavedAlert(e);
          Alert.alert(title, message, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Try again', onPress: () => saver.schedule(lineId, raw) },
          ]);
          return;
        }
        if (!stillHere()) return;
        if (queued === null) {
          // The line is no longer in this phone's copy of the count: nothing
          // was saved or queued, so nothing is marked saved. Said, once at a
          // time and never after the screen closed; OK loads the count again
          // or leaves (reloadAfterLineGone).
          lineGoneNotice.say(() => setLineGoneAnswered((n) => n + 1));
          return;
        }
        setLines((curr) =>
          curr.map((l) =>
            // A new local count replaces the server's, so its capture time
            // no longer describes this line.
            l.id === lineId ? { ...l, counted: num, localDirty: true, offlineCapturedAt: null } : l,
          ),
        );
        setDraft((d) => withoutSavedDraft(d, lineId, raw));

        await cycleCountSync.refreshPendingCount();
        void cycleCountSync.forceSync();
      })();
    });
    return saver;
  });

  // Resolve the user's org once — needed to scope server fetches.

  function hydrateFromSnapshot(snap: {
    header: CachedCycleCountHeader;
    lines: CachedCycleCountLine[];
  }) {
    setHeader(snap.header);
    const ui: UiLine[] = snap.lines
      .map((l) => ({
        id: l.id,
        itemId: l.itemId,
        itemName: l.itemName,
        itemSku: l.itemSku,
        itemBarcode: l.itemBarcode,
        itemVariantLabel: l.itemVariantLabel,
        expected: l.expected,
        counted: l.counted,
        localDirty: l.localDirty,
        offlineCapturedAt: l.offlineCapturedAt,
      }))
      .sort((a, b) => a.itemName.localeCompare(b.itemName));
    setLines(ui);
  }

  /**
   * Load order:
   *   1. Read SQLite cache → if hit, render immediately.
   *   2. If we're online, ALSO fetch fresh from Supabase and merge
   *      (server-wins for clean lines, local-wins for dirty).
   *   3. If cache missed AND offline → show empty state.
   */
  // NOTE: `loading` starts true and `emptyState`/`readError` start clean, so
  // load() needs no synchronous pre-await resets on mount; the retry buttons
  // reset those flags themselves before re-invoking load(). This is one pass
  // of it: load() below runs a second when the cache discarded the first.
  const loadOnce = React.useCallback(async (): Promise<LoadPass> => {
    if (!id) return;
    // The key this pass started under: after each await, an answer for a key
    // the screen no longer shows is dropped (countAnswerStillShown).
    const startedUnder = lastLoadKey.current;
    const stillHere = () => countAnswerStillShown(startedUnder, lastLoadKey.current);
    // Not before it is known (the spinner stays; this runs again once it is),
    // and not at all for a member who may not see cycle counts, or when what
    // the phone saved about the member's access could not be read (said, with
    // Retry, never a spinner that does not end).
    if (access === 'unknown') return;
    if (access === 'denied' || access === 'unreadable') {
      setReadError(access === 'denied' ? CYCLE_COUNTS_NOT_AVAILABLE : SAVED_ACCESS_UNREADABLE);
      setEmptyState('read-failed');
      setLoading(false);
      return;
    }
    // Not synced yet for this member (screen-access.ts): of what is stored,
    // only a count this account fetched from the server in this workspace.
    let mayReadStored = access === 'allowed';
    if (access === 'not-synced') {
      try {
        mayReadStored = await countStoredForLiveAccount(id);
      } catch {
        mayReadStored = false;
      }
      if (!stillHere()) return;
    }

    // The copy saved on this phone. A read that fails is said, never a
    // spinner that does not end: load() is fire-and-forget, so a throw here
    // went unhandled and left the screen loading with nothing to explain it.
    // Online, the fetch below still runs (and stores and re-reads the count).
    let cached: Awaited<ReturnType<typeof getCycleCount>> = null;
    let cacheUnreadable = false;
    if (mayReadStored) {
      try {
        cached = await getCycleCount(id);
      } catch {
        cacheUnreadable = true;
      }
      if (!stillHere()) return;
    }
    if (cached) {
      hydrateFromSnapshot(cached);
      setLoading(false);
    }

    let online = false;
    try {
      const ns = await Network.getNetworkStateAsync();
      online = Boolean(ns.isConnected && ns.isInternetReachable !== false);
    } catch {
      online = true;
    }
    if (!stillHere()) return;

    if (!online) {
      // The linked exceptions are read online only: none are kept from an
      // earlier read.
      setLinked({ kind: 'none' });
      if (!cached) {
        // "Not cached" only when the phone's store answered that it has no
        // copy; a store that could not be read says so.
        if (cacheUnreadable) {
          setReadError(COUNT_UNREADABLE_ON_PHONE);
          setEmptyState('read-failed');
        } else if (access === 'not-synced') {
          setReadError(NOT_SYNCED_YET);
          setEmptyState('read-failed');
        } else {
          setEmptyState('offline-uncached');
        }
        setLoading(false);
      }
      return;
    }
    if (!orgId) {
      // Still loading the workspace (a cold start): the spinner stays, and
      // this runs again when the load ends (waitingForWorkspace is in its deps).
      if (waitingForWorkspace) return;
      // Online with no workspace known for this account once the load has
      // ended (a first sign-in offline, then the connection back): with no
      // copy on screen, said with Retry, never a spinner that does not end.
      // The workspace is asked for again; when it arrives, the load runs again
      // for it.
      if (!cached) {
        setReadError(NOT_SYNCED_YET);
        setEmptyState('read-failed');
        setLoading(false);
      }
      void retryWorkspace();
      return;
    }

    // The cache and the account this fetch is for, noted before it is sent:
    // an answer that lands after a sign-out, a workspace switch or another
    // account's sign-in is not stored (cycle-count-cache.ts cacheCycleCount).
    const fetchedUnder = await cacheWriteScope();
    // Network fetch — populates / refreshes the cache.
    const [{ data: cc, error: ccErr }, { data: lineRows, error: lErr }] = await Promise.all([
      supabase
        .from('cycle_counts')
        .select(
          `id, count_number, organization_id, status, started_at, completed_at,
           warehouse_id, assigned_to, notes, scope, filter_criteria,
           warehouse:warehouses!warehouse_id (name)`,
        )
        .eq('organization_id', orgId)
        .eq('id', id)
        .maybeSingle(),
      // Paged, NOT a bare select: PostgREST clamps one response to 1000 rows
      // (SP-032), so a >1000-line count used to arrive silently truncated —
      // the missing lines were uncountable and got cached that way.
      fetchAllCycleCountLines(supabase, id),
    ]);
    if (!stillHere()) return;

    if (ccErr || lErr || !cc) {
      // Couldn't fetch — if we already have a cache hit, just show it (the
      // offline-first contract: cached data is real data, not a false claim).
      //
      // With NO cache this used to stop loading and render an empty count, so a
      // REFUSED read looked like a count with no lines. This read was widened by
      // the sports branch with 0298's `variant_size` / `jersey_number` on the
      // item embed, so a build running ahead of the database gets the whole
      // select refused — and a counter would have started tallying nothing.
      // Fail loud instead (release-order rule).
      if (!cached) {
        const message = (ccErr ?? lErr)?.message ?? null;
        setReadError(message);
        setEmptyState(message ? 'read-failed' : 'none');
        setLoading(false);
      }
      return;
    }

    const ccRow = cc as Record<string, unknown>;
    const wh = ccRow.warehouse as { name: string } | { name: string }[] | null;
    const whName = Array.isArray(wh) ? (wh[0]?.name ?? null) : (wh?.name ?? null);

    setScope((ccRow.scope as string | null | undefined) ?? null);
    setCriteria(parseCountFilterCriteria(ccRow.filter_criteria ?? null));
    const fetchedHeader = {
      id: ccRow.id as string,
      organizationId: (ccRow.organization_id as string | null) ?? null,
      warehouseId: (ccRow.warehouse_id as string | null) ?? null,
      warehouseName: whName,
      status: (ccRow.status as string | null) ?? 'in_progress',
      startedAt: (ccRow.started_at as string | null) ?? new Date().toISOString(),
      postedAt: (ccRow.completed_at as string | null) ?? null,
      assignedTo: (ccRow.assigned_to as string | null) ?? null,
      // Permanent reference (server 0358). Null from a server without it: the
      // cache then keeps whatever number it already holds.
      countNumber: (ccRow.count_number as number | null | undefined) ?? null,
      notes: (ccRow.notes as string | null | undefined) ?? null,
    };

    const fetchedLines = ((lineRows ?? []) as Record<string, unknown>[]).map((r) => {
      const itm = r.item as VariantItemRow | VariantItemRow[] | null;
      const item = Array.isArray(itm) ? itm[0] : itm;
      const updatedAt =
        (r.updated_at as string | null | undefined) ??
        (r.counted_at as string | null | undefined) ??
        null;
      return {
        id: r.id as string,
        itemId: item?.id ?? '',
        itemName: item?.name ?? 'Unknown',
        itemSku: item?.sku ?? '',
        itemBarcode: item?.barcode ?? null,
        // One shared builder, so the phone, the web row and the printed count
        // sheet all call this variant the same thing.
        itemVariantLabel: variantLabel({
          jerseyNumber: item?.jersey_number ?? null,
          size: item?.variant_size ?? null,
        }),
        expected: Number(r.expected_quantity),
        counted:
          r.counted_quantity === null || r.counted_quantity === undefined
            ? null
            : Number(r.counted_quantity),
        updatedAt,
        // Kept only for a line counted offline (the shared rule the web
        // review uses): an online record carries none.
        offlineCapturedAt: offlineCaptureAt({
          captured_at: (r.captured_at as string | null | undefined) ?? null,
          counted_at: (r.counted_at as string | null | undefined) ?? null,
        }),
      };
    });

    setServerLocations(
      new Map(
        ((lineRows ?? []) as Record<string, unknown>[]).map((r) => [
          r.id as string,
          (r.counted_location_id as string | null | undefined) ?? null,
        ]),
      ),
    );

    setLineNotes(
      new Map(
        ((lineRows ?? []) as Record<string, unknown>[]).map((r) => [
          r.id as string,
          {
            reason: (r.reason as string | null | undefined) ?? null,
            notes: (r.notes as string | null | undefined) ?? null,
          },
        ]),
      ),
    );

    // Conflict detection: any line we have a pending edit for whose
    // server-side counted_quantity is newer than what we cached AND
    // differs from the value we're about to push? Surface a banner.
    if (cached) {
      const conflicts = findConflicts(fetchedLines, cached.lines);
      if (conflicts.length > 0) {
        setConflictBanner(
          `${conflicts.length} line${conflicts.length === 1 ? '' : 's'} updated on the server while you were offline — your local edits will overwrite when synced.`,
        );
      }
    }

    // The screen renders from the phone's cache, so the fetch is stored first.
    // If that write fails the screen must say so: a throw here used to go
    // unhandled (load() is fire-and-forget) and leave an uncached count
    // spinning forever.
    //
    // And when the cache DISCARDS it (B18 review of 254fb9c72): a wipe was
    // asked for while the fetch was out (a workspace switch, the repair, Clear
    // offline cache, a sign-out, another account's first pull), the account
    // changed, or the count is not in the active workspace, and the write
    // answers false (cycle-count-cache.ts). Nothing new was stored, so with no
    // copy on the phone the screen showed a count with no lines and no word of
    // why, and with one, that older copy. So this pass stops there and answers
    // 'discarded', and load() runs one more, under a fresh note, which stores
    // the count for the same account in the same cache.
    try {
      if (!(await cacheCycleCount(fetchedHeader, fetchedLines, fetchedUnder))) {
        return stillHere() ? 'discarded' : undefined;
      }
      const fresh = await getCycleCount(id);
      if (!stillHere()) return;
      if (fresh) hydrateFromSnapshot(fresh);
    } catch (e) {
      console.warn('[cycle-count] could not store the count on this phone', e);
      if (!stillHere()) return;
      if (!cached) {
        setReadError('This count could not be saved on this phone.');
        setEmptyState('read-failed');
      }
    }
    setLoading(false);

    // The linked exceptions, after the count is on screen (it never waits for
    // them). An answer for another workspace is never shown.
    try {
      const links = await getCountLinkedExceptions(id);
      if (!stillHere()) return;
      setLinked(
        links.organizationId === orgId ? { kind: 'ready', data: links } : { kind: 'failed' },
      );
    } catch {
      if (!stillHere()) return;
      setLinked({ kind: 'failed' });
    }
  }, [id, orgId, access, waitingForWorkspace]);

  /**
   * After a count the phone could not store because its line is no longer in
   * this phone's copy (COUNT_LINE_NOT_SAVED): the count is read again from the
   * server while it is still on this phone and open to this member; otherwise
   * the screen is left.
   */
  async function reloadAfterLineGone() {
    const startedUnder = lastLoadKey.current;
    let onPhone: Awaited<ReturnType<typeof getCycleCount>> = null;
    if ((access === 'allowed' || access === 'not-synced') && id) {
      try {
        // Not synced yet: only a count this account fetched here (as loadOnce).
        if (access === 'allowed' || (await countStoredForLiveAccount(id))) {
          onPhone = await getCycleCount(id);
        }
      } catch {
        onPhone = null;
      }
    }
    // The screen shows another count, workspace or account by now: its own
    // load runs for that.
    if (!countAnswerStillShown(startedUnder, lastLoadKey.current)) return;
    if (!onPhone) {
      leave();
      return;
    }
    setLoading(true);
    setReadError(null);
    setEmptyState('none');
    void load();
  }

  /** The count's load: one pass, and a second, under a fresh note, when the
   *  cache discarded what the first fetched (see the store in loadOnce).
   *  Discarded twice running, the screen says so, with Retry, rather than
   *  show a copy: what the cache discards belongs to an account, a workspace
   *  or a cache this screen no longer has, and so does what it read before. */
  const load = React.useCallback(async () => {
    // A second pass, or the words, only while the screen still shows the key
    // the load started under: a pass for another key is that key's own load.
    const startedUnder = lastLoadKey.current;
    const stillHere = () => countAnswerStillShown(startedUnder, lastLoadKey.current);
    if ((await loadOnce()) !== 'discarded' || !stillHere()) return;
    if ((await loadOnce()) !== 'discarded' || !stillHere()) return;
    setReadError(COUNT_NOT_SAVED_AFTER_A_CHANGE);
    setEmptyState('read-failed');
    setLoading(false);
  }, [loadOnce]);

  // OK on "Count not saved" for a line no longer on this phone.
  const onLineGoneAnswered = React.useEffectEvent(() => {
    void reloadAfterLineGone();
  });
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- answers OK on a dialog: every set in reloadAfterLineGone is after its await
    if (lineGoneAnswered > 0) onLineGoneAnswered();
  }, [lineGoneAnswered]);

  // What the last load ran for, and what is on screen now: when the phone
  // finishes syncing while a count it fetched is on screen (not synced yet ->
  // allowed), the count is read again in place, with no spinner and nothing
  // on screen reset (count-access-refresh.ts countReloadIsQuiet), so a
  // counter who is typing keeps the keyboard, the list and the drafts. A
  // full load for another count, workspace or account than the one on screen
  // clears the header and the lines first (countLoadClearsScreen): a read
  // that finds nothing never leaves the previous one drawn. The key names the
  // account, and the load runs again when it changes.
  const loadKeyNow = React.useEffectEvent(() => ({
    key: { id, orgId, userId, access },
    linesShown: lines.length > 0,
  }));
  React.useEffect(() => {
    const { key, linesShown } = loadKeyNow();
    const quiet = countReloadIsQuiet(lastLoadKey.current, key, linesShown);
    const clear = countLoadClearsScreen(lastLoadKey.current, key);
    const drafts = countLoadDraftAction(lastLoadKey.current, key);
    lastLoadKey.current = key;
    if (quiet) {
      void load();
      return;
    }
    if (clear) {
      // The counts typed and not saved yet go with the screen: dropped unsent
      // for another account or workspace, saved now for the same ones
      // (count-access-refresh.ts countLoadDraftAction).
      if (drafts === 'drop') lineSaver.dropAll();
      else lineSaver.flushAll();
      setDraft({});
      setHeader(null);
      setLines([]);
      // Every other state read for the count on screen goes with it: the
      // linked exceptions (their chips match lines by item, so another
      // count's would show on lines that share an item), the server's line
      // locations, the scope and the filter, the conflict banner, and the Post gate (the one
      // remembered for this account and workspace, or loading). The Reassign
      // and Release sheets opened for it close.
      setLinked({ kind: 'none' });
      setServerLocations(new Map());
      setScope(null);
      setCriteria(null);
      setConflictBanner(null);
      const knownGate = rememberedCloseGate(key.userId, key.orgId);
      setCloseGate(knownGate ? { kind: 'known', gate: knownGate } : { kind: 'loading' });
      setReassignOpen(false);
      setReleaseOpen(false);
    }
    // Fetch-on-mount AND dep-change re-run: the flag resets are pre-await by
    // necessity (the spinner must show during the fetch; a workspace switch
    // re-runs this with stale content otherwise); everything else is post-await.
    setLoading(true);
    setReadError(null);
    setEmptyState('none');
    void load();
  }, [load, userId, lineSaver]);

  // Refresh per-cycle pending count whenever the global sync state changes,
  // and for another account: a read for one account is never set for the next.
  React.useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void (async () => {
      const n = await pendingCountFor(id);
      if (!cancelled) setPendingForThis(n);
    })();
    return () => {
      cancelled = true;
    };
  }, [id, userId, syncSnapshot.pendingCount, syncSnapshot.status]);

  // The Post gate, read whenever the screen is online (a role changed since
  // is picked up on the next open). Every set is post-await.
  const gateOffline = syncSnapshot.status === 'offline';
  React.useEffect(() => {
    if (!userId || !orgId || gateOffline) return;
    let cancelled = false;
    fetchCountCloseGate(userId, orgId).then(
      (gate) => {
        if (!cancelled) setCloseGate({ kind: 'known', gate });
      },
      () => {
        if (cancelled) return;
        const known = rememberedCloseGate(userId, orgId);
        setCloseGate(known ? { kind: 'known', gate: known } : { kind: 'unknown', offline: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [userId, orgId, gateOffline, closeGateNonce]);

  // On unmount, SAVE what is still waiting for its debounce instead of
  // cancelling it. The state updates the save makes afterwards land on an
  // unmounted screen and are ignored; the local write and the outbox row are
  // what matter.
  // The notice closes first: a save flushed here that finds its line gone
  // says nothing on a screen that has gone.
  React.useEffect(() => {
    return () => {
      lineGoneNotice.close();
      lineSaver.flushAll();
    };
  }, [lineSaver, lineGoneNotice]);

  // The same function every render (the rows are memoized on it): a keystroke
  // re-renders the one row typed in, not every line.
  const onChangeDraft = React.useCallback(
    (lineId: string, v: string) => {
      setDraft((d) => ({ ...d, [lineId]: v }));

      // Debounced persist + outbox enqueue. Local-only, no network.
      lineSaver.schedule(lineId, v);
    },
    [lineSaver],
  );

  async function postCount() {
    if (!header) return;
    // Posted only for the key the person asked under, and said only while the
    // screen still shows it.
    const startedUnder = lastLoadKey.current;
    const stillHere = () => countAnswerStillShown(startedUnder, lastLoadKey.current);
    // Only on a known yes (the footer shows no Post otherwise).
    if (closeGateView.kind !== 'known' || !closeGateView.gate.canPost) return;
    if (syncSnapshot.status === 'offline') {
      Alert.alert(
        'Offline',
        'Reconnect to post this cycle count. Your counts are saved locally and will sync first.',
      );
      return;
    }
    // A box holding something that is not a count saves nothing, so its line
    // keeps the count saved before, and a post would apply a number the box
    // does not show (B4a). Name them, and post nothing until each box holds a
    // count or nothing.
    const notCounts = linesNotACount(draft, lines);
    if (notCounts.length > 0) {
      Alert.alert('Check the counts', notACountMessage(notCounts.map((l) => l.itemName)));
      return;
    }
    // A count typed a moment ago is still waiting for its save (the pause
    // after the last keystroke, then its turn among the phone's writes), so
    // it is neither saved nor queued, and a post sent now could reach the
    // server before it: the count would post without it, and the queued count
    // would be refused afterwards. Save what is still waiting at once; it is
    // an unsynced edit like any other, so posting waits for it. An emptied
    // box's clear waits the same way, and so does any box whose save is
    // still running (hasUnsavedEdit).
    const unsaved = hasUnsavedEdit(draft);
    if (unsaved) lineSaver.flushAll();
    // Only THIS count's unsynced edits block posting it. The engine's global
    // pendingCount includes every kind on the device (a queued PO line, a
    // bundle distribution, another count) — none of which this post depends
    // on, and one permanently-refused row used to block every count forever.
    // Read from the phone now: the tally on screen can trail a save that just
    // finished by a moment.
    let pending = pendingForThis;
    try {
      pending = await pendingCountFor(header.id);
    } catch {
      // The phone's outbox could not be read: the tally on screen decides.
    }
    if (!stillHere()) return;
    if (unsaved || pending > 0) {
      Alert.alert(
        'Sync first',
        'There are unsynced edits. Wait for sync to finish (or tap the badge to retry) before posting.',
      );
      return;
    }

    // Every box's count, and every emptied box's clear, is saved and synced
    // by now, so a line with no saved count is one the post skips.
    const uncounted = lines.filter((l) => l.counted === null);
    // Where each difference lands, read again now (the screen's copy can trail a sync). A read that
    // does not answer leaves the confirm as it always was.
    const places = await readLandingPlaces(supabase, header.id);
    if (!stillHere()) return;
    const landing = places ? postLandingLines(lines, places) : [];
    // This phone may hold fewer lines than the count has (lines-cut.ts): then
    // "all lines" is not what it can say.
    const partialList = partialCountSentence(lines.length, header.linesTotal ?? null) !== null;
    const proceed = await new Promise<boolean>((resolve) => {
      Alert.alert(
        'Post cycle count?',
        postConfirmMessage(
          uncounted.length > 0
            ? `${uncounted.length} line${uncounted.length === 1 ? '' : 's'} not counted will be skipped (no variance applied).${partialList ? ` ${POST_PARTIAL_LINES_SENTENCE}` : ''}`
            : partialList
              ? POST_PARTIAL_LINES_SENTENCE
              : 'All lines will be applied as adjustments to inventory.',
          landing,
        ),
        [
          { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Post', style: 'destructive', onPress: () => resolve(true) },
        ],
      );
    });
    if (!proceed || !stillHere()) return;

    setPosting(true);
    try {
      // Through the Bearer twin, NOT the post_cycle_count RPC (SP-055).
      // The RPC alone applies the variance but skips the cycle_counts module
      // gate, the warehouse write-scope check, the `cycle_count.posted` audit
      // row and the `cycle_count.completed` integration event — so a count
      // posted from a phone moved stock while the audit console and every
      // connector stayed silent. The route runs the same service the web does.
      await postCycleCount(header.id);
    } catch (e) {
      // The route already maps every stable refusal to a sentence, so its
      // message is shown as-is; postCycleCountErrorMessage stays as the
      // FALLBACK for anything that still arrives as a raw code (0339's
      // stale_line / negative_result among them).
      if (!stillHere()) return;
      Alert.alert(
        'Could not post',
        postCycleCountErrorMessage(e instanceof Error ? e.message : null),
      );
      return;
    } finally {
      setPosting(false);
    }
    if (!stillHere()) return;
    Alert.alert('Posted', 'Variance adjustments applied.');
    leave();
  }

  const countedCount = lines.filter((l) => l.counted !== null).length;
  // The header: the count's reference (from the cache, filled by the snapshot
  // pull or the fetch above; never made up when absent), its place and its
  // progress, or, before the count is known, that it is loading and nothing
  // else (cycle-count-header.ts; simulator walk 2026-09-27).
  const headerView = cycleCountHeaderView(header, {
    loading,
    scope,
    countedCount,
    lineTotal: lines.length,
    linesTotal: header?.linesTotal ?? null,
  });
  const offline = syncSnapshot.status === 'offline';
  const hasPending = pendingForThis > 0;
  // Only open (in_progress) counts are editable/postable. Completed or
  // canceled counts are opened from history read-only, and a count still
  // loading is not open (no Reassign or Release on a count not yet known).
  const isOpen = cycleCountIsOpen(header);
  // PRINT COUNT SHEET (F14-6): the open count's sheet, or the closed count's
  // variance report, the PDF the web prints, through the iOS share sheet
  // (Print, Save to Files, AirDrop); Android is told to print from the web.
  // A sheet past one part offers each part; the parts are worked out from the
  // lines this phone read for the count, never from a stored total.
  const printLabels = countSheetPrintLabels(isOpen);
  const canShareSheet = bookReportExportMode(Platform.OS) === 'share';
  async function printSheet(part: number | null, parts: number) {
    if (printingRef.current) return;
    const countId = header?.id ?? id;
    if (!orgId || !countId) return;
    printingRef.current = true;
    setPrinting(true);
    const reference = headerView.kind === 'known' ? headerView.reference : null;
    try {
      await exportAndShareReport({
        orgId,
        path: countSheetPrintPath(countId, part),
        format: 'pdf',
        fallbackName: countSheetPrintFallbackName(reference, countId),
        title: countSheetPrintTitle(reference, part, parts),
      });
    } catch (e) {
      Alert.alert(printLabels.failedTitle, describeCountSheetPrintError(e));
    } finally {
      printingRef.current = false;
      setPrinting(false);
    }
  }
  function openPrint(lineTotal: number) {
    if (!canShareSheet) return;
    const choices = countSheetPartChoices(lineTotal);
    if (choices.length === 0) {
      void printSheet(null, 1);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: printLabels.action,
        message: COUNT_SHEET_PRINT_TOGETHER_COPY,
        options: [...choices.map((ch) => ch.label), 'Cancel'],
        cancelButtonIndex: choices.length,
      },
      (i) => {
        const ch = choices[i];
        if (ch) void printSheet(ch.part, choices.length);
      },
    );
  }
  React.useEffect(() => {
    printRef.current = openPrint;
  });
  // New count's alert for a filtered count it just started (lib/count-filter.ts), said here, once,
  // so printing from it shows its progress on this screen.
  React.useEffect(() => {
    if (!id) return;
    const notice = takeFilterStartNotice(id);
    if (!notice) return;
    Alert.alert(
      notice.title,
      notice.message,
      canShareSheet
        ? [
            { text: COUNT_START_PRINT_LABEL, onPress: () => printRef.current(notice.lineCount) },
            { text: 'OK', style: 'cancel' },
          ]
        : [{ text: 'OK' }],
    );
  }, [id, canShareSheet]);
  // What the footer shows (count-close-gate.ts): Post only on a known yes.
  // Offline with nothing known, it says posting needs a connection and who
  // posts.
  const closeGateView: CloseGateState =
    closeGate.kind === 'known'
      ? closeGate
      : offline
        ? { kind: 'unknown', offline: true }
        : closeGate;
  const footer = countFooter({
    gate: closeGateView,
    posting,
    offline,
    hasPending,
    countedCount,
    total: lines.length,
  });
  // At the accessibility sizes the footer's words (a manager posts, checking,
  // could not check with its Check again) covered about half a small phone
  // pinned; there they go to the end of the lines, read after them as before.
  // Post stays pinned at every size, and every ordinary size is unchanged.
  const footerNoteInScroll = countFooterNoteScrolls(footer.kind, fontScale);

  // THE ROWS (docket F11 count-open). A count of thousands of lines was every
  // line mounted at once in a plain scroll, every one re-rendered by every
  // state change. They are a FlatList of memoized rows now: only a window of
  // rows exists, and a row re-renders only when its own props change, so a
  // keystroke renders the one row typed in. Everything a row is given is a
  // value of its own line or a function that is the same on every render.
  const onFocusLine = React.useCallback(
    (lineId: string) => {
      focusedLine.current = lineId;
      // Box to box with the keyboard already up.
      if (keyboardTop.current !== null) keepFocusedBoxClear();
    },
    [keepFocusedBoxClear],
  );
  const onBlurLine = React.useCallback((lineId: string) => {
    if (focusedLine.current === lineId) focusedLine.current = null;
  }, []);
  const onRowLayout = React.useCallback(
    (lineId: string) => {
      if (focusedLine.current === lineId) keepFocusedBoxClear();
    },
    [keepFocusedBoxClear],
  );
  const registerInput = React.useCallback((lineId: string, input: TextInput | null) => {
    if (input) countInputs.current.set(lineId, input);
    else countInputs.current.delete(lineId);
  }, []);
  const onOpenException = React.useCallback(
    (occurrenceId: string) => router.push(`/exceptions/${occurrenceId}`),
    [router],
  );
  // The exceptions a recount linked to each item, grouped once (not filtered per row).
  const linksByItem = React.useMemo(
    () => (linked.kind === 'ready' ? exceptionsByItem(linked.data.exceptions) : null),
    [linked],
  );
  const linkedStatus = linked.kind === 'ready' ? linked.data.status : null;
  const finishedCount = !!header && isFinishedCount(header.status);
  const lastLineIndex = lines.length - 1;
  const lineEditable = isOpen && canAdjust;
  const lineKey = React.useCallback((l: UiLine) => `${l.id}-${scaleKey}`, [scaleKey]);
  const renderLine = React.useCallback(
    ({ item, index }: { item: UiLine; index: number }) => (
      <CountLineRow
        line={item}
        index={index}
        isLast={index === lastLineIndex}
        draftVal={draft[item.id]}
        links={linksByItem?.get(item.itemId) ?? LINKS_NONE}
        linkedStatus={linkedStatus}
        countedLocationId={serverLocations.get(item.id)}
        lineNote={finishedCount ? lineNotes.get(item.id) : undefined}
        finished={finishedCount}
        orgTimeZone={orgTimeZone}
        editable={lineEditable}
        c={c}
        onChangeDraft={onChangeDraft}
        onFocusLine={onFocusLine}
        onBlurLine={onBlurLine}
        onRowLayout={onRowLayout}
        registerInput={registerInput}
        onOpenException={onOpenException}
      />
    ),
    [
      lastLineIndex,
      draft,
      linksByItem,
      linkedStatus,
      serverLocations,
      finishedCount,
      lineNotes,
      orgTimeZone,
      lineEditable,
      c,
      onChangeDraft,
      onFocusLine,
      onBlurLine,
      onRowLayout,
      registerInput,
      onOpenException,
    ],
  );

  if (emptyState === 'read-failed') {
    const failedView = countReadFailedView(readError);
    return (
      <SafeAreaView
        style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
        edges={['top']}
      >
        <Stack.Screen options={{ headerShown: false }} />
        {lg ? <SceneBackground /> : null}
        <View
          style={[styles.header, { borderBottomColor: c.hair }, lg && glassCountStyles(lg).header]}
        >
          {lg ? (
            <View style={glassCountStyles(lg).nav}>
              <IconChip icon={ChevronLeft} onPress={leave} accessibilityLabel="Back" minTap />
            </View>
          ) : (
            <Pressable
              onPress={leave}
              style={styles.backBtn}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <Text style={[styles.backText, { color: c.ink }]}>← Back</Text>
            </Pressable>
          )}
        </View>
        <View style={styles.center}>
          <Text
            style={[styles.emptyTitle, { color: c.ink }, lg && glassCountStyles(lg).emptyTitle]}
          >
            {failedView.title}
          </Text>
          <Text style={[styles.emptyBody, { color: c.ink3 }, lg && glassCountStyles(lg).emptyBody]}>
            {readError}
            {failedView.catchingUpNote ? (
              <>{'\n\n'}If the app was just updated, the server may still be catching up.</>
            ) : null}
          </Text>
          <Button
            variant="outline"
            style={styles.retry}
            onPress={() => {
              // Denied: nothing to try again, Back leaves.
              if (failedView.action === 'back') {
                leave();
                return;
              }
              setLoading(true);
              setReadError(null);
              setEmptyState('none');
              // Unreadable: the saved access is read again first (a change
              // of it loads the count again on its own, too).
              if (failedView.rereadAccess) void retrySavedAccess().then(() => load());
              else void load();
            }}
          >
            {failedView.action === 'back' ? 'Back' : 'Retry'}
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  if (emptyState === 'offline-uncached') {
    return (
      <SafeAreaView
        style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
        edges={['top']}
      >
        <Stack.Screen options={{ headerShown: false }} />
        {lg ? <SceneBackground /> : null}
        <View
          style={[styles.header, { borderBottomColor: c.hair }, lg && glassCountStyles(lg).header]}
        >
          {lg ? (
            <View style={glassCountStyles(lg).nav}>
              <IconChip icon={ChevronLeft} onPress={leave} accessibilityLabel="Back" minTap />
            </View>
          ) : (
            <Pressable
              onPress={leave}
              style={styles.backBtn}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <Text style={[styles.backText, { color: c.ink }]}>← Back</Text>
            </Pressable>
          )}
        </View>
        <View style={styles.center}>
          <Text
            style={[styles.emptyTitle, { color: c.ink }, lg && glassCountStyles(lg).emptyTitle]}
          >
            Not cached for offline use
          </Text>
          <Text style={[styles.emptyBody, { color: c.ink3 }, lg && glassCountStyles(lg).emptyBody]}>
            Open this cycle count once while online to use it offline next time.
          </Text>
          <Button
            variant="outline"
            style={styles.retry}
            onPress={() => {
              setLoading(true);
              setEmptyState('none');
              void load();
            }}
          >
            Retry
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  // Classic: the header (Back, the uncapped title, the progress, the badges)
  // is tall at the largest text sizes (about 540 of 874 points at AX5). Pinned
  // above the scroll it left no scroll area, so a finished count's "Add a note"
  // box, and on an open count every line, could not be reached. A finished
  // count always scrolls it with the page; an open count does so only once the
  // text is large enough that the pinned header would take too much of the
  // window (shouldCountHeaderScroll), so counters keep the pinned reference and
  // progress at ordinary sizes. The newer look does the same for an open count,
  // by its own measured rule (shouldGlassCountHeaderScroll); a finished count
  // there keeps its pinned header.
  const headerInScroll = lg
    ? !!header &&
      !isFinishedCount(header.status) &&
      shouldGlassCountHeaderScroll(fontScale, windowHeight)
    : (!!header && isFinishedCount(header.status)) ||
      shouldCountHeaderScroll(fontScale, windowHeight);
  // Liquid Glass, the header scrolling with the page at the first accessibility
  // size and up (N158): the reference takes a row of its own under the Back
  // circle and the sync capsule. Beside the capsule (a wide "Sync issue ·
  // retrying") it had 60pt and wrapped to three lines or more.
  const glassNavStacked = lg ? headerInScroll && scanRowStacked : false;
  const glassNavTitle = lg ? (
    <Text
      style={glassNavStacked ? glassCountStyles(lg).navTitleStacked : glassCountStyles(lg).navTitle}
      // Pinned: one line, as always. Scrolling with the page it wraps, so a
      // long reference is read whole at the largest sizes.
      numberOfLines={headerInScroll ? undefined : 1}
      selectable
      accessibilityLabel={
        headerView.kind === 'known' && headerView.reference
          ? `Cycle count ${headerView.reference}`
          : 'Cycle count'
      }
      accessibilityHint={
        headerView.kind === 'known' && headerView.reference
          ? 'Long press to copy the reference'
          : undefined
      }
    >
      {headerView.kind === 'known' && headerView.reference ? headerView.reference : 'Cycle count'}
    </Text>
  ) : null;
  const headerBlock = (
    <View
      key={`head-${scaleKey}`}
      style={[styles.header, { borderBottomColor: c.hair }, lg && glassCountStyles(lg).header]}
    >
      {/* Liquid Glass: the board's nav (Back circle, the reference as the
            title, the sync capsule); Classic's Back stays its words. */}
      {lg ? (
        glassNavStacked ? (
          <View style={glassCountStyles(lg).navStacked}>
            <View style={glassCountStyles(lg).navStackedTop}>
              <IconChip icon={ChevronLeft} onPress={leave} accessibilityLabel="Back" minTap />
              <SyncStatusBadge />
            </View>
            {glassNavTitle}
          </View>
        ) : (
          <View style={headerInScroll ? glassCountStyles(lg).navGrowing : glassCountStyles(lg).nav}>
            <IconChip icon={ChevronLeft} onPress={leave} accessibilityLabel="Back" minTap />
            {glassNavTitle}
            <SyncStatusBadge />
          </View>
        )
      ) : (
        <Pressable
          onPress={leave}
          style={styles.backBtn}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Text style={[styles.backText, { color: c.ink }]}>← Back</Text>
        </Pressable>
      )}
      <View
        style={[
          styles.headerRow,
          lg && glassCountStyles(lg).headerRow,
          lg ? null : scanRowStacked && styles.headerRowStacked,
        ]}
      >
        {/* Liquid Glass: where the count is, at 24/700, over its progress. */}
        {lg ? (
          <GlassCountTitle
            lg={lg}
            title={headerView.kind === 'known' ? headerView.place : 'Cycle count'}
            sub={
              headerView.kind === 'known'
                ? headerView.progress
                : headerView.kind === 'loading'
                  ? headerView.text
                  : null
            }
            note={
              headerView.kind === 'known' && !headerView.reference
                ? CYCLE_COUNT_REFERENCE_UNAVAILABLE
                : null
            }
          />
        ) : null}
        {lg ? null : (
          <View style={scanRowStacked ? undefined : { flex: 1 }}>
            {headerView.kind === 'known' && headerView.reference ? (
              <>
                <Text style={[styles.eyebrow, { color: c.ink3 }]}>CYCLE COUNT</Text>
                {/* Selectable: a long press offers the system Copy, which is the
                    copy action here (this binary has no clipboard module, so the
                    app never claims a copy it cannot confirm). */}
                <Text
                  style={[styles.title, styles.reference, { color: c.ink }]}
                  selectable
                  accessibilityLabel={`Cycle count ${headerView.reference}`}
                  accessibilityHint="Long press to copy the reference"
                >
                  {headerView.reference}
                </Text>
              </>
            ) : (
              <>
                <Text style={[styles.title, { color: c.ink }]}>Cycle count</Text>
                {headerView.kind === 'known' ? (
                  <Text style={[styles.subtitle, { color: c.ink3 }]}>
                    {CYCLE_COUNT_REFERENCE_UNAVAILABLE}
                  </Text>
                ) : null}
              </>
            )}
            {headerView.kind === 'known' ? (
              <Text style={[styles.subtitle, { color: c.ink3 }]}>
                {headerView.place} · {headerView.progress}
              </Text>
            ) : headerView.kind === 'loading' ? (
              <Text style={[styles.subtitle, { color: c.ink3 }]}>{headerView.text}</Text>
            ) : null}
          </View>
        )}
        {header && canAdjust && isOpen ? (
          // AI Scan and Scan are the outline buttons: the count's one ink
          // button is the Post at the foot of the screen.
          <View
            style={[
              styles.scanRow,
              lg && glassCountStyles(lg).scanRow,
              lg ? null : scanRowStacked && styles.scanRowStacked,
            ]}
          >
            {aiScanOff ? null : (
              <Pressable
                onPress={() => router.push(`/cycle-count/ai-scan/${header.id}`)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.scanBtn,
                  { backgroundColor: outline.bg, borderColor: outline.border },
                  lg && glassCountStyles(lg).capsule,
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  style={[
                    styles.scanBtnLabel,
                    { color: outline.fg },
                    lg && glassCountStyles(lg).capsuleLabel,
                  ]}
                  maxFontSizeMultiplier={SCAN_LABEL_CAP}
                >
                  AI Scan
                </Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => router.push(`/cycle-count/scan/${header.id}`)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.scanBtn,
                { backgroundColor: outline.bg, borderColor: outline.border },
                lg && glassCountStyles(lg).capsule,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.scanBtnLabel,
                  { color: outline.fg },
                  lg && glassCountStyles(lg).capsuleLabel,
                ]}
                maxFontSizeMultiplier={SCAN_LABEL_CAP}
              >
                Scan
              </Text>
            </Pressable>
          </View>
        ) : header && isOpen && !isAssignee && !canManage ? (
          <Text
            style={[
              styles.lockedNote,
              { color: c.ink3 },
              lg && glassCountStyles(lg).lockedNote,
              lg ? null : scanRowStacked && styles.lockedNoteStacked,
            ]}
          >
            Assigned to another employee
          </Text>
        ) : null}
      </View>
      {/* The filter the count was started from (F14): "Warehouse A · Books only ·
            Under 10 units at start". */}
      {criteria ? (
        <Text style={[styles.subtitle, { color: c.ink3 }]}>
          {countFilterLabel(criteria, warehouseNameById)}
        </Text>
      ) : null}
      {/* The reference count card's progress bar (DESIGN-SPEC 6.11): the
            same counted-of-total the line above says, drawn, never a new
            number. */}
      {headerView.kind === 'known' && lines.length > 0 ? (
        <View style={styles.progress}>
          <StockBar value={countedCount} max={lines.length} height={4} />
        </View>
      ) : null}
      <View style={[styles.badgeRow, lg && glassCountStyles(lg).badgeRow]}>
        {/* Liquid Glass shows the sync status in the nav, as the board. */}
        {lg ? <View /> : <SyncStatusBadge />}
        <View style={[styles.badgeActions, lg && glassCountStyles(lg).badgeActions]}>
          {isOpen && !!header?.assignedTo && (header.assignedTo === user?.id || canManage) ? (
            <Pressable
              onPress={() => setReleaseOpen(true)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.releaseBtn,
                { backgroundColor: outline.bg, borderColor: outline.border },
                lg && glassCountStyles(lg).capsule,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.releaseBtnLabel,
                  { color: outline.fg },
                  lg && glassCountStyles(lg).capsuleLabel,
                ]}
                maxFontSizeMultiplier={SCAN_LABEL_CAP}
              >
                Release
              </Text>
            </Pressable>
          ) : null}
          {isOpen && canManage ? (
            <Pressable
              onPress={() => setReassignOpen(true)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.releaseBtn,
                { backgroundColor: outline.bg, borderColor: outline.border },
                lg && glassCountStyles(lg).capsule,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.releaseBtnLabel,
                  { color: outline.fg },
                  lg && glassCountStyles(lg).capsuleLabel,
                ]}
                maxFontSizeMultiplier={SCAN_LABEL_CAP}
              >
                Reassign
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {headerView.kind === 'known' && header ? (
        <View style={styles.printRow}>
          {canShareSheet ? (
            <Pressable
              onPress={() => openPrint(lines.length)}
              disabled={printing}
              accessibilityRole="button"
              accessibilityState={{ disabled: printing, busy: printing }}
              style={({ pressed }) => [
                styles.releaseBtn,
                { backgroundColor: outline.bg, borderColor: outline.border },
                lg && glassCountStyles(lg).capsule,
                (pressed || printing) && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.releaseBtnLabel,
                  { color: outline.fg },
                  lg && glassCountStyles(lg).capsuleLabel,
                ]}
              >
                {printLabels.action}
              </Text>
            </Pressable>
          ) : (
            <Text style={[styles.subtitle, { color: c.ink3 }]}>
              {COUNT_SHEET_PRINT_ON_WEB_COPY}
            </Text>
          )}
          {printing ? (
            <View style={styles.printing}>
              <ActivityIndicator color={c.ink} size="small" />
              <Text style={[styles.printingText, { color: c.ink3 }]}>{printLabels.preparing}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );

  // The footer's words, when it has no Post: pinned at its foot, or at the end
  // of the lines at the accessibility sizes (footerNoteInScroll).
  const footerNote =
    footer.kind === 'post' ? null : (
      <View style={{ gap: space.sm }}>
        <Text
          style={[styles.footerNote, { color: c.ink3 }, lg && glassCountStyles(lg).footerNote]}
          accessibilityRole="text"
        >
          {footer.text}
        </Text>
        {footer.kind === 'unknown' && footer.retry ? (
          <Pressable
            onPress={() => {
              setCloseGate({ kind: 'loading' });
              setCloseGateNonce((n) => n + 1);
            }}
            style={({ pressed }) => [
              styles.footerRetry,
              { backgroundColor: outline.bg, borderColor: outline.border },
              lg && glassCountStyles(lg).footerRetry,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
          >
            <Text style={[styles.releaseBtnLabel, { color: outline.fg }]}>Check again</Text>
          </Pressable>
        ) : null}
      </View>
    );

  return (
    <SafeAreaView
      style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}
      edges={['top']}
    >
      <Stack.Screen options={{ headerShown: false }} />
      {lg ? <SceneBackground /> : null}
      {headerInScroll ? null : headerBlock}

      {conflictBanner && (
        <View
          key={`banner-${scaleKey}`}
          style={[
            styles.conflictBanner,
            { backgroundColor: c.warnWash, borderBottomColor: c.hair },
            lg && glassCountStyles(lg).conflictBanner,
          ]}
        >
          <Text
            style={[styles.conflictText, { color: c.ink }, lg && glassCountStyles(lg).conflictText]}
          >
            {conflictBanner}
          </Text>
          <Pressable
            onPress={() => setConflictBanner(null)}
            accessibilityRole="button"
            style={styles.conflictDismissFrame}
          >
            <Text
              style={[
                styles.conflictDismiss,
                { color: c.warnText },
                lg && glassCountStyles(lg).conflictDismiss,
              ]}
            >
              Dismiss
            </Text>
          </Pressable>
        </View>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={c.ink} />
        </View>
      ) : (
        // Dynamic Type: MEASURED footer reservation, not a constant. The post
        // button's label reads "Sync pending edits to post"; before its cap
        // (postLabelCapped) it wrapped to three lines (~170pt) at accessibility
        // sizes, well past the old 140pt reservation, and covered the last
        // count input. It is one line there now; the reservation still follows
        // what is measured, and 140 stays the floor.
        //
        // The keyboard: a count box opens a number pad, which covered the
        // lower lines with no way to scroll the last ones above it. The scroll
        // insets itself by the keyboard on iOS and brings the box being typed
        // in into view.
        <FlatList
          ref={scrollRef}
          data={lines}
          renderItem={renderLine}
          keyExtractor={lineKey}
          initialNumToRender={20}
          maxToRenderPerBatch={10}
          windowSize={7}
          automaticallyAdjustKeyboardInsets
          onScroll={(e) => {
            scrollY.current = e.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={16}
          contentContainerStyle={{
            padding: space.md,
            // No pinned footer while its words scroll: only the floor.
            paddingBottom: footerReservation(footerNoteInScroll ? null : footerHeight, 140),
          }}
          ListHeaderComponent={
            <>
              {headerInScroll ? (
                // The header's own side padding, and the content's, would double.
                <View
                  style={{
                    marginHorizontal: -space.md,
                    marginTop: -space.md,
                    marginBottom: space.md,
                  }}
                >
                  {headerBlock}
                </View>
              ) : null}
              {lines.length > 0 ? (
                <Text
                  key={`hint-${scaleKey}`}
                  style={[
                    styles.expectedHint,
                    { color: c.ink3 },
                    lg && glassCountStyles(lg).expectedHint,
                  ]}
                >
                  Expected is the system quantity when the line was counted (the quantity at session
                  start until then). Stock that moves after a line is counted is kept when the count
                  is posted.
                </Text>
              ) : null}
              {linked.kind === 'failed' ? (
                <Text
                  key={`linked-failed-${scaleKey}`}
                  style={[
                    styles.linkedNote,
                    { color: c.ink3 },
                    lg && glassCountStyles(lg).linkedNote,
                  ]}
                  accessibilityRole="alert"
                >
                  {COUNT_LINKED_EXCEPTIONS_UNAVAILABLE_COPY}
                </Text>
              ) : linked.kind === 'ready' && exceptionUnrecognizedCopy(linked.data.unrecognized) ? (
                <Text
                  key={`linked-unrecognized-${scaleKey}`}
                  style={[
                    styles.linkedNote,
                    { color: c.ink3 },
                    lg && glassCountStyles(lg).linkedNote,
                  ]}
                >
                  {exceptionUnrecognizedCopy(linked.data.unrecognized)}
                </Text>
              ) : null}
              {header && isFinishedCount(header.status) ? (
                <FinishedCountNotes
                  countId={header.id}
                  notes={header.notes ?? null}
                  canAdd={canAddCountNote({ status: header.status, canWrite })}
                />
              ) : null}
            </>
          }
          ListFooterComponent={
            <>
              {lines.length > 0 && isOpen && canAdjust && footerNoteInScroll ? (
                <View key={`footer-note-${scaleKey}`} style={styles.footerNoteInScroll}>
                  {footerNote}
                </View>
              ) : null}

              {lines.length === 0 && (
                <Text
                  key={`empty-${scaleKey}`}
                  style={[
                    styles.emptyText,
                    { color: c.ink3 },
                    lg && glassCountStyles(lg).emptyText,
                  ]}
                >
                  This count has no lines yet. Add lines from the web first.
                </Text>
              )}
            </>
          }
        />
      )}

      {!loading && lines.length > 0 && isOpen && canAdjust && !footerNoteInScroll && (
        // Clear of the home indicator: the footer is pinned to the bottom of
        // the screen, and the Post button sat over the home indicator's strip.
        <View
          key={`footer-${scaleKey}`}
          style={[
            styles.footer,
            {
              backgroundColor: c.paper,
              borderTopColor: c.hair,
              paddingBottom: space.md + insets.bottom,
            },
            // Liquid Glass: the board's entry card (.keypad.glass-strong), 8pt in.
            lg && glassCountStyles(lg).footer,
            lg && { paddingBottom: Math.max(14, insets.bottom - 8) },
          ]}
          onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
        >
          {lg ? <GlassSheetBackdrop radius={34} /> : null}
          {footer.kind === 'post' ? (
            // Post commits the count: the ink button. A partial post (some
            // lines not counted) keeps its warning fill, as before, with the
            // words in the page colour. The label wraps (no line limit): the
            // reservation above follows its measured height.
            <Pressable
              onPress={postCount}
              disabled={footer.disabled}
              accessibilityRole="button"
              accessibilityState={{ disabled: footer.disabled }}
              style={({ pressed }) => [
                styles.postBtn,
                { backgroundColor: post.bg, borderColor: post.border },
                lg && glassCountStyles(lg).postBtn,
                footer.partial && { backgroundColor: c.warnText, borderColor: c.warnText },
                (pressed || footer.disabled) && { opacity: 0.6 },
              ]}
            >
              <Text
                maxFontSizeMultiplier={postLabelCapped(fontScale) ? POST_LABEL_CAP : undefined}
                style={[
                  styles.postBtnText,
                  { color: post.fg },
                  lg && glassCountStyles(lg).postBtnText,
                ]}
              >
                {footer.label}
              </Text>
            </Pressable>
          ) : (
            footerNote
          )}
        </View>
      )}

      <CycleCountReleaseSheet
        visible={releaseOpen}
        cycleCountId={id}
        onClose={() => setReleaseOpen(false)}
        onReleased={() => {
          setReleaseOpen(false);
          // The count is no longer assigned to us — return to the list, which
          // reloads with the updated assignment.
          leave();
        }}
      />

      <CycleCountReassignSheet
        visible={reassignOpen}
        cycleCountId={id}
        orgId={orgId ?? null}
        currentAssigneeId={header?.assignedTo ?? null}
        onClose={() => setReassignOpen(false)}
        onReassigned={() => {
          setReassignOpen(false);
          // Reassigned away — reflect the new assignment by reloading the list.
          leave();
        }}
      />
    </SafeAreaView>
  );
}

/**
 * Chrome cap for the header's 13pt action labels (AI Scan / Scan / Release /
 * Reassign). They sit in a pinned header row beside a `flex: 1` title column,
 * so they cannot wrap or scroll and every point they grow is taken straight
 * out of the title.
 */
const SCAN_LABEL_CAP = capTo(13, TYPE_CEILING.chrome);

/**
 * The Post label's cap from the first accessibility size up (postLabelCapped):
 * uncapped it wrapped to several lines and the pinned bar took 29 % of an
 * iPhone SE at the largest size (docket N154). The shared Button's control cap.
 */
const POST_LABEL_CAP = capTo(16, TYPE_CEILING.control);

/** The start alert's print button: a count just started is open, so it prints its count sheet. */
const COUNT_START_PRINT_LABEL = countSheetPrintLabels(true).action;

/**
 * Chrome cap for the linked-exception chip ("Recount for EX-000042"). Its box
 * is a minHeight with wrapping row (never a fixed height), so the capped label
 * still grows to 20pt and wraps instead of clipping. The destination line
 * under it is content and is not capped.
 */
const LINK_CHIP_CAP = capTo(12, TYPE_CEILING.chrome);

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;

/**
 * One line of the count. Memoized: every prop is a value of this line, or a
 * function that is the same on every render of the screen (the screen's
 * useCallbacks), so typing in one box re-renders that row only. Its draft is
 * its own string, not the screen's map of them, and its linked exceptions are
 * the shared per-item list.
 */
interface CountLineRowProps {
  line: UiLine;
  index: number;
  isLast: boolean;
  draftVal: string | undefined;
  links: readonly MobileCountLinkedException[];
  linkedStatus: string | null;
  countedLocationId: string | null | undefined;
  lineNote: { reason: string | null; notes: string | null } | undefined;
  finished: boolean;
  orgTimeZone: string | null;
  editable: boolean;
  c: ReturnType<typeof useTheme>['c'];
  onChangeDraft: (lineId: string, v: string) => void;
  onFocusLine: (lineId: string) => void;
  onBlurLine: (lineId: string) => void;
  onRowLayout: (lineId: string) => void;
  registerInput: (lineId: string, input: TextInput | null) => void;
  onOpenException: (occurrenceId: string) => void;
}

const CountLineRow = React.memo(function CountLineRow({
  line,
  index,
  isLast,
  draftVal,
  links,
  linkedStatus,
  countedLocationId,
  lineNote,
  finished,
  orgTimeZone,
  editable,
  c,
  onChangeDraft,
  onFocusLine,
  onBlurLine,
  onRowLayout,
  registerInput,
  onOpenException,
}: CountLineRowProps) {
  // The look, read here (the same one object the screen reads): a row is
  // re-drawn when the look changes, and not otherwise.
  const lg = useGlass();
  const warnPill = pillTone('warn', c);
  const isDrafting = draftVal !== undefined;
  const display = isDrafting ? draftVal : line.counted !== null ? String(line.counted) : '';
  // Live variance — reflect whatever is currently in the box
  // (the draft while typing, else the persisted count) so the
  // delta updates immediately instead of only after the
  // debounce/sync. Shown for every counted line, including a
  // zero "matches expected". The draft is read by the saver's own
  // rule (countFromBox), so a box the saver will not save (a
  // negative number) shows no variance it will never apply.
  const effectiveCounted = isDrafting ? countFromBox(draftVal) : line.counted;
  const variance = effectiveCounted !== null ? effectiveCounted - line.expected : null;
  // A count synced from an offline phone was measured against the
  // book when it was taken (server 0369); the reviewer sees when.
  // Not for a pending local edit, which is not the server's count.
  const capturedText =
    line.counted !== null && !line.localDirty && !isDrafting
      ? offlineCaptureLabel({ captured_at: line.offlineCapturedAt }, orgTimeZone)
      : null;
  // The exceptions a recount linked to this line's item, and where
  // its difference lands (only while the count is open and the
  // server's answer describes the line this phone holds); once the
  // count is closed, what it came to.
  const destination =
    links.length > 0 && linkedStatus !== null
      ? linkedLineDestination(
          links[0]!,
          {
            counted: line.counted,
            localDirty: line.localDirty,
            drafting: isDrafting,
            countedLocationId,
          },
          linkedStatus,
        )
      : null;
  // The lines are one card with a hairline between rows (the
  // reference count card's table, DESIGN-SPEC 6.7): the first row
  // draws the top edge and corners, the last the bottom ones.
  return (
    <View
      onLayout={() => onRowLayout(line.id)}
      style={[
        styles.line,
        { backgroundColor: c.card, borderColor: c.hair },
        index === 0 && styles.lineFirst,
        isLast && styles.lineLast,
        // Liquid Glass: one grouped surface (.ios-group) of iOS rows.
        lg && glassCountStyles(lg).line,
        lg && glassCountRowEdges(lg, index === 0, isLast),
      ]}
    >
      {lg ? index > 0 ? <GlassRowSeparator lg={lg} /> : null : null}
      <View style={{ flex: 1 }}>
        <Text
          style={[styles.itemName, { color: c.ink }, lg && glassCountStyles(lg).itemName]}
          numberOfLines={2}
        >
          {line.itemName}
        </Text>
        {line.itemVariantLabel ? (
          <Text
            style={[styles.itemVariant, { color: c.ink2 }, lg && glassCountStyles(lg).itemVariant]}
          >
            {line.itemVariantLabel}
          </Text>
        ) : null}
        <Text style={[styles.itemSku, { color: c.ink3 }, lg && glassCountStyles(lg).itemSku]}>
          {line.itemSku}
        </Text>
        {capturedText ? (
          <Text style={[styles.captured, { color: c.ink3 }, lg && glassCountStyles(lg).captured]}>
            {capturedText}
          </Text>
        ) : null}
        {links.length > 0 ? (
          <View style={styles.linkRow}>
            {links.map((x) => (
              // A 44pt frame around the warning chip (the chip
              // alone was 24pt tall).
              <Pressable
                key={x.occurrence.id}
                onPress={() => onOpenException(x.occurrence.id)}
                style={styles.linkFrame}
                accessibilityRole="link"
                accessibilityLabel={`Recount for exception ${x.occurrence.reference ?? ''}`.trim()}
              >
                <View
                  style={[
                    styles.linkChip,
                    { backgroundColor: warnPill.bg, borderColor: warnPill.border },
                    lg && glassCountStyles(lg).linkChip,
                  ]}
                >
                  <Text
                    style={[
                      styles.linkChipText,
                      { color: warnPill.fg },
                      lg && glassCountStyles(lg).linkChipText,
                    ]}
                    maxFontSizeMultiplier={LINK_CHIP_CAP}
                  >
                    {`Recount for ${x.occurrence.reference ?? 'an exception'}`}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}
        {destination ? (
          <Text
            style={
              destination.kind === 'review'
                ? [styles.destination, { color: c.ink }, lg && glassCountStyles(lg).destination]
                : [
                    styles.destinationPending,
                    { color: c.ink3 },
                    lg && glassCountStyles(lg).destinationPending,
                  ]
            }
          >
            {destination.text}
          </Text>
        ) : null}
        <Text style={[styles.expected, { color: c.ink3 }, lg && glassCountStyles(lg).expected]}>
          Expected: {line.expected}
          {line.localDirty && <Text style={{ color: c.warnText }}> · unsynced</Text>}
        </Text>
        {variance !== null && (
          <View style={styles.varianceRow}>
            {/* The check mark that led "Matches expected" is an icon
                          now; the words are the same. */}
            {variance === 0 ? <Check size={14} color={c.ink3} strokeWidth={2} /> : null}
            <Text
              style={[
                styles.variance,
                lg && glassCountStyles(lg).variance,
                {
                  color: variance > 0 ? c.accent : variance < 0 ? c.critText : c.ink3,
                },
              ]}
            >
              {variance === 0
                ? 'Matches expected'
                : `Variance ${variance > 0 ? '+' : ''}${variance}`}
            </Text>
          </View>
        )}
        {finished ? (
          <FinishedLineNote reason={lineNote?.reason ?? null} notes={lineNote?.notes ?? null} />
        ) : null}
      </View>
      <View style={[styles.countBox, lg && glassCountStyles(lg).countBox]}>
        {/* The reference's count box: recessed, the stronger border,
                      mono and right-aligned. Named for its line, so VoiceOver
                      says which item a count is for (it read only the value). */}
        <TextInput
          ref={(input) => registerInput(line.id, input)}
          onFocus={() => onFocusLine(line.id)}
          onBlur={() => onBlurLine(line.id)}
          style={[
            styles.countInput,
            { color: c.ink, backgroundColor: c.sunk, borderColor: c.hair2 },
            lg && glassCountStyles(lg).countInput,
            lg && glassCountBox(lg),
          ]}
          value={display}
          onChangeText={(v) => onChangeDraft(line.id, v)}
          editable={editable}
          keyboardType="numeric"
          returnKeyType="done"
          placeholder="—"
          placeholderTextColor={c.ink3}
          accessibilityLabel={`Counted, ${line.itemName}`}
        />
      </View>
    </View>
  );
});

/**
 * The look (redesign package P5.9a): the device's palette in both modes (it
 * was the light-only legacy `theme` alias, so the screen stayed light in dark
 * mode while its sync badge followed the device); Inter Tight for words and
 * JetBrains Mono for the reference, the SKUs and the count boxes; the lines
 * as one hairline card; every control a 44pt target with a button role. The
 * sizes of the words are the ones the screen always had, with the same caps.
 */
const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  // "← Back" is a button in a frame at least 44pt tall (it was the 25pt
  // text), read "Back" by VoiceOver (it read the arrow too, with no button
  // role). The frame takes the header's 8pt top padding and the 4pt gap to
  // the title (marginBottom -4 cancels headerRow's marginTop), so the title
  // row sits about 7pt lower than it did, and nothing overlaps.
  backBtn: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    marginTop: -space.sm,
    marginBottom: -4,
  },
  backText: { fontFamily: FONT.display, fontWeight: '500', fontSize: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: 4 },
  // The first accessibility size and up (countScanRowStacked): the scan buttons under the title.
  headerRowStacked: { flexDirection: 'column', alignItems: 'stretch', gap: space.sm },
  title: { fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 22, letterSpacing: -0.4 },
  eyebrow: { fontFamily: FONT.mono, fontSize: 10.5, letterSpacing: 1.2 },
  // The reference is a code: mono, as the reference prints CC- ids.
  reference: { fontFamily: FONT.mono, fontWeight: '500', letterSpacing: 0.2 },
  subtitle: { fontFamily: FONT.displayRegular, fontSize: 12, marginTop: 2 },
  progress: { marginTop: space.sm },
  badgeRow: {
    marginTop: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badgeActions: { flexDirection: 'row', gap: space.xs },
  // Release, Reassign: outline buttons in a real 44pt frame (they were 32pt
  // with hitSlop, which VoiceOver's outline does not show).
  releaseBtn: {
    minHeight: MIN_TAP,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: BUTTON_RADIUS.sm,
    borderWidth: 1,
    justifyContent: 'center',
  },
  releaseBtnLabel: { fontFamily: FONT.display, fontWeight: '500', fontSize: 13 },
  scanRow: { flexDirection: 'row', gap: space.xs },
  scanRowStacked: { flexWrap: 'wrap' },
  // Print count sheet on its own row, so it never takes width from the title; it wraps with
  // "Preparing the count sheet…" at the larger sizes (its label is not capped).
  printRow: {
    marginTop: space.sm,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.sm,
  },
  printing: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexShrink: 1 },
  printingText: { fontFamily: FONT.displayRegular, fontSize: 12, flexShrink: 1 },
  scanBtn: {
    // Accessible 44pt touch target (Apple HIG / Android min) with a shared
    // minWidth so "Scan" and "AI Scan" render the same size instead of the
    // label-width mismatch. minWidth (not a fixed width) keeps long localized
    // labels from clipping. Centered so the label sits mid-button now that
    // minHeight exceeds the intrinsic content height.
    minHeight: MIN_TAP,
    minWidth: 76,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: BUTTON_RADIUS.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanBtnLabel: { fontFamily: FONT.display, fontWeight: '500', fontSize: 13 },
  pressed: { opacity: 0.85 },
  lockedNote: {
    fontFamily: FONT.displayRegular,
    fontSize: 12,
    fontStyle: 'italic',
    maxWidth: 140,
    textAlign: 'right',
  },
  lockedNoteStacked: { maxWidth: undefined, textAlign: 'left' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  retry: { marginTop: space.lg, minWidth: 160 },
  line: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.md,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
  },
  lineFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: RADIUS.card,
    borderTopRightRadius: RADIUS.card,
  },
  lineLast: {
    borderBottomLeftRadius: RADIUS.card,
    borderBottomRightRadius: RADIUS.card,
  },
  itemName: { fontFamily: FONT.display, fontWeight: '500', fontSize: 14 },
  itemVariant: { fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 12, marginTop: 1 },
  captured: { fontFamily: FONT.displayRegular, fontSize: 12, marginTop: 2 },
  itemSku: { fontFamily: FONT.monoRegular, fontSize: 11, marginTop: 2 },
  expected: { fontFamily: FONT.displayRegular, fontSize: 12, marginTop: 4 },
  expectedHint: { fontFamily: FONT.displayRegular, fontSize: 12, marginBottom: space.sm },
  varianceRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  variance: { fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 13 },
  countBox: { alignItems: 'flex-end', justifyContent: 'center', minWidth: 110 },
  // A 44pt target (the box was about 36pt tall); minHeight, so the typed
  // number still grows the box at the larger text sizes.
  countInput: {
    fontFamily: FONT.mono,
    fontSize: 18,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    minHeight: MIN_TAP,
    minWidth: 80,
    textAlign: 'right',
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.md,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  // The shared Button's md recipe (52pt, radius 14), drawn here because its
  // label must wrap (see the reservation above).
  postBtn: {
    minHeight: 52,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    borderRadius: BUTTON_RADIUS.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  postBtnText: { fontFamily: FONT.display, fontWeight: '500', fontSize: 16, textAlign: 'center' },
  emptyText: {
    fontFamily: FONT.displayRegular,
    fontSize: 14,
    textAlign: 'center',
    padding: space.xl,
  },
  emptyTitle: {
    fontFamily: FONT.displaySemi,
    fontWeight: '600',
    fontSize: 18,
    textAlign: 'center',
  },
  emptyBody: {
    fontFamily: FONT.displayRegular,
    fontSize: 14,
    textAlign: 'center',
    marginTop: space.sm,
  },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  conflictText: { fontFamily: FONT.displayRegular, fontSize: 12, flex: 1 },
  // Dismiss is a button in a frame at least 44pt tall and wide; it reaches
  // into the banner's 8pt padding, so a one-line banner grows only 12pt.
  conflictDismissFrame: {
    minHeight: MIN_TAP,
    minWidth: MIN_TAP,
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginVertical: -space.sm,
  },
  conflictDismiss: { fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 12 },
  footerNote: { fontFamily: FONT.displayRegular, fontSize: 14, textAlign: 'center' },
  // The footer's words at the end of the lines (the accessibility sizes).
  footerNoteInScroll: { marginTop: space.lg },
  footerRetry: {
    alignSelf: 'center',
    minHeight: MIN_TAP,
    paddingHorizontal: 16,
    borderRadius: BUTTON_RADIUS.sm,
    borderWidth: 1,
    justifyContent: 'center',
  },
  linkedNote: { fontFamily: FONT.displayRegular, fontSize: 12, marginBottom: space.sm },
  linkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  linkFrame: { minHeight: MIN_TAP, justifyContent: 'center', flexShrink: 1 },
  linkChip: {
    minHeight: 24,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    flexShrink: 1,
  },
  linkChipText: { fontFamily: FONT.displaySemi, fontWeight: '600', fontSize: 12 },
  destination: { fontFamily: FONT.displayRegular, fontSize: 13, marginTop: 4 },
  destinationPending: { fontFamily: FONT.displayRegular, fontSize: 12, marginTop: 4 },
});
