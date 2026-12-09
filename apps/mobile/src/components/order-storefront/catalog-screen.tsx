import { type Href, useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { orderThisItemPlan, parseAddItemParam } from '@/lib/order-storefront/order-this-item';
import { SCAN_ADD_COPY } from '@/lib/order-storefront/scan-add';
import { parseAddItemsParam, startOrderAddedCopy, startOrderLeftOutCopy, startOrderPlan } from '@/lib/order-storefront/start-order-items';
import { ArrowLeft, ChevronRight, SlidersHorizontal } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  AVAILABILITY_LABELS,
  CART_ALL_STOCK_IN_CART_COPY,
  CART_CHECK_OUT_COPY,
  CART_TITLE_COPY,
  FREQUENTLY_ORDERED_SUBTITLE_COPY,
  FREQUENTLY_ORDERED_TITLE_COPY,
  KIT_ADD_COPY,
  ORDER_AGAIN_TITLE_COPY,
  KITS_ROW_SUB_COPY,
  KITS_TITLE_COPY,
  ORDER_ITEMS_MANAGE_BUTTON_COPY,
  STOREFRONT_ADD_COPY,
  STOREFRONT_ALL_ITEMS_COPY,
  STOREFRONT_BACK_COPY,
  STOREFRONT_BROWSE_CATEGORIES_COPY,
  STOREFRONT_CLEAR_FILTERS_COPY,
  STOREFRONT_CLEAR_SEARCH_AND_FILTERS_COPY,
  STOREFRONT_NO_WAREHOUSES_COPY,
  STOREFRONT_NOTHING_MATCHES_HINT_COPY,
  STOREFRONT_NOTHING_ORDERABLE_COPY,
  STOREFRONT_OFFLINE_COPY,
  STOREFRONT_SEARCH_LABEL_COPY,
  STOREFRONT_SEARCH_PLACEHOLDER_COPY,
  STOREFRONT_SHIP_FROM_COPY,
  STOREFRONT_SHIP_FROM_LOCKED_COPY,
  STOREFRONT_SORT_AND_FILTER_COPY,
  STOREFRONT_TITLE_COPY,
  STOREFRONT_TRUNCATED_COPY,
  addAllButtonCopy,
  addAllState,
  addAllTarget,
  availableOf,
  buildQtyMap,
  kitAvailability,
  kitsInCart,
  formatOrderNumber,
  kitsLoadFailedCopy,
  maxKits,
  orderAgainAddedCopy,
  orderAgainLeftOutCopy,
  lastOrderMethod,
  orderAgainPlan,
  orderItemRefusalCopy,
  storefrontItemCountCopy,
  storefrontNothingMatchesCopy,
  storefrontSeeAllCopy,
  storefrontUpdatedAtCopy,
  type KitOffer,
  type RecentOrder,
  type StorefrontItem,
} from '@stockpilot/core';

