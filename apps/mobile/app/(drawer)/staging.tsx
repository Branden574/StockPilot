import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { ArrowLeft, History, LayoutList, Menu, Search, X } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { STAGING_FILTER_BACK_LABEL, type Role } from '@stockpilot/core';

import { ItemHistorySheet } from '@/components/item-history-sheet';
import { MIN_TAP } from '@/components/item-verification-card';
import { MoveStockModal } from '@/components/move-stock-modal';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { GlassSubline } from '@/components/ui/glass/parts';
import {
  glassCardStyle,
  glassSegLabel,
  glassSegment,
  glassSegTrack,
} from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { GLASS_NOTE, glassGrayCapsule } from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { api } from '@/lib/api';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { canMintPlacementDestination } from '@/lib/move-stock-form';
import {
  canPlaceStagingRow,
  filterStagingRowsBySearch,
  STAGING_SEARCH_NO_MATCH_COPY,
  isStagingStale,
  parseStagingOrderLink,
  parseStagingWorklist,
  STAGING_STALE_LABEL,
  STAGING_TYPE_OPTIONS,
  stagingAgeLabel,
  stagingCountLabel,
  stagingFilterChip,
  stagingFilterEmptyCopy,
  stagingListEmptyState,
  stagingPlaceDisabledReason,
  stagingReceivedLabel,
  stagingRouteParamValues,
  stagingRowKey,
  stagingScreenFilter,
  stagingSourceKindLabel,
  stagingRowSourceLabel,
  stagingWarehouseLabel,
  stagingWarehouseNameMap,
  stagingWorklistPath,
  type StagingFilterChip,
  type StagingOrderLink,
  type StagingTypeFilter,
  type StagingWarehouseOption,
  type StagingWorklistRow,
} from '@/lib/staging-worklist';
import { supabase } from '@/lib/supabase';
import { FONT, RADIUS, TYPE_CEILING, capTo } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { useRole } from '@/lib/use-role';
import { useTheme } from '@/lib/use-theme';
import { useWorkspace } from '@/lib/use-workspace';

/**
 * Staging — the native twin of the web /dashboard/inventory/staging page.
 *
 * Put-away is done on foot, in the aisle, and until now it could only be done
 * at a desk. This screen lists every not-yet-placed holding (staged = arrived
 * from a PO, unplaced = on hand but never racked), says in WORDS where each one
 * came from, and places it into a rack or crate.
 *
 * Two things it deliberately does NOT do:
 *  • it does not query Supabase for the worklist. It reads
 *    GET /api/v1/inventory/staging, which calls the very same
 *    InventoryService.stagedWorklist() the web page renders — the 2026-07-22
 *    incident was two surfaces disagreeing about where stock came from, and a
 *    second query here would rebuild that disagreement; and
 *  • it does not word any cell for itself. Source PO/receipt, received date,
 *    age, staleness, the staged/unplaced badge and the warehouse all come from
 *    src/lib/staging-worklist.ts, whose formatters mirror the web staging table
 *    cell for cell — including the em dash web shows for an unknown value. The
 *    owner reads the two side by side.
 *
 * The History action opens ItemHistorySheet, which reads
 * GET /api/v1/items/[id]/history — the same shared service the web dialog
 * renders. It answers the question the em dash could not ("who moved them,
 * when, where, why") by showing the ledger rows AS THEY ARE, and it touches
 * nothing on this list: the source PO/receipt, the received date and the age /
 * Stale badge above are still exactly what stagedWorklist() returned.
 *
 * The Place action goes through MoveStockModal → POST /api/v1/items/[id]/
 * transfer (never the transfer_stock RPC, which only checks the staff-role
 * floor), so 'stock:transfer' is enforced server-side. `canPlace` from the
 * endpoint gates the button so nobody is shown a control that always 403s.
 *
 * PUT AWAY FROM AN ORDER (F2-3). The order screen's "Put away" (a readiness
 * line, or "Put away 3 items" on the readiness card) opens this tab with the
 * order's items (`itemIds`) and the order (`orderId`). The list is then read
 * for those items only (the route filters in the service's query, and the
 * warehouse switcher is not applied), narrowed by the route to the order's
 * warehouse and warehouse-less locations (what readiness counts; the chip
 * says when others were left out), and the web page's chip says so:
 * "Showing items from SO-000123 · Show all · Back to the order", with the note
 * that only Staging stops a pick. Place is unchanged: MoveStockModal in
 * put-away mode, crates included. Back (the chip's, and the top-left arrow)
 * returns to the order, which reads its readiness again on focus.
 *
 * All display logic that can be tested without a renderer lives in
 * src/lib/staging-worklist.ts (see its test); this file is fetch + paint.
 */
