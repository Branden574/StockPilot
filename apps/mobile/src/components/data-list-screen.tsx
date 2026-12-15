import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { ArrowLeft, Menu, TriangleAlert, WifiOff, type LucideIcon } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  dataListEmptyKind,
  dataListReloadNote,
  type DataListFailure,
} from '@/components/ui/data-list-state';
import { GlassSubline } from '@/components/ui/glass/parts';
import { glassCardStyle } from '@/components/ui/glass/primitive-styles';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST, GLASS_LIST_PANEL, glassListTitle } from '@/components/ui/glass/screens/list';
import { useGlass } from '@/components/ui/glass/use-glass';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow } from '@/components/ui/text';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { goBackFromReturn } from '@/lib/return-path';
import { useTheme } from '@/lib/use-theme';

export type { DataListFailure } from '@/components/ui/data-list-state';

/**
 * Shared chrome for every drawer-surface list screen. Renders a top
 * bar with a hamburger that opens the drawer + optional trailing
 * action, then a header (eyebrow + display title with serif-italic
 * emphasis), then the supplied list. Loading, empty, failed-read and
 * offline states are standardized (ui/data-list-state.ts has the table) so
 * each drawer screen only writes its own data-fetch + row renderer, and a
 * failed read is never shown as an empty list.
 *
 * Liquid Glass (components/ui/glass/screens/list.tsx, an inferred extension of
 * the iOS list boards) draws the same controls and states in the boards'
 * frame: the scene behind, Back, Menu and `trailing` as the 44pt glass nav,
 * the title as the large title with the eyebrow's words as the line under it
 * (a screen may pass glass words of its own: `eyebrow={lg ? ... : ...}`), the
 * rows (the screen's Cards: the grouped glass surface) 16 from the sides, the
 * empty, failed and offline panels on the grouped surface, and the note over
 * rows a failed read left on the warning wash.
 */
