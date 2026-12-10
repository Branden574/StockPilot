import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import * as React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CheckboxMark } from '@/components/ui/checkbox';
import { Pill } from '@/components/ui/pill';
import { Body, Mono } from '@/components/ui/text';
import { Thumb } from '@/components/ui/thumb';
import type { StockPill } from '@/lib/expected-items';
import { gridLocationLabel } from '@/lib/grid-location';
import {
  gridThumbSize,
  groupCellAccessibilityLabel,
  recordCellAccessibilityLabel,
} from '@/lib/list-view-mode';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { useIsPicked } from '@/lib/use-count-selection';

/**
 * The Grid's cards (F13). A second look at a list row, never a second list:
 * the same record, the same stored thumbnail, the same selection store, the
 * same group toggles. Used by the Items and Books tabs.
 *
 * Perf: both are memoised and take STABLE callbacks (an id, or the record,
 * back to the screen's own handler); each builds its own press inline, as
 * ItemRow and BookCard do, so the outer props stay equal and React.memo holds.
 */

/** A target is never smaller than 44 points at any text size. */
const MIN_TARGET = 44;
const PAD = 10;

interface RecordCellProps<T> {
  /** The record, handed back whole to onToggleSelect, as a row does. */
  item: T;
  id: string;
  name: string;
  /** SKU, or the placement label of an expanded group member. */
  sub: string | null;
  /**
   * N57: where the stock sits ("Rack A3", "Unplaced") and the site or
   * warehouse ("North Warehouse"). One line, "Rack A3 · North Warehouse",
   * that truncates; null halves are left out, and both null draws nothing.
   */
  place?: string | null;
  site?: string | null;
  /**
   * At the largest text sizes (shouldStackRow) the place and the site stack
   * on two lines that wrap, instead of one truncated line.
   */
  stacked?: boolean;
  imageUrl: string | null;
  icon: LucideIcon;
  quantity: number;
  pill: StockPill;
  width: number;
  selectMode: boolean;
  onItemPress: (id: string) => void;
  onToggleSelect: (item: T) => void;
}

