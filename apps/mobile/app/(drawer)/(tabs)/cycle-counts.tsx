import * as Network from 'expo-network';
import { useFocusEffect, useNavigation, useRouter } from 'expo-router';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Menu,
  Plus,
  Search,
  WifiOff,
  X,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';

import {
  countStartAllowed,
  CYCLE_COUNT_REFERENCE_UNAVAILABLE,
  CYCLE_COUNT_SEARCH_MAX_LENGTH,
  CYCLE_COUNT_STATUS_LABELS,
  CYCLE_COUNT_STATUSES,
  cycleCountScopeLabel,
  formatCycleCountNumber,
  formatListFooter,
  formatOrgDateTime,
  type CycleCountStatusValue,
} from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { GlassSubline } from '@/components/ui/glass/parts';
import { glassSearchBox, glassSearchInput } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { StockBar } from '@/components/ui/stock-bar';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import {
  dirtyLineCounts,
  listCachedCycleCounts,
  listCountsStoredForLiveAccount,
  type CachedCycleCountHeader,
} from '@/lib/cycle-count-cache';
import {
  isCurrentListAnswer,
  recallListView,
  rememberListView,
  searchDownloadedCounts,
  type CycleCountListItem,
  type CycleCountListResponse,
  type CycleCountListSummary,
  type CycleCountListView,
} from '@/lib/cycle-count-history';
import { ApiError } from '@/lib/api';
import { listCycleCounts } from '@/lib/cycle-counts-api';
import { useEnabledModules } from '@/lib/enabled-modules';
import { useSyncStatus } from '@/lib/cycle-count-sync';
import { createDebouncedScheduler, createSequenceGuard } from '@/lib/debounced-list-load';
import { fontScaleKey, shouldStackRow } from '@/lib/dynamic-type-layout';
import {
  CYCLE_COUNTS_NOT_AVAILABLE,
  NOT_SYNCED_YET,
  SAVED_ACCESS_UNREADABLE,
} from '@/lib/screen-access';
import { useAuth } from '@/lib/auth-context';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { retrySavedAccess, useDrawerEntryAccess } from '@/lib/use-screen-access';
import { retryWorkspace } from '@/lib/use-workspace';
import { FONT, RADIUS, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { useRole } from '@/lib/use-role';

/** Typing settles for this long before the list is asked for again. */
const SEARCH_DEBOUNCE_MS = 250;

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;

const NOUN = { one: 'cycle count', other: 'cycle counts' };

/** A row on screen: a server page row, or a downloaded count while offline. */
interface ListRow {
  id: string;
  countNumber: number | null;
  scopeLabel: string;
  status: string;
  notes: string | null;
  startedAt: string;
  completedAt: string | null;
  who: string | null;
  lineTotal: number;
  lineCounted: number;
  source: 'server' | 'downloaded';
}

function fromServer(item: CycleCountListItem): ListRow {
  return {
    id: item.id,
    countNumber: item.countNumber,
    scopeLabel: cycleCountScopeLabel(item),
    status: item.status,
    notes: item.notes,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    who: item.assigneeName
      ? `Assigned: ${item.assigneeName}`
      : item.startedByName
        ? `Started by ${item.startedByName}`
        : null,
    lineTotal: item.lineTotal,
    lineCounted: item.lineCounted,
    source: 'server',
  };
}

function fromDownload(c: CachedCycleCountHeader): ListRow {
  return {
    id: c.id,
    countNumber: c.countNumber ?? null,
    // The download does not carry the count's scope, so a count with no
    // header warehouse is described as exactly that, never as "All warehouses".
    scopeLabel: c.warehouseName ?? (c.warehouseId ? 'Warehouse not downloaded' : 'No single warehouse'),
    status: c.status,
    notes: c.notes ?? null,
    startedAt: c.startedAt,
    completedAt: c.postedAt,
    who: null,
    lineTotal: 0,
    lineCounted: 0,
    source: 'downloaded',
  };
}

/**
 * What Start a cycle count offers to pick from: Items always, and Books only
 * where the organization has the Books module. Without it the Books tab is
 * not in the bar, and Pick books opened the Books screen anyway, a dead end.
 * The module set is the one the tab bar and the side menu gate with
 * (useEnabledModules).
 */
function startCountChoices(booksOn: boolean): { text: string; path: '/inventory' | '/books' }[] {
  return [
    { text: 'Pick items', path: '/inventory' },
    ...(booksOn ? [{ text: 'Pick books', path: '/books' as const }] : []),
  ];
}

/** The empty list's hint for someone who can start a count: what ＋ offers. */
function startCountHint(booksOn: boolean): string {
  return booksOn
    ? 'Tap ＋ to start a count — pick items or books, tap Select, then Review. Or start one from the web.'
    : 'Tap ＋ to start a count — pick items, tap Select, then Review. Or start one from the web.';
}

/** The downloaded (cached) counts, or null when the device store cannot be read. */
async function readDownloaded(): Promise<CachedCycleCountHeader[] | null> {
  try {
    return await listCachedCycleCounts();
  } catch {
    return null;
  }
}

/**
 * Of the downloaded counts, only those this account fetched from the server in
 * this workspace (cycle-count-cache.ts listCountsStoredForLiveAccount), or
 * null when the device store cannot be read: what is shown while the member's
 * access is 'not-synced' (screen-access.ts).
 */
async function readDownloadedForAccount(): Promise<CachedCycleCountHeader[] | null> {
  try {
    return await listCountsStoredForLiveAccount();
  } catch {
    return null;
  }
}

function sameView(a: CycleCountListView, b: CycleCountListView): boolean {
  return a.q === b.q && a.status === b.status && a.page === b.page;
}

export default function CycleCounts() {
  const router = useRouter();
  const navigation = useNavigation();
  const { c } = useTheme();
  // Liquid Glass (inferred: the Cycle-Counts board's content as an iOS
  // grouped list, in the shared list frame's shapes): the scene, the glass
  // nav, the large title with the status line under it, the iOS search, and
  // the count cards on the grouped glass surface; every figure, filter, state
  // and the Start a count choices stay.
  const lg = useGlass();
  const tabBarHeight = useBottomTabBarHeight();
  const sync = useSyncStatus();
  // Live scale (re-renders when the user changes Larger Text mid-session);
  // threshold lives in the pure, unit-tested helper.
  const { fontScale } = useWindowDimensions();
  const stackedSummary = shouldStackRow(fontScale);
  // A live text-size change left the head, the tiles, the cards and the
  // footer at their old measured size with the text drawn at the new one, so
  // it clipped until the screen was opened again (the same stale measurement
  // as docket B10, React Native's). What is laid out at one size carries this
  // key, so a new size remounts and measures it afresh. The list itself keeps
  // its place; the search words, filter and page are this screen's state.
  const scaleKey = fontScaleKey(fontScale);
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  const { orgId, loading: workspaceLoading } = useOrg();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // Who is offered ＋ and the start hint (B42): someone who can start a count,
  // by the server's floors (core countStartAllowed: a manager with
  // cycle_counts:assign and stock:adjust, the module on). It followed
  // stock:adjust alone, which staff hold, so staff were offered a start the
  // server always refused. Cosmetic (the API enforces it); while the role is
  // unknown (a cold start offline, before it is read) the start is not
  // offered, as for Distribute.
  const { role } = useRole();
  const perms = useEffectivePermissions();
  const enabledModules = useEnabledModules();
  const canStartCount = countStartAllowed({
    role,
    permissions: perms,
    cycleCountsEnabled: enabledModules.has('cycle_counts'),
  });
  // Whether the start may offer Books (startCountChoices). Permissive until
  // the first snapshot lands, as the tab bar is: the default module set
  // includes Books. The hint is worked out here, not inside the empty-list
  // element: with the call in that element the React Compiler could no
  // longer keep load's memoization (react-hooks/preserve-manual-memoization).
  const booksOn = enabledModules.has('books');
  const startHint = startCountHint(booksOn);
  // The counts downloaded to this phone are shown (offline, or under a read
  // that failed) only to a member who may see cycle counts: the side menu's
  // rule, decided once the saved permissions and modules are read
  // (screen-access.ts). The list itself is the server's, which decides.
  const storedAccess = useDrawerEntryAccess('/cycle-counts');

  // What the list shows (search, status, page), restored per workspace when
  // the screen comes back, so opening a count and returning keeps the view.
  const [view, setView] = React.useState<CycleCountListView>(() => recallListView(orgId));
  const [draftQ, setDraftQ] = React.useState(view.q);
  const [page, setPage] = React.useState<CycleCountListResponse | null>(null);
  const [summary, setSummary] = React.useState<CycleCountListSummary | null>(null);
  const [downloaded, setDownloaded] = React.useState<CachedCycleCountHeader[] | null>(null);
  const [offline, setOffline] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // No workspace known once the workspace load has ended (a first sign-in
  // offline): the not-synced sentence, with Try again, in place of the list.
  // While it is still loading (a cold start), the spinner, as before.
  const noWorkspace = !orgId && !workspaceLoading;
  const shownError = noWorkspace ? NOT_SYNCED_YET : error;
  const [busy, setBusy] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  // This phone's unsynced count lines per count. Null when the phone's store
  // could not be read: then nothing claims "0 to sync" or SYNCED.
  const [pendingByCount, setPendingByCount] = React.useState<Map<string, number> | null>(
    () => new Map(),
  );

  const guard = React.useRef(createSequenceGuard());
  const debounce = React.useRef(createDebouncedScheduler(SEARCH_DEBOUNCE_MS));
  const inFlight = React.useRef<AbortController | null>(null);
  const orgRef = React.useRef(orgId);
  const viewRef = React.useRef(view);
  const storedAccessRef = React.useRef(storedAccess);
  // The last load's outcome depended on storedAccess (it was offline, or its
  // read failed), so a change of it loads again.
  const needsAccessRef = React.useRef(false);
  // Kept current for the async load (a layout effect runs before every effect
  // below that reads them).
  React.useLayoutEffect(() => {
    orgRef.current = orgId;
    viewRef.current = view;
    storedAccessRef.current = storedAccess;
  });
  // The view (and workspace) the last load was started for, so a view change
  // that only reconciles the page to what the server answered does not load
  // it a second time.
  const requested = React.useRef<{ orgId: string | null; view: CycleCountListView } | null>(null);

  const load = React.useCallback(
    async (target: CycleCountListView, opts: { withSummary: boolean }) => {
      const token = guard.current.next();
      inFlight.current?.abort();
      const ctrl = new AbortController();
      inFlight.current = ctrl;
      const activeOrg = orgRef.current;
      requested.current = { orgId: activeOrg, view: target };
      needsAccessRef.current = false;

      let online = true;
      try {
        const ns = await Network.getNetworkStateAsync();
        online = Boolean(ns.isConnected && ns.isInternetReachable !== false);
      } catch {
        online = true;
      }
      if (!guard.current.isCurrent(token)) return;
      setOffline(!online);
      void dirtyLineCounts().then(
        (dirty) => {
          if (guard.current.isCurrent(token)) setPendingByCount(dirty);
        },
        () => {
          if (guard.current.isCurrent(token)) setPendingByCount(null);
        },
      );

      if (!activeOrg) {
        // No workspace is known for this account yet: nothing of any
        // workspace is read or shown. The render says so once the workspace
        // load has ended without one (noWorkspace), and spins while it runs;
        // online, the workspace is asked for again. When it arrives, the
        // switch effect below loads its list; a sync that lands changes the
        // saved access, which runs this load again.
        needsAccessRef.current = true;
        setPage(null);
        setDownloaded(null);
        setError(null);
        setBusy(false);
        if (online) void retryWorkspace();
        return;
      }
      if (!online) {
        // Offline: only what this device downloaded, and only for a member
        // who may see cycle counts; until that is known, nothing is claimed.
        // Not synced yet for this member: only the counts this account
        // fetched here (screen-access.ts), and said when there are none.
        needsAccessRef.current = true;
        const access = storedAccessRef.current;
        if (access !== 'allowed' && access !== 'not-synced') {
          setPage(null);
          setDownloaded(null);
          setError(
            access === 'denied'
              ? CYCLE_COUNTS_NOT_AVAILABLE
              : access === 'unreadable'
                ? SAVED_ACCESS_UNREADABLE
                : null,
          );
          setBusy(false);
          return;
        }
        // Read, never written back.
        const cached = access === 'allowed' ? await readDownloaded() : await readDownloadedForAccount();
        if (!guard.current.isCurrent(token)) return;
        // null (the read failed) stays null: the screen never claims "none
        // downloaded" about a store it could not read.
        setDownloaded(cached);
        setError(
          !cached
            ? 'Could not read the counts saved on this device.'
            : access === 'not-synced' && cached.length === 0
              ? NOT_SYNCED_YET
              : null,
        );
        setBusy(false);
        return;
      }

      setBusy(true);
      try {
        const res = await listCycleCounts(target, { summary: opts.withSummary, signal: ctrl.signal });
        if (!isCurrentListAnswer(res, orgRef.current, guard.current.isCurrent(token))) {
          // A newer request, or a workspace switch that has its own load, owns
          // the screen: drop this answer quietly. But an answer for another
          // workspace to the NEWEST request, with no switch since, means the
          // app and the server disagree about the workspace. Say so; never spin.
          if (guard.current.isCurrent(token) && orgRef.current === activeOrg) {
            setPage(null);
            setError('The server answered for a different workspace. Pull down to refresh, or switch workspace from the menu.');
          }
          return;
        }
        setPage(res);
        setDownloaded(null);
        setError(null);
        if (opts.withSummary) setSummary(res.summary ?? null);
        if (res.page !== target.page) {
          // The server answered a different page (the list shrank under a
          // filter, or a stale page ran past the end): show the page it gave.
          const reconciled = { ...target, page: res.page };
          requested.current = { orgId: activeOrg, view: reconciled };
          setView(reconciled);
        }
      } catch (e) {
        if (ctrl.signal.aborted || !guard.current.isCurrent(token)) return;
        // A failed read is an error on screen, never an empty history. The
        // counts already downloaded to this device stay reachable under it (a
        // weak warehouse connection is exactly when counting offline matters),
        // labelled as downloaded counts only.
        setPage(null);
        setError(e instanceof Error ? e.message : 'Could not load cycle counts.');
        // A 403 with the route's `forbidden` or `module_disabled` is the
        // server's answer about this member, so the list shows that answer
        // alone. Any other 403 is a failed read, and the downloaded counts
        // follow the saved access: shown when allowed, only the counts this
        // account fetched here when not synced yet, none when denied.
        if (
          e instanceof ApiError &&
          e.status === 403 &&
          (e.code === 'forbidden' || e.code === 'module_disabled')
        ) {
          setDownloaded(null);
          return;
        }
        needsAccessRef.current = true;
        const access = storedAccessRef.current;
        if (access !== 'allowed' && access !== 'not-synced') {
          setDownloaded(null);
          return;
        }
        const cached = access === 'allowed' ? await readDownloaded() : await readDownloadedForAccount();
        if (guard.current.isCurrent(token)) setDownloaded(cached);
      } finally {
        if (guard.current.isCurrent(token)) setBusy(false);
      }
    },
    [],
  );

  // A workspace switch, or another account signed in, starts that workspace's
  // own view: a new load, so an answer still out for the previous one is
  // dropped when it lands (the sequence guard).
  const lastOrg = React.useRef(orgId);
  const lastUser = React.useRef(userId);
  React.useEffect(() => {
    if (lastOrg.current === orgId && lastUser.current === userId) return;
    lastOrg.current = orgId;
    lastUser.current = userId;
    const next = recallListView(orgId);
    debounce.current.cancel();
    setPage(null);
    setSummary(null);
    setDownloaded(null);
    setError(null);
    setDraftQ(next.q);
    setView(next);
    void load(next, { withSummary: true });
  }, [orgId, userId, load]);

  React.useEffect(() => {
    rememberListView(orgId, view);
  }, [orgId, view]);

  // Whether the downloaded counts may be shown became known, or changed: a
  // load that depended on it (offline, or under a failed read) runs again.
  const lastStoredAccess = React.useRef(storedAccess);
  React.useEffect(() => {
    if (lastStoredAccess.current === storedAccess) return;
    lastStoredAccess.current = storedAccess;
    if (!needsAccessRef.current) return;
    void load(viewRef.current, { withSummary: true });
  }, [storedAccess, load]);

  // Every return to the screen reloads the SAME view (never page 1), with the
  // tile totals.
  useFocusEffect(
    React.useCallback(() => {
      void load(viewRef.current, { withSummary: true });
    }, [load]),
  );

  // Search, status and page changes load that view.
  React.useEffect(() => {
    const last = requested.current;
    if (last && last.orgId === orgRef.current && sameView(last.view, view)) return;
    void load(view, { withSummary: false });
  }, [view, load]);

  // Typing settles, then searches from page 1.
  React.useEffect(() => {
    const next = draftQ.trim();
    if (next === viewRef.current.q) {
      debounce.current.cancel();
      return;
    }
    debounce.current.schedule(() => setView((v) => ({ ...v, q: next, page: 1 })));
  }, [draftQ]);

  React.useEffect(() => {
    const d = debounce.current;
    return () => {
      d.cancel();
      inFlight.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    void (async () => {
      try {
        const dirty = await dirtyLineCounts();
        setPendingByCount(dirty);
      } catch {
        // Unknown, never a count of 0: the PENDING tile shows a dash.
        setPendingByCount(null);
      }
    })();
  }, [sync.pendingCount, sync.status]);

  function searchNow() {
    debounce.current.cancel();
    Keyboard.dismiss();
    const next = draftQ.trim();
    setView((v) => (v.q === next ? v : { ...v, q: next, page: 1 }));
  }

  function clearSearch() {
    debounce.current.cancel();
    setDraftQ('');
    setView((v) => (v.q === '' ? v : { ...v, q: '', page: 1 }));
  }

  function setStatus(status: CycleCountStatusValue | null) {
    setView((v) => (v.status === status ? v : { ...v, status, page: 1 }));
  }

  async function refresh() {
    setRefreshing(true);
    // What the phone saved about this member's access could not be read: a
    // pull reads it again first (a change of it loads the list again too).
    if (storedAccessRef.current === 'unreadable') await retrySavedAccess();
    // No workspace known yet: it is asked for first (its arrival loads the list).
    if (!orgRef.current) await retryWorkspace();
    await load(viewRef.current, { withSummary: true });
    setRefreshing(false);
  }

  // Try again under the error: with no workspace known yet, the workspace is
  // asked for first, offline too (the member asked).
  async function tryAgain() {
    if (!orgRef.current) await retryWorkspace();
    await load(view, { withSummary: !summary });
  }

  // Downloaded counts are shown offline, and under the error when an online
  // read failed; otherwise the server's page.
  const showingDownloaded = offline || (error !== null && downloaded !== null);
  const rows: ListRow[] = showingDownloaded
    ? searchDownloadedCounts(downloaded ?? [], view).map(fromDownload)
    : (page?.items ?? []).map(fromServer);
  const searching = view.q !== '' || view.status !== null;
  const pendingTotal = pendingByCount
    ? Array.from(pendingByCount.values()).reduce((a, b) => a + b, 0)
    : null;
  const tz = summary?.timezone;
  const inProgressText = offline || !summary ? '—' : String(summary.inProgress);
  const todayText = offline || !summary ? '—' : String(summary.startedToday);

  const footerText = showingDownloaded
    ? downloaded
      ? `${view.q ? 'Searching downloaded counts only' : 'Showing downloaded counts only'} · ${rows.length} ${
          rows.length === 1 ? NOUN.one : NOUN.other
        }`
      : ''
    : page
      ? formatListFooter({ ...page, itemCount: page.items.length }, NOUN)
      : '';

  const header = (
    <View key={`header-${scaleKey}`}>
      {offline ? (
        // A recessed panel: paper2 is the card colour in dark mode, so the
        // banner's fill showed nothing there.
        <View style={[styles.offlineBanner, { backgroundColor: c.sunk, borderColor: c.hair }]}>
          <WifiOff size={14} color={c.ink3} strokeWidth={1.5} />
          <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ flexShrink: 1 }}>
            Offline · searching downloaded counts only
          </Mono>
        </View>
      ) : null}

      {/* Dynamic Type: three tiles across a 402pt screen leave each one ~90pt
          of interior, which a 9pt tracked uppercase label outgrows on the
          first accessibility size — "ACTIVE" broke to "ACTIV/E" and the
          value's unit ("lists", "to sync") ran off the card entirely. Past
          the threshold the strip becomes one column and every tile reflows
          instead of clipping. TODAY and ACTIVE are server totals for
          everything you can see (a dash when offline or unread), never a
          count of the rows on this page. */}
      <View style={[styles.summaryGrid, stackedSummary && styles.summaryGridStacked]}>
        <SummaryTile label="TODAY" value={todayText} sub="started" stacked={stackedSummary} />
        <SummaryTile label="ACTIVE" value={inProgressText} sub="in progress" stacked={stackedSummary} />
        <SummaryTile
          label="PENDING"
          value={pendingTotal === null ? '—' : String(pendingTotal)}
          sub="to sync"
          kind="warn"
          stacked={stackedSummary}
        />
      </View>

      <View style={styles.searchWrap}>
        {/* The shared input look: the card fill and the stronger border, the
            muted-ink icon and placeholder (ink4 held the placeholder under AA). */}
        <View
          style={[
            styles.searchBox,
            { backgroundColor: c.card, borderColor: c.hair2 },
            lg && glassSearchBox(lg),
          ]}
        >
          <Search size={lg ? 20 : 16} color={c.ink3} strokeWidth={lg ? 1.8 : 1.4} />
          <TextInput
            value={draftQ}
            onChangeText={setDraftQ}
            onSubmitEditing={searchNow}
            placeholder="Search count #, warehouse, or notes…"
            placeholderTextColor={c.ink3}
            accessibilityLabel="Search cycle counts"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            maxLength={CYCLE_COUNT_SEARCH_MAX_LENGTH}
            style={[
              styles.searchInput,
              { color: c.ink, fontFamily: FONT.displayRegular },
              lg && glassSearchInput(lg),
            ]}
          />
          {busy && !refreshing ? <ActivityIndicator size="small" color={c.ink3} /> : null}
          {draftQ ? (
            // A real 44pt frame (it was a 24pt X with hitSlop).
            <Pressable
              onPress={clearSearch}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              style={({ pressed }) => [styles.clearFrame, { opacity: pressed ? 0.5 : 1 }]}
            >
              <X size={16} color={c.ink3} strokeWidth={1.6} />
            </Pressable>
          ) : null}
        </View>
        <View style={styles.chips}>
          {[null, ...CYCLE_COUNT_STATUSES].map((s) => (
            <FilterChip
              key={s ?? 'all'}
              label={s ? CYCLE_COUNT_STATUS_LABELS[s] : 'All'}
              active={view.status === s}
              onPress={() => setStatus(s)}
            />
          ))}
        </View>
        {shownError ? (
          <Card padding={16} style={{ gap: 10 }}>
            <Body>Cycle counts did not load.</Body>
            <Body size={12.5} muted>
              {shownError}
            </Body>
            {offline && orgId ? null : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onPress={() => void tryAgain()}
                style={TAP}
              >
                {busy ? 'Trying again…' : 'Try again'}
              </Button>
            )}
          </Card>
        ) : null}
      </View>
    </View>
  );

  // Under an error, "none downloaded" is said only after the device store was
  // actually read (downloaded is null while unread or when the read failed;
  // the error card above already explains).
  const empty = shownError ? (
    downloaded ? (
      <View key={`empty-${scaleKey}`} style={{ paddingVertical: 12 }}>
        <Body muted>No counts are downloaded to this device{view.q || view.status ? ' that match' : ''}.</Body>
      </View>
    ) : null
  ) : searching ? (
    <View key={`empty-${scaleKey}`} style={styles.empty}>
      <Display size={18}>No counts <Em>match.</Em></Display>
      <Body muted style={{ marginTop: 6, textAlign: 'center' }}>
        {offline
          ? 'Nothing downloaded to this device matches. Older counts are searchable when you are back online.'
          : 'No counts match your search.'}
      </Body>
      <View style={{ marginTop: 12 }}>
        <Button
          size="sm"
          variant="outline"
          onPress={() => {
            clearSearch();
            setStatus(null);
          }}
        >
          Clear search and filters
        </Button>
      </View>
    </View>
  ) : (
    <View key={`empty-${scaleKey}`} style={styles.empty}>
      <Display size={18}>
        {offline ? 'No counts ' : 'No cycle counts '}
        <Em>{offline ? 'downloaded.' : 'yet.'}</Em>
      </Display>
      <Body muted style={{ marginTop: 6, textAlign: 'center' }}>
        {offline
          ? 'Open counts download when you are online. Connect to see your full history.'
          : canStartCount
            ? startHint
            : 'Counts a manager starts appear here.'}
      </Body>
    </View>
  );

  const footer =
    rows.length > 0 || (page && !error && !showingDownloaded) ? (
      <View key={`footer-${scaleKey}`} style={styles.footer}>
        <Mono
          size={11}
          tracking={0.04}
          color={c.ink3}
          maxFontSizeMultiplier={capTo(11, TYPE_CEILING.chrome)}
          accessibilityLiveRegion="polite"
        >
          {footerText}
        </Mono>
        {!showingDownloaded && page && page.totalPages > 1 ? (
          <View style={styles.pager}>
            <PagerButton
              direction="prev"
              disabled={!page.hasPrevious || busy}
              onPress={() => setView((v) => ({ ...v, page: Math.max(1, page.page - 1) }))}
            />
            <PagerButton
              direction="next"
              disabled={!page.hasNext || busy}
              onPress={() => setView((v) => ({ ...v, page: page.page + 1 }))}
            />
          </View>
        ) : null}
      </View>
    ) : null;

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <View
            style={
              lg ? GLASS_LIST.navGroup : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            <IconChip
              icon={ArrowLeft}
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/');
              }}
              accessibilityLabel="Back"
              minTap
            />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
          {canStartCount ? (
            <IconChip
              icon={Plus}
              accessibilityLabel="Start a cycle count"
              minTap
              onPress={() =>
                Alert.alert('Start a cycle count', 'Pick what you want to count, then tap Select.', [
                  ...startCountChoices(booksOn).map((choice) => ({
                    text: choice.text,
                    onPress: () => router.push(choice.path),
                  })),
                  { text: 'Cancel', style: 'cancel' },
                ])
              }
            />
          ) : null}
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : (
            <Eyebrow>
              {offline
                ? downloaded
                  ? `OFFLINE · ${downloaded.length} DOWNLOADED`
                  : 'OFFLINE'
                : `${inProgressText} IN PROGRESS`}
            </Eyebrow>
          )}
          <Display
            size={34}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Cycle {lg ? 'counts' : <Em>counts.</Em>}
          </Display>
          {lg ? (
            <GlassSubline style={GLASS_LIST.sub}>
              {offline
                ? downloaded
                  ? `OFFLINE · ${downloaded.length} DOWNLOADED`
                  : 'OFFLINE'
                : `${inProgressText} IN PROGRESS`}
            </GlassSubline>
          ) : null}
        </View>
      </SafeAreaView>

      {/* Nothing to show yet: a spinner, never an empty-history claim. */}
      {!page && !downloaded && !shownError ? (
        <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={header}
          ListHeaderComponentStyle={{ marginHorizontal: lg ? -16 : -20 }}
          contentContainerStyle={{
            paddingHorizontal: lg ? 16 : 20,
            paddingBottom: tabBarHeight + 24,
            gap: 10,
          }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.ink} />}
          ListEmptyComponent={empty}
          ListFooterComponent={footer}
          renderItem={({ item }) => (
            <CountCard
              key={`row-${scaleKey}`}
              row={item}
              pending={pendingByCount ? (pendingByCount.get(item.id) ?? 0) : null}
              timeZone={tz}
              onPress={() => router.push(`/cycle-count/${item.id}`)}
            />
          )}
        />
      )}
    </View>
  );
}

