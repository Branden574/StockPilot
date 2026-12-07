import { type Href, useRouter } from 'expo-router';
import * as React from 'react';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { Body, Display } from '@/components/ui/text';
import { tabBarFootprint } from '@/lib/appearance/tab-bar';
import { capTo } from '@/lib/theme';
import { policyPromptFootGap, policyPromptShownOn } from '@/lib/policy-view';
import { usePolicyPrompt } from '@/lib/use-policies';
import { useTheme } from '@/lib/use-theme';

/**
 * THE QUIET PROMPT AFTER SIGN-IN (security tools part 8): a card at the foot
 * of the screen when the member owes an acknowledgement in the workspace on
 * screen. "Read the policy" opens the one policy (or the list when more are
 * owed); "Hide for now" puts it away until the app is started again.
 *
 * NOT A LOCK (part-8-DESIGN.md): it is drawn OVER the app's navigator, never
 * in its place, and only the card takes touches (the rest of the screen
 * works under it). RootGate mounts it after every gate (disabled account,
 * passkey notice, code screen, Face ID lock, authenticator set-up hold:
 * app/_layout.tsx), so it never comes before the sign-in checks. It reads
 * GET /api/v1/policies once per account and workspace (use-policies.ts); a
 * 401, 403, 503 or no answer draws nothing. It never touches queued offline
 * work, the sync or any cache.
 *
 * Drawn only on the side-menu screens (policy-view.ts policyPromptShownOn),
 * never over a pushed screen (its pinned footer) or a policy screen. On a
 * screen of the bottom tab bar it sits above the bar (policyPromptFootGap).
 */
export function PolicyPrompt({ segments }: { segments: readonly string[] }) {
  const { prompt, hide } = usePolicyPrompt();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c, style } = useTheme();
  // On a screen of the bottom tab bar the card sits above the bar, so every
  // tab stays in reach while the prompt is up.
  const footGap = policyPromptFootGap(
    segments,
    tabBarFootprint({ style, os: Platform.OS, bottomInset: insets.bottom }),
    insets.bottom,
  );
  // At the largest text sizes the words scroll inside the card and the two
  // buttons stay in reach under them: the card is at most 60% of the window.
  const { height } = useWindowDimensions();
  // Only on the side-menu screens (policyPromptShownOn): never over a pushed
  // screen's pinned footer, and never on the policy screens themselves.
  const visible = prompt !== null && policyPromptShownOn(segments);
  const announced = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!visible || !prompt) return;
    const said = `${prompt.title}. ${prompt.body}`;
    if (announced.current === said) return;
    announced.current = said;
    AccessibilityInfo.announceForAccessibility(said);
  }, [visible, prompt]);

  if (!visible || !prompt) return null;
  return (
    <View pointerEvents="box-none" style={styles.layer}>
      <View pointerEvents="box-none" style={[styles.foot, { paddingBottom: footGap }]}>
        <View style={[
            styles.card,
            { backgroundColor: c.card, borderColor: c.hair2, shadowColor: '#000', maxHeight: Math.round(height * 0.6) },
          ]}>
          <ScrollView style={styles.words} contentContainerStyle={{ gap: 6 }} bounces={false}>
            {/* A 34 pt ceiling (not the 48 of other headings): at the largest
                text sizes "acknowledgement" then fits the card's width whole
                instead of breaking inside the word. The words under it stay
                uncapped and scroll. */}
            <Display size={18} accessibilityRole="header" maxFontSizeMultiplier={capTo(18, 34)} style={{ lineHeight: 23 }}>
              {prompt.title}
            </Display>
            <Body size={14.5}>{prompt.body}</Body>
          </ScrollView>
          <View style={styles.buttons}>
            <Button wrap size="sm" onPress={() => router.push(prompt.href as Href)} style={styles.button}>
              {prompt.action}
            </Button>
            <Button wrap size="sm" variant="outline" onPress={hide} style={styles.button}>
              {prompt.hide}
            </Button>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'flex-end' },
  foot: { paddingHorizontal: 12, alignItems: 'center' },
  card: {
    width: '100%',
    maxWidth: 560,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: 14,
    gap: 12,
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  words: { flexGrow: 0 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  button: { flexGrow: 1 },
});
