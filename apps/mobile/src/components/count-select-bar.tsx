import { type Href, useRouter } from 'expo-router';
import { ClipboardCheck } from 'lucide-react-native';
import * as React from 'react';
import {
  ActionSheetIOS,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';

import { GROUP_COPY, UNGROUP_COPY } from '@stockpilot/core';

import { GlassSurface } from '@/components/ui/glass/glass-surface';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Mono } from '@/components/ui/text';
import { countSelectOffers } from '@/lib/count-select-offers';
import { groupSelectedHref, phoneGroupingCheck } from '@/lib/display-groups';
import { fontScaleKey, selectBarCollapses } from '@/lib/dynamic-type-layout';
import {
  START_ORDER_COPY,
  startOrderHref,
  startOrderOffered,
} from '@/lib/order-storefront/start-order-items';
import { useEnabledModules } from '@/lib/enabled-modules';
import { selectBarMoreChoices, type SelectBarMoreChoice } from '@/lib/select-bar-more';
import { isOnline } from '@/lib/sync';
import { SHADOW, TYPE_CEILING, capTo } from '@/lib/theme';
import { phoneUngroupCheck, phoneUngroupOffer, ungroupSelectedHref } from '@/lib/ungroup-selected';
import { countSelection, useCountPicks, useCountSelectionCount } from '@/lib/use-count-selection';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useRole } from '@/lib/use-role';
import { useTheme } from '@/lib/use-theme';

/**
 * Floating bar shown while a list tab is in cycle-count select mode.
 * Reads the shared count-selection store so it reflects picks made across
 * both the Items and Books tabs. "Review" opens the confirm screen, and is
 * drawn only for someone who can start a count (B42: a manager with
 * cycle_counts:assign and stock:adjust, the module on; countSelectOffers).
 *
 * "Group" (Group selected, migration 0400) opens the grouping review for the
 * picks, offered to someone who can edit items (the permission alone decides,
 * as on the item screen; cosmetic, the route refuses on its own). It needs a
 * connection, two or more records, and one type: the bar says which is
 * missing instead of opening a review that could only refuse.
 *
 * "Ungroup" (owner 2026-10-12, Ungroup anything) opens the Ungroup review for
 * EVERY pick when at least one has something to leave that the member may
 * undo (a display group or a shared SKU with items:update; a size family also
 * with sports:manage and the sports module on): the same rule as the web's
 * bulk bar (core ungroupOfferKind). Online only; the route refuses on its own.
 *
 * Look (DESIGN-SPEC 6.21, the phone select bar): the card surface with the
 * stronger border (it floats over rows of the same card colour, where the
 * hairline and a shadow both vanish in dark mode), radius 14, the count in
 * mono, Clear in muted ink, Group and Ungroup in ink, Review the ink button.
 * Every action is a 44pt frame, so the bar is as tall as its targets.
 *
 * `onHeight` reports the bar's height, which grows when its actions wrap at
 * large text sizes, so a list can keep its last rows and its pager clear of
 * the bar instead of under it.
 *
 * N105: from the first accessibility text size (selectBarCollapses) the bar
 * keeps the count and Review, and Clear, Group, Ungroup and Start an order
 * move into a More button that opens a menu (selectBarMoreChoices). The fold
 * follows the text size alone, so an iPad at those sizes folds too.
 */
