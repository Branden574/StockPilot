import * as React from 'react';
import { Image, Keyboard, StyleSheet, View } from 'react-native';

import { useAuth } from '@/lib/auth-context';
import { useColdLaunchGate } from '@/lib/cold-launch-gate';
import { RESTARTING_LABEL } from '@/lib/ota-update-prompt';
import { LAUNCH_ICON, RESTART_GROUND, RESTART_SHOWS_ICON } from '@/lib/restart-screen';
import {
  UPDATE_PROMPT_LOCK_ID,
  useAnyTourVisibleExcept,
  useWhatsNewOpen,
} from '@/lib/tour-targets';
import { updatePrompt } from '@/lib/use-ota-updates';

/** True while the software keyboard is on screen. */
function useKeyboardVisible(): boolean {
  const [visible, setVisible] = React.useState(() => Keyboard.isVisible());
  React.useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return visible;
}

/**
 * The phone update pop-up's view of the screen (B44), mounted by RootGate
 * beside What's New, only in the signed-in shell. It tells the controller
 * (use-ota-updates.ts, rules in ota-update-prompt.ts) who is signed in, which
 * route is on top, and whether the launch animation, the keyboard, What's New
 * or another interruption (a tour, a notification's notice) is up; the pop-up
 * waits for all of them. The pop-up itself is a native alert the controller
 * shows, above every sheet.
 *
 * While Restart now restarts the app it draws the installed binary's launch
 * screen over everything (restart-screen.ts: the icon on its ground, or the
 * plain ground alone), so the person never works on into a restart. Restart
 * now waits until this cover reports that it is mounted before it lets work
 * settle and restarts (B69);
 * expo-updates' reload screen then shows the same picture, and the new
 * version's own launch animation follows, once.
 */
export function UpdatePromptHost({ segments }: { segments: string[] }) {
  const { user } = useAuth();
  const { splashActive } = useColdLaunchGate();
  const whatsNewOpen = useWhatsNewOpen();
  const slotTaken = useAnyTourVisibleExcept(UPDATE_PROMPT_LOCK_ID);
  const keyboardVisible = useKeyboardVisible();
  const userId = user?.id ?? null;
  const routeKey = segments.join('/');

  React.useEffect(() => {
    updatePrompt.setScreen({
      mounted: true,
      userId,
      routeKey,
      splashActive,
      keyboardVisible,
      whatsNewOpen,
      slotTaken,
    });
  }, [userId, routeKey, splashActive, keyboardVisible, whatsNewOpen, slotTaken]);

  React.useEffect(() => () => updatePrompt.setScreen({ mounted: false }), []);

  const phase = React.useSyncExternalStore(updatePrompt.subscribe, updatePrompt.getPhase);
  if (phase !== 'restarting') return null;

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.overlay]}
      // Takes every touch, so nothing underneath can be started mid-restart.
      onStartShouldSetResponder={() => true}
      accessible
      accessibilityViewIsModal
      accessibilityLabel={RESTARTING_LABEL}
    >
      {/*
        Always mounted, in both looks: its onLoadStart is sent by the main
        thread as it mounts the cover, and Restart now waits for it, then two
        frames, before it lets work settle and restarts (B69). Where the launch
        screen is plain it is one point at no opacity, so nothing is drawn.
        A layout callback would not do: it can arrive before the mount.
      */}
      <Image
        source={LAUNCH_ICON}
        resizeMode="contain"
        style={RESTART_SHOWS_ICON ? styles.icon : styles.mountReport}
        accessibilityIgnoresInvertColors
        onLoadStart={updatePrompt.onCoverMounted}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    backgroundColor: RESTART_GROUND,
    zIndex: 1000,
    elevation: 1000,
  },
  icon: { width: '100%', height: '100%' },
  mountReport: { position: 'absolute', width: 1, height: 1, opacity: 0 },
});
