import { useFocusEffect, useNavigation, useRouter } from 'expo-router';
import {
  Barcode,
  Bell,
  Link2,
  Menu,
  Minus,
  Plus,
  RefreshCcw,
  RotateCcw,
  ShoppingCart,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';

import {
  collectLegacyRefIdsByKind,
  movementReasonTeaser,
  orderNumberLabels,
  returnNumberLabels,
} from '@stockpilot/core';

import { AppearanceIntroNotice } from '@/components/appearance-intro-notice';
import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { Pill } from '@/components/ui/pill';
import { IconChip, Row } from '@/components/ui/row';
import { StatCard } from '@/components/ui/stat-card';
import { StatGrid } from '@/components/ui/stat-grid';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { Thumb } from '@/components/ui/thumb';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GlassHeading, GlassLinkText } from '@/components/ui/glass/parts';
import {
  GLASS_HOME,
  GlassHomeFigures,
  GlassHomeSubline,
  GlassMovementRow,
  GlassScanHero,
  GlassSyncCapsule,
} from '@/components/ui/glass/screens/home';
import { useGlass } from '@/components/ui/glass/use-glass';
import { useAuth } from '@/lib/auth-context';
import { HOME_BUNDLES_SUBTITLE } from '@/lib/cta-gating';
import { useEnabledModules } from '@/lib/enabled-modules';
import { ORDER_SUPPLIES_COPY } from '@/lib/order-storefront/order-this-item';
import { showPlaceOrder } from '@/lib/orders-list';
import { useEffectivePermissionsState } from '@/lib/use-effective-permissions';
import { useRole } from '@/lib/use-role';
import { useSyncStatus } from '@/lib/cycle-count-sync';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import {
  homeGreeting,
  homeGreetingName,
  homeWorkspaceLabel,
  nextDayPartChange,
} from '@/lib/greeting';
import { refreshHome } from '@/lib/home-refresh';
import { NOT_IN_WORKSPACE_COPY } from '@/lib/proposed-copy';
import { readSetUpInputsForHold } from '@/lib/set-up-inputs';
import { useNotInWorkspace } from '@/lib/use-not-in-workspace';
import { retryProfileReads, useProfile } from '@/lib/use-profile';
import { supabase } from '@/lib/supabase';
import { syncBadgeState } from '@/lib/sync-badge';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { retryWorkspace, useWorkspace } from '@/lib/use-workspace';
import { useDrawerEntryAccess } from '@/lib/use-screen-access';
import { MobileTour } from '@/components/onboarding/mobile-tour';
import { useTourTarget } from '@/lib/tour-targets';
import { MOBILE_HOME_TOUR } from '@/lib/onboarding';

interface Summary {
  itemCount: number;
  outOfStockCount: number;
  inventoryValue: number;
  lowStockCount: number;
}

interface RecentMovement {
  id: string;
  itemId: string;
  itemName: string;
  movementType: string;
  quantityChange: number;
  reason: string | null;
  createdAt: string;
}

/** A head-count read's answer (supabase-js answers errors, it does not throw them). */
interface CountRead {
  count: number | null;
  error: unknown;
}

/** An RPC read's answer. */
interface RpcRead {
  data: unknown;
  error: unknown;
}

const MOVEMENT_VERB: Record<string, string> = {
  add: 'Added',
  remove: 'Removed',
  adjust: 'Adjusted',
  transfer: 'Transferred',
  receive_po: 'Received',
  return: 'Returned',
  damage: 'Damaged',
  loss: 'Lost',
  correction: 'Corrected',
  initial: 'Initialized',
};

const SHORT_MONTH = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const SHORT_DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Said in place of the four figures when a read behind them failed, or when
 * there is no workspace to read them for. The Reports screen says the same
 * words over the same four figures (core BOOK_REPORT_KPI_LOAD_ERROR).
 */
const FIGURES_LOAD_ERROR = "Couldn't load these figures. Pull to refresh.";