export function CountSelectBar({
  visible,
  bottomInset,
  onHeight,
}: {
  visible: boolean;
  bottomInset: number;
  onHeight?: (height: number) => void;
}) {
  const router = useRouter();
  const { c } = useTheme();
  // Liquid Glass (inferred from the Items board's floating selection bar,
  // layer 2): the bar on the overlay glass with the glass ring as its edge, a
  // 22 pt capsule, and Review as the accent button; the same count, choices
  // and gates.
  const lg = useGlass();
  const count = useCountSelectionCount();
  const picks = useCountPicks();
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  const enabledModules = useEnabledModules();
  // One read of who may do what here (B42): Review only for someone who can
  // start a count, Group and Ungroup by their own rules, unchanged.
  const offers = countSelectOffers({ role, permissions, enabledModules });
  // A live text-size change left the count and the actions at their old
  // measured size, cut off (the same stale measurement as docket B10, React
  // Native's). The words inside the bar carry this key, so a new size
  // remounts and measures them afresh. The bar itself stays mounted: its
  // role, permission and module hooks would start a workspace load on a
  // remount. Its frame keeps onLayout, so the height it reports follows the
  // re-measured words.
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);
  // N105: from the first accessibility size the bar keeps the count and Review
  // and folds the other actions into a More menu.
  const collapsed = selectBarCollapses(fontScale);
  // "Start an order" (F6-7): the Orders module on and orders:request.
  const canStartOrder = startOrderOffered({ role, permissions, enabledModules });
  const canGroup = offers.group;
  const canUngroup = phoneUngroupOffer(picks, {
    editItems: offers.group,
    unlinkFamilies: offers.unlinkFamilies,
  });

  if (!visible) return null;

  async function openGroup() {
    if (!(await isOnline())) {
      Alert.alert(GROUP_COPY.bulkAction, GROUP_COPY.offline);
      return;
    }
    const check = phoneGroupingCheck(picks);
    if (!check.ok) {
      Alert.alert(GROUP_COPY.bulkAction, check.message);
      return;
    }
    router.push(groupSelectedHref({ itemIds: picks.map((p) => p.id), view: check.view }));
  }

  async function openUngroup() {
    if (!(await isOnline())) {
      Alert.alert(UNGROUP_COPY.bulkAction, UNGROUP_COPY.selectedOffline);
      return;
    }
    const check = phoneUngroupCheck(picks);
    if (!check.ok) {
      Alert.alert(UNGROUP_COPY.bulkAction, check.message);
      return;
    }
    router.push(ungroupSelectedHref({ picks, view: check.view }));
  }

  function startOrder() {
    if (count === 0) return;
    router.push(startOrderHref(picks.map((p) => p.id)) as Href);
    countSelection.clear();
  }

  // N105: the folded bar's menu. Only what the member may do, in the bar's own
  // order and words; a choice runs the same function its button runs.
  function openMore() {
    if (count === 0) return;
    const actions: Record<SelectBarMoreChoice, () => void> = {
      clear: () => countSelection.clear(),
      group: () => void openGroup(),
      ungroup: () => void openUngroup(),
      startOrder,
    };
    const LABELS: Record<SelectBarMoreChoice, string> = {
      clear: 'Clear',
      group: GROUP_COPY.bulkAction,
      ungroup: UNGROUP_COPY.bulkAction,
      startOrder: START_ORDER_COPY,
    };
    const choices = selectBarMoreChoices({ canGroup, canUngroup, canStartOrder }).map((id) => ({
      label: LABELS[id],
      run: actions[id],
    }));
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...choices.map((ch) => ch.label), 'Cancel'],
          cancelButtonIndex: choices.length,
        },
        (i) => choices[i]?.run(),
      );
      return;
    }
    Alert.alert(
      'More actions',
      undefined,
      choices.slice(0, 3).map((ch) => ({ text: ch.label, onPress: ch.run })),
    );
  }

  return (
    <View
      onLayout={onHeight ? (e) => onHeight(e.nativeEvent.layout.height) : undefined}
      style={[
        styles.wrap,
        SHADOW.fab,
        { bottom: bottomInset + 12, backgroundColor: c.card, borderColor: c.hair2 },
        lg && {
          backgroundColor: 'transparent',
          borderColor: lg.g.glassRing,
          borderRadius: 22,
          shadowOpacity: 0,
          elevation: 0,
        },
      ]}
    >
      {lg ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <GlassSurface variant="overlay" radius={22} style={StyleSheet.absoluteFill} />
        </View>
      ) : null}
      {/* Dynamic Type: the bar is absolutely positioned with left/right pinned,
          so it cannot grow sideways. The count label is the one thing here that
          can give, so it shrinks and wraps; without that, Review was pushed off
          the right edge and the whole selection flow dead-ended with no way to
          submit the count. */}
      <Mono
        key={`count-${scaleKey}`}
        size={13}
        color={c.ink}
        maxFontSizeMultiplier={capTo(13, TYPE_CEILING.control)}
        style={{ fontVariant: ['tabular-nums'], flexShrink: 1, minWidth: 0 }}
      >
        {count} selected
      </Mono>
      {/* The actions wrap onto a second line inside the bar rather than run
          off its edge (maxWidth): at large Dynamic Type sizes Clear, Group and
          Review together are wider than a phone. */}
      <View key={`actions-${scaleKey}`} style={styles.actions}>
        {collapsed ? (
          <Pressable
            onPress={openMore}
            disabled={count === 0}
            hitSlop={GROUP_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel="More actions"
            style={styles.textAction}
          >
            <Mono
              size={12.5}
              color={count === 0 ? c.ink4 : c.ink}
              maxFontSizeMultiplier={capTo(12.5, TYPE_CEILING.control)}
            >
              More
            </Mono>
          </Pressable>
        ) : (
          <>
            {/* A button with a name now (VoiceOver read the word with no role). */}
            <Pressable
              onPress={() => countSelection.clear()}
              hitSlop={GROUP_HIT_SLOP}
              disabled={count === 0}
              accessibilityRole="button"
              style={styles.textAction}
            >
              <Mono
                size={12.5}
                color={count === 0 ? c.ink4 : c.ink3}
                maxFontSizeMultiplier={capTo(12.5, TYPE_CEILING.control)}
              >
                Clear
              </Mono>
            </Pressable>
            {canGroup ? (
              <Pressable
                onPress={() => void openGroup()}
                disabled={count === 0}
                hitSlop={GROUP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel={GROUP_COPY.bulkAction}
                style={styles.textAction}
              >
                <Mono
                  size={12.5}
                  color={count === 0 ? c.ink4 : c.ink}
                  maxFontSizeMultiplier={capTo(12.5, TYPE_CEILING.control)}
                >
                  {GROUP_COPY.bulkActionShort}
                </Mono>
              </Pressable>
            ) : null}
            {canUngroup ? (
              <Pressable
                onPress={() => void openUngroup()}
                disabled={count === 0}
                hitSlop={GROUP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel={UNGROUP_COPY.bulkAction}
                style={styles.textAction}
              >
                <Mono
                  size={12.5}
                  color={count === 0 ? c.ink4 : c.ink}
                  maxFontSizeMultiplier={capTo(12.5, TYPE_CEILING.control)}
                >
                  {UNGROUP_COPY.bulkAction}
                </Mono>
              </Pressable>
            ) : null}
            {canStartOrder ? (
              <Pressable
                onPress={startOrder}
                disabled={count === 0}
                hitSlop={GROUP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel={START_ORDER_COPY}
                style={styles.textAction}
              >
                <Mono
                  size={12.5}
                  color={count === 0 ? c.ink4 : c.ink}
                  maxFontSizeMultiplier={capTo(12.5, TYPE_CEILING.control)}
                >
                  {START_ORDER_COPY}
                </Mono>
              </Pressable>
            ) : null}
          </>
        )}
        {offers.review ? (
          <Pressable
            onPress={() => {
              if (count === 0) return;
              router.push('/cycle-count/new');
            }}
            disabled={count === 0}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.reviewBtn,
              { backgroundColor: c.ink, opacity: count === 0 ? 0.4 : pressed ? 0.85 : 1 },
              lg && { backgroundColor: lg.g.accent },
            ]}
          >
            <ClipboardCheck size={15} color={lg ? lg.g.onAccent : c.paper} strokeWidth={1.8} />
            <Mono
              size={13}
              color={lg ? lg.g.onAccent : c.paper}
              maxFontSizeMultiplier={capTo(13, TYPE_CEILING.control)}
            >
              Review
            </Mono>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** The text actions' touch target (people review P11): a 12.5pt label sits on
 *  a line of about 16pt, and 14pt above and below make 44pt, the minimum;
 *  8pt on each side widens it and keeps it clear of its neighbours. React
 *  Native's hitSlop never reaches past the parent's bounds (the actions row),
 *  so each action is also a 44pt frame (styles.textAction): the frame holds
 *  the height, and the slop's sides still widen the target. */
const GROUP_HIT_SLOP = { top: 14, bottom: 14, left: 8, right: 8 };

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'flex-end',
    columnGap: 16,
    rowGap: 8,
    flexShrink: 0,
    maxWidth: '100%',
  },
  // Clear, Group and Ungroup: words in a frame at least 44pt tall (a real
  // frame, so VoiceOver outlines the target a finger can hit).
  textAction: {
    minHeight: 44,
    justifyContent: 'center',
  },
  // The ink button, 44pt tall (minHeight, so it grows with its words), radius
  // 10 as the reference's phone segments.
  reviewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
});