import { GlassSurface } from '@/components/ui/glass/glass-surface';
import { GLASS_CIRCLE, glassSearchBox, glassSearchInput } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { useGlass } from '@/components/ui/glass/use-glass';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Eyebrow, Mono } from '@/components/ui/text';
import {
  MISSING_VALUE,
  addAllLabel,
  addBlockedHint,
  addItemLabel,
  addedAnnouncement,
  changeLockedHint,
  kitAddBlockedHint,
  decreaseLabel,
  filterChipLabel,
  increaseBlockedHint,
  increaseLabel,
  kitAnnouncement,
  lineChangeAnnouncement,
  quantityAnnouncement,
  quantityButtonLabel,
  sortChipLabel,
} from '@/lib/order-storefront/a11y';
import { itemNameFrom } from '@/lib/order-storefront/checkout';
import { MIN_TAP, STOREFRONT_GUTTER, catalogTitleInList, storefrontLayout } from '@/lib/order-storefront/layout';
import { storefrontOutcome } from '@/lib/order-storefront/outcome';
import { storefrontSession, useOffline, useStorefront, useStorefrontScope } from '@/lib/order-storefront/runtime';
import {
  EMPTY_FILTER,
  activeFilterCount,
  aisleCategory,
  availabilityCounts,
  browseHref,
  browseTitle,
  filterActive,
  frequentRows,
  homeRows,
  matchingRows,
  phoneSortOptions,
  storefrontRowKey,
  toggleAvailability,
  type BrowseTarget,
  type CatalogView,
  type StorefrontFilter,
  type StorefrontRow,
} from '@/lib/order-storefront/sections';
import { readRecentOrders } from '@/lib/order-storefront/recent';
import { clockLabel } from '@/lib/order-storefront/setup';
import { placedOnStorefrontFocus } from '@/lib/order-storefront/success';
import { supabase } from '@/lib/supabase';
import { FONT, RADIUS, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

import { CartBar, CartPanel } from './cart-panel';
import { SetupRow, SmallAction, Stepper } from './controls';
import { ItemRow } from './item-row';
import { KitRow } from './kit-row';
import { KitDetailsSheet, QuantitySheet, QuickViewSheet, SortFilterSheet, WarehouseSheet } from './sheets';
import { StorefrontSheet } from './storefront-sheet';
import { StorefrontState } from './storefront-state';
import { UnconfirmedPanel } from './unconfirmed-panel';

type OpenSheet =
  | { kind: 'cart' }
  | { kind: 'quantity'; itemId: string }
  | { kind: 'quick'; itemId: string }
  | { kind: 'kit'; bundleId: string }
  | { kind: 'sort' }
  | { kind: 'warehouse' }
  | null;

/**
 * THE STOREFRONT'S CATALOG (phone ordering PO-4): the home (app/order/new)
 * and a browse view (app/order/new/browse) are this one screen. The home
 * lists Frequently ordered, Kits and the categories; anything typed in the
 * pinned search (never focused on open) or any filter lists the matching
 * items, searched on the phone over every row (lib/order-storefront/
 * sections.ts). ONE virtualized FlatList with build #23's settings, a
 * module-scope key extractor, memoized rows with stable id-taking callbacks,
 * and the quantity passed as a scalar from a Map. On a phone the cart is a
 * bar at the bottom and a sheet; on an iPad wide enough (and not at an
 * accessibility text size) it is a 360 pt column (layout.ts).
 */
export function CatalogScreen({ target }: { target: BrowseTarget | null }) {
  useStorefrontScope();
  const snap = useStorefront();
  const session = storefrontSession();
  const offline = useOffline();
  const router = useRouter();
  const { c } = useTheme();
  // Liquid Glass (inferred from Order-New-Mobile and, on the iPad split,
  // Order-New): the scene behind the catalog, Back and Manage items in the
  // glass nav, the large title, the iOS search with Sort and filter as a
  // 44 pt glass circle, the rows' cards on the grouped glass surface, the
  // cart bar on the floating glass and the iPad cart column on the pane; every
  // filter, row, quantity control, sheet and the cart stay.
  const lg = useGlass();
  const { width, fontScale } = useWindowDimensions();
  const layout = storefrontLayout({ width, fontScale });
  const [filter, setFilter] = React.useState<StorefrontFilter>(EMPTY_FILTER);
  // The search box is uncontrolled (a busy JS thread never drops a keystroke
  // from it), and the rows follow a deferred copy of what is typed, so typing
  // stays ahead of the filtering.
  const searchRef = React.useRef<TextInput | null>(null);
  const deferredSearch = React.useDeferredValue(filter.search);
  const shownFilter = React.useMemo(() => ({ ...filter, search: deferredSearch }), [filter, deferredSearch]);
  const clearAll = React.useCallback(() => {
    searchRef.current?.clear();
    setFilter(EMPTY_FILTER);
  }, []);
  const [sheet, setSheet] = React.useState<OpenSheet>(null);
  const [refreshing, setRefreshing] = React.useState(false);

  useFocusEffect(
    React.useCallback(() => {
      void session.focus();
      // Leaving this screen: what it said has been read (a placed order and
      // the lock itself are never dismissed here).
      return () => session.dismissOutcome();
    }, [session]),
  );

  // An order this storefront's key turned out to have placed (a status read
  // on its own, or "Don't send it" finding it placed): the success screen,
  // once. One the success screen already showed is cleared here instead
  // (the person left it by View order and on; desk check F10).
  const focused = useIsFocused();
  const placedId = snap?.placed?.order.id ?? null;
  React.useEffect(() => {
    if (!placedId || !focused) return;
    const next = placedOnStorefrontFocus(session.getSnapshot().placed);
    if (next === 'show') router.push('/order/new/placed' as Href);
    else if (next === 'finish') session.finishPlaced();
  }, [placedId, focused, router, session]);

  // How a send ended, or a change refused, is said here too: a send can end
  // away from checkout (Don't send it on this screen's panel, a status read
  // on open or on focus, the turned-off screen's panel). Announced while this
  // screen is the one shown (iOS gives a Text no live region).
  const outcomeItemName = React.useMemo(() => itemNameFrom(snap?.itemMap ?? new Map()), [snap?.itemMap]);
  const outcomeWarehouse =
    snap?.setup.status === 'ready' ? (snap.setup.answer.warehouses.find((w) => w.id === snap.warehouseId)?.name ?? null) : null;
  const outcome = snap ? storefrontOutcome(snap, { itemName: outcomeItemName, warehouseName: outcomeWarehouse }) : null;
  const outcomeText = outcome?.text ?? null;
  React.useEffect(() => {
    if (outcomeText && focused) AccessibilityInfo.announceForAccessibility(outcomeText);
  }, [outcomeText, focused]);
  // The one notice (a restored cart checked against the fresh catalog), said
  // while this screen is in view (PO-4 review).
  const noticeText = snap?.notice ?? null;
  React.useEffect(() => {
    if (noticeText && focused) AccessibilityInfo.announceForAccessibility(noticeText);
  }, [noticeText, focused]);

  const say = React.useCallback((message: string) => AccessibilityInfo.announceForAccessibility(message), []);

  // Stable, id-taking callbacks for the memoized rows.
  const onAdd = React.useCallback(
    (itemId: string) => {
      const refused = session.dispatch({ type: 'add', itemId, quantity: 1 });
      if (refused) return;
      const s = session.getSnapshot();
      const name = s.itemMap.get(itemId)?.name ?? '';
      say(addedAnnouncement(name, s.cart?.lines.find((l) => l.itemId === itemId)?.quantity ?? 1));
    },
    [session, say],
  );
  const onInc = React.useCallback(
    (itemId: string) => {
      const s = session.getSnapshot();
      const item = s.itemMap.get(itemId);
      const qty = s.cart?.lines.find((l) => l.itemId === itemId)?.quantity ?? 0;
      if (!item || qty >= availableOf(item)) return;
      if (session.dispatch({ type: 'inc', itemId })) return;
      say(quantityAnnouncement(item.name, qty + 1));
    },
    [session, say],
  );
  const onDec = React.useCallback(
    (itemId: string) => {
      const s = session.getSnapshot();
      const qty = s.cart?.lines.find((l) => l.itemId === itemId)?.quantity ?? 0;
      if (session.dispatch({ type: 'dec', itemId })) return;
      say(quantityAnnouncement(s.itemMap.get(itemId)?.name ?? '', Math.max(0, qty - 1)));
    },
    [session, say],
  );
  const onQuantity = React.useCallback((itemId: string) => setSheet({ kind: 'quantity', itemId }), []);
  const onOpen = React.useCallback((itemId: string) => setSheet({ kind: 'quick', itemId }), []);
  const onPhotoError = React.useCallback(() => session.photoFailed(), [session]);
  const onKit = React.useCallback(
    (bundleId: string, next: number) => {
      const refused = session.changeKit(bundleId, next);
      if (refused) return;
      const s = session.getSnapshot();
      const kit = s.kits?.find((k) => k.bundleId === bundleId);
      if (kit && s.cart) say(kitAnnouncement(kit.name, kitsInCart(kit, s.cart.kits[bundleId], buildQtyMap(s.cart.lines))));
    },
    [session, say],
  );
  const onKitDetails = React.useCallback((bundleId: string) => setSheet({ kind: 'kit', bundleId }), []);

  // My recent orders in this warehouse (F6-1): Recent items and Order again.
  // Read when the screen is focused, at most once a minute for the same
  // person, organization and warehouse; a failed read leaves both sections
  // out (never "no orders") and is tried again next time.
  // Kept with the person, organization and warehouse it was read for, and
  // shown only while that is still the one open: nothing of another stays.
  const [recentState, setRecentState] = React.useState<{ key: string; orders: readonly RecentOrder[] | null; note: string | null } | null>(null);
  const recentScope =
    snap?.scope && snap.warehouseId && snap.setup.status === 'ready'
      ? { userId: snap.scope.userId, orgId: snap.scope.orgId, warehouseId: snap.warehouseId }
      : null;
  const recentKey = recentScope ? `${recentScope.userId}|${recentScope.orgId}|${recentScope.warehouseId}` : null;
  const recent = recentState && recentState.key === recentKey ? recentState.orders : null;
  const orderAgainNote = recentState && recentState.key === recentKey ? recentState.note : null;
  const recentRead = React.useRef<{ key: string; at: number } | null>(null);
  const recentSeq = React.useRef(0);
  const methodDefaultFor = React.useRef<string | null>(null);
  useFocusEffect(
    React.useCallback(() => {
      if (!recentScope || !recentKey) return undefined;
      const last = recentRead.current;
      if (last && last.key === recentKey && Date.now() - last.at < 60_000) return undefined;
      const seq = ++recentSeq.current;
      void readRecentOrders(supabase, recentScope).then(
        (orders) => {
          if (seq !== recentSeq.current) return;
          recentRead.current = { key: recentKey, at: Date.now() };
          setRecentState((prev) => ({ key: recentKey, orders, note: prev?.key === recentKey ? prev.note : null }));
          // The method default (F6-3): a fresh cart (no lines, still on Pickup) starts on
          // the method of the last order in this warehouse. Once per warehouse and
          // arrival, and never over a cart that has anything in it.
          const cart = session.getSnapshot().cart;
          if (methodDefaultFor.current !== recentKey && cart && cart.lines.length === 0 && cart.fulfillmentType === 'pickup') {
            methodDefaultFor.current = recentKey;
            const method = lastOrderMethod(orders);
            if (method !== 'pickup') void session.dispatch({ type: 'set-setup', patch: { fulfillmentType: method } });
          }
        },
        () => {
          if (seq !== recentSeq.current) return;
          recentRead.current = null;
          setRecentState({ key: recentKey, orders: null, note: null });
        },
      );
      return () => {
        recentSeq.current += 1;
        setRecentState((prev) => (prev && prev.note !== null ? { ...prev, note: null } : prev));
      };
      // recentScope is rebuilt each render; its key carries what matters.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [recentKey]),
  );
  const onOrderAgain = React.useCallback(
    (orderId: string) => {
      const order = recent?.find((o) => o.id === orderId);
      if (!order) return;
      const s = session.getSnapshot();
      const plan = orderAgainPlan(order, (id) => s.itemMap.has(id) && !s.notOrderable.has(id));
      for (const l of plan.add) {
        // A refusal (the order is being sent) is shown by the storefront itself.
        if (session.dispatch({ type: 'add', itemId: l.itemId, quantity: l.quantity })) return;
      }
      const label = formatOrderNumber(order.orderNumber) ?? 'Order';
      const said = [
        plan.add.length > 0 ? orderAgainAddedCopy(label, plan.add.length) : null,
        plan.leftOut > 0 ? orderAgainLeftOutCopy(plan.leftOut) : null,
      ]
        .filter((v): v is string => v !== null)
        .join(' ');
      if (recentKey) setRecentState({ key: recentKey, orders: recent, note: said });
      say(said);
    },
    [recent, recentKey, session, say],
  );

  // "Start an order" from the Items select bar (F6-7) opens /order/new?addItems=<ids>:
  // once the catalog is read, each picked item that is orderable here goes into
  // the cart, and the screen says how many were added and how many were left
  // out. Handled once per arrival; a refusal (the order is being sent) is shown
  // by the storefront itself.
  const params = useLocalSearchParams<{ addItem?: string; addItems?: string }>();
  const addItemIdsKey = parseAddItemsParam(params.addItems).join(',');
  const addItemIds = React.useMemo(() => (addItemIdsKey ? addItemIdsKey.split(',') : []), [addItemIdsKey]);
  const [startOrderNote, setStartOrderNote] = React.useState<string | null>(null);
  const startOrderDone = React.useRef<string | null>(null);
  const catalogReadyForStart = snap?.setup.status === 'ready' && snap.catalog.answer !== null;
  React.useEffect(() => {
    if (addItemIds.length === 0 || !catalogReadyForStart || startOrderDone.current === addItemIdsKey) return;
    startOrderDone.current = addItemIdsKey;
    const s = session.getSnapshot();
    const plan = startOrderPlan(addItemIds, (id) => s.itemMap.has(id) && !s.notOrderable.has(id));
    for (const id of plan.add) {
      if (session.dispatch({ type: 'add', itemId: id, quantity: 1 })) return;
    }
    const said = [
      plan.add.length > 0 ? startOrderAddedCopy(plan.add.length) : null,
      plan.leftOut > 0 ? startOrderLeftOutCopy(plan.leftOut) : null,
    ]
      .filter((v): v is string => v !== null)
      .join(' ');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- says the result of the one-time add on arrival
    setStartOrderNote(said);
    say(said);
  }, [addItemIds, addItemIdsKey, catalogReadyForStart, session, say]);

  // "Order this item" and Home's "Order supplies" (F6-2) open /order/new?addItem=<id>:
  // once the catalog is read, one of that item goes into the cart if it is
  // orderable now, else the screen says it was not added. Handled once per
  // arrival; a refusal (the order is being sent) is shown by the storefront.
  const addItemId = parseAddItemParam(params.addItem);
  const [addItemNote, setAddItemNote] = React.useState<string | null>(null);
  const addItemDone = React.useRef<string | null>(null);
    React.useEffect(() => {
    if (!addItemId || !catalogReadyForStart || addItemDone.current === addItemId) return;
    addItemDone.current = addItemId;
    const s = session.getSnapshot();
    const plan = orderThisItemPlan(addItemId, (id) => s.itemMap.has(id) && !s.notOrderable.has(id));
    if (plan.add) session.dispatch({ type: 'add', itemId: addItemId, quantity: 1 });
    setAddItemNote(plan.note);
    if (plan.note) say(plan.note);
  }, [addItemId, catalogReadyForStart, session, say]);

  const qtyMap = React.useMemo(() => buildQtyMap(snap?.cart?.lines ?? []), [snap?.cart?.lines]);
  const answer = snap?.catalog.answer ?? null;
  const prepared = snap?.prepared;
  const catalogItemMap = snap?.itemMap;
  const kits = snap?.kits ?? null;
  const kitsEnabled = snap?.setup.status === 'ready' && snap.setup.answer.kitsEnabled;
  // Rebuilt only when the catalog itself changes, never on a cart change.
  const view: CatalogView | null = React.useMemo(
    () =>
      prepared && catalogItemMap && answer
        ? {
            prepared,
            itemMap: catalogItemMap,
            aisles: answer.aisles,
            frequent: answer.frequentlyOrdered.status === 'ok' ? answer.frequentlyOrdered.items : null,
            kits,
            kitsEnabled,
            recent,
          }
        : null,
    [prepared, catalogItemMap, answer, kits, kitsEnabled, recent],
  );

  const rows: StorefrontRow[] = React.useMemo(() => {
    if (!view) return [];
    if (target === null && !filterActive(shownFilter)) {
      return homeRows(view, {
        frequentTitle: FREQUENTLY_ORDERED_TITLE_COPY,
        frequentSubtitle: FREQUENTLY_ORDERED_SUBTITLE_COPY,
        kitsTitle: KITS_TITLE_COPY,
        kitsSubtitle: KITS_ROW_SUB_COPY,
        kitsFailed: kitsLoadFailedCopy('phone'),
        categoriesTitle: STOREFRONT_BROWSE_CATEGORIES_COPY,
        nothingOrderable: STOREFRONT_NOTHING_ORDERABLE_COPY,
      });
    }
    return matchingRows(view, target ?? { kind: 'all' }, shownFilter);
  }, [view, target, shownFilter]);

  const locked = snap?.locked ?? false;
  const photos = snap?.photos;
  const notOrderable = snap?.notOrderable;
  const refusals = snap?.refusals;
  // Why the server refused an item, in core's words (PO-4 review).
  const refusalFor = React.useCallback(
    (item: StorefrontItem): string | null => {
      const reason = refusals?.get(item.id);
      return reason ? orderItemRefusalCopy(reason, item.name) : null;
    },
    [refusals],
  );
  const cartKits = snap?.cart?.kits;
  const itemMap = snap?.itemMap;

  const renderRow = React.useCallback(
    ({ item: row }: ListRenderItemInfo<StorefrontRow>) => {
      switch (row.kind) {
        case 'header':
          return (
            <View style={{ paddingTop: 10, gap: 2 }}>
              <Eyebrow accessibilityRole="header">{row.title}</Eyebrow>
              {row.subtitle ? (
                <Body size={12.5} color={c.ink3}>
                  {row.subtitle}
                </Body>
              ) : null}
            </View>
          );
        case 'item':
          return (
            <ItemRow
              item={row.item}
              quantity={qtyMap.get(row.item.id) ?? 0}
              photoUrl={photos?.[row.item.id] ?? null}
              rank={row.rank}
              notOrderable={notOrderable?.has(row.item.id) ?? false}
              refusal={refusalFor(row.item)}
              locked={locked}
              onOpen={onOpen}
              onAdd={onAdd}
              onInc={onInc}
              onDec={onDec}
              onQuantity={onQuantity}
              onPhotoError={onPhotoError}
            />
          );
        case 'kit':
          return itemMap ? (
            <KitRow
              kit={row.kit}
              itemMap={itemMap}
              inCart={kitsInCart(row.kit, cartKits?.[row.kit.bundleId], qtyMap)}
              maxInCart={maxKits(row.kit, itemMap, cartKits?.[row.kit.bundleId], qtyMap)}
              locked={locked}
              onChange={onKit}
              onDetails={onKitDetails}
            />
          ) : null;
        case 'reorder':
          return (
            <View style={[styles.link, { borderColor: c.hair, backgroundColor: c.card }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Body size={15} color={c.ink}>
                  {row.label}
                </Body>
                <Mono size={11.5} color={c.ink3}>
                  {storefrontItemCountCopy(row.orderable)}
                </Mono>
              </View>
              <SmallAction
                label={ORDER_AGAIN_TITLE_COPY}
                accessibilityLabel={`${ORDER_AGAIN_TITLE_COPY}, ${row.label}`}
                disabled={locked}
                hint={changeLockedHint(locked)}
                onPress={() => onOrderAgain(row.order.id)}
              />
            </View>
          );
        case 'category':
          return (
            <LinkRow
              title={row.aisle.name}
              detail={storefrontItemCountCopy(row.aisle.itemCount)}
              onPress={() => router.push(browseHref({ kind: 'category', category: aisleCategory(row.aisle) }) as Href)}
            />
          );
        case 'all-items':
          return (
            <LinkRow
              title={STOREFRONT_ALL_ITEMS_COPY}
              detail={storefrontItemCountCopy(row.count)}
              onPress={() => router.push(browseHref({ kind: 'all' }) as Href)}
            />
          );
        case 'see-all':
          return (
            <LinkRow title={storefrontSeeAllCopy(row.count)} onPress={() => router.push(browseHref(row.target) as Href)} />
          );
        case 'note':
          return (
            <Body size={13.5} color={c.ink3}>
              {row.text}
            </Body>
          );
        case 'empty':
          return (
            <View style={{ gap: 8, paddingTop: 12 }}>
              <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
                {storefrontNothingMatchesCopy(shownFilter.search.trim())}
              </Body>
              <Body size={13} color={c.ink3}>
                {STOREFRONT_NOTHING_MATCHES_HINT_COPY}
              </Body>
              <SmallAction label={STOREFRONT_CLEAR_SEARCH_AND_FILTERS_COPY} onPress={clearAll} />
            </View>
          );
      }
    },
    [c, qtyMap, photos, notOrderable, refusalFor, locked, cartKits, itemMap, onOpen, onAdd, onInc, onDec, onQuantity, onPhotoError, onKit, onKitDetails, onOrderAgain, router, shownFilter.search, clearAll],
  );

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/orders' as Href);
  };

  async function refresh() {
    setRefreshing(true);
    try {
      await session.refresh();
    } finally {
      setRefreshing(false);
    }
  }

  const title =
    target === null
      ? STOREFRONT_TITLE_COPY
      : browseTitle(target, answer?.aisles ?? [], {
          frequent: FREQUENTLY_ORDERED_TITLE_COPY,
          kits: KITS_TITLE_COPY,
          all: STOREFRONT_ALL_ITEMS_COPY,
        });

  // Manage order items (ordering visibility, 0413; design 8.1): on the
  // storefront's home, only when the FRESH storefront answer says exactly
  // true (the capability, the Orders module and the rollout switch, decided
  // by the server); hidden while that answer loads.
  const canManageItems =
    target === null && snap?.setup.status === 'ready' && snap.setup.answer.viewer.canManageOrderItems === true;
  // Scan to add (F6-5): the storefront home, once the answer is ready and the
  // phone is online (the lookup is a request).
  const canScanToAdd =
    target === null && snap?.setup.status === 'ready' && !offline;
  const topBar = (
    <View style={lg ? GLASS_LIST.nav : styles.topbar}>
      <IconChip icon={ArrowLeft} onPress={leave} accessibilityLabel={STOREFRONT_BACK_COPY} minTap />
      {canManageItems || canScanToAdd ? (
        <View style={[styles.topbarEnd, styles.topbarActions]}>
          {canScanToAdd ? (
            <SmallAction label={SCAN_ADD_COPY} variant="ghost" onPress={() => router.push('/order/new/scan' as Href)} />
          ) : null}
          {canManageItems ? (
            <SmallAction
              label={ORDER_ITEMS_MANAGE_BUTTON_COPY}
              variant="ghost"
              onPress={() => router.push('/order/manage-items' as Href)}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
  // Past the row threshold the title scrolls with the list, so the search and
  // the keyboard leave room for results (F8.4, PO-4 review).
  const titleInList = catalogTitleInList(fontScale);
  const titleNode = (
    <Display size={lg ? 34 : 30} accessibilityRole="header" style={lg ? GLASS_LIST.title : undefined}>
      {title}
    </Display>
  );

  if (!snap || snap.setup.status !== 'ready') {
    return (
      <StorefrontState
        topBar={topBar}
        title={STOREFRONT_TITLE_COPY}
        setup={snap && snap.setup.status !== 'ready' ? snap.setup : { status: 'loading' }}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        outcome={outcome}
        offline={offline}
        panel={
          snap ? (
            <UnconfirmedPanel
              state={snap.submission.state}
              busy={snap.submission.busy}
              offline={offline}
              warehouseName={null}
              itemName={() => null}
              onCheckAndFinish={() => void session.checkAndFinish()}
              onDontSend={() => void session.dontSend()}
              onSeeOrders={() => router.push('/orders' as Href)}
            />
          ) : null
        }
      />
    );
  }

  const ready = snap.setup.answer;
  const warehouse = ready.warehouses.find((w) => w.id === snap.warehouseId) ?? null;
  const cart = snap.cart;
  const sortOptions = phoneSortOptions(answer?.frequentlyOrdered.status === 'ok');
  const usuals: StorefrontItem[] = view ? frequentRows(view).slice(0, 3).map((f) => f.item) : [];
  const itemName = itemNameFrom(snap.itemMap);

  const header = (
    <View style={{ gap: 12, paddingBottom: 8 }}>
      {titleInList ? titleNode : null}
      {target === null ? (
        // One warehouse and nothing locked: a row that shows it, not a
        // dimmed button with no reason (PO-4 review).
        <SetupRow
          label={STOREFRONT_SHIP_FROM_COPY}
          value={warehouse?.name || MISSING_VALUE}
          hint={locked ? STOREFRONT_SHIP_FROM_LOCKED_COPY : undefined}
          onPress={ready.warehouses.length < 2 && !locked ? undefined : () => setSheet({ kind: 'warehouse' })}
        />
      ) : null}
      <UnconfirmedPanel
        state={snap.submission.state}
        busy={snap.submission.busy}
        offline={offline}
        warehouseName={warehouse?.name ?? null}
        itemName={itemName}
        onCheckAndFinish={() => void session.checkAndFinish()}
        onDontSend={() => void session.dontSend()}
        onSeeOrders={() => router.push('/orders' as Href)}
      />
      {outcome ? (
        <Body size={13.5} color={outcome.tone === 'calm' ? c.ink : c.critText} accessibilityRole="alert">
          {outcome.text}
        </Body>
      ) : null}
      {snap.notice ? (
        <Body size={13.5} color={c.warnText} accessibilityRole="alert">
          {snap.notice}
        </Body>
      ) : null}
      {orderAgainNote ? (
        <Body size={13.5} color={c.ink} accessibilityRole="alert">
          {orderAgainNote}
        </Body>
      ) : null}
      {addItemNote ? (
        <Body size={13.5} color={c.ink} accessibilityRole="alert">
          {addItemNote}
        </Body>
      ) : null}
      {startOrderNote ? (
        <Body size={13.5} color={c.ink} accessibilityRole="alert">
          {startOrderNote}
        </Body>
      ) : null}
      {offline ? (
        <Body size={13} color={c.ink3}>
          {STOREFRONT_OFFLINE_COPY}
        </Body>
      ) : null}
      {snap.catalog.readAt !== null && (offline || snap.catalog.fromDevice) ? (
        <Mono size={11.5} color={c.ink3}>
          {storefrontUpdatedAtCopy(clockLabel(snap.catalog.readAt))}
        </Mono>
      ) : null}
      {snap.catalog.status === 'loading' && !answer ? <ActivityIndicator color={c.ink} /> : null}
      {snap.catalog.message ? (
        <Body size={13} color={c.warnText}>
          {snap.catalog.message}
        </Body>
      ) : null}
      {answer?.truncated ? (
        <Body size={13} color={c.warnText}>
          {STOREFRONT_TRUNCATED_COPY}
        </Body>
      ) : null}
      {ready.warehouses.length === 0 ? (
        <Body size={14} color={c.ink3}>
          {STOREFRONT_NO_WAREHOUSES_COPY}
        </Body>
      ) : null}
    </View>
  );

  const searchBar = (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TextInput
          ref={searchRef}
          onChangeText={(text) => setFilter((f) => ({ ...f, search: text }))}
          placeholder={STOREFRONT_SEARCH_PLACEHOLDER_COPY}
          placeholderTextColor={c.ink3}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel={STOREFRONT_SEARCH_LABEL_COPY}
          maxFontSizeMultiplier={INPUT_CAP}
          // The shared text box's recipe: the card fill in the stronger border.
          style={[
            styles.search,
            { borderColor: c.hair2, backgroundColor: c.card, color: c.ink },
            lg && glassSearchBox(lg),
            lg && glassSearchInput(lg),
          ]}
        />
        <Pressable
          onPress={() => setSheet({ kind: 'sort' })}
          accessibilityRole="button"
          accessibilityLabel={
            activeFilterCount(filter) > 0
              ? `${STOREFRONT_SORT_AND_FILTER_COPY}, ${activeFilterCount(filter)} on`
              : STOREFRONT_SORT_AND_FILTER_COPY
          }
          style={[
            styles.filterButton,
            { borderColor: c.hair2, backgroundColor: c.card },
            lg && GLASS_CIRCLE,
            lg && { borderWidth: 0, backgroundColor: 'transparent' },
          ]}
        >
          {lg ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <GlassSurface variant="overlay" radius={22} style={StyleSheet.absoluteFill} />
            </View>
          ) : null}
          <SlidersHorizontal size={18} color={c.ink} strokeWidth={1.5} />
        </Pressable>
      </View>
      {activeFilterCount(filter) > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {[...filter.availability].map((s) => (
            <SmallAction
              key={s}
              label={AVAILABILITY_LABELS[s]}
              accessibilityLabel={filterChipLabel(AVAILABILITY_LABELS[s])}
              onPress={() => setFilter((f) => toggleAvailability(f, s))}
            />
          ))}
          {filter.sort !== EMPTY_FILTER.sort ? (
            <SmallAction
              label={sortOptions.find((o) => o.id === filter.sort)?.label ?? ''}
              accessibilityLabel={sortChipLabel(sortOptions.find((o) => o.id === filter.sort)?.label ?? '')}
              onPress={() => setFilter((f) => ({ ...f, sort: EMPTY_FILTER.sort }))}
            />
          ) : null}
          <SmallAction
            label={STOREFRONT_CLEAR_FILTERS_COPY}
            variant="ghost"
            onPress={() => setFilter((f) => ({ ...EMPTY_FILTER, search: f.search }))}
          />
        </View>
      ) : null}
    </View>
  );

  const list = (
    <FlatList
      data={rows}
      keyExtractor={storefrontRowKey}
      renderItem={renderRow}
      ListHeaderComponent={header}
      initialNumToRender={12}
      maxToRenderPerBatch={8}
      windowSize={9}
      removeClippedSubviews={Platform.OS === 'android'}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: STOREFRONT_GUTTER, paddingBottom: 24, gap: 10 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={c.ink} />}
    />
  );

  const checkOut = () => router.push('/order/new/checkout' as Href);
  /** The stock allows a kit, but the cart's own lines already hold every
   *  one it allows (Add kit is dimmed for that). */
  const kitFull = (kit: KitOffer) =>
    kitAvailability(kit, snap.itemMap).kits >= 1 &&
    maxKits(kit, snap.itemMap, cartKits?.[kit.bundleId], qtyMap) <= kitsInCart(kit, cartKits?.[kit.bundleId], qtyMap);
  const sheetItem = sheet && (sheet.kind === 'quantity' || sheet.kind === 'quick') ? snap.itemMap.get(sheet.itemId) : undefined;
  const sheetKit = sheet?.kind === 'kit' ? snap.kits?.find((k) => k.bundleId === sheet.bundleId) : undefined;
  const cartPanelFor = (titled: boolean) =>
    cart ? (
      <CartPanel
        cart={cart}
        itemMap={snap.itemMap}
        notOrderable={snap.notOrderable}
        refusals={snap.refusals}
        locked={locked}
        usuals={usuals}
        titled={titled}
        onInc={onInc}
        onDec={onDec}
        onQuantity={onQuantity}
        onRemove={(itemId) => {
          if (session.dispatch({ type: 'remove', itemId }) !== null) return;
          const said = lineChangeAnnouncement(session.getSnapshot(), itemId);
          if (said) say(said);
        }}
        onAdd={onAdd}
        onClear={() => session.dispatch({ type: 'clear' })}
      />
    ) : null;
  // The iPad's column has no title of its own; the phone's sheet says Cart
  // in its title, so its panel shows only the counts (PO-4 review).
  const cartPanel = cartPanelFor(true);
  const cartSheetPanel = cartPanelFor(false);

  return (
    <View style={{ flex: 1, backgroundColor: lg ? 'transparent' : c.paper }}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        {topBar}
        <View
          style={
            lg
              ? { paddingHorizontal: 16, paddingBottom: 10, gap: 12 }
              : { paddingHorizontal: STOREFRONT_GUTTER, paddingBottom: 10, gap: 12 }
          }
        >
          {titleInList ? null : titleNode}
          {searchBar}
        </View>
      </SafeAreaView>
      {layout.kind === 'split' ? (
        <View style={{ flex: 1, flexDirection: 'row' }}>
          <View style={{ flex: 1, minWidth: 0 }}>{list}</View>
          <View
            style={[
              styles.cartColumn,
              { width: layout.cartColumnWidth, borderColor: c.hair, backgroundColor: c.card },
              lg && { backgroundColor: lg.g.pane, borderColor: lg.g.paneLine },
            ]}
          >
            <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>{cartPanel}</ScrollView>
            {cart && cart.lines.length > 0 ? (
              <SafeAreaView edges={['bottom']} style={{ padding: 16 }}>
                <SmallAction label={CART_CHECK_OUT_COPY} variant="primary" onPress={checkOut} />
              </SafeAreaView>
            ) : null}
          </View>
        </View>
      ) : (
        <>
          <View style={{ flex: 1 }}>{list}</View>
          {cart ? (
            <SafeAreaView
              edges={['bottom']}
              style={{ backgroundColor: lg ? 'transparent' : c.card }}
            >
              {lg ? (
                <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                  <GlassSurface variant="overlay" radius={0} style={StyleSheet.absoluteFill} />
                </View>
              ) : null}
              <CartBar cart={cart} onOpenCart={() => setSheet({ kind: 'cart' })} onCheckOut={checkOut} />
            </SafeAreaView>
          ) : null}
        </>
      )}

      {sheet?.kind === 'cart' && cartSheetPanel ? (
        <StorefrontSheet
          visible
          title={CART_TITLE_COPY}
          onClose={() => setSheet(null)}
          footer={
            cart && cart.lines.length > 0 ? (
              <SmallAction
                label={CART_CHECK_OUT_COPY}
                variant="primary"
                onPress={() => {
                  setSheet(null);
                  checkOut();
                }}
              />
            ) : null
          }
        >
          {cartSheetPanel}
        </StorefrontSheet>
      ) : null}
      {sheet?.kind === 'quantity' && sheetItem ? (
        <QuantitySheet
          item={sheetItem}
          quantity={qtyMap.get(sheetItem.id) ?? 0}
          locked={locked}
          notOrderable={snap.notOrderable.has(sheetItem.id)}
          onClose={() => setSheet(null)}
          onSave={(value) => {
            const refused = session.setQuantity(sheetItem.id, value);
            setSheet(null);
            if (!refused) say(quantityAnnouncement(sheetItem.name, value));
          }}
        />
      ) : null}
      {sheet?.kind === 'quick' && sheetItem ? (
        <QuickViewSheet
          item={sheetItem}
          photoUrl={snap.photos[sheetItem.id] ?? null}
          inCart={qtyMap.get(sheetItem.id) ?? 0}
          onClose={() => setSheet(null)}
          onPhotoError={onPhotoError}
          control={
            <View style={{ gap: 8 }}>
              {(qtyMap.get(sheetItem.id) ?? 0) > 0 ? (
                <Stepper
                  quantity={qtyMap.get(sheetItem.id) ?? 0}
                  available={availableOf(sheetItem)}
                  atMax={(qtyMap.get(sheetItem.id) ?? 0) >= availableOf(sheetItem) || snap.notOrderable.has(sheetItem.id)}
                  disabled={locked}
                  decLabel={decreaseLabel(sheetItem.name, qtyMap.get(sheetItem.id) ?? 0)}
                  incLabel={increaseLabel(sheetItem.name)}
                  countLabel={quantityButtonLabel(sheetItem.name, qtyMap.get(sheetItem.id) ?? 0)}
                  incHint={increaseBlockedHint((qtyMap.get(sheetItem.id) ?? 0) >= availableOf(sheetItem), snap.notOrderable.has(sheetItem.id))}
                  lockHint={changeLockedHint(locked)}
                  onDec={() => onDec(sheetItem.id)}
                  onInc={() => onInc(sheetItem.id)}
                  onCount={() => setSheet({ kind: 'quantity', itemId: sheetItem.id })}
                />
              ) : (
                <SmallAction
                  label={STOREFRONT_ADD_COPY}
                  accessibilityLabel={addItemLabel(sheetItem.name)}
                  variant="primary"
                  disabled={locked || availableOf(sheetItem) < 1 || snap.notOrderable.has(sheetItem.id)}
                  hint={addBlockedHint({ locked, notOrderable: snap.notOrderable.has(sheetItem.id) })}
                  onPress={() => onAdd(sheetItem.id)}
                />
              )}
              {/* Add all: one press sets the line to everything available
                  (core's rule, the website's too). Not for a marked line,
                  and not once everything is in the cart. */}
              {addAllState(availableOf(sheetItem), qtyMap.get(sheetItem.id) ?? 0) === 'offer' && !snap.notOrderable.has(sheetItem.id) ? (
                <SmallAction
                  label={addAllButtonCopy(availableOf(sheetItem))}
                  accessibilityLabel={addAllLabel(sheetItem.name, availableOf(sheetItem), qtyMap.get(sheetItem.id) ?? 0)}
                  disabled={locked}
                  hint={changeLockedHint(locked)}
                  onPress={() => {
                    const target = addAllTarget(availableOf(sheetItem));
                    if (!session.setQuantity(sheetItem.id, target)) say(quantityAnnouncement(sheetItem.name, target));
                  }}
                />
              ) : null}
            </View>
          }
        />
      ) : null}
      {sheet?.kind === 'kit' && sheetKit ? (
        <KitDetailsSheet
          kit={sheetKit}
          itemMap={snap.itemMap}
          onClose={() => setSheet(null)}
          control={
            <View style={{ gap: 8 }}>
              {/* Every kit the stock allows is already in the cart: said on
                  screen, not only in the hint (PO-4 review). */}
              {kitFull(sheetKit) ? (
                <Body size={12.5} color={c.ink3}>
                  {CART_ALL_STOCK_IN_CART_COPY}
                </Body>
              ) : null}
              <SmallAction
                label={KIT_ADD_COPY}
                variant="primary"
                hint={kitAddBlockedHint({ locked, out: kitAvailability(sheetKit, snap.itemMap).kits < 1, full: maxKits(sheetKit, snap.itemMap, cartKits?.[sheetKit.bundleId], qtyMap) <= kitsInCart(sheetKit, cartKits?.[sheetKit.bundleId], qtyMap) })}
                disabled={locked || maxKits(sheetKit, snap.itemMap, cartKits?.[sheetKit.bundleId], qtyMap) <= kitsInCart(sheetKit, cartKits?.[sheetKit.bundleId], qtyMap)}
                onPress={() => onKit(sheetKit.bundleId, kitsInCart(sheetKit, cartKits?.[sheetKit.bundleId], qtyMap) + 1)}
              />
            </View>
          }
        />
      ) : null}
      {sheet?.kind === 'sort' && view ? (
        <SortFilterSheet
          sort={filter.sort}
          sortOptions={sortOptions}
          availability={filter.availability}
          counts={availabilityCounts(view, target ?? { kind: 'all' }, shownFilter.search)}
          onSort={(sort) => setFilter((f) => ({ ...f, sort }))}
          onToggle={(s) => setFilter((f) => toggleAvailability(f, s))}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet?.kind === 'warehouse' ? (
        <WarehouseSheet
          warehouses={ready.warehouses}
          current={snap.warehouseId}
          onClose={() => setSheet(null)}
          onPick={(id) => {
            setSheet(null);
            void session.selectWarehouse(id);
          }}
        />
      ) : null}
    </View>
  );
}

/** A row that opens a browse view: a category, All items, See all. */
function LinkRow({ title, detail, onPress }: { title: string; detail?: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      style={({ pressed }) => [styles.link, { borderColor: c.hair, backgroundColor: c.card, opacity: pressed ? 0.85 : 1 }]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body size={15} color={c.ink}>
          {title}
        </Body>
        {detail ? (
          <Mono size={11.5} color={c.ink3}>
            {detail}
          </Mono>
        ) : null}
      </View>
      <ChevronRight size={16} color={c.ink4} strokeWidth={1.5} />
    </Pressable>
  );
}

/** The search box stops growing at the input ceiling (a bordered box). */
const INPUT_CAP = capTo(15, TYPE_CEILING.input);

const styles = StyleSheet.create({
  topbar: { paddingHorizontal: 9, paddingTop: 5, flexDirection: 'row', alignItems: 'center' },
  topbarEnd: { flex: 1, alignItems: 'flex-end', paddingRight: 11 },
  // Two actions side by side (Scan to add, Manage items).
  topbarActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
  search: {
    flex: 1,
    minHeight: MIN_TAP,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: FONT.displayRegular,
    fontSize: 15,
  },
  filterButton: {
    minWidth: MIN_TAP,
    minHeight: MIN_TAP,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  link: {
    minHeight: MIN_TAP,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: RADIUS.card,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  cartColumn: { borderLeftWidth: 1 },
});