/** Said in place of the recent movements when their read failed. */
const RECENT_LOAD_ERROR = "Couldn't load recent movements. Pull to refresh.";

/**
 * The four figures from the five reads that make them, or null when any of
 * those reads failed: a figure that was not read is never shown as 0
 * (redesign defect D26). A pure function of the answers, so the test runs it.
 */
function homeSummary(
  items: CountRead,
  out: CountRead,
  valueRpc: RpcRead,
  lowRpc: RpcRead,
  flaggedLow: CountRead,
): Summary | null {
  if ([items, out, valueRpc, lowRpc, flaggedLow].some((read) => read.error)) return null;
  return {
    itemCount: items.count ?? 0,
    outOfStockCount: out.count ?? 0,
    inventoryValue: typeof valueRpc.data === 'number' ? valueRpc.data : 0,
    lowStockCount: Math.max(
      0,
      (typeof lowRpc.data === 'number' ? lowRpc.data : 0) - (flaggedLow.count ?? 0),
    ),
  };
}

/**
 * Home: the phone's overview, on the redesign's per-mode palette.
 *
 * What it says is read, never written in: the four figures (with a
 * failed-read state instead of zeros), the sync engine's own words beside the
 * workspace name (the sync badge's words, lib/sync-badge.ts; it used to say
 * "synced now" whatever the queue held), and no decorative sparklines (they
 * were fixed arrays, not data). Tour target, links and refresh rules are as
 * they were.
 */