/** 9pt tracked uppercase micro-marker against the chrome ceiling. */
const TILE_LABEL_CAP = capTo(9, TYPE_CEILING.chrome);

/** The error card's full-width Try again is drawn at 44pt (the shared small
 *  Button draws 36pt inside its own 44pt frame). */
const TAP = { minHeight: MIN_TAP };

/**
 * One status filter: the reference's filter chip (DESIGN-SPEC 6.6) at the
 * phone's 44pt. Idle, the stronger border with secondary-ink words on the
 * page; chosen, the ink fill with the words in the page colour. The same
 * button role, selected state and words as the shared Chip, which now has a
 * 44pt frame too but draws the picker chip (mono words, radius 8, the sunk
 * fill), not this filter chip; the words are content and grow with the text
 * size, as they did.
 */
function FilterChip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.filterChip,
        {
          backgroundColor: active ? c.ink : 'transparent',
          borderColor: active ? c.ink : c.hair2,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <Body
        size={13}
        color={active ? c.paper : c.ink2}
        style={{ fontFamily: active ? FONT.display : FONT.displayRegular }}
      >
        {label}
      </Body>
    </Pressable>
  );
}

function SummaryTile({
  label,
  value,
  sub,
  kind = 'ink',
  stacked = false,
}: {
  label: string;
  value: string;
  sub: string;
  kind?: 'ink' | 'mint' | 'warn';
  stacked?: boolean;
}) {
  const { c } = useTheme();
  // The per-mode accent and warning words (the single-mode ACCENT.warn was
  // 3.4:1 on the light card).
  const valueColor = kind === 'mint' ? c.accent : kind === 'warn' ? c.warnText : c.ink;
  return (
    // `flex: 1` means "share this ROW's width". Once the strip stacks it would
    // instead be dividing an auto-height column, so it is dropped.
    <Card padding={12} style={{ flex: stacked ? undefined : 1, gap: 6 }}>
      <Mono size={9} tracking={0.18} upper color={c.ink3} maxFontSizeMultiplier={TILE_LABEL_CAP}>
        {label}
      </Mono>
      {/* The count itself is content and stays uncapped; wrap + shrink are
          what stop its unit from running past the card edge. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 3 }}>
        <Mono size={22} tracking={-0.022} color={valueColor} style={{ fontFamily: FONT.display }}>
          {value}
        </Mono>
        <Mono size={11} color={c.ink3} tracking={0} style={{ flexShrink: 1 }}>
          {sub}
        </Mono>
      </View>
    </Card>
  );
}

function PagerButton({
  direction,
  disabled,
  onPress,
}: {
  direction: 'prev' | 'next';
  disabled: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const Icon = direction === 'prev' ? ChevronLeft : ChevronRight;
  const label = direction === 'prev' ? 'Previous' : 'Next';
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`${label} page`}
      accessibilityState={{ disabled }}
      // The reference's pager (DESIGN-SPEC 6.2): the card fill and the
      // stronger border, a real 44pt target (the hitSlop was redundant).
      style={({ pressed }) => [
        styles.pagerButton,
        {
          backgroundColor: c.card,
          borderColor: c.hair2,
          opacity: disabled ? 0.35 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {direction === 'prev' ? <Icon size={16} color={c.ink} strokeWidth={1.6} /> : null}
      <Mono size={13} color={c.ink} maxFontSizeMultiplier={capTo(13, TYPE_CEILING.chrome)}>
        {label}
      </Mono>
      {direction === 'next' ? <Icon size={16} color={c.ink} strokeWidth={1.6} /> : null}
    </Pressable>
  );
}

function formatStarted(iso: string, timeZone: string | undefined): string {
  if (!iso) return '';
  if (timeZone) return formatOrgDateTime(iso, { dateStyle: 'medium', timeStyle: 'short' }, timeZone);
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function CountCard({
  row,
  pending,
  timeZone,
  onPress,
}: {
  row: ListRow;
  /** This phone's unsynced lines for the count; null when they could not be
   *  read, so the card makes no sync claim. */
  pending: number | null;
  timeZone: string | undefined;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const reference = formatCycleCountNumber(row.countNumber);
  const progress = row.lineTotal > 0 ? Math.round((row.lineCounted / row.lineTotal) * 100) : 0;
  const isCompleted = row.status === 'completed';
  const isCanceled = row.status === 'canceled';
  // The phone's unsynced lines could not be read: SYNCED would be a guess,
  // so an open count shows no sync pill.
  const syncUnknown = pending === null;
  // A downloaded row is the device's copy (offline, or under a failed read).
  const statusPill = isCompleted ? (
    <Pill status="ok">POSTED</Pill>
  ) : isCanceled ? (
    <Pill>CANCELED</Pill>
  ) : !syncUnknown && pending > 0 ? (
    <Pill status="warn">PENDING</Pill>
  ) : row.source === 'downloaded' ? (
    <Pill>DOWNLOADED</Pill>
  ) : syncUnknown ? null : (
    <Pill status="ok">SYNCED</Pill>
  );
  const progressLabel = isCompleted
    ? row.completedAt
      ? `Posted · ${formatStarted(row.completedAt, timeZone)}`
      : 'Posted'
    : isCanceled
      ? 'Canceled'
      : progress === 100
        ? 'Ready to post · not finished'
        : `${progress}% counted`;
  const barKind: 'ok' | 'warn' = isCanceled ? 'warn' : isCompleted ? 'ok' : progress === 100 ? 'warn' : 'ok';
  const statusWord = isCompleted ? 'Posted' : isCanceled ? 'Canceled' : 'In progress';
  const started = formatStarted(row.startedAt, timeZone);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${reference ? `Cycle count ${reference}` : 'Cycle count, reference unavailable'}, ${row.scopeLabel}, ${statusWord}${started ? `, started ${started}` : ''}`}
      accessibilityHint="Opens the count"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={16}>
        <View style={countStyles.headerRow}>
          <View style={{ flex: 1 }}>
            {/* The reference is a code, so mono, as the reference prints CC- ids. */}
            {reference ? (
              <Mono size={15.5} tracking={0.01} color={c.ink}>
                {reference}
              </Mono>
            ) : (
              <Mono size={12} tracking={0.02} color={c.ink3}>
                {CYCLE_COUNT_REFERENCE_UNAVAILABLE}
              </Mono>
            )}
            <Mono size={11.5} tracking={0.02} color={c.ink2} style={{ marginTop: 4 }}>
              {row.scopeLabel}
            </Mono>
            <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
              {[row.who, started].filter(Boolean).join(' · ')}
            </Mono>
            {row.notes?.trim() ? (
              <Body size={12} muted numberOfLines={1} style={{ marginTop: 4 }}>
                {row.notes}
              </Body>
            ) : null}
          </View>
          {statusPill}
        </View>
        {row.source === 'server' ? (
          <View style={countStyles.progressRow}>
            <Mono size={22} tracking={-0.022} color={c.ink} style={{ fontFamily: FONT.display }}>
              {row.lineCounted}
              <Mono size={13} color={c.ink3} style={{ fontFamily: FONT.displayRegular }}>
                {' / '}
                {row.lineTotal}
              </Mono>
            </Mono>
            <View style={{ flex: 1, gap: 6 }}>
              <StockBar value={progress} max={100} kind={barKind} height={4} />
              <Mono size={10} tracking={0.04} color={c.ink3}>
                {progressLabel}
              </Mono>
            </View>
          </View>
        ) : null}
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8) and what sits
  // under it 3pt off its top: the chips and the title sit where they did (gap between chips 8 -> 2).
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 4,
  },
  offlineBanner: {
    marginHorizontal: 20,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  summaryGrid: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 6,
    flexDirection: 'row',
    gap: 10,
  },
  summaryGridStacked: {
    flexDirection: 'column',
  },
  searchWrap: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 6,
    gap: 10,
  },
  searchBox: {
    minHeight: 44,
    paddingLeft: 14,
    paddingRight: 4,
    paddingVertical: 4,
    // The shared Field's corner (RADIUS.tile), so the phone's inputs match.
    borderRadius: RADIUS.tile,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14.5,
    minHeight: 36,
    letterSpacing: -0.17,
  },
  // The clear X's 44pt frame reaches into the box's 4pt padding, so the box
  // keeps its 44pt height.
  clearFrame: {
    minWidth: MIN_TAP,
    minHeight: MIN_TAP,
    marginVertical: -4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  filterChip: {
    minHeight: MIN_TAP,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    paddingTop: 12,
    paddingBottom: 8,
    gap: 12,
    alignItems: 'center',
  },
  pager: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
  },
  pagerButton: {
    minHeight: 44,
    minWidth: 112,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  empty: { padding: 32, alignItems: 'center' },
});

const countStyles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  progressRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
});
