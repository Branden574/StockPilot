import {
  ORDER_ITEMS_MANAGE_BUTTON_COPY,
  ORDERS_LIST_OPEN_UNCONFIRMED_COPY,
  ORDERS_LIST_RETRY_COPY,
  ORDERS_LIST_UNCONFIRMED_COPY,
  STOREFRONT_TITLE_COPY,
  can,
  formatOrderNumber,
} from '@stockpilot/core';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { ListChecks, Plus, ShoppingCart } from 'lucide-react-native';
import * as React from 'react';
import { ActivityIndicator, Pressable, useWindowDimensions, View } from 'react-native';

import { SmallAction } from '@/components/order-storefront/controls';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataListScreen } from '@/components/data-list-screen';
import { MIN_TAP } from '@/components/item-verification-card';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Mono } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { unsettledSendsOnDevice } from '@/lib/order-storefront/services';
import {
  orderStatusPill,
  ordersListEmpty,
  ordersListReloadNote,
  showManageOrderItems,
  showPlaceOrder,
} from '@/lib/orders-list';
import { orderExchangeChip } from '@/lib/returns-view';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { permissionsOnceRead, useEffectivePermissionsState } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useRole } from '@/lib/use-role';
import { profileFromEmbed, resolveRequesterLabel } from '@/lib/requester-label';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { MobileTour } from '@/components/onboarding/mobile-tour';
import { useTourTarget } from '@/lib/tour-targets';
import { MOBILE_ORDERS_TOUR } from '@/lib/onboarding';

/** Orders read per page; the button under the last row reads the next page. */
const ORDERS_PAGE = 100;

interface OrderRow {
  id: string;
  order_number: number | null;
  status: string;
  requester: string;
  requester_org_label: string | null;
  approved_at: string | null;
  delivered_at: string | null;
  created_at: string;
  /** 'pickup' or 'delivery': a completed pickup's pill reads HANDED OVER (polish (c)). */
  fulfillment_type: string | null;
  warehouse: { name: string | null } | null;
  lineCount: number;
  /** Returns RX-2: "Exchange" (and the gate's words) for a replacement order. */
  exchangeChip: string | null;
}

/**
 * Orders list screen. Lives in src/screens (not inline in a route file) so
 * TWO thin routes can render the same component: the drawer destination
 * app/(drawer)/orders.tsx and the optional bottom tab
 * app/(drawer)/(tabs)/orders-tab.tsx (Settings → Customize tab bar). The
 * tab-bar content inset comes from DataListScreen, which reads
 * BottomTabBarHeightContext and pads only when rendered inside the tabs
 * navigator — the drawer rendering is unchanged.
 */