export default function StagingScreen() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Routes-Gallery-1's staging panel as
  // an iOS list): the scene, the glass nav, the large title over its line,
  // All / Books / Items as the iOS segmented control, the rows as grouped
  // glass cards. Every control, filter, state and word stays.
  const lg = useGlass();
  const navigation = useNavigation();
  const router = useRouter();
  const { orgId } = useOrg();
  // The drawer switcher's warehouse pick. Every other list screen narrows by
  // it, and the web staging page narrows by its cookie twin — without this the
  // phone would answer a different question than the browser for the same user.
  const { activeWarehouseId } = useWorkspace();
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  // A live text-size change left the title, the order chip, the switch and
  // the cards at their old measured size with the text drawn at the new one,
  // so they clipped until the screen was opened again (the same stale
  // measurement as docket B10, React Native's). What is laid out at one size
  // carries this key, so a new size remounts and measures it afresh. The list
  // keeps its place; the filter is this screen's state, and nothing is read
  // again.
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);

  // PUT AWAY FROM AN ORDER (F2-3). The order screen's "Put away" opens this
  // tab with `itemIds` (a comma list) and `orderId`. The params are READ-ONLY
  // (pattern #18): nothing here rewrites them, on mount or ever. Show all is
  // the reader's choice, kept as the filter it hid (`shownAllFor`), so the
  // list widens without touching the route; a later Put away, with other
  // items, is filtered again. An unusable link shows every item and says why.
  const routeParams = stagingRouteParamValues(
    useLocalSearchParams<{ itemIds?: string | string[]; orderId?: string | string[] }>(),
  );
  const [shownAllFor, setShownAllFor] = React.useState<string | null>(null);
  const screenFilter = React.useMemo(
    () =>
      stagingScreenFilter(
        { itemIds: routeParams.itemIds, orderId: routeParams.orderId },
        shownAllFor,
      ),
    [routeParams.itemIds, routeParams.orderId, shownAllFor],
  );
  const itemFilter = screenFilter.active;
  // The order this tab was opened from (kept after Show all): Back returns
  // to it.
  const fromOrderId =
    screenFilter.parse.state === 'ok' ? screenFilter.parse.filter.orderId : null;
  // The answer's `order` (its number for the chip, and whether it is there).
  const [orderLink, setOrderLink] = React.useState<StagingOrderLink | null>(null);

  const [filter, setFilter] = React.useState<StagingTypeFilter>('all');
  // The search over the rows already loaded: name and SKU, nothing is read again.
  const [search, setSearch] = React.useState('');
  const [rows, setRows] = React.useState<StagingWorklistRow[]>([]);
  const [canPlace, setCanPlace] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [placing, setPlacing] = React.useState<StagingWorklistRow | null>(null);
  // The row whose movement history is open. Read-only and gated by nothing
  // beyond 'items:read' (the route asserts it), so every user who can see a
  // staging row can see how that stock got there.
  const [viewingHistory, setViewingHistory] = React.useState<StagingWorklistRow | null>(null);

  // warehouseId → name, the mobile twin of the web page's `warehouseNames`
  // prop. A row whose warehouse is missing here (archived/inactive) falls back
  // to the same truncated id the web table shows.
  //
  // Read from the warehouses table with the SAME predicate web's
  // WarehousesService.listNames() uses (status = 'active'), NOT from the drawer
  // switcher's list: that one keeps inactive warehouses so you can still switch
  // to them, and feeding it here made an inactive warehouse print a name on the
  // phone and a truncated UUID in the browser for the same row. This is the
  // ONLY Supabase read on this screen and it is a display map, never the
  // worklist — the worklist must stay the shared service's answer.
  const [warehouseNames, setWarehouseNames] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void (async () => {
      const { data } = await supabase
        .from('warehouses')
        .select('id, name, status')
        .eq('organization_id', orgId)
        .eq('status', 'active')
        .order('name', { ascending: true });
      if (cancelled) return;
      setWarehouseNames(stagingWarehouseNameMap((data ?? []) as StagingWarehouseOption[]));
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  // Gates the sheet's DEFAULT path — placing into the crate the book's label
  // names, which for a label-only crate means minting the row. The server does
  // that under 'stock:transfer' (or 'locations:manage') through the placement
  // path only (mint_placement_location, 0340; owner decision D1), and re-checks
  // it independently. ONE derivation, shared with the item screen.
  const canCreateLocation = canMintPlacementDestination({
    role: role as Role | null,
    permissions,
  });

  // Monotonic sequence guard: switching the Items/Books filter fires a new
  // request while the previous one is still in flight, and the slower response
  // must never overwrite the newer list.
  const seqRef = React.useRef(0);

  // orgId is never sent explicitly — api() attaches X-Organization-Id from the
  // persisted active workspace — but it is both a GUARD and a dependency here:
  // asking before the switcher has resolved an org would answer for whatever
  // org was persisted last, and switching workspaces must re-fetch or the phone
  // keeps showing the previous org's worklist. Returning early (rather than
  // clearing) holds the spinner instead of flashing "Nothing to place" on a
  // cold launch, matching every other list screen's `if (!orgId) return`.
  //
  // With an order's items (`itemFilter`), the list is read for those items
  // only, filtered in the service's query; the warehouse is not sent (the
  // route ignores it then, as the web page skips its cookie), so a switcher
  // on another warehouse never hides the order's own Staging.
  const load = React.useCallback(async () => {
    if (!orgId) return;
    const seq = ++seqRef.current;
    try {
      const res = await api<unknown>(stagingWorklistPath(filter, activeWarehouseId, itemFilter));
      if (seq !== seqRef.current) return;
      const parsed = parseStagingWorklist(res);
      setRows(parsed.rows);
      setCanPlace(parsed.canPlace);
      setOrderLink(parseStagingOrderLink(res));
      setError(null);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setRows([]);
      setCanPlace(false);
      setOrderLink(null);
      setError(e instanceof Error ? e.message : 'Could not load the staging worklist.');
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [filter, activeWarehouseId, orgId, itemFilter]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loader spinner reset: this effect re-runs on filter/warehouse/org changes and must sync-show the spinner before load()'s post-await sets; loading already initializes true so the mount run is a no-op re-set
    setLoading(true);
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  // Back to the order this tab was opened from. dismissTo, not back(): the
  // order screen pushed a fresh drawer onto the root stack, and a drawer's
  // own back goes to its first screen (Home) before it pops, so back() would
  // land on Home. dismissTo pops the root stack to the order underneath,
  // which reads its readiness again on focus.
  const backToOrder = (orderId: string) =>
    router.dismissTo({ pathname: '/order/[id]', params: { id: orderId } });
  const goBack = () => {
    if (fromOrderId) {
      backToOrder(fromOrderId);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const shownRows = React.useMemo(() => filterStagingRowsBySearch(rows, search), [rows, search]);
  const searchHidesAll = !loading && !error && rows.length > 0 && shownRows.length === 0;
  const chip = stagingFilterChip(itemFilter, orderLink);
  const filterEmpty = stagingFilterEmptyCopy({
    active: itemFilter,
    loading,
    error,
    rowCount: rows.length,
  });
  const listEmpty = stagingListEmptyState({ loading, error, filterEmpty });

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          {/* 44 pt frames (minTap), named for VoiceOver: opened from an
              order, the arrow is the way back to it ("Back to the order",
              the chip's own words), the only one left once Show all hides
              the chip. */}
          <View
            style={
              lg ? GLASS_LIST.navGroup : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            <IconChip
              icon={ArrowLeft}
              onPress={goBack}
              minTap
              accessibilityLabel={fromOrderId ? STAGING_FILTER_BACK_LABEL : 'Back'}
            />
            <IconChip icon={Menu} onPress={openDrawer} minTap accessibilityLabel="Open menu" />
          </View>
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : (
            <Eyebrow>
              {loading ? 'PUT AWAY' : `PUT AWAY · ${stagingCountLabel(rows.length)}`}
            </Eyebrow>
          )}
          <Display
            size={34}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Staging {lg ? 'worklist' : <Em>worklist.</Em>}
          </Display>
          {lg ? (
            <GlassSubline style={GLASS_LIST.sub}>
              {loading ? 'Put away' : `Put away · ${stagingCountLabel(rows.length)}`}
            </GlassSubline>
          ) : null}
        </View>
      </SafeAreaView>

      {/* The list stays mounted while loading — swapping it for a full-screen
          spinner would unmount the Items/Books toolbar on every tap, so the
          user could not see which filter is active or correct a mistap until
          the request came back. Only the BODY shows the spinner. */}
      <FlatList
        data={loading ? [] : shownRows}
        keyExtractor={(row) => stagingRowKey(row)}
        contentContainerStyle={lg ? [styles.list, GLASS_LIST.list] : styles.list}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.ink} />
        }
        ListHeaderComponent={
          <View key={`header-${scaleKey}`} style={{ gap: 10, marginBottom: 2 }}>
            {screenFilter.invalidCopy ? (
              <Body size={13} muted>
                {screenFilter.invalidCopy}
              </Body>
            ) : null}
            {chip ? (
              <StagingFilterChipCard
                chip={chip}
                emptyCopy={filterEmpty}
                onShowAll={() => setShownAllFor(screenFilter.key)}
                onBack={backToOrder}
              />
            ) : null}
            {/* The All / Books / Items filter as the reference's segmented
                switch: a recessed track (sunk) with the chosen segment on the
                card colour, its words in ink and semibold. Its ring is muted
                ink3, at 3:1 or more against the track in both modes (the
                reference's hairline ring is 1.4:1), so which filter is on
                never rests on a faint fill or a colour alone. Each segment is
                a 44pt target; the same buttons, words and selected state. */}
            <View style={[styles.filterRow, { backgroundColor: c.sunk }, lg && glassSegTrack(lg)]}>
              {STAGING_TYPE_OPTIONS.map((opt) => {
                const active = opt.value === filter;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => setFilter(opt.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.segment,
                      {
                        borderColor: active ? c.ink3 : 'transparent',
                        backgroundColor: active ? c.card : 'transparent',
                        opacity: pressed ? 0.7 : 1,
                      },
                      // Liquid Glass: an iOS segment (Classic's ink-3 ring kept).
                      lg && glassSegment(lg, active),
                    ]}
                  >
                    <Body
                      size={lg ? 14 : 13}
                      // Liquid Glass: every segment's words in ink (.ios-seg > button).
                      color={lg ? c.ink : active ? c.ink : c.ink3}
                      maxFontSizeMultiplier={SEGMENT_CAP}
                      style={[
                        styles.segmentLabel,
                        active && styles.segmentLabelOn,
                        lg && glassSegLabel(lg),
                      ]}
                    >
                      {opt.label}
                    </Body>
                  </Pressable>
                );
              })}
            </View>
            {/* The search beside the chips: the shared input look (card fill, stronger
                border), a 44pt box, the muted-ink icon and placeholder. */}
            <View style={[styles.searchBox, { backgroundColor: c.card, borderColor: c.hair2 }]}>
              <Search size={16} color={c.ink3} strokeWidth={1.8} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Search item or SKU..."
                placeholderTextColor={c.ink3}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                accessibilityLabel="Search staging items"
                style={[styles.searchInput, { color: c.ink, fontFamily: FONT.displayRegular }]}
              />
              {search.length > 0 ? (
                <Pressable
                  onPress={() => setSearch('')}
                  accessibilityRole="button"
                  accessibilityLabel="Clear staging search"
                  style={({ pressed }) => [styles.searchClear, { opacity: pressed ? 0.5 : 1 }]}
                >
                  <X size={16} color={c.ink3} />
                </Pressable>
              ) : null}
            </View>
            {error ? (
              <Body size={13} color={c.critText} accessibilityRole="alert">
                {error}
              </Body>
            ) : null}
          </View>
        }
        // A filtered list that came back empty shows nothing here ('none'):
        // the chip above already says "No Staging or Unplaced stock is listed
        // for these items.", and a generic "Nothing to place." would repeat it.
        ListEmptyComponent={
          listEmpty === 'loading' ? (
            <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
          ) : listEmpty === 'none' ? null : listEmpty === 'error' ? (
            // The failure itself is already spelled out above the list. Do NOT
            // also claim "Nothing to place" here — an unread request is not an
            // empty worklist, and conflating the two is the same category of
            // lie as the em dash this screen exists to remove.
            <View key={`empty-${scaleKey}`} style={styles.empty}>
              <Body muted style={{ textAlign: 'center', maxWidth: 320 }}>
                Pull down to try again.
              </Body>
            </View>
          ) : (
            <View key={`empty-${scaleKey}`} style={styles.empty}>
              {searchHidesAll ? (
                // A search that hides every loaded row: the web's sentence, not "Nothing to place."
                <Body muted style={{ textAlign: 'center', maxWidth: 320 }}>
                  {STAGING_SEARCH_NO_MATCH_COPY}
                </Body>
              ) : (
                <>
                  <View style={{ marginBottom: 12 }}>
                    <LayoutList size={32} color={c.ink4} strokeWidth={1.3} />
                  </View>
                  <Display size={18}>Nothing to place.</Display>
                  {/* Same sentence the web table's empty state uses. */}
                  <Body muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 320 }}>
                    Received (staged) or unplaced stock appears here.
                  </Body>
                </>
              )}
            </View>
          )
        }
        renderItem={({ item }) => (
          <StagingCard
            key={`row-${scaleKey}`}
            row={item}
            warehouseNames={warehouseNames}
            canPlace={canPlaceStagingRow(item, canPlace)}
            // Web shows a DISABLED Place with a reason for a row it cannot
            // place; showing no control at all reads as "this row is somehow
            // different" instead of "this row cannot be placed, and here is why".
            disabledReason={stagingPlaceDisabledReason(item, canPlace)}
            onOpenItem={() =>
              router.push({ pathname: '/item/[id]', params: { id: item.itemId } })
            }
            onPlace={() => setPlacing(item)}
            onOpenHistory={() => setViewingHistory(item)}
          />
        )}
      />

      {placing && orgId ? (
        <MoveStockModal
          visible
          itemId={placing.itemId}
          itemName={placing.name}
          itemType={placing.itemType || null}
          organizationId={orgId}
          // Put-away mode. The source is FIXED to the holding this row
          // represents — the sheet renders no source picker at all, exactly like
          // the web PlaceFromStagingDialog. That is the whole fix: with no way
          // to change the source, a cross-warehouse "put-away" is not something
          // the phone can express, the whole-holding quantity default has one
          // unambiguous subject, and the destination scope is derived from this
          // holding rather than remembered next to it. Nothing else is passed —
          // the warehouse comes off the holding itself inside the sheet, so the
          // two cannot disagree.
          putAwaySourceLocationId={placing.sourceLocationId}
          // The book's recorded rack/crate, straight off the worklist row the
          // endpoint sent. It SEEDS the sheet's four destination fields, so the
          // default put-away goes INTO the crate the book already records, on
          // the rack it records — never the bare rack that clears it (Maus I).
          bookStorage={placing.bookStorage}
          canCreateLocation={canCreateLocation}
          onClose={() => setPlacing(null)}
          onMoved={() => {
            setPlacing(null);
            void load();
          }}
        />
      ) : null}

      {viewingHistory ? (
        <ItemHistorySheet
          visible
          itemId={viewingHistory.itemId}
          // The list's own name/sku, so the sheet opens with a title instead of
          // a blank while the first page is in flight.
          itemName={viewingHistory.name}
          itemSku={viewingHistory.sku}
          onClose={() => setViewingHistory(null)}
        />
      ) : null}
    </View>
  );
}