export default function Home() {
  const router = useRouter();
  const navigation = useNavigation();
  const { user } = useAuth();
  const { activeOrgId, activeOrgName, loading: workspaceLoading } = useWorkspace();
  const accountInNoWorkspace = useNotInWorkspace();
  const { c } = useTheme();
  // Liquid Glass (iOS-Home.dc.html): the board's top bar, large title and
  // grouped sections over the scene; every Classic part keeps its data.
  const lg = useGlass();
  const profile = useProfile();
  const tabBarHeight = useBottomTabBarHeight();
  // A live text-size change left the greeting, the figures, the scan card and
  // the recent movements at their old measured size with the text drawn at
  // the new one, so they clipped until Home was opened again (the same stale
  // measurement as docket B10, React Native's). What is laid out at one size
  // carries this key, so a new size remounts and measures it afresh. The
  // scroll keeps its place and nothing is read again (the avatar's profile is
  // served from its cache); the tour and the one-time new-look card are left
  // mounted (a remount resets them; the card re-lays its own words).
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);
  // The Bundles card shows by the side menu's own rule: the bundles module on
  // and bundles:read or bundles:distribute held, once the saved permissions
  // and modules are read (screen-access.ts).
  const bundlesOffered = useDrawerEntryAccess('/bundles') === 'allowed';
  // "Order supplies" (F6-2): the Orders module on and orders:request, the rule
  // of the Orders list's "+" (orders-list.ts showPlaceOrder). Cosmetic; the
  // order routes refuse on their own.
  const { role: homeRole } = useRole();
  const homePermissions = useEffectivePermissionsState().permissions;
  const homeEnabledModules = useEnabledModules();
  const canOrderSupplies = showPlaceOrder({
    role: homeRole ?? null,
    permissions: homePermissions,
    ordersModuleEnabled: homeEnabledModules.has('orders'),
  });
  const [summary, setSummary] = React.useState<Summary | null>(null);
  const scanTargetRef = useTourTarget('home-scan');
  const [recent, setRecent] = React.useState<RecentMovement[]>([]);
  // The recent-movements read failed: said, never "No stock movements yet."
  const [recentFailed, setRecentFailed] = React.useState(false);
  // Derived, not stored: the header label IS the workspace switcher's active
  // org name. It used to be useState set synchronously at the top of load(),
  // which is the same value one render late (with the same fallbacks).
  // Null while the workspace loads: no stand-in name at launch (B71).
  const orgLabel = homeWorkspaceLabel({
    signedIn: !!user,
    activeOrgId,
    activeOrgName,
    workspaceLoading,
  });
  const orgName = orgLabel ?? '';
  const [refreshing, setRefreshing] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [unread, setUnread] = React.useState(0);
  // The sync engine's state, in the words the sync badge uses.
  const sync = syncBadgeState(useSyncStatus());
  // The phone's clock, for the greeting and the date line. Home stays mounted
  // behind the other tabs, so a clock read once would keep greeting by the
  // morning all day: it is read again whenever Home comes back into
  // focus, whenever the app comes back to the foreground, on Refresh, and,
  // while Home is open, at noon, 5 PM and midnight (a Home screen left open,
  // such as a shared tablet that never sleeps, keeps up). The timer stops
  // when Home loses focus; in the background iOS pauses it, and coming back
  // reads the clock anyway.
  const [now, setNow] = React.useState(() => new Date());
  useFocusEffect(
    React.useCallback(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const readClock = () => {
        const current = new Date();
        setNow(current);
        // A second past the change, so the clock read is on the far side of it.
        timer = setTimeout(
          readClock,
          nextDayPartChange(current).getTime() - current.getTime() + 1000,
        );
      };
      readClock();
      return () => clearTimeout(timer);
    }, []),
  );
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setNow(new Date());
        // A profile whose read failed is read again when the app returns (N48).
        retryProfileReads();
      }
    });
    return () => sub.remove();
  }, []);

  // A profile whose read failed (no name in the greeting) is read again when Home comes into
  // focus: Home stays mounted behind the other tabs, so nothing else asks until a restart (N48).
  useFocusEffect(
    React.useCallback(() => {
      retryProfileReads();
    }, []),
  );

  // Unread-notification count for the header bell badge. A cheap head-count
  // query (partial index notifications_user_unread_idx). Kept separate from the
  // dashboard load so it can refresh on focus — the count drops when the user
  // reads notifications and returns to this tab.
  const refreshUnread = React.useCallback(async () => {
    if (!user || !activeOrgId) return;
    const { count } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', activeOrgId)
      .eq('user_id', user.id)
      .is('read_at', null);
    setUnread(count ?? 0);
  }, [user, activeOrgId]);

  useFocusEffect(
    React.useCallback(() => {
      void refreshUnread();
    }, [refreshUnread]),
  );

  const load = React.useCallback(async () => {
    // Scope to the ACTIVE workspace org — NOT the first membership row. This
    // screen queries Supabase directly (RLS-scoped), so it must read
    // activeOrgId from useWorkspace; the old code grabbed the first
    // organization_members row and ignored the drawer's org switcher entirely
    // (web switched fine, mobile/iPad didn't). Refetches when the org changes
    // because activeOrgId is in this callback's deps.
    if (!user || !activeOrgId) return;
    const orgId = activeOrgId;

    try {
      const [items, out, valueRpc, lowRpc, flaggedLow, movements] = await Promise.all([
        supabase
          .from('inventory_items')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgId)
          .eq('status', 'active')
          .is('deleted_at', null),
        supabase
          .from('inventory_items')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgId)
          .eq('status', 'active')
          .lte('quantity_on_hand', 0)
          // Expected-items visibility (mig 0277): a PO-created item awaiting
          // its FIRST receipt was never in stock, so it must not count as
          // "out of stock" (same predicate as inventory.tsx / reports.tsx).
          .eq('awaiting_first_receipt', false)
          .is('deleted_at', null),
        supabase.rpc('inventory_value', { p_org_id: orgId }),
        supabase.rpc('low_stock_count', { p_org_id: orgId }),
        // The low_stock_count RPC (0004) predates mig 0277 and can't exclude
        // awaiting-first-receipt phantoms, so count the flagged slice that
        // matches its predicate (active, not deleted, reorder_point > 0 —
        // flagged rows always sit at qty 0 <= reorder_point) and subtract
        // client-side. Mirrors the reports screen.
        supabase
          .from('inventory_items')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgId)
          .eq('status', 'active')
          .is('deleted_at', null)
          .eq('awaiting_first_receipt', true)
          .gt('reorder_point', 0)
          .lte('quantity_on_hand', 0),
        supabase
          .from('stock_movements')
          .select(
            'id, movement_type, quantity_change, reason, created_at, item_id, item:inventory_items!item_id (name)',
          )
          .eq('organization_id', orgId)
          .order('created_at', { ascending: false })
          .limit(3),
      ]);

      // Every figure's reads must have answered: one failure is "couldn't
      // load", never a zero standing in for a number that was not read.
      setSummary(homeSummary(items, out, valueRpc, lowRpc, flaggedLow));
      setRecentFailed(Boolean(movements.error));
      // Same batched, org-scoped resolution the Movements screen and every web
      // surface run (packages/core movement-order-ref.ts): a pick/cancel row
      // written before migration 0306 carries the ORDER'S UUID in its reason, and
      // the shipped RMA RPCs still write a return's uuid the same way. Three
      // rows here, so the two lookups are at most two tiny `.in()` queries — and
      // running them is what stops this teaser saying "Order pick" while the web
      // dashboard widget says "Order pick (SO-000060)" about the SAME movement.
      // They are independent, so they run concurrently.
      const movementRows = (movements.data ?? []) as Record<string, unknown>[];
      const legacyRefIds = collectLegacyRefIdsByKind(
        movementRows.map((r) => ({ reason: (r.reason as string | null) ?? null })),
      );
      const [orders, returns] = await Promise.all([
        legacyRefIds.order_request.length > 0
          ? supabase
              .from('order_requests')
              .select('id, order_number')
              .eq('organization_id', orgId)
              // in-list-bound: legacy refs from the 3 movements this teaser reads (.limit(3))
              .in('id', legacyRefIds.order_request)
          : Promise.resolve({ data: [] as { id: string; order_number: number | null }[] }),
        legacyRefIds.return.length > 0
          ? supabase
              .from('returns')
              .select('id, return_number')
              .eq('organization_id', orgId)
              // in-list-bound: legacy refs from the 3 movements this teaser reads (.limit(3))
              .in('id', legacyRefIds.return)
          : Promise.resolve({ data: [] as { id: string; return_number: string | null }[] }),
      ]);
      const refLabelById = new Map([
        ...orderNumberLabels((orders.data ?? []) as { id: string; order_number: number | null }[]),
        ...returnNumberLabels(
          (returns.data ?? []) as { id: string; return_number: string | null }[],
        ),
      ]);

      setRecent(
        movementRows.map((r) => {
          const item = r.item as { name?: string } | { name?: string }[] | null;
          const itemObj = Array.isArray(item) ? (item[0] ?? null) : item;
          return {
            id: r.id as string,
            itemId: r.item_id as string,
            itemName: (itemObj?.name as string | undefined) ?? 'Unknown item',
            movementType: r.movement_type as string,
            quantityChange: Number(r.quantity_change) || 0,
            reason: movementReasonTeaser((r.reason as string | null) ?? null, refLabelById),
            createdAt: r.created_at as string,
          };
        }),
      );
    } catch {
      // The reads answer their errors rather than throwing; anything that
      // still throws is a failed read too, and must not leave the spinner on.
      setSummary(null);
      setRecentFailed(true);
    } finally {
      setLoading(false);
    }
  }, [user, activeOrgId]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await; the effect synchronizes with the server
    load();
  }, [load]);

  async function onRefresh() {
    setNow(new Date());
    setRefreshing(true);
    try {
      // The figures, and the member's list of workspaces (a workspace they
      // were added back to returns to the switcher). No workspace (a launch
      // offline, or none at all): ask for it again; its arrival loads.
      await refreshHome({
        workspaceShown: !!activeOrgId,
        userId: user?.id ?? null,
        reload: () => Promise.all([load(), refreshUnread()]),
        rereadWorkspaces: readSetUpInputsForHold,
        retryWorkspace: () => retryWorkspace(),
      });
    } finally {
      setRefreshing(false);
    }
  }

  // Without a workspace, once loading it has ended, nothing can be read: the
  // figures and the movements say so instead of a spinner that never stops.
  const noWorkspace = !activeOrgId && !workspaceLoading;
  // The member is in no workspace at all (not a read that failed): one line
  // says so in place of the figures, the scan card and the movements.
  const notInWorkspace = noWorkspace && accountInNoWorkspace;
  const figures = noWorkspace ? null : summary;
  const recentUnavailable = noWorkspace || recentFailed;

  const dateLabel = `TODAY · ${SHORT_DAY[now.getDay()].toUpperCase()} ${SHORT_MONTH[now.getMonth()].toUpperCase()} ${now.getDate()}`;
  // No name while the profile loads, and never the email address (B71).
  const greetingName = homeGreetingName(profile.fullName, profile.loaded);
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  // A sync problem is said in its tone; every other state in the muted ink.
  const syncColor =
    sync.tone === 'destructive' ? c.critText : sync.tone === 'warning' ? c.warnText : c.ink3;

  const fmtCurrency = (n: number): { value: string; unit: string } => {
    if (n >= 1_000_000) return { value: `$${(n / 1_000_000).toFixed(1)}`, unit: 'M' };
    if (n >= 1_000) return { value: `$${(n / 1_000).toFixed(1)}`, unit: 'K' };
    return { value: `$${n.toFixed(0)}`, unit: '' };
  };
  const value = fmtCurrency(figures?.inventoryValue ?? 0);

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_HOME.nav : styles.topbar}>
          <View
            style={
              lg ? GLASS_HOME.navGroup : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
            <Avatar
              key={`avatar-${scaleKey}`}
              size={38}
              onPress={() => router.push('/settings')}
              accessibilityLabel="Account settings"
            />
          </View>
          <View style={lg ? GLASS_HOME.navGroup : { flexDirection: 'row', gap: 2 }}>
            {/* The board's sync capsule; Classic says it in the line under the greeting. */}
            {lg ? (
              <GlassSyncCapsule key={`sync-${scaleKey}`} label={sync.label} tone={sync.tone} />
            ) : null}
            <IconChip
              icon={Bell}
              badge={unread}
              onPress={() => router.push('/notifications')}
              accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
              minTap
            />
            <IconChip icon={RefreshCcw} onPress={onRefresh} accessibilityLabel="Refresh" minTap />
          </View>
        </View>
        <View style={lg ? GLASS_HOME.head : styles.head}>
          {lg ? null : <Eyebrow key={`date-${scaleKey}`}>{dateLabel}</Eyebrow>}
          {/* The greeting is Home's own title: the board's large title (34/41 700). */}
          <Display
            key={`greeting-${scaleKey}`}
            size={lg ? 34 : 32}
            style={lg ? GLASS_HOME.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            {homeGreeting(now)}
            {lg ? ' ' : '\n'}
            {greetingName !== null ? <Em>{greetingName}.</Em> : '\u00a0'}
          </Display>
          {/* A member in no workspace: no workspace line here; the one line
              under it says they are in none. */}
          {lg && orgLabel === null ? null : (
            <>
              {notInWorkspace ? null : lg ? (
                <GlassHomeSubline key={`subline-${scaleKey}`} orgName={orgName} now={now} />
              ) : (
                <Mono
                  key={`subline-${scaleKey}`}
                  size={13.5}
                  tracking={0.02}
                  color={c.ink3}
                  style={{ marginTop: 10 }}
                >
                  {orgLabel !== null ? `${orgLabel} · ` : null}
                  <Mono size={13.5} tracking={0.02} color={syncColor}>
                    {sync.label}
                  </Mono>
                </Mono>
              )}
            </>
          )}
          <View style={{ marginTop: lg ? 8 : 12 }}>
            <MobileTour tour={MOBILE_HOME_TOUR} />
          </View>
        </View>
      </SafeAreaView>

      <ScrollView
        contentContainerStyle={
          lg
            ? [GLASS_HOME.scroll, { paddingBottom: tabBarHeight + 24 }]
            : { paddingBottom: tabBarHeight + 24 }
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.ink} />
        }
      >
        {/* Liquid Glass is the default: a one-time card says the classic
            design is one tap away (R13). Draws nothing in classic. */}
        <AppearanceIntroNotice />
        {notInWorkspace ? (
          <View key={`none-${scaleKey}`} style={lg ? GLASS_HOME.block : styles.figuresFailed}>
            <Card padding={16}>
              <Body size={14.5}>{NOT_IN_WORKSPACE_COPY}</Body>
            </Card>
          </View>
        ) : loading && !noWorkspace ? (
          <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
        ) : (
          <React.Fragment key={`content-${scaleKey}`}>
            {/* Liquid Glass draws the figures under the hero card, as grouped tiles. */}
            {lg ? null : figures ? (
              <StatGrid gap={12} style={styles.statGrid}>
                <StatCard label="ITEMS" value={figures.itemCount.toLocaleString()} unit="SKUs" />
                <StatCard label="VALUE" value={value.value} unit={value.unit} />
                <StatCard label="LOW" value={figures.lowStockCount.toLocaleString()} unit="SKUs" />
                <StatCard
                  label="OUT"
                  value={figures.outOfStockCount.toLocaleString()}
                  unit="SKUs"
                />
              </StatGrid>
            ) : (
              // Where the four figures sit: said, never four zeros.
              <View style={styles.figuresFailed}>
                <Card padding={16}>
                  <Body size={14.5} accessibilityRole="alert">
                    {FIGURES_LOAD_ERROR}
                  </Body>
                </Card>
              </View>
            )}

            <View
              ref={scanTargetRef}
              collapsable={false}
              style={lg ? GLASS_HOME.block : { paddingHorizontal: 20, marginTop: 20 }}
            >
              <Pressable
                onPress={() => router.push('/scan')}
                accessibilityRole="button"
                style={({ pressed }) => ({ opacity: pressed ? 0.92 : 1 })}
              >
                <Card hero style={lg ? GLASS_HOME.hero : styles.scanCard}>
                  {/* Liquid Glass: the board's hero group (tile, eyebrow, title, copy, button). */}
                  {lg ? <GlassScanHero /> : null}
                  {lg ? null : <Eyebrow>QUICK ADJUST</Eyebrow>}
                  {lg ? null : (
                    <Display size={22} style={{ marginTop: 10 }}>
                      Scan to <Em>adjust stock.</Em>
                    </Display>
                  )}
                  {lg ? null : (
                    <Body muted style={{ marginTop: 8 }}>
                      Point at a barcode, QR, or rack tag. Stock moves before you put the phone
                      down.
                    </Body>
                  )}
                  {lg ? null : (
                    <View style={styles.scanCtaRow}>
                      <View
                        style={[styles.barWell, { backgroundColor: c.sunk, borderColor: c.hair }]}
                      >
                        <Barcode size={28} color={c.ink} strokeWidth={1.6} />
                        <View style={[styles.accentPip, { backgroundColor: c.accent }]} />
                      </View>
                      {/* The ink button's look (a View: the whole card is the
                        one target, so no button sits inside it). Two lines,
                        centred: beside the 56pt well on a 320pt-wide screen
                        (Display Zoom) the label has 132pt, and one line read
                        "Open scann…" from the larger text sizes; it wrapped
                        before the restyle and wraps again. */}
                      <View style={[styles.openScanCta, { backgroundColor: c.ink }]}>
                        <Text
                          style={[styles.openScanLabel, { color: c.paper }]}
                          numberOfLines={2}
                          maxFontSizeMultiplier={OPEN_SCANNER_CAP}
                        >
                          Open scanner →
                        </Text>
                      </View>
                    </View>
                  )}
                </Card>
              </Pressable>
            </View>

            {lg ? (
              <View style={GLASS_HOME.block}>
                <GlassHomeFigures figures={figures} value={value} errorText={FIGURES_LOAD_ERROR} />
              </View>
            ) : null}

            <View style={lg ? GLASS_HOME.section : styles.section}>
              <View style={lg ? GLASS_HOME.sectionHead : styles.sectionHead}>
                {lg ? (
                  <GlassHeading>Recent movements</GlassHeading>
                ) : (
                  <Eyebrow>RECENT MOVEMENTS</Eyebrow>
                )}
                <Pressable
                  onPress={() => router.push('/movements')}
                  accessibilityRole="button"
                  accessibilityLabel="See all movements"
                  style={({ pressed }) => [
                    lg ? GLASS_HOME.seeAll : styles.seeAll,
                    { opacity: pressed ? 0.6 : 1 },
                  ]}
                >
                  {lg ? (
                    <GlassLinkText>See all</GlassLinkText>
                  ) : (
                    <Mono size={11} tracking={0.06} color={c.accent}>
                      See all
                    </Mono>
                  )}
                </Pressable>
              </View>
              {recentUnavailable ? (
                <Card padding={18}>
                  <Body size={14.5} accessibilityRole="alert">
                    {RECENT_LOAD_ERROR}
                  </Body>
                </Card>
              ) : recent.length === 0 ? (
                <Card padding={18}>
                  <Body muted>
                    No stock movements yet. Scan, count, or receive items to fill this feed.
                  </Body>
                </Card>
              ) : (
                <Card padding={0}>
                  {recent.map((m, i) => (
                    <MovementMiniRow
                      key={m.id}
                      m={m}
                      divider={i < recent.length - 1}
                      onPress={() =>
                        router.push({ pathname: '/item/[id]', params: { id: m.itemId } })
                      }
                    />
                  ))}
                </Card>
              )}
            </View>

            {bundlesOffered ? (
              <View style={lg ? GLASS_HOME.section : styles.section}>
                <View style={lg ? GLASS_HOME.sectionHead : styles.sectionHead}>
                  {lg ? <GlassHeading>Bundles</GlassHeading> : <Eyebrow>BUNDLES</Eyebrow>}
                </View>
                <Pressable
                  onPress={() => router.push('/bundles')}
                  accessibilityRole="button"
                  style={({ pressed }) => ({ opacity: pressed ? 0.92 : 1 })}
                >
                  <Card>
                    <Row
                      leading={<Thumb size={40} icon={Link2} pip={c.accent} />}
                      title="Bundles"
                      subtitle={HOME_BUNDLES_SUBTITLE}
                      trailing={<Pill status="ok">OPEN</Pill>}
                      chevron
                    />
                  </Card>
                </Pressable>
              </View>
            ) : null}

            {canOrderSupplies ? (
              <View style={lg ? GLASS_HOME.section : styles.section}>
                <View style={lg ? GLASS_HOME.sectionHead : styles.sectionHead}>
                  {lg ? <GlassHeading>Orders</GlassHeading> : <Eyebrow>ORDERS</Eyebrow>}
                </View>
                <Pressable
                  onPress={() => router.push('/order/new')}
                  accessibilityRole="button"
                  style={({ pressed }) => ({ opacity: pressed ? 0.92 : 1 })}
                >
                  <Card>
                    <Row
                      leading={<Thumb size={40} icon={ShoppingCart} pip={c.accent} />}
                      title={ORDER_SUPPLIES_COPY}
                      chevron
                    />
                  </Card>
                </Pressable>
              </View>
            ) : null}
          </React.Fragment>
        )}
      </ScrollView>
    </View>
  );
}

