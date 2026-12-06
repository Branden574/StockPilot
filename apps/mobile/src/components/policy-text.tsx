import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Body, Display } from '@/components/ui/text';
import type { PolicyTextItem } from '@/lib/policy-view';
import { useTheme } from '@/lib/use-theme';

/**
 * ONE PIECE OF A POLICY'S WORDS (security tools part 8), drawn from core's
 * parsed blocks (policy-view.ts policyTextItems, which calls parsePolicyText
 * and nothing else) as PLAIN TEXT NODES: a heading is a Text announced as a
 * heading, a paragraph one Text whose lines are joined by line breaks, a list
 * rows of Text with a bullet glyph that is not part of the words (hidden from
 * VoiceOver, so the item reads as its own words).
 *
 * NEVER a link made from the text: no onPress, no Linking, no WebView, no
 * markdown, no data detectors (an address, a phone number or a URL in a
 * policy is characters and stays characters), no selectable text menu that
 * could open one. policy-screens-structure.test.ts holds every element here
 * to Text and View with these props only.
 *
 * Body copy is never capped (the Dynamic Type policy): the words grow with
 * the reader's text size and the rows wrap.
 */
export function PolicyTextItemView({ item }: { item: PolicyTextItem }) {
  const { c } = useTheme();
  if (item.kind === 'heading') {
    return (
      <Display size={19} accessibilityRole="header" style={styles.heading}>
        {item.text}
      </Display>
    );
  }
  if (item.kind === 'bullets') {
    return (
      <View accessibilityRole="list" style={styles.list}>
        {item.items.map((words, i) => (
          <View key={i} style={styles.bulletRow}>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.bullet, { color: c.ink3 }]}
            >
              {'•'}
            </Text>
            <Body size={15.5} style={styles.bulletWords}>
              {words}
            </Body>
          </View>
        ))}
      </View>
    );
  }
  return (
    <Body size={15.5} style={styles.paragraph}>
      {item.text}
    </Body>
  );
}

const styles = StyleSheet.create({
  heading: { lineHeight: 25, marginTop: 6 },
  paragraph: { flexShrink: 1 },
  list: { gap: 6 },
  bulletRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  bullet: { fontSize: 15.5, lineHeight: 23 },
  bulletWords: { flex: 1, minWidth: 0 },
});
