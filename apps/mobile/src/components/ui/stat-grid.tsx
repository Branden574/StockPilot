import * as React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { statGridRows } from '@/lib/stat-grid';

/**
 * StatGrid: the stat cards two to a row (Home in Classic and in Liquid Glass,
 * Reports), as rows of two `flex: 1` cells, `gap` apart across and down.
 *
 * It was one wrapping row of percentage-basis columns (`flexBasis: '48%'`,
 * Liquid Glass '47%'). Yoga keeps a percentage flex basis it has resolved
 * until the node is dirtied, and turning an iPad dirties nothing here, so
 * after landscape and back each card kept its landscape basis, two no longer
 * fit the portrait row, and the four cards stacked in one column until the
 * next launch (docket B70). `flex: 1` is a zero POINT basis, which no width
 * can make stale: each row shares out its current width on every layout. An
 * odd last card keeps half the row, under the card above it (an empty spacer
 * takes the other half). The old wrap grew a lone last card to the full row;
 * every caller passes four cards today, so nothing on screen changes.
 */
export function StatGrid({
  gap,
  style,
  children,
}: {
  gap: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const rows = statGridRows(React.Children.toArray(children));
  return (
    <View style={[{ gap }, style]}>
      {rows.map((row, r) => (
        <View key={r} style={[styles.row, { gap }]}>
          {row.map((cell, i) => (
            <View key={i} style={styles.cell}>
              {cell}
            </View>
          ))}
          {row.length === 1 ? <View style={styles.cell} /> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
  },
  cell: {
    flex: 1,
    minWidth: 0,
  },
});