export function DataListScreen<T>({
  eyebrow,
  title,
  italic,
  emptyTitle,
  emptyBody,
  emptyIcon: EmptyIcon,
  data,
  keyExtractor,
  renderItem,
  loading,
  loadingNote,
  refreshing,
  onRefresh,
  trailing,
  header,
  footer,
  emptyAction,
  failed,
  ItemSeparator,
  centerStateHeadings,
}: {
  eyebrow: string;
  title: string;
  italic?: string;
  emptyTitle: string;
  emptyBody: string;
  emptyIcon?: LucideIcon;
  data: T[];
  keyExtractor: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => React.ReactElement;
  loading: boolean;
  /** Under the spinner while `loading` (the first sync's "Loading items: N so far"). */
  loadingNote?: React.ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  trailing?: React.ReactNode;
  /** Controls under the title (a view switch, say). Stays put while the list
   *  scrolls and while it loads, so switching never makes it jump. */
  header?: React.ReactNode;
  /** A block after the last row, scrolling with the list (the Team screen's Authenticator set-up). Absent: nothing is added. */
  footer?: React.ReactNode;
  /** A control under the empty state's words (the Orders list's "Place an
   *  order", or "Load again" after a failed read). */
  emptyAction?: React.ReactNode;
  /** The last read failed: with no rows, its words replace the empty state
   *  (with a warning glyph, or a no-connection one when `offline`); with
   *  rows from an earlier read, the rows stay and the failure is always said
   *  above them (`reloadNote`, or `title` when there is none), so they never
   *  look current. Null or absent: the read succeeded. */
  failed?: DataListFailure | null;
  ItemSeparator?: React.ComponentType<unknown>;
  /** Centres the empty and failed headings, as the glyph and the words under
   *  them are, so a heading that wraps at a large text size stays centred.
   *  For a screen's access states (No access, Not synced yet); a one-line
   *  heading looks the same either way. Off: the headings are drawn as
   *  before. */
  centerStateHeadings?: boolean;
}) {
  const { c } = useTheme();
  // Liquid Glass: the scene behind the list, the iOS nav, the large title over
  // its line, and every row on the grouped glass surface (the screens' own
  // Cards); every control and state Classic has stays, in both looks.
  const lg = useGlass();
  const navigation = useNavigation();
  const router = useRouter();
  // Some screens (Orders, Movements) are ALSO reachable as customizable
  // bottom tabs. Inside the tabs navigator the translucent bar overlays the
  // list, so pad the scroll content past it; in the drawer this context is
  // undefined → 0 → byte-for-byte the old padding.
  const tabBarInset = React.useContext(BottomTabBarHeightContext) ?? 0;
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  // Drawer-to-drawer pushes don't reliably build a back-stack in
  // expo-router (drawer screens share a navigator state that doesn't
  // track history the way a stack does). Callers that need a specific
  // back target pass it explicitly via `?return=/path` — same pattern
  // the web app uses. goBackFromReturn follows it only when it is a path
  // inside the app (a link can set it to a website), else back, then Home.
  const { return: returnPath } = useLocalSearchParams<{ return?: string }>();
  const goBack = () => goBackFromReturn(router, returnPath);
  const emptyKind = dataListEmptyKind(failed);
  const reloadNote = dataListReloadNote(failed, data.length);
  // A live text-size change left every row at its old height, its text
  // clipped, until the screen was opened again (docket B10; the rows fix no
  // height, the stale measurement is React Native's). The head and the list
  // remount at a new size so each is measured at it. The top bar keeps its
  // place: its trailing slot carries the tour, whose state a remount resets.
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <View style={lg ? GLASS_LIST.navGroup : styles.chips}>
            {/* Icon-only: without a label VoiceOver read each as an unnamed
                element (re-walk 2026-09-26, on every list screen that uses
                this header). A label also makes IconChip a button. */}
            <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
          {trailing}
        </View>
        <View key={`head-${scaleKey}`} style={lg ? GLASS_LIST.head : styles.head}>
          {/* Liquid Glass says the eyebrow's words under the title (.ios-sub). */}
          {lg ? null : <Eyebrow>{eyebrow}</Eyebrow>}
          <Display
            size={34}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            {lg ? (
              glassListTitle(title, italic)
            ) : italic ? (
              <>
                {title} <Em>{italic}</Em>
              </>
            ) : (
              title
            )}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>{eyebrow}</GlassSubline> : null}
          {header ? <View style={{ marginTop: 14 }}>{header}</View> : null}
        </View>
      </SafeAreaView>

      {loading ? (
        <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          key={`list-${scaleKey}`}
          data={data}
          keyExtractor={keyExtractor}
          contentContainerStyle={[
            lg ? GLASS_LIST.list : styles.list,
            tabBarInset > 0 && { paddingBottom: 24 + tabBarInset },
          ]}
          ItemSeparatorComponent={ItemSeparator}
          ListFooterComponent={footer ? <View style={{ marginTop: 16 }}>{footer}</View> : undefined}
          ListHeaderComponent={
            reloadNote ? (
              <View
                style={
                  lg ? [GLASS_LIST.reloadNote, { backgroundColor: c.warnWash }] : styles.reloadNote
                }
              >
                {/* Rows from an earlier read stay on screen; say they may be
                    out of date rather than dropping them. Liquid Glass says it
                    on the boards' status line, on the warning wash. */}
                <Body size={lg ? 14 : 13} color={c.warnText} accessibilityRole="alert">
                  {reloadNote}
                </Body>
                {failed?.action ? <View>{failed.action}</View> : null}
              </View>
            ) : undefined
          }
          refreshControl={
            onRefresh ? (
              <RefreshControl
                refreshing={refreshing ?? false}
                onRefresh={onRefresh}
                tintColor={c.ink}
              />
            ) : undefined
          }
          ListEmptyComponent={
            failed ? (
              // The read failed: its own words, never "No X yet." (D25).
              // Liquid Glass draws each panel on the grouped surface, as
              // iOS-Lookup draws its empty line inside the group.
              <View style={lg ? [glassCardStyle(lg), GLASS_LIST.empty] : styles.empty}>
                <View style={{ marginBottom: lg ? GLASS_LIST_PANEL.gap : 12 }}>
                  {emptyKind === 'offline' ? (
                    <WifiOff
                      size={lg ? GLASS_LIST_PANEL.glyph : 32}
                      color={c.ink3}
                      strokeWidth={lg ? GLASS_LIST_PANEL.strokeWidth : 1.3}
                    />
                  ) : (
                    <TriangleAlert
                      size={lg ? GLASS_LIST_PANEL.glyph : 32}
                      color={c.warnText}
                      strokeWidth={lg ? GLASS_LIST_PANEL.strokeWidth : 1.3}
                    />
                  )}
                </View>
                <Display
                  size={18}
                  accessibilityRole="alert"
                  style={centerStateHeadings ? styles.stateHeading : undefined}
                >
                  {failed.title}
                </Display>
                <Body
                  muted
                  style={{
                    marginTop: lg ? GLASS_LIST_PANEL.gap : 6,
                    textAlign: 'center',
                    maxWidth: 320,
                  }}
                >
                  {failed.body}
                </Body>
                {failed.action ? <View style={{ marginTop: 14 }}>{failed.action}</View> : null}
              </View>
            ) : (
              <View style={lg ? [glassCardStyle(lg), GLASS_LIST.empty] : styles.empty}>
                {EmptyIcon ? (
                  <View style={{ marginBottom: lg ? GLASS_LIST_PANEL.gap : 12 }}>
                    {/* The glyph in ink-3 on the glass panel (the board's --ios-l2 at AA). */}
                    <EmptyIcon
                      size={lg ? GLASS_LIST_PANEL.glyph : 32}
                      color={lg ? c.ink3 : c.ink4}
                      strokeWidth={lg ? GLASS_LIST_PANEL.strokeWidth : 1.3}
                    />
                  </View>
                ) : null}
                <Display size={18} style={centerStateHeadings ? styles.stateHeading : undefined}>
                  {emptyTitle}
                </Display>
                <Body
                  muted
                  style={{
                    marginTop: lg ? GLASS_LIST_PANEL.gap : 6,
                    textAlign: 'center',
                    maxWidth: 320,
                  }}
                >
                  {emptyBody}
                </Body>
                {emptyAction ? <View style={{ marginTop: 14 }}>{emptyAction}</View> : null}
              </View>
            )
          }
          renderItem={({ item, index }) => renderItem(item, index)}
        />
      )}
      {loading ? loadingNote : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side: the chip group takes 3pt off the bar's left padding
  // (marginLeft), the gap between the chips 6pt (8 -> 2), the bar 3pt off its
  // top and the head 3pt off its top, so the chips and the title sit where
  // they did. The bar's right padding stays 12 for the callers' `trailing`
  // (a pill, a tour button, or an IconChip, which takes its own 3pt).
  topbar: {
    paddingHorizontal: 12,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -3 },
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
  empty: {
    paddingTop: 40,
    paddingHorizontal: 24,
    alignItems: 'center',
  },
  reloadNote: {
    gap: 10,
  },
  // Both panels centre their children (alignItems: 'center'), so a one-line
  // heading is already centred; this centres each line of a wrapped one.
  stateHeading: { textAlign: 'center' },
});
