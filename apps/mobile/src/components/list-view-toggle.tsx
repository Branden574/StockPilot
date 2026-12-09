import * as React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Mono } from '@/components/ui/text';
import {
  LIST_VIEW_GROUP_LABEL,
  LIST_VIEW_LABELS,
  type ListViewMode,
} from '@/lib/list-view-mode';
import { useTheme } from '@/lib/use-theme';

/** A target is never smaller than 44 points at any text size. */
const MIN_TARGET = 44;

const MODES: readonly ListViewMode[] = ['list', 'grid'];

/**
 * Table / Grid (F13): two buttons, the web's words. The chosen one says it is
 * selected to VoiceOver. The list stays the default.
 */
export function ListViewToggle({
  mode,
  onChange,
}: {
  mode: ListViewMode;
  onChange: (next: ListViewMode) => void;
}) {
  const { c } = useTheme();
  return (
    <View
      accessibilityLabel={LIST_VIEW_GROUP_LABEL}
      style={[styles.wrap, { borderColor: c.hair2, backgroundColor: c.card }]}
    >
      {MODES.map((m) => {
        const on = m === mode;
        return (
          <Pressable
            key={m}
            onPress={() => {
              if (!on) onChange(m);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={LIST_VIEW_LABELS[m]}
            style={({ pressed }) => [
              styles.seg,
              { minHeight: MIN_TARGET, backgroundColor: on ? c.accentWash : 'transparent' },
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Mono size={12} color={on ? c.ink : c.ink3} tracking={0.04}>
              {LIST_VIEW_LABELS[m]}
            </Mono>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
    marginTop: 8,
  },
  seg: { paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
});
