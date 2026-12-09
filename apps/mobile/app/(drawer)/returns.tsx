import { type Href, useFocusEffect, useNavigation, useRouter } from 'expo-router';
import { ArrowLeft, Menu, TriangleAlert, Undo2 } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  availableReturnListFilters,
  RETURNS_COPY,
  returnStatusLabel,
  type ReturnListFilterId,
} from '@stockpilot/core';

import { MIN_TAP } from '@/components/item-verification-card';
import { ReturnWorkbenchView } from '@/components/return-workbench-view';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { IconChip } from '@/components/ui/row';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { GlassSubline } from '@/components/ui/glass/parts';
import { glassChip, glassChipLabel } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { GLASS_NOTE, GLASS_OPS, glassSplitRule } from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import { createDebouncedScheduler, createSequenceGuard } from '@/lib/debounced-list-load';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { describeReturnError, listReturns, type MobileReturnListRow } from '@/lib/returns-api';
import {
  returnRowExchange,
  returnRowItems,
  returnRowMeta,
  returnRowTitle,
  returnRowWaiting,
  returnStatusTone,
} from '@/lib/returns-view';
import { capTo, FONT, TYPE_CEILING } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useTheme } from '@/lib/use-theme';
import { showWriteCta } from '@/lib/cta-gating';

/**
 * Returns: the phone twin of the web /dashboard/returns list (returns RX-1).
 * The same filters the web offers (core availableReturnListFilters: All,
 * Returns only, Exchanges, Awaiting approval, Waiting for returned item,
 * Received, not processed, Replacement unavailable, Replacement ready,
 * Closed; RX-2 added the exchange ones), a search over the RMA number, SO
 * number and requester,
 * and pages of 25 that load as the list scrolls (keyset cursor from GET
 * /api/v1/returns). Pull to refresh starts again from the first page.
 *
 * Gated like the drawer entry: the returns module on, and returns:read or
 * returns:manage. Reading works offline only as far as the last load; no
 * return action lives here (the workbench holds them, online only).
 *
 * The look (redesign P5.7b): the per-mode palette; the filters as the
 * reference's filter chips (DESIGN-SPEC 6.6) in 44pt frames; each RMA a card
 * with its status on the shared pill tones and its photos on the white photo
 * ground (6.14); on the iPad the chosen RMA carries the accent rail of the
 * reference's master-detail list (6.18). A failed read says so in its own
 * words with the warning glyph, and the empty words wait for the read on
 * screen to answer (returnsEmptyState).
 */
const SEARCH_DEBOUNCE_MS = 250;
/** From this window width the list keeps the RMA beside it (iPad split view). */
const SPLIT_MIN_WIDTH = 900;
/** The filter chips' words are control labels: the control ceiling. */
const CONTROL_CAP = capTo(13, TYPE_CEILING.control);

/** The read one page of the list answers: the chosen filter and the search typed. */
function returnsQueryKey(filter: string, q: string): string {
  return JSON.stringify([filter, q]);
}

/**
 * What an empty list shows. "No returns match this view." is an answer, so
 * it shows only once the read for the filter and search on screen has
 * answered with no rows. Until then (Try again after a failed first read, a
 * filter chip or a search that just changed) the list shows the spinner:
 * before, it said "No returns match this view." while the read was still on
 * its way.
 */
function returnsEmptyState(answeredKey: string | null, shownKey: string): 'empty' | 'reading' {
  return answeredKey === shownKey ? 'empty' : 'reading';
}