function MovementMiniRow({
  m,
  divider,
  onPress,
}: {
  m: RecentMovement;
  divider: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const isAdd = m.quantityChange > 0;
  const isSub = m.quantityChange < 0;
  const Icon = isAdd ? Plus : isSub ? Minus : RotateCcw;
  // The per-mode tones: accent in, refusal red out, warning for a zero change.
  const pipColor = isAdd ? c.accent : isSub ? c.critText : c.warnText;
  const verb = MOVEMENT_VERB[m.movementType] ?? m.movementType;
  const time = new Date(m.createdAt).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  // Already resolved and clamped by the loader (packages/core
  // movementReasonTeaser) — the same words the web dashboard widget prints.
  const reason = m.reason;
  if (lg) {
    // Liquid Glass: the board's Today row (tile, name, detail, the change, chevron).
    return (
      <GlassMovementRow
        itemName={m.itemName}
        detail={`${verb}${reason ? ` · ${reason}` : ''} · ${time}`}
        quantityChange={m.quantityChange}
        divider={divider}
        onPress={onPress}
      />
    );
  }
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.miniRow,
        { borderBottomColor: c.hair, borderBottomWidth: divider ? StyleSheet.hairlineWidth : 0 },
        pressed && { opacity: 0.85 },
      ]}
    >
      <View style={styles.miniTime}>
        <Mono size={11} tracking={0.04} color={c.ink3}>
          {time}
        </Mono>
        <View style={[styles.miniPip, { backgroundColor: pipColor }]} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body size={14.5} color={c.ink} numberOfLines={1} style={{ fontFamily: FONT.display }}>
          {m.itemName}
        </Body>
        <Mono size={10.5} tracking={0.04} color={c.ink3} style={{ marginTop: 2 }}>
          {verb}
          {reason ? ` · ${reason}` : ''}
        </Mono>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 8 }}>
        <Icon size={12} color={c.ink3} strokeWidth={1.8} />
        <Mono
          size={15}
          tracking={-0.012}
          color={isAdd ? c.accent : isSub ? c.critText : c.ink}
          style={{ fontFamily: FONT.display }}
        >
          {isAdd ? '+' : ''}
          {m.quantityChange}
        </Mono>
      </View>
    </Pressable>
  );
}

