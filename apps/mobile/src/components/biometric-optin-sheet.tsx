import { Fingerprint, ScanFace } from 'lucide-react-native';
import * as React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Body, Display, Em, Eyebrow } from '@/components/ui/text';
import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import { GLASS_SHEET_CARD, glassScrim } from '@/components/ui/glass/primitive-styles';
import { useGlass } from '@/components/ui/glass/use-glass';
import { useAuth } from '@/lib/auth-context';
import { getBiometricCapability, type BiometricCapability } from '@/lib/biometric';
import { FONT, SHADOW } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Post-sign-in opt-in sheet. Renders as a native iOS-style bottom sheet
 * with a grabber on iOS, or a Material 3 bottom sheet on Android.
 * Eyebrow + display title with a serif-italic emphasis on the biometric
 * name (Face ID / Touch ID / Fingerprint). Drawn on the per-mode palette: the
 * card, a grabber in the faint ink, an accent pip, the shared ink and
 * borderless buttons.
 */
export function BiometricOptInSheet({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) {
  const { enableBiometric } = useAuth();
  const { c, mode } = useTheme();
  const lg = useGlass();
  const [cap, setCap] = React.useState<BiometricCapability | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      try {
        const probed = await getBiometricCapability();
        if (!cancelled) setCap(probed);
      } catch {
        // A failed read is not worth interrupting anyone: answer the sheet
        // quietly (nothing drawn, no message), as the host does for its own
        // failed probe. The host then clears the offer and gives the
        // one-interruption slot back.
        if (!cancelled) onDismiss();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, onDismiss]);

  React.useEffect(() => {
    if (!visible || !cap) return;
    if (!cap.hasHardware || !cap.isEnrolled) onDismiss();
  }, [cap, onDismiss, visible]);

  if (!cap) return null;

  async function handleEnable() {
    if (busy) return;
    setBusy(true);
    await enableBiometric();
    setBusy(false);
    onDismiss();
  }

  const isFingerprint = cap.label === 'Fingerprint' || cap.label === 'Touch ID';
  const Icon = isFingerprint ? Fingerprint : ScanFace;
  const labelText = cap.label;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
      statusBarTranslucent
    >
      {/*
       * Backdrop is a SIBLING behind the sheet, never its parent. The card used
       * to be a `Pressable onPress={() => undefined}` inside the scrim
       * Pressable; a Pressable is an accessibility element by default and iOS
       * collapses everything inside it, so VoiceOver read the sheet as one label
       * and could not reach "Enable Face ID" or "Not now" on their own. See
       * add-order-items-sheet.tsx and src/lib/sheet-backdrop-guard.test.ts.
       * accessibilityViewIsModal (iOS) keeps VoiceOver inside the open sheet.
       * onAccessibilityTap makes a VoiceOver double-tap on the scrim call
       * onDismiss directly; without it iOS taps the scrim's centre, which this
       * card covers. onAccessibilityEscape: the two-finger scrub dismisses.
       */}
      <View style={styles.container} accessibilityViewIsModal onAccessibilityEscape={onDismiss}>
        <Pressable
          onPress={onDismiss}
          onAccessibilityTap={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
            // Liquid Glass: the --scrim tint (it never blurs the page).
            lg && glassScrim(lg),
          ]}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: c.card,
              paddingTop: Platform.OS === 'ios' ? 12 : 20,
              paddingBottom: Platform.OS === 'ios' ? 36 : 28,
            },
            SHADOW.sheet,
            // Liquid Glass: the glass sheet (.ios-sheet.glass-strong), 8pt in.
            lg && GLASS_SHEET_CARD,
          ]}
        >
          {lg ? <GlassSheetBackdrop /> : null}
          {Platform.OS === 'ios' ? (
            <View style={styles.grabberRow}>
              <View style={[styles.grabber, { backgroundColor: lg ? lg.ios.sep : c.ink5 }]} />
            </View>
          ) : null}

          <Eyebrow>ONE-TAP SIGN-IN</Eyebrow>
          <Display size={28} style={{ marginTop: 14, maxWidth: 320 }}>
            Use <Em>{labelText}</Em> next time?
          </Display>
          <Body muted style={{ marginTop: 12 }}>
            Unlock StockPilot faster and skip typing your password on this device. You can turn it
            off any time in{' '}
            <Body color={c.ink} style={{ fontFamily: FONT.display }}>
              Settings · Security
            </Body>
            .
          </Body>

          <View style={styles.iconWrap}>
            <Icon size={64} color={c.ink} strokeWidth={1.3} />
            <View style={[styles.pip, { backgroundColor: c.accent }]} />
          </View>

          <View style={{ gap: 10 }}>
            <Button
              block
              disabled={busy}
              onPress={handleEnable}
              leading={<Icon size={18} color={c.paper} strokeWidth={1.6} />}
            >
              Enable {labelText}
            </Button>
            <Button block variant="ghost" onPress={onDismiss}>
              Not now
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 22,
  },
  grabberRow: {
    alignItems: 'center',
    marginBottom: 18,
  },
  grabber: {
    width: 36,
    height: 5,
    borderRadius: 100,
  },
  iconWrap: {
    marginTop: 24,
    marginBottom: 18,
    paddingVertical: 20,
    alignItems: 'center',
    position: 'relative',
  },
  pip: {
    position: 'absolute',
    top: 28,
    right: '35%',
    width: 5,
    height: 5,
    borderRadius: 3,
  },
});