function PhotoGridCellView<T>({
  item,
  id,
  name,
  sub,
  place = null,
  site = null,
  stacked = false,
  imageUrl,
  icon,
  quantity,
  pill,
  width,
  selectMode,
  onItemPress,
  onToggleSelect,
}: RecordCellProps<T>) {
  const { c } = useTheme();
  const picked = useIsPicked(id);
  const location = gridLocationLabel({ place, site });
  return (
    <Pressable
      onPress={() => (selectMode ? onToggleSelect(item) : onItemPress(id))}
      // In select mode the whole card is the checkbox (D29), as a row is.
      accessibilityRole={selectMode ? 'checkbox' : 'button'}
      accessibilityLabel={recordCellAccessibilityLabel({
        name,
        sub,
        place,
        site,
        quantity,
        status: pill.label,
      })}
      accessibilityState={selectMode ? { checked: picked } : undefined}
      style={({ pressed }) => [
        styles.cell,
        {
          width,
          minHeight: MIN_TARGET,
          backgroundColor: picked ? c.accentWash : c.card,
          borderColor: c.hair,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.photo}>
        <Thumb
          size={gridThumbSize({ room: width - PAD * 2 - 2, stacked })}
          icon={icon}
          imageUrl={imageUrl}
          recyclingKey={id}
        />
        {selectMode ? (
          <View style={styles.tick}>
            <CheckboxMark checked={picked} />
          </View>
        ) : null}
      </View>
      <Body size={14} color={c.ink} style={{ fontFamily: FONT.display, marginTop: 8 }}>
        {name}
      </Body>
      {sub ? (
        <Mono
          size={11}
          color={c.ink3}
          tracking={0.04}
          numberOfLines={stacked ? undefined : 1}
          style={{ marginTop: 2 }}
        >
          {sub}
        </Mono>
      ) : null}
      {location ? (
        stacked ? (
          // Largest text sizes: the place and the site each on their own
          // line, wrapping, so nothing is cut and nothing overlaps.
          <View style={{ marginTop: 2 }}>
            {place ? (
              <Mono size={11} color={c.ink2} tracking={0.04}>
                {place}
              </Mono>
            ) : null}
            {site ? (
              <Mono size={11} color={c.ink2} tracking={0.04}>
                {site}
              </Mono>
            ) : null}
          </View>
        ) : (
          <Mono size={11} color={c.ink2} tracking={0.04} numberOfLines={1} style={{ marginTop: 2 }}>
            {location}
          </Mono>
        )
      ) : null}
      <View style={styles.foot}>
        <Mono size={15} color={c.ink}>
          {quantity}
        </Mono>
        <Pill status={pill.status}>{pill.label}</Pill>
      </View>
    </Pressable>
  );
}

/** One record as a card. */
export const PhotoGridCell = React.memo(PhotoGridCellView) as typeof PhotoGridCellView;

interface GroupCellProps {
  /** Handed back to onToggleGroup: the screen's own key for this group. */
  groupKey: string;
  name: string;
  /** "3 sizes", "2 placements": the list header's own count words. */
  subtitle: string;
  /** N57: the racks the group's records sit on ("Racks A3, B1 +2"), or null. */
  places?: string | null;
  /** Largest text sizes: the racks line wraps instead of truncating. */
  stacked?: boolean;
  imageUrl: string | null;
  icon: LucideIcon;
  total: number;
  /** Set when the figures cover the loaded rows only. */
  partialTotal?: number;
  pill: StockPill | null;
  expanded: boolean;
  width: number;
  onToggleGroup: (groupKey: string) => void;
}

/** A group header as a card. It expands; it never takes a pick. */
export const GroupGridCell = React.memo(function GroupGridCell({
  groupKey,
  name,
  subtitle,
  places = null,
  stacked = false,
  imageUrl,
  icon,
  total,
  partialTotal,
  pill,
  expanded,
  width,
  onToggleGroup,
}: GroupCellProps) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={() => onToggleGroup(groupKey)}
      accessibilityRole="button"
      accessibilityLabel={groupCellAccessibilityLabel({
        expanded,
        name,
        subtitle,
        partialTotal,
        places,
      })}
      style={({ pressed }) => [
        styles.cell,
        {
          width,
          minHeight: MIN_TARGET,
          backgroundColor: c.card,
          borderColor: c.hair2,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.photo}>
        <Thumb
          size={gridThumbSize({ room: width - PAD * 2 - 2, stacked })}
          icon={icon}
          imageUrl={imageUrl}
          recyclingKey={groupKey}
        />
        <View style={styles.chevron}>
          <ChevronRight
            size={18}
            color={c.ink3}
            style={{ transform: [{ rotate: expanded ? '90deg' : '0deg' }] }}
          />
        </View>
      </View>
      <Body size={14} color={c.ink} style={{ fontFamily: FONT.display, marginTop: 8 }}>
        {name}
      </Body>
      <Mono size={11} color={c.ink3} tracking={0.04} style={{ marginTop: 2 }}>
        {subtitle}
      </Mono>
      {places ? (
        <Mono
          size={11}
          color={c.ink2}
          tracking={0.04}
          numberOfLines={stacked ? undefined : 1}
          style={{ marginTop: 2 }}
        >
          {places}
        </Mono>
      ) : null}
      <View style={styles.foot}>
        <Mono size={15} color={c.ink}>
          {total}
        </Mono>
        {pill ? <Pill status={pill.status}>{pill.label}</Pill> : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  cell: {
    borderWidth: 1,
    borderRadius: 10,
    padding: PAD,
  },
  photo: { alignItems: 'center' },
  tick: { position: 'absolute', top: 6, right: 6 },
  chevron: { position: 'absolute', top: 6, right: 6 },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
});