function StagingCard({
  row,
  warehouseNames,
  canPlace,
  disabledReason,
  onOpenItem,
  onPlace,
  onOpenHistory,
}: {
  row: StagingWorklistRow;
  warehouseNames: Record<string, string>;
  canPlace: boolean;
  /** Non-null when the row is visible-but-unplaceable — rendered next to a
   *  disabled Place, mirroring the web button's tooltip. */
  disabledReason: string | null;
  onOpenItem: () => void;
  onPlace: () => void;
  onOpenHistory: () => void;
}) {
  const { c } = useTheme();
  const age = stagingAgeLabel(row.ageDays);
  const stale = isStagingStale(row.ageDays);

  return (
    <Card padding={14}>
      {/* A button to VoiceOver (it read the row's words with no trait). */}
      <Pressable
        onPress={onOpenItem}
        accessibilityRole="button"
        accessibilityHint="Opens the item"
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }} numberOfLines={2}>
              {row.name}
            </Body>
            <View style={styles.metaRow}>
              <Mono size={11.5} color={c.ink3}>
                {row.sku}
              </Mono>
              <Pill dot={false} status={row.sourceKind === 'unplaced' ? 'warn' : 'default'}>
                {stagingSourceKindLabel(row.sourceKind)}
              </Pill>
            </View>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Display size={22}>{row.quantity}</Display>
            <Mono size={10} tracking={0.14} upper color={c.ink3} style={{ marginTop: 2 }}>
              TO PLACE
            </Mono>
          </View>
        </View>

        {/* The web table's Source PO / receipt, Received and Warehouse cells,
            in the same words — including the em dash for an unknown value,
            which is what web renders rather than an empty cell. */}
        <View style={{ marginTop: 12, gap: 6 }}>
          <CardField
            label="SOURCE PO / RECEIPT"
            value={stagingRowSourceLabel(row)}
          />
          <CardField label="RECEIVED" value={stagingReceivedLabel(row.receivedAt)} />
          <CardField
            label="WAREHOUSE"
            value={stagingWarehouseLabel(row.warehouseId, warehouseNames)}
          />
        </View>
      </Pressable>

      <View style={styles.footer}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Mono size={11.5} color={stale ? c.critText : c.ink3}>
            {age}
          </Mono>
          {stale ? (
            // Same "Stale" call-out the web table shows past the shared
            // 7-day threshold. Pill carries the crit palette for both themes.
            <Pill status="crit">{STAGING_STALE_LABEL}</Pill>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, flexShrink: 1 }}>
          {/* History is offered on EVERY row, including one that cannot be
              placed: "where did this come from" is exactly the question a row
              with no PO and no warehouse raises, and it is a read — the route
              asserts only 'items:read', which the user already has to be
              looking at this list. */}
          {/* 44pt targets: the shared small button is 36pt, so each takes the
              iOS minimum as its minHeight (the location screen's rule). */}
          <Button
            size="sm"
            variant="ghost"
            onPress={onOpenHistory}
            leading={<History size={14} color={c.ink} strokeWidth={1.6} />}
            style={TAP}
          >
            History
          </Button>
          {canPlace ? (
            <Button size="sm" variant="outline" onPress={onPlace} style={TAP}>
              Place
            </Button>
          ) : disabledReason ? (
            <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 1 }}>
              <Button size="sm" variant="outline" disabled style={TAP}>
                Place
              </Button>
              {/* The web button carries this as a tooltip; a phone has no hover,
                  so the same words go on screen, in muted ink3 (information). */}
              <Mono size={11} color={c.ink3} style={{ textAlign: 'right' }}>
                {disabledReason}
              </Mono>
            </View>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