export default function OrdersScreen() {
  const { orgId } = useOrg();
  const { user } = useAuth();
  const { role } = useRole();
  // The saved permission set, and whether it has been read yet.
  const savedPermissions = useEffectivePermissionsState();
  const permissions = savedPermissions.permissions;
  const permissionsRead = savedPermissions.read === true;
  // Web parity (dashboard/orders/page.tsx): approvers see the whole org queue;
  // everyone else sees only the orders they placed. RLS still returns all rows
  // to any member, so — like web — this is a UX/privacy narrowing, not a hard
  // guarantee. Own-only while the role loads (fallback role 'staff' has no
  // orders:approve; widens to all only once an approver's role or set is
  // known), and decided from the saved set only: until it is read nothing is
  // granted and the list reads nothing (`load` waits), never the static role
  // defaults, which leave out a staff approver's per-user grant and keep a
  // revoked manager's orders:approve (review of the S2 follow-up, F6).
  const canApprove = can(
    { role: role ?? 'staff', permissions: permissionsOnceRead(savedPermissions) },
    'orders:approve',
  );
  const userId = user?.id ?? null;
  const router = useRouter();
  const enabledModules = useEnabledModules();
  // "+" and the empty state's "Place an order" (phone ordering PO-4): the
  // Orders module on and orders:request (lib/orders-list.ts).
  const canPlace = showPlaceOrder({
    role: role ?? null,
    permissions,
    ordersModuleEnabled: enabledModules.has('orders'),
  });
  // Manage order items (ordering visibility, 0413; design 8.1): the entry
  // every member with the Orders module reaches, so a member StockPilot
  // allowed who cannot place orders has a way in. Strict: only once the
  // effective set holds the capability (lib/orders-list.ts).
  const canManageItems = showManageOrderItems({
    permissions,
    ordersModuleEnabled: enabledModules.has('orders'),
  });
  const [rows, setRows] = React.useState<OrderRow[]>([]);
  const firstRowTargetRef = useTourTarget('orders-first-row');
  const placeTargetRef = useTourTarget('orders-place-order');
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  // The read FAILED (D4): said, with a way to load again, never "No orders yet."
  const [failed, setFailed] = React.useState(false);
  // Order requests sent from this phone and not confirmed yet.
  const [unconfirmed, setUnconfirmed] = React.useState(0);
  // Every read of the list is numbered (the sequence guard the returns list
  // uses): only the newest one started changes the list. Reads overlap when
  // the role or the saved set changes under it (a grant or a revoke of
  // orders:approve changes which orders it reads) and on a pull to refresh;
  // the older one finishing last used to win.
  const [loads] = React.useState(() => createSequenceGuard());
  // Orders in the whole list (exact count of the last read), the page being
  // read by "Load more", and the scope a page was asked in: a page that
  // answers after the account, organization or approver filter changed is
  // dropped (the sequence guard alone does not see a change that starts no
  // new read, such as a sign-out).
  const [total, setTotal] = React.useState(0);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const pageOut = React.useRef(false);
  const scopeKey = `${orgId}|${userId}|${canApprove}`;
  const scopeRef = React.useRef(scopeKey);
  React.useEffect(() => {
    scopeRef.current = scopeKey;
  }, [scopeKey]);

  const load = React.useCallback(async (from = 0) => {
    // No organization or no signed-in user: read nothing. After a sign-out the
    // list reloaded on focus with no session and the read went out as anon
    // (L107). It also keeps a non-approver, who must be scoped to their own
    // requests, from ever reading the full queue.
    if (!orgId || !userId) return;
    // Which orders are read follows the saved set: nothing is read before it
    // is (milliseconds; `permissionsRead` is a dependency, so the focus
    // effect runs this again then).
    if (!permissionsRead) return;
    const seq = loads.next();
    let query = supabase
      .from('order_requests')
      .select(
        // `requester:user_profiles!requester_user_id` resolves the team-member
        // name that internal orders DON'T denormalize onto the row (else they
        // showed "Unknown requester"). RLS lets org members read each other.
        `id, order_number, status, requester_name, requester_email, requester_user_id, requester_org_label,
         approved_at, delivered_at, created_at, replacement_for_return_id, fulfillment_type,
         warehouse:warehouses!warehouse_id (name),
         requester:user_profiles!requester_user_id (full_name, email),
         lines:order_request_lines (id)`,
        { count: 'exact' },
      )
      .eq('organization_id', orgId)
      // Public submissions not yet confirmed by email are limbo rows the web
      // never lists (OrderRequestsService.list); neither does the phone (L84).
      .neq('status', 'pending_confirmation');
    if (!canApprove) query = query.eq('requester_user_id', userId);
    const [{ data, count, error }, unsettled] = await Promise.all([
      query.order('created_at', { ascending: false }).range(from, from + ORDERS_PAGE - 1),
      userId ? unsettledSendsOnDevice(userId, orgId) : Promise.resolve(0),
    ]);
    // A newer read started meanwhile: it decides what the list shows.
    if (!loads.isCurrent(seq)) return;
    if (from > 0 && scopeRef.current !== scopeKey) return;
    setUnconfirmed(unsettled);
    if (error) {
      // Keep what was shown before; say the read failed when there is none.
      setFailed(true);
      setLoading(false);
      return;
    }
    setFailed(false);
    // Returns RX-2: the Exchange chip from the order's own column, and the
    // gate's words from ONE batched return_overview read for the page's
    // replacement rows (none when the page has none; a failed read leaves
    // the chip without them).
    const replacementReturnIds = [
      ...new Set(
        (data ?? [])
          .map((row) => (row as Record<string, unknown>).replacement_for_return_id as string | null | undefined)
          .filter((v): v is string => typeof v === 'string'),
      ),
    ];
    const overviewByReturn = new Map<string, { replacementOrderId: string | null; exchangeStatus: string | null }>();
    if (replacementReturnIds.length > 0) {
      const { data: ov } = await supabase
        .from('return_overview')
        .select('id, replacement_order_id, exchange_status')
        .eq('organization_id', orgId)
        // in-list-bound: the page's replacement rows (the read is limited to 100 orders)
        .in('id', replacementReturnIds);
      for (const o of (ov ?? []) as { id: string; replacement_order_id: string | null; exchange_status: string | null }[]) {
        overviewByReturn.set(o.id, { replacementOrderId: o.replacement_order_id, exchangeStatus: o.exchange_status });
      }
    }
    if (!loads.isCurrent(seq)) return;
    if (from > 0 && scopeRef.current !== scopeKey) return;
    const page: OrderRow[] = (data ?? []).map((row) => {
        const r = row as Record<string, unknown>;
        const replacementFor = (r.replacement_for_return_id as string | null | undefined) ?? null;
        const wh = r.warehouse as { name: string | null } | { name: string | null }[] | null;
        const whObj = Array.isArray(wh) ? wh[0] : wh;
        const lines = (r.lines as unknown[] | null) ?? [];
        return {
          id: r.id as string,
          order_number: (r.order_number as number | null) ?? null,
          status: r.status as string,
          requester: resolveRequesterLabel({
            requesterName: (r.requester_name as string | null) ?? null,
            requesterEmail: (r.requester_email as string | null) ?? null,
            requesterUserId: (r.requester_user_id as string | null) ?? null,
            profile: profileFromEmbed(r.requester),
          }),
          requester_org_label: (r.requester_org_label as string | null) ?? null,
          approved_at: (r.approved_at as string | null) ?? null,
          delivered_at: (r.delivered_at as string | null) ?? null,
          created_at: r.created_at as string,
          fulfillment_type: (r.fulfillment_type as string | null) ?? null,
          warehouse: whObj ?? null,
          lineCount: lines.length,
          exchangeChip: orderExchangeChip(
            replacementFor,
            replacementFor ? (overviewByReturn.get(replacementFor) ?? null) : null,
            r.id as string,
          ),
        };
      });
    // The first read replaces the list; a later page joins it, without
    // repeating an order an earlier page already shows.
    setRows(
      from > 0
        ? (prev) => {
            const have = new Set(prev.map((r) => r.id));
            return [...prev, ...page.filter((r) => !have.has(r.id))];
          }
        : page,
    );
    setTotal(count ?? from + page.length);
    setLoading(false);
  }, [orgId, canApprove, userId, permissionsRead, loads, scopeKey]);

  // "Load more": the next page, after the rows in hand. A second tap while a
  // page is out sends nothing.
  const loadMore = React.useCallback(async () => {
    if (pageOut.current) return;
    pageOut.current = true;
    setLoadingMore(true);
    try {
      await load(rows.length);
    } finally {
      pageOut.current = false;
      setLoadingMore(false);
    }
  }, [load, rows.length]);

  // Read on every focus, not only on mount (D5): an order just placed, or
  // changed on another screen, shows when the person comes back.
  useFocusEffect(
    React.useCallback(() => {
      void load();
    }, [load]),
  );

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  const remaining = Math.max(0, total - rows.length);
  const pendingCount = rows.filter((r) => r.status === 'pending_approval').length;
  // The empty words are only ever the empty words now: a read that FAILED
  // (D4) is DataListScreen's failed panel (D25), in the list's own words.
  const empty = ordersListEmpty(false, canApprove);
  const failure = ordersListEmpty(true, canApprove);
  const reloadNote = ordersListReloadNote(failed, rows.length);
  const placeAnOrder = () => router.push('/order/new' as Href);
  const manageOrderItems = () => router.push('/order/manage-items' as Href);

  return (
    <DataListScreen
      eyebrow={`ORDERS · ${pendingCount} PENDING`}
      title="Order"
      italic="requests."
      emptyTitle={empty.title}
      emptyBody={empty.body}
      // "Place an order" creates something new at page level: the accent
      // button (DESIGN-SPEC 6.2), behind the same gate as the "+" above.
      emptyAction={
        canPlace ? (
          <Button variant="accent" onPress={placeAnOrder}>
            {STOREFRONT_TITLE_COPY}
          </Button>
        ) : undefined
      }
      // A failed read with no rows: its words, a warning glyph and Load
      // again, never "No orders yet." A read again that failed over the rows
      // shown keeps them and says so above them (PO-4 review), as before:
      // the note says to pull down, so Load again stays with the empty list.
      failed={
        failed
          ? {
              title: failure.title,
              body: failure.body,
              action:
                rows.length === 0 ? (
                  <SmallAction label={ORDERS_LIST_RETRY_COPY} onPress={() => void refresh()} />
                ) : undefined,
              reloadNote: reloadNote ?? undefined,
            }
          : null
      }
      header={
        unconfirmed > 0 ? (
          <Card padding={12}>
            <View style={{ gap: 8 }}>
              <Body size={13.5} accessibilityRole="alert">
                {ORDERS_LIST_UNCONFIRMED_COPY}
              </Body>
              <SmallAction label={ORDERS_LIST_OPEN_UNCONFIRMED_COPY} onPress={placeAnOrder} />
            </View>
          </Card>
        ) : undefined
      }
      emptyIcon={ShoppingCart}
      data={rows}
      loading={loading}
      refreshing={refreshing}
      onRefresh={refresh}
      keyExtractor={(o) => o.id}
      renderItem={(o, i) => {
        const card =
          i === 0 ? (
            <View ref={firstRowTargetRef} collapsable={false}>
              <OrderCard order={o} />
            </View>
          ) : (
            <OrderCard order={o} />
          );
        return i === rows.length - 1 && remaining > 0 ? (
          <View>
            {card}
            <LoadMoreButton remaining={remaining} loading={loadingMore} onPress={() => void loadMore()} />
          </View>
        ) : (
          card
        );
      }}
      trailing={
        // One trailing slot, shared by the tour and "+" (as Rentals does).
        // marginRight -3: the chip's 44 pt frame is 3 pt wider each side.
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <MobileTour tour={MOBILE_ORDERS_TOUR} />
          {canPlace ? (
            <View ref={placeTargetRef} collapsable={false} style={{ marginRight: canManageItems ? 0 : -3 }}>
              <IconChip icon={Plus} onPress={placeAnOrder} accessibilityLabel={STOREFRONT_TITLE_COPY} minTap />
            </View>
          ) : null}
          {canManageItems ? (
            <View style={{ marginRight: -3 }}>
              <IconChip
                icon={ListChecks}
                onPress={manageOrderItems}
                accessibilityLabel={ORDER_ITEMS_MANAGE_BUTTON_COPY}
                minTap
              />
            </View>
          ) : null}
        </View>
      }
    />
  );
}