/** "Open scanner →" is a button's label: the control ceiling, as Button's. */
const OPEN_SCANNER_CAP = capTo(15.5, TYPE_CEILING.control);

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  section: {
    paddingHorizontal: 20,
    marginTop: 22,
  },
  sectionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  // See all: a 44pt frame around the same 11pt words. The frame is 15pt of
  // padding above and below the words, so it grows with them at large text
  // sizes instead of centring taller words in a fixed box (which pushed them
  // out of the heading row, 3-5pt into the card below at AX4 and AX5 where
  // the heading fits one line), and the negative margin gives the padding
  // back, so the heading row is the words' own height, as before the
  // restyle. 14.5 + 30 = 44.5pt at the default size; minHeight keeps 44 at
  // the sizes below the default.
  seeAll: {
    minHeight: 44,
    minWidth: 44,
    paddingVertical: 15,
    marginVertical: -15,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  miniRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 14,
  },
  // minWidth, not width: the time is uncapped content and grows with the text
  // size instead of being cut at 46pt.
  miniTime: {
    minWidth: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  miniPip: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  // The chips' 44pt frames (IconChip minTap) and the avatar's (Avatar with
  // onPress) are 3pt wider than the 38pt chip or picture on every side, so
  // the bar takes 3pt off its padding (12, 8), the gap between two frames 6pt
  // (8 -> 2, the menu chip to the avatar too) and the head 3pt off its top:
  // the chips, the avatar and the greeting sit where they did.
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 16,
  },
  // The cards' rows and the 12pt gaps are StatGrid's (B70: no percentage basis).
  statGrid: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  figuresFailed: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  scanCard: {
    padding: 22,
  },
  scanCtaRow: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  barWell: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  accentPip: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  // The shared button's md recipe (components/ui/button.tsx): radius 14 and
  // minHeight so a larger label grows the box; the label takes up to two
  // centred lines (see the scan card).
  openScanCta: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 6,
    paddingHorizontal: 16,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  openScanLabel: {
    fontFamily: FONT.display,
    fontWeight: '500',
    fontSize: 15.5,
    letterSpacing: -0.15,
    textAlign: 'center',
  },
});