/**
 * The chip over a list filtered to an order's items (F2-3), the web page's
 * chip in core's words: "Showing items from SO-000123", Show all, Back to the
 * order, and the note that only Staging stops a pick (these items' Unplaced
 * rows are listed too). An empty list says what is LISTED. The two actions
 * are 44pt buttons whose labels stop growing at the control ceiling; the
 * sentences are content and grow with Dynamic Type.
 */
function StagingFilterChipCard({
  chip,
  emptyCopy,
  onShowAll,
  onBack,
}: {
  chip: StagingFilterChip;
  emptyCopy: string | null;
  onShowAll: () => void;
  onBack: (orderId: string) => void;
}) {
  const { c } = useTheme();
  // Liquid Glass: the note on the grouped glass surface (the board's status
  // line), its two actions as iOS gray capsules with 15/600 words.
  const lg = useGlass();
  const backOrderId = chip.backOrderId;
  const action = (label: string, hint: string, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [
        {
          minHeight: MIN_TAP,
          paddingHorizontal: 12,
          justifyContent: 'center',
          borderRadius: 8,
          borderWidth: 1,
          borderColor: c.hair2,
          backgroundColor: c.card,
          opacity: pressed ? 0.7 : 1,
        },
        lg && [glassGrayCapsule(lg), { paddingHorizontal: 16 }],
      ]}
    >
      <Mono
        size={lg ? 15 : 12.5}
        color={c.ink}
        maxFontSizeMultiplier={CHIP_ACTION_CAP}
        style={lg ? [lg.font.displaySemi, { letterSpacing: 0 }] : undefined}
      >
        {label}
      </Mono>
    </Pressable>
  );
  return (
    <View
      style={[
        {
          gap: 8,
          padding: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: c.hair,
          backgroundColor: c.sunk,
        },
        lg && [glassCardStyle(lg), GLASS_NOTE],
      ]}
    >
      <Body size={14} color={c.ink} accessibilityRole="header" style={{ fontFamily: FONT.display }}>
        {chip.headline}
      </Body>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {action(chip.showAllLabel, 'Shows every item in Staging', onShowAll)}
        {backOrderId && chip.backLabel
          ? action(chip.backLabel, 'Returns to the order', () => onBack(backOrderId))
          : null}
      </View>
      <Body size={12.5} muted>
        {chip.note}
      </Body>
      {chip.elsewhereNote ? (
        <Body size={12.5} muted>
          {chip.elsewhereNote}
        </Body>
      ) : null}
      {emptyCopy ? (
        <Body size={13} color={c.ink2}>
          {emptyCopy}
        </Body>
      ) : null}
    </View>
  );
}