function LoadMoreButton({
  remaining,
  loading,
  onPress,
}: {
  remaining: number;
  loading: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={loading}
      accessibilityRole="button"
      // Its words, also while the spinner stands in for them.
      accessibilityLabel={`Load more (${remaining} remaining)`}
      accessibilityState={{ disabled: loading, busy: loading }}
      style={({ pressed }) => ({
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: MIN_TAP,
        paddingVertical: 13,
        opacity: loading ? 0.5 : pressed ? 0.7 : 1,
      })}
    >
      {loading ? (
        <ActivityIndicator color={c.ink} size="small" />
      ) : (
        <Mono size={11} tracking={0.12} upper color={c.ink}>
          Load more ({remaining} remaining)
        </Mono>
      )}
    </Pressable>
  );
}

function OrderCard({ order }: { order: OrderRow }) {
  const { c } = useTheme();
  const router = useRouter();
  const meta = orderStatusPill(order.status, order.fulfillment_type);
  const requester = order.requester;
  const when = new Date(order.created_at);
  // Returns RX-2 simulator finding SIM-4: at the AX text sizes the status pill
  // and the Exchange chip took the whole header and the order number vanished.
  // Past the AX threshold the header stacks: number and requester, then pills.
  const { fontScale } = useWindowDimensions();
  const stacked = shouldStackRow(fontScale);

  // The card opens the order, so VoiceOver hears it as a button (it read
  // the card's words with no role). Its words are the reference's card
  // recipe: the order number and warehouse as a muted mono eyebrow, the
  // requester in the display face, the details in muted ink (ink3, at AA:
  // ink4 held them at 3.2-3.6:1).
  return (
    <Pressable
      onPress={() => router.push(`/order/${order.id}` as Href)}
      accessibilityRole="button"
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={16}>
        <View
          style={
            stacked
              ? { gap: 8 }
              : { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }
          }
        >
          <View style={stacked ? undefined : { flex: 1, minWidth: 0 }}>
            <Mono size={11} tracking={0.1} upper color={c.ink3}>
              {order.order_number ? `${formatOrderNumber(order.order_number)} — ` : '— '}
              {order.warehouse?.name ?? 'No warehouse'}
            </Mono>
            <Body size={15.5} color={c.ink} style={{ marginTop: 6, fontFamily: FONT.display }}>
              {requester}
            </Body>
            {order.requester_org_label ? (
              <Body size={12.5} color={c.ink3} style={{ marginTop: 2 }}>
                {order.requester_org_label}
              </Body>
            ) : null}
          </View>
          <View style={{ alignItems: stacked ? 'flex-start' : 'flex-end', gap: 6 }}>
            {meta.status === 'default' ? (
              <Pill>{meta.label}</Pill>
            ) : (
              <Pill status={meta.status}>{meta.label}</Pill>
            )}
            {order.exchangeChip ? <Pill dot={false}>{order.exchangeChip}</Pill> : null}
          </View>
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 }}>
          <Mono size={11.5} color={c.ink3}>
            {order.lineCount} {order.lineCount === 1 ? 'line' : 'lines'}
          </Mono>
          <Mono size={11.5} color={c.ink3}>
            {when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </Mono>
        </View>
      </Card>
    </Pressable>
  );
}
