import { Fingerprint, ScanFace } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  StyleSheet,
  View,
  useAnimatedValue,
} from 'react-native';

import { AuthShell } from '@/components/auth/auth-shell';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { GlassSheetBackdrop, GlassSheetGrabber } from '@/components/ui/glass/parts';
import { GLASS_AUTH } from '@/components/ui/glass/screens/auth';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Display, Em, Eyebrow } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { useColdLaunchGate } from '@/lib/cold-launch-gate';
import { getBiometricCapability, type BiometricCapability } from '@/lib/biometric';
import { lockSentenceLead } from '@/lib/biometric-wording';
import { useProfile } from '@/lib/use-profile';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Whether iOS's Reduce Motion is on: null until the first answer, then kept
 * current while the lock is up (the setting can change in the meantime). The
 * Scan tab's finder reads it the same way.
 */
function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (active) setReduce(on);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => {
      if (active) setReduce(on);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/**
 * The subtle pulse ring behind the biometric glyph: a slow loop while Reduce
 * Motion is known to be off. With it on (and until iOS has said whether it
 * is), the ring rests, drawn still at its starting size, and nothing moves.
 * The loop stops when the setting changes and when the lock goes away (it ran
 * on after the unlock before, and ignored Reduce Motion).
 */
function useLockPulse(): Animated.Value {
  const reduceMotion = useReduceMotion();
  const pulse = useAnimatedValue(0);
  React.useEffect(() => {
    if (reduceMotion !== false) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 2400,
        easing: Easing.bezier(0.16, 1, 0.3, 1),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);
  return pulse;
}

/**
 * Full-screen biometric lock — auto-prompts on mount when the device is
 * capable, with a "Try again" button and a "Use password" escape hatch.
 * Drawn on the per-mode palette: a large line-art biometric icon with a
 * subtle pulse ring behind it (still under Reduce Motion), an accent pip, the
 * shared ink and borderless buttons.
 */
export function BiometricLockScreen() {
  const { unlock, signOutToFallback } = useAuth();
  const profile = useProfile();
  const { c } = useTheme();
  // Liquid Glass: the iOS-NotifyFlow step 2 sheet (the grabber, who is signed
  // in, the Face ID tile in the accent wash, the heading, Unlock and Use
  // password instead) over the scene; the same prompt, words and way out.
  const lg = useGlass();
  // While the cold-launch splash is still on screen, defer the Face-ID
  // auto-prompt so the system scan doesn't run BEHIND the splash. Released at
  // hand-off. False (no gate) on a warm re-lock, preserving prior behavior.
  const { splashActive } = useColdLaunchGate();
  const [busy, setBusy] = React.useState(false);
  const [cap, setCap] = React.useState<BiometricCapability | null>(null);
  const [attempted, setAttempted] = React.useState(false);
  const [failedOnce, setFailedOnce] = React.useState(false);

  // Subtle pulse ring behind the biometric glyph (resting under Reduce Motion).
  const pulse = useLockPulse();
  const pulseScale = pulse.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.92, 1.18, 1.18] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.9, 0, 0] });

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const probed = await getBiometricCapability();
      if (!cancelled) setCap(probed);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const tryUnlock = React.useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setAttempted(true);
    try {
      const outcome = await unlock();
      // N68: the system sheet's own "Use password instead" takes this screen's
      // button of that name. Before, it read as a failed check. Unlock stays
      // disabled until the sign-out has answered.
      if (outcome === 'use_password') {
        await signOutToFallback();
        return;
      }
      if (outcome !== 'unlocked') setFailedOnce(true);
    } finally {
      setBusy(false);
    }
  }, [busy, unlock, signOutToFallback]);

  React.useEffect(() => {
    if (splashActive) return; // wait for the cold-launch splash to hand off
    if (!cap) return;
    if (!cap.hasHardware || !cap.isEnrolled) return;
    if (attempted) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- biometric auto-prompt: the sync busy/attempted sets latch the one-shot OS Face-ID prompt (the external system this effect drives); the unlock verdict lands post-await
    void tryUnlock();
  }, [cap, attempted, tryUnlock, splashActive]);

  const isFingerprint = cap?.label === 'Fingerprint' || cap?.label === 'Touch ID';
  const Icon = isFingerprint ? Fingerprint : ScanFace;
  const labelText = cap?.label ?? 'Biometric';

  return (
    <AuthShell contentStyle={lg ? GLASS_AUTH.lockSheet : undefined}>
      {lg ? <GlassSheetBackdrop /> : null}
      {lg ? <GlassSheetGrabber /> : null}
      <View style={lg ? { alignItems: 'center' } : { marginTop: 18 }}>
        <Eyebrow>UNLOCK STOCKPILOT</Eyebrow>
      </View>

      <View style={[styles.center, lg && GLASS_AUTH.lockCentre]}>
        <Avatar size={56} />
        <View style={{ alignItems: 'center', gap: 4, marginTop: 16 }}>
          <Body size={14} color={c.ink3}>
            Signed in as
          </Body>
          <Body size={16} color={c.ink} style={{ fontFamily: FONT.display }}>
            {profile.email ?? 'StockPilot'}
          </Body>
        </View>

        <View
          style={[
            styles.iconWell,
            lg && GLASS_AUTH.lockWell,
            lg && { backgroundColor: lg.g.accentWash },
          ]}
        >
          {lg ? null : (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.pulseRing,
                {
                  borderColor: c.hair2,
                  transform: [{ scale: pulseScale }],
                  opacity: pulseOpacity,
                },
              ]}
            />
          )}
          {busy ? (
            <ActivityIndicator size={lg ? 'small' : 'large'} color={lg ? lg.g.accentText : c.ink} />
          ) : (
            <Icon
              size={lg ? 32 : 96}
              color={lg ? lg.g.accentText : c.ink}
              strokeWidth={lg ? 1.8 : 1.2}
            />
          )}
          {lg ? null : <View style={[styles.pip, { backgroundColor: c.accent }]} />}
        </View>

        <Display
          size={lg ? 22 : 26}
          style={
            lg
              ? [GLASS_AUTH.lockTitle, { lineHeight: 28, letterSpacing: -0.3 }]
              : { textAlign: 'center', maxWidth: 280, marginTop: 8 }
          }
          accessibilityRole={lg ? 'header' : undefined}
        >
          {failedOnce
            ? <>That didn&apos;t verify. <Em>Try again.</Em></>
            : cap && (!cap.hasHardware || !cap.isEnrolled)
              ? <>Use your <Em>password</Em> to continue.</>
              : <>{lockSentenceLead(cap?.label)} <Em>unlock.</Em></>}
        </Display>
      </View>

      <View style={[styles.footer, lg && GLASS_AUTH.lockFooter]}>
        {cap && cap.hasHardware && cap.isEnrolled ? (
          <Button
            block
            onPress={tryUnlock}
            disabled={busy}
            leading={<Icon size={18} color={c.paper} strokeWidth={1.6} />}
          >
            Unlock with {labelText}
          </Button>
        ) : null}
        {/* Liquid Glass: the board's .ios-btn.gray (iOS-NotifyFlow step 2), the outline's glass look. */}
        <Button block variant={lg ? 'outline' : 'ghost'} onPress={signOutToFallback}>
          Use password instead
        </Button>
      </View>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
  },
  iconWell: {
    width: 152,
    height: 152,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    marginTop: 12,
  },
  pulseRing: {
    position: 'absolute',
    top: 8,
    bottom: 8,
    left: 8,
    right: 8,
    borderRadius: 76,
    borderWidth: 1,
  },
  pip: {
    position: 'absolute',
    top: 12,
    right: 14,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  footer: {
    paddingBottom: 30,
    gap: 10,
  },
});