/** The chip's action labels are chrome: capped at the control ceiling. */
const CHIP_ACTION_CAP = capTo(12.5, TYPE_CEILING.control);

/** The filter segments' labels are control chrome too (the shared Button's
 *  ceiling); the segment grows with them (minHeight, never height). */
const SEGMENT_CAP = capTo(13, TYPE_CEILING.control);

/** A 44pt minimum for the shared small Buttons (36pt on their own). */
const TAP = { minHeight: MIN_TAP };

/**
 * One label/value pair — the phone's stand-in for a web table column, since a
 * 375pt screen cannot carry seven columns side by side. The VALUE text is
 * whatever the shared formatter returned, never re-worded here.
 */
function CardField({ label, value }: { label: string; value: string }) {
  const { c } = useTheme();
  return (
    <View style={styles.fieldRow}>
      <Mono size={10} tracking={0.12} upper color={c.ink3}>
        {label}
      </Mono>
      <Mono size={11.5} color={c.ink2} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </Mono>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8), the gap
  // between the chips 6pt (8 -> 2) and the head 3pt off its top: the chips
  // and the title sit exactly where they did.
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
    paddingBottom: 4,
  },
  list: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 10,
  },
  // The segmented track: padding 3, radius 10 (DESIGN-SPEC 6.5, the phone's
  // action segments), segments sharing its width.
  filterRow: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 10,
  },
  // The search box: minHeight, never height, so the typed words grow with the text size.
  searchBox: {
    minHeight: MIN_TAP,
    paddingLeft: 14,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: RADIUS.tile,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 14.5, minHeight: 36, letterSpacing: -0.17 },
  // The clear X's 44pt frame reaches into the box's 4pt padding.
  searchClear: {
    minWidth: MIN_TAP,
    minHeight: MIN_TAP,
    marginVertical: -4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segment: {
    flex: 1,
    minHeight: MIN_TAP,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentLabel: {
    fontFamily: FONT.display,
    textAlign: 'center',
  },
  segmentLabelOn: { fontFamily: FONT.displaySemi },
  empty: {
    paddingTop: 40,
    paddingHorizontal: 24,
    alignItems: 'center',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    minHeight: MIN_TAP,
  },
});