export default function ReturnsListScreen() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of Routes-Gallery-1's returns panel as
  // an iOS list; on iPad the list beside the workbench, the iPad-Orders
  // columns at portrait width): the scene, the glass nav, the large title over
  // its line, the filters as iOS capsules, the RMAs as grouped glass cards.
  // Every control, filter, state and word stays.
  const lg = useGlass();
  const router = useRouter();
  const navigation = useNavigation();
  const enabledModules = useEnabledModules();
  const enabled = enabledModules.has('returns');
  const perms = useEffectivePermissions();
  const canRead = showWriteCta(perms, 'returns:read') || showWriteCta(perms, 'returns:manage');
  const filters = availableReturnListFilters({ exchanges: true });
  // iPad (and any wide window): the list and the selected RMA side by side.
  const { width, fontScale } = useWindowDimensions();
  const split = width >= SPLIT_MIN_WIDTH;
  // A live text-size change left the title, the filter chips, the search box
  // and the rows at their old measured size with the text drawn at the new
  // one, so they clipped until the screen was opened again (the same stale
  // measurement as docket B10, React Native's). What is laid out at one size
  // carries this key, so a new size remounts and measures it afresh. The list
  // keeps its place; the filter, the search words, the loaded pages and the
  // chosen return are this screen's state, and nothing is read again. The
  // return open beside the list (a wide window) is left mounted.
  const scaleKey = fontScaleKey(fontScale);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const [filter, setFilter] = React.useState<ReturnListFilterId>('all');
  const [q, setQ] = React.useState('');
  const [rows, setRows] = React.useState<MobileReturnListRow[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // A next page that failed (B158k): its sentence, said at the end of the list.
  // While it is set the list does not ask for that page again by itself;
  // Try again, a refresh or a new first-page read clears it.
  const [moreError, setMoreError] = React.useState<string | null>(null);
  // The filter and search the last first-page read answered for.
  const [answered, setAnswered] = React.useState<string | null>(null);
  const [scheduler] = React.useState(() => createDebouncedScheduler(SEARCH_DEBOUNCE_MS));
  const [guard] = React.useState(() => createSequenceGuard());
  // Page loads: a fresh first-page load invalidates any page still loading.
  const [moreGuard] = React.useState(() => createSequenceGuard());

  const load = React.useCallback(async () => {
    if (!enabled || !canRead) {
      // A page read before the module or the permission went shows nothing
      // now: the refusal outranks every read on its way (review of the S2
      // follow-up).
      guard.next();
      moreGuard.next();
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const seq = guard.next();
    moreGuard.next();
    setLoadError(null);
    setMoreError(null);
    try {
      const page = await listReturns({ filter, q });
      if (!guard.isCurrent(seq)) return;
      setRows(page.rows);
      setCursor(page.nextCursor);
      // A next page of the old list that failed while this read was out must
      // not leave its note over the fresh rows.
      setMoreError(null);
      setAnswered(returnsQueryKey(filter, q));
    } catch (e) {
      if (!guard.isCurrent(seq)) return;
      setLoadError(describeReturnError(e));
    } finally {
      if (guard.isCurrent(seq)) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [enabled, canRead, filter, q, guard, moreGuard]);

  React.useEffect(() => {
    scheduler.schedule(() => void load());
    return () => scheduler.cancel();
  }, [load, scheduler]);

  // A next page of the old list that is still out when the filter or search changes is let go.
  React.useEffect(() => {
    moreGuard.next();
  }, [filter, q, moreGuard]);

  // Back from a workbench: the RMA may have moved on.
  useFocusEffect(
    React.useCallback(() => {
      scheduler.schedule(() => void load());
    }, [load, scheduler]),
  );

  async function loadMore(retry = false) {
    if (!cursor || loadingMore || loading) return;
    // The rows on screen are for the filter and search they were read for: while the new first page is
    // still out, the old rows' cursor asks for nothing (N49).
    if (answered !== returnsQueryKey(filter, q)) return;
    // Reaching the end of the list again does not repeat a page that failed.
    if (moreError && !retry) return;
    setMoreError(null);
    setLoadingMore(true);
    const seq = moreGuard.next();
    try {
      const page = await listReturns({ filter, q, cursor });
      if (!moreGuard.isCurrent(seq)) return;
      setRows((prev) => [...prev, ...page.rows.filter((r) => !prev.some((p) => p.id === r.id))]);
      setCursor(page.nextCursor);
    } catch (e) {
      if (moreGuard.isCurrent(seq)) setMoreError(describeReturnError(e));
    } finally {
      setLoadingMore(false);
    }
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  const emptyState = returnsEmptyState(answered, returnsQueryKey(filter, q));

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <View style={lg ? GLASS_LIST.navGroup : styles.chips}>
            <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Undo2 size={16} color={c.ink3} strokeWidth={1.5} />
              <Eyebrow>RETURNS</Eyebrow>
            </View>
          )}
          <Display
            size={lg ? 34 : 32}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Returns {lg ? 'and RMAs' : <Em>and RMAs.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Returns</GlassSubline> : null}
        </View>
      </SafeAreaView>

      {!enabled || !canRead ? (
        <View key={`off-${scaleKey}`} style={{ paddingHorizontal: lg ? 16 : 20, marginTop: 8 }}>
          <Card padding={16}>
            <Body size={14.5}>
              {!enabled
                ? 'Returns aren’t enabled for this workspace. Ask an admin to enable them in Settings → Modules.'
                : 'You don’t have permission to view returns.'}
            </Body>
          </Card>
        </View>
      ) : (
        <>
          <View
            key={`toolbar-${scaleKey}`}
            style={lg ? [styles.toolbar, GLASS_OPS.controls] : styles.toolbar}
          >
            {/* Buttons with a selected state, like the shared Chip: iOS gives
                the "tab" role no trait, so VoiceOver read the filters without
                saying they can be pressed (RX-1 simulator matrix). Each chip
                is the reference's filter chip (DESIGN-SPEC 6.6) in a 44pt
                frame, the whole frame the target (it took hitSlop before). */}
            <View style={styles.chipRow}>
              {filters.map((f) => (
                <Pressable
                  key={f.id}
                  onPress={() => setFilter(f.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: filter === f.id }}
                  accessibilityLabel={f.label}
                  style={({ pressed }) => [styles.chipFrame, { opacity: pressed ? 0.7 : 1 }]}
                >
                  <View
                    style={[
                      styles.chip,
                      filter === f.id
                        ? { backgroundColor: c.ink, borderColor: c.ink }
                        : { backgroundColor: 'transparent', borderColor: c.hair2 },
                      // Liquid Glass: the iOS capsule (the chosen one in ink).
                      lg && glassChip(lg, filter === f.id),
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipLabel,
                        { color: filter === f.id ? c.paper : c.ink2 },
                        lg && glassChipLabel(lg, filter === f.id),
                      ]}
                      maxFontSizeMultiplier={CONTROL_CAP}
                    >
                      {f.label}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
            <Field
              label="SEARCH"
              value={q}
              onChangeText={setQ}
              placeholder={RETURNS_COPY.listSearchPlaceholder}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={{ marginTop: 12 }}
            />
          </View>

          {loadError && rows.length === 0 ? (
            // The read failed and nothing was read before: its own words,
            // with the warning glyph (the shared list's failed panel).
            <View key={`failed-${scaleKey}`} style={styles.failed}>
              <TriangleAlert
                size={32}
                color={c.warnText}
                strokeWidth={1.3}
                style={{ marginBottom: 12 }}
              />
              <Body
                size={14.5}
                accessibilityRole="alert"
                style={{ textAlign: 'center', maxWidth: 320 }}
              >
                {loadError}
              </Body>
              <View style={{ marginTop: 14 }}>
                <Button
                  variant="outline"
                  size="sm"
                  style={{ minHeight: MIN_TAP }}
                  onPress={() => void load()}
                >
                  Try again
                </Button>
              </View>
            </View>
          ) : loading ? (
            <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
          ) : (
            <View style={split ? styles.split : { flex: 1 }}>
              <FlatList
                style={split ? styles.splitList : undefined}
                data={rows}
                keyExtractor={(r) => r.id}
                contentContainerStyle={lg ? [styles.list, GLASS_LIST.list] : styles.list}
                keyboardDismissMode="on-drag"
                // A refresh or next page that failed while rows are shown says so
                // above them (returns review), instead of failing silently: on
                // the warning wash, with the warning glyph beside the words.
                ListHeaderComponent={
                  loadError && rows.length > 0 ? (
                    <View key={`reload-${scaleKey}`} style={styles.reloadNote}>
                      <View
                        style={[styles.banner, { backgroundColor: c.warnWash }, lg && GLASS_NOTE]}
                      >
                        <TriangleAlert
                          size={16}
                          color={c.warnText}
                          strokeWidth={1.75}
                          style={{ marginTop: 2 }}
                        />
                        <Body
                          size={13.5}
                          color={c.warnText}
                          accessibilityRole="alert"
                          style={{ flex: 1 }}
                        >
                          {loadError}
                        </Body>
                      </View>
                      <View style={{ alignSelf: 'flex-start' }}>
                        <Button
                          variant="outline"
                          size="sm"
                          style={{ minHeight: MIN_TAP }}
                          onPress={() => void load()}
                        >
                          Try again
                        </Button>
                      </View>
                    </View>
                  ) : null
                }
                onEndReachedThreshold={0.4}
                onEndReached={() => void loadMore()}
                refreshControl={
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => {
                      setRefreshing(true);
                      void load();
                    }}
                    tintColor={c.ink}
                  />
                }
                ListEmptyComponent={
                  emptyState === 'empty' ? (
                    <View key={`empty-${scaleKey}`} style={styles.empty}>
                      <Undo2
                        size={32}
                        color={c.ink4}
                        strokeWidth={1.3}
                        style={{ marginBottom: 12 }}
                      />
                      <Display size={18}>{RETURNS_COPY.listEmpty}</Display>
                    </View>
                  ) : (
                    <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
                  )
                }
                ListFooterComponent={
                  loadingMore ? (
                    <ActivityIndicator color={c.ink} style={{ marginVertical: 16 }} />
                  ) : moreError ? (
                    <View key={`more-${scaleKey}`} style={styles.reloadNote}>
                      <View
                        style={[styles.banner, { backgroundColor: c.warnWash }, lg && GLASS_NOTE]}
                      >
                        <TriangleAlert
                          size={16}
                          color={c.warnText}
                          strokeWidth={1.75}
                          style={{ marginTop: 2 }}
                        />
                        <Body
                          size={13.5}
                          color={c.warnText}
                          accessibilityRole="alert"
                          style={{ flex: 1 }}
                        >
                          {moreError}
                        </Body>
                      </View>
                      <View style={{ alignSelf: 'flex-start' }}>
                        <Button
                          variant="outline"
                          size="sm"
                          style={{ minHeight: MIN_TAP }}
                          onPress={() => void loadMore(true)}
                        >
                          Try again
                        </Button>
                      </View>
                    </View>
                  ) : null
                }
                renderItem={({ item }) => (
                  <ReturnRow
                    key={`row-${scaleKey}`}
                    row={item}
                    selected={split && selectedId === item.id}
                    onPress={() =>
                      split ? setSelectedId(item.id) : router.push(`/returns/${item.id}` as Href)
                    }
                  />
                )}
              />
              {split ? (
                <View
                  style={[
                    styles.splitDetail,
                    { borderColor: c.hair },
                    // Liquid Glass: the split's rule as the boards' hairline in --line-2.
                    lg && glassSplitRule(lg),
                  ]}
                >
                  {selectedId ? (
                    <ReturnWorkbenchView
                      key={selectedId}
                      returnId={selectedId}
                      compact
                      // The list sits beside the workbench and is never re-focused:
                      // reload it after each action so the row's status follows.
                      onChanged={() => scheduler.schedule(() => void load())}
                    />
                  ) : (
                    <View key={`choose-${scaleKey}`} style={styles.empty}>
                      <Body muted>Choose a return to see it here.</Body>
                    </View>
                  )}
                </View>
              ) : null}
            </View>
          )}
        </>
      )}
    </View>
  );
}

function ReturnRow({
  row,
  selected = false,
  onPress,
}: {
  row: MobileReturnListRow;
  selected?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const waiting = returnRowWaiting(row);
  const exchange = returnRowExchange(row);
  const label = `${returnRowTitle(row)}, ${returnStatusLabel(row.status)}, ${returnRowMeta(row)}, ${returnRowItems(row)}${
    exchange ? `, ${exchange}` : ''
  }${waiting ? `, ${waiting.label}` : ''}`;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      {/* The iPad split's chosen RMA (DESIGN-SPEC 6.18): a 3pt accent rail on
          the recessed fill. The padding gives back the rail's extra 2pt, so
          the words stay where they are. */}
      <Card
        padding={16}
        style={
          selected
            ? {
                borderLeftWidth: 3,
                borderLeftColor: c.accent,
                // Liquid Glass: the chosen RMA on the selection fill.
                backgroundColor: lg ? lg.g.selFill : c.sunk,
                paddingLeft: 14,
              }
            : undefined
        }
      >
        {/* The status pill wraps below the meta at the largest text sizes,
            so the requester is never cut to a letter (returns review, AX5). */}
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0 }}>
            <Mono size={9.5} tracking={0.2} upper color={c.ink3}>
              {returnRowTitle(row)}
            </Mono>
            <Body size={15.5} color={c.ink} style={{ marginTop: 6, fontFamily: FONT.display }}>
              {returnRowMeta(row)}
            </Body>
          </View>
          <Pill status={returnStatusTone(row.status)} dot={false}>
            {returnStatusLabel(row.status)}
          </Pill>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 }}>
          {/* Photos on the white photo ground in both modes; an item without
              one keeps its place as a recessed square (DESIGN-SPEC 6.14). */}
          {row.items.map((it) =>
            it.thumbUrl ? (
              <Image
                key={it.itemId}
                source={{ uri: it.thumbUrl }}
                style={[styles.thumb, { backgroundColor: PHOTO_BACKGROUND, borderColor: c.hair }]}
                accessibilityIgnoresInvertColors
              />
            ) : (
              <View
                key={it.itemId}
                style={[styles.thumb, { backgroundColor: c.sunk, borderColor: c.hair }]}
              />
            ),
          )}
          <Body size={13} muted numberOfLines={2} style={{ flex: 1 }}>
            {returnRowItems(row)}
          </Body>
        </View>
        {exchange ? (
          <Body size={12.5} color={c.ink} style={{ marginTop: 8 }}>
            {exchange}
          </Body>
        ) : null}
        {waiting ? (
          // Past the 14-day prompt the wait is said in the warning ink.
          <Mono
            size={11}
            tracking={0.04}
            color={waiting.overdue ? c.warnText : c.ink3}
            style={{ marginTop: 8 }}
          >
            {waiting.label}
          </Mono>
        ) : null}
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topbar: {
    paddingHorizontal: 12,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -3 },
  head: { paddingHorizontal: 20, paddingTop: 9, paddingBottom: 4 },
  toolbar: { paddingHorizontal: 20, paddingTop: 16 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 },
  // The 44pt target; the 32pt chip sits in its middle.
  chipFrame: { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  chip: {
    minHeight: 32,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipLabel: { fontFamily: FONT.displayRegular, fontSize: 13 },
  list: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24, gap: 10 },
  empty: { paddingTop: 40, paddingHorizontal: 24, alignItems: 'center' },
  failed: { paddingTop: 40, paddingHorizontal: 24, alignItems: 'center' },
  reloadNote: { gap: 10 },
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: 10,
  },
  thumb: { width: 36, height: 36, borderRadius: 7, borderWidth: 1 },
  split: { flex: 1, flexDirection: 'row' },
  splitList: { width: 380, flexGrow: 0 },
  splitDetail: { flex: 1, borderLeftWidth: 1 },
});
