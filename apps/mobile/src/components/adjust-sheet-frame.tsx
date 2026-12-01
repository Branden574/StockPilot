import * as React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { exceptionSheetLayout } from '@/lib/exception-sheet-layout';
import { SHADOW } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * THE FRAME OF THE ADJUST STOCK SHEETS (the item screen's and the scan tab's;
 * 2026-12). One implementation of the sheet's shape, so the two cannot drift:
 *
 *   - the sheet is never taller than the space the keyboard-avoiding wrapper
 *     leaves, below the status bar or Dynamic Island (exceptionSheetLayout,
 *     the same sizing the exception sheets use), so its heading is never under
 *     the clock and never runs off the top at the largest text sizes;
 *   - `children` (the heading, the item, the fields, the purchase order
 *     notice) scroll in one ScrollView that shrinks to the room left;
 *   - `actions` (Cancel and Confirm) sit OUTSIDE the scroll, fixed at the foot
 *     of the card, so they stay on screen however large the text or the
 *     keyboard;
 *   - the backdrop is a sibling behind the card, a button named Close; the
 *     container is modal for VoiceOver and the escape scrub closes it
 *     (sheet-a11y-structure.test.ts). Like the app's other sheets, it closes
 *     only by Cancel, the dimmed area or that gesture: there is no drag.
 *
 * The caller passes only what differs: the scrim tint, extra card style (the
 * Liquid Glass card) and the glass backdrop / grabber nodes in `top`.
 */
export function AdjustSheetFrame({
  onClose,
  scrimStyle,
  cardStyle,
  top,
  actions,
  children,
}: {
  onClose: () => void;
  scrimStyle?: StyleProp<ViewStyle>;
  cardStyle?: StyleProp<ViewStyle>;
  /** Above the scrolling body: the glass backdrop and the grabber. */
  top?: React.ReactNode;
  /** The fixed row under the scroll (Cancel, Confirm). */
  actions: React.ReactNode;
  children: React.ReactNode;
}) {
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [availableHeight, setAvailableHeight] = React.useState<number | null>(null);
  const { sheetMaxHeight } = exceptionSheetLayout({
    windowHeight: height,
    availableHeight,
    topInset: insets.top,
  });
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        onLayout={(e) => setAvailableHeight(e.nativeEvent.layout.height)}
        style={{ flex: 1, justifyContent: 'flex-end' }}
      >
        <Pressable
          onPress={onClose}
          onAccessibilityTap={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[StyleSheet.absoluteFill, scrimStyle]}
        />
        <View
          style={[
            styles.sheet,
            { backgroundColor: c.card, maxHeight: sheetMaxHeight },
            SHADOW.sheet,
            cardStyle,
          ]}
        >
          {top}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={styles.body}
          >
            {children}
          </ScrollView>
          <View style={styles.actions}>{actions}</View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingBottom: 36,
    paddingHorizontal: 22,
  },
  body: { flexShrink: 1 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 18 },
});
