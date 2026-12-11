import { useNetworkState } from 'expo-network';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Sparkles, X } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  Animated,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  useAnimatedValue,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import { GLASS_DIALOG_RADIUS } from '@/components/ui/glass/screens/overlays';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Modal } from '@/components/ui/modal';
import { Body } from '@/components/ui/text';
import { BUTTON_RADIUS, buttonTone } from '@/components/ui/tones';
import { useAuth } from '@/lib/auth-context';
import { BIOMETRIC_OFFER_LOCK_ID } from '@/lib/biometric-offer';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { isOfflineState } from '@/lib/exceptions-api';
import {
  readTourStateForOffer,
  recordTourOutcome,
  tourOfferHeld,
  tourSeen,
  tourStateReadDue,
  type MobileTourDefinition,
} from '@/lib/onboarding';
import {
  measureTarget,
  setActiveTour,
  UPDATE_PROMPT_LOCK_ID,
  useBroadcastTourVisible,
  useTourVisible,
  useWhatsNewOpen,
  type TargetRect,
} from '@/lib/tour-targets';
import { FONT, TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Mobile tour v2 (owner PRD §11): one idea at a time with a real element
 * SPOTLIGHT — steps that name a registered target (lib/tour-targets) get a
 * punched-out highlight (four dim rects + ring; RN has no CSS box-shadow
 * trick) and the card flips to the TOP when the target sits in the lower
 * half so it never covers what it describes. Unregistered/unmeasurable
 * targets degrade to a plain sheet — tours must survive any org state.
 *
 * `?tour=<id>` in the route (deep link, Help center parity with web)
 * auto-starts the tour. While running, setActiveTour broadcasts so screens
 * can adapt — e.g. Inventory renders a labeled SAMPLE row when the org has
 * no items yet, so "tap an item" has something real to point at.
 *
 * State is the SAME user_onboarding row the web uses. Fade-only under
 * Reduce Motion; all controls are VoiceOver-labeled buttons.
 *
 * Drawn on the per-mode palette: the Tour pill with the stronger control
 * border inside a real 44pt frame (its margins hand the extra height back, so
 * the screens that place it lay out around the same pill), the card's Start
 * tour / Next / Done as the shared ink button and No thanks / Back as the
 * borderless one, each a 44pt target at radius 10, the X in the muted ink and
 * the resting dots in ink4.
 */
export function MobileTour({ tour }: { tour: MobileTourDefinition }) {
  const { c } = useTheme();
  // Liquid Glass (inferred: the DS popover on glass-strong): the tour's card,
  // floating or at the foot, on the overlay glass with the glass-strong fill
  // at the dialog radius; the spotlight, the steps, every word and button stay.
  const lg = useGlass();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH, fontScale } = useWindowDimensions();
  // A live text-size change left the Tour launcher's word at its old measured
  // size, cut off (the same stale measurement as docket B10, React Native's).
  // Only the launcher carries this key, so a new size remounts and measures
  // it afresh; this component, its offer and step, its started-from-a-link
  // marker and its Modal stay mounted, so a tour never restarts on a size
  // change.
  const scaleKey = fontScaleKey(fontScale);
  const params = useLocalSearchParams<{ tour?: string }>();
  // Mutual lock: if What's New grabbed the interruption slot first, keep this
  // tour's Modal hidden until it closes (we keep our phase, so we re-present).
  const whatsNewOpen = useWhatsNewOpen();
  // The same for the phone update pop-up (B44) while it is open or the app is
  // restarting: a native alert sits above any sheet, and the tour keeps its
  // phase, so it presents again once the pop-up is answered.
  const updatePromptOpen = useTourVisible(UPDATE_PROMPT_LOCK_ID);
  const biometricOfferOpen = useTourVisible(BIOMETRIC_OFFER_LOCK_ID);
  // Tab navigators keep every screen MOUNTED — without this gate all
  // screens' offers open their Modals at once and the topmost (wrong)
  // one wins. Only the focused screen may present.
  const [isFocused, setIsFocused] = React.useState(false);
  useFocusEffect(
    React.useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );
  const [phase, setPhase] = React.useState<'idle' | 'offer' | 'running'>('idle');
  const [step, setStep] = React.useState(0);
  const [rect, setRect] = React.useState<TargetRect | null>(null);
  const [reduced, setReduced] = React.useState(false);
  const fade = useAnimatedValue(0);
  const autoStarted = React.useRef(false);

  React.useEffect(() => {
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (!cancelled) setReduced(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The offer, from the saved state (lib/onboarding.ts). Never read offline,
  // and a read that fails offers nothing: offline, "could not read" offered a
  // tour already finished or waved off at every cold start (walk N, step 6).
  // Read when the connection comes back, until one read answers.
  const offline = isOfflineState(useNetworkState());
  const [stateRead, setStateRead] = React.useState(false);
  // N69: before the account is known, while its code is owed or the lock is
  // up, the read answers null and offers nothing; it is read again when any
  // of these change, so the account's own answers decide the offer.
  const { user: authUser, mfaRequired, locked } = useAuth();
  const gateKey = `${authUser?.id ?? ''}|${mfaRequired}|${locked}`;
  React.useEffect(() => {
    if (!tourStateReadDue(stateRead, offline)) return;
    let cancelled = false;
    void readTourStateForOffer().then((state) => {
      if (cancelled || state === null) return;
      setStateRead(true);
      if (!tourSeen(state, tour.id, tour.version)) setPhase((p) => (p === 'idle' ? 'offer' : p));
    });
    return () => {
      cancelled = true;
    };
  }, [tour.id, tour.version, stateRead, offline, gateKey]);
  // Offline, an offer already made waits off the screen; it comes back with
  // the connection. A tour started from the button or a link runs as before.
  const offerHeld = tourOfferHeld(phase, offline);

  // Deep-link start (?tour=<id>) — an explicit link outranks offer-once.
  React.useEffect(() => {
    if (params.tour === tour.id && !autoStarted.current) {
      autoStarted.current = true;
      Keyboard.dismiss();
      setStep(0);
      setPhase('running');
    } else if (params.tour !== tour.id) {
      autoStarted.current = false; // a fresh link may start it again
    }
  }, [params.tour, tour.id]);

  // Broadcast running state so screens can adapt (sample rows on empty orgs).
  React.useEffect(() => {
    if (phase === 'running' && isFocused) {
      setActiveTour(tour.id);
      return () => setActiveTour(null);
    }
    return undefined;
  }, [phase, tour.id, isFocused]);

  // Broadcast whether THIS tour's Modal is on screen (offer OR running) so the
  // global What's New defers while a tour is interrupting — one at a time.
  // Keyed on the answer, not the phase: Start tour (offer -> running) must not
  // release the lock for an instant, or What's New opens in that instant and
  // the tour hides for it (useBroadcastTourVisible, tour-targets.ts).
  const tourOnScreen = isFocused && phase !== 'idle' && !offerHeld;
  useBroadcastTourVisible(tour.id, tourOnScreen);

  // Measure the current step's target. A beat's delay lets tour-reactive UI
  // (e.g. the sample row) mount before we measure it.
  React.useEffect(() => {
    if (phase !== 'running') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- spotlight measurement: the sync clears stop the previous step's highlight lingering while the debounced native measureTarget runs; the measured rect itself lands async
      setRect(null);
      return;
    }
    const targetId = tour.steps[step]?.targetId;
    setRect(null); // never let the previous step's highlight linger
    if (!targetId) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void measureTarget(targetId).then((r) => {
        if (cancelled) return;
        // Off-screen (scrolled away but still mounted) measures "successfully"
        // with an out-of-window y — treat as unmeasurable or the clamp would
        // spotlight whatever sits at the screen edge.
        const visible = r && r.y + r.height > 0 && r.y < winH && r.x + r.width > 0 && r.x < winW;
        setRect(visible ? r : null);
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [phase, step, tour.steps, winW, winH]);

  React.useEffect(() => {
    if (phase === 'idle') return;
    fade.setValue(0);
    Animated.timing(fade, {
      toValue: 1,
      duration: reduced ? 0 : 180,
      useNativeDriver: true,
    }).start();
  }, [phase, step, fade, reduced]);

  const finish = (outcome: 'completed' | 'dismissed') => {
    setPhase('idle');
    setStep(0);
    setRect(null);
    void recordTourOutcome(tour.id, tour.version, outcome);
  };

  // Backdrop tap: close WITHOUT stamping — an accidental tap outside the
  // card must not mark the tour dismissed-forever. It re-offers next visit.
  const softExit = () => {
    setPhase('idle');
    setStep(0);
    setRect(null);
  };

  const current = tour.steps[step];
  const isLast = step === tour.steps.length - 1;

  // Spotlight hole (target rect + breathing room), clamped to the window.
  const PAD = 6;
  const hole = rect
    ? {
        x: Math.max(0, rect.x - PAD),
        y: Math.max(0, rect.y - PAD),
        w: Math.min(winW, rect.width + PAD * 2),
        h: rect.height + PAD * 2,
      }
    : null;
  // Card flips to the top when the target sits in the lower half —
  // never cover the thing being described.
  const cardOnTop = hole ? hole.y + hole.h / 2 > winH * 0.5 : false;

  const dim = 'rgba(0,0,0,0.45)';
  const primary = buttonTone('primary', c);
  const ghost = buttonTone('ghost', c);

  /**
   * The card may never be taller than the window. Step copy is uncapped Body
   * (§3), so past ~2x a two-sentence step is taller than the screen — and the
   * card grows from `bottom: 0` UPWARD, which pushes the head (and its X) off
   * the TOP. A tour a user cannot exit traps them in the app, so the head and
   * the actions row are pinned and only the copy between them scrolls.
   */
  const cardMaxHeight = Math.max(200, winH - insets.top - insets.bottom - 24);

  return (
    <>
      <Pressable
        key={`launcher-${scaleKey}`}
        accessibilityRole="button"
        accessibilityLabel={`Start the ${tour.name} tour`}
        onPress={() => {
          Keyboard.dismiss();
          setStep(0);
          setPhase('running');
        }}
        style={({ pressed }) => [
          styles.pillFrame,
          { marginVertical: tourPillFrameMargin(fontScale), opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <View style={[styles.pill, { borderColor: c.hair2 }]}>
          <Sparkles size={11} color={c.ink3} />
          <Body size={TOUR_PILL_LABEL} color={c.ink3}>
            Tour
          </Body>
        </View>
      </Pressable>

      <Modal
        visible={tourOnScreen && !whatsNewOpen && !updatePromptOpen && !biometricOfferOpen}
        transparent
        statusBarTranslucent
        animationType="none"
        onRequestClose={() => finish('dismissed')}
      >
        <View style={styles.fill}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Exit tour"
            style={StyleSheet.absoluteFill}
            onPress={softExit}
            onAccessibilityTap={softExit}
          />
          {/* Dimmer: full wash, or four rects around the spotlight hole. */}
          {phase === 'running' && hole ? (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View style={[styles.dim, { backgroundColor: dim, left: 0, top: 0, width: winW, height: hole.y }]} />
              <View style={[styles.dim, { backgroundColor: dim, left: 0, top: hole.y, width: hole.x, height: hole.h }]} />
              <View style={[styles.dim, { backgroundColor: dim, left: hole.x + hole.w, top: hole.y, width: Math.max(0, winW - hole.x - hole.w), height: hole.h }]} />
              <View style={[styles.dim, { backgroundColor: dim, left: 0, top: hole.y + hole.h, width: winW, height: Math.max(0, winH - hole.y - hole.h) }]} />
              <Animated.View
                style={[
                  styles.ring,
                  {
                    left: hole.x,
                    top: hole.y,
                    width: hole.w,
                    height: hole.h,
                    borderColor: 'rgba(255,255,255,0.95)',
                    opacity: fade,
                  },
                ]}
              />
            </View>
          ) : (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.25)' }]} />
          )}

          {/* Step / offer card. Inner Pressable swallows taps so touching the
              card text doesn't exit through the backdrop Pressable. */}
          <Animated.View
            pointerEvents="box-none"
            style={[
              styles.cardSlot,
              cardOnTop
                ? { top: insets.top + 10, left: 12, right: 12 }
                : { bottom: 0, left: 0, right: 0 },
              { opacity: fade },
            ]}
          >
            {/* The escape scrub ends the tour, as the X and Android's back do. */}
            <View
              accessibilityViewIsModal
              onAccessibilityEscape={() => finish('dismissed')}
              style={[
                cardOnTop ? styles.cardFloating : styles.sheet,
                {
                  backgroundColor: c.card,
                  borderColor: c.hair,
                  paddingBottom: cardOnTop ? 16 : 16 + insets.bottom,
                  maxHeight: cardMaxHeight,
                },
                lg && {
                  backgroundColor: 'transparent',
                  borderColor: 'transparent',
                  borderRadius: GLASS_DIALOG_RADIUS,
                  borderTopLeftRadius: GLASS_DIALOG_RADIUS,
                  borderTopRightRadius: GLASS_DIALOG_RADIUS,
                  shadowOpacity: 0,
                  elevation: 0,
                },
              ]}
            >
              {lg ? <GlassSheetBackdrop radius={GLASS_DIALOG_RADIUS} /> : null}
              {phase === 'offer' ? (
                <>
                  <View style={styles.head}>
                    <Sparkles size={14} color={c.ink} />
                    {/* flex: 1 (via styles.title), or the offer headline
                        overflows the card instead of wrapping inside it. */}
                    <Body size={14} style={[styles.title, { fontFamily: FONT.displaySemi }]}>
                      New here? Take a quick tour.
                    </Body>
                  </View>
                  <ScrollView
                    style={styles.scroll}
                    bounces={false}
                    showsVerticalScrollIndicator={false}
                  >
                    <Body size={12.5} color={c.ink3} style={styles.body}>
                      {tour.steps.length} short steps — learn this screen in under a minute.
                    </Body>
                  </ScrollView>
                  <View style={styles.actions}>
                    <View style={styles.spacer} />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => finish('dismissed')}
                      style={[styles.action, { borderColor: ghost.border }]}
                    >
                      <Body
                        size={ACTION_SIZE}
                        color={ghost.fg}
                        style={styles.actionLabel}
                        maxFontSizeMultiplier={ACTION_CAP}
                      >
                        No thanks
                      </Body>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        Keyboard.dismiss();
                        setStep(0);
                        setPhase('running');
                      }}
                      style={[
                        styles.action,
                        { backgroundColor: primary.bg, borderColor: primary.border },
                      ]}
                    >
                      <Body
                        size={ACTION_SIZE}
                        color={primary.fg}
                        style={styles.actionLabel}
                        maxFontSizeMultiplier={ACTION_CAP}
                      >
                        Start tour
                      </Body>
                    </Pressable>
                  </View>
                </>
              ) : current ? (
                <>
                  <View style={styles.head}>
                    <Body size={14} style={[styles.title, { fontFamily: FONT.displaySemi }]}>
                      {current.title}
                    </Body>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Exit tour"
                      onPress={() => finish('dismissed')}
                      style={styles.closeFrame}
                    >
                      <X size={15} color={c.ink3} />
                    </Pressable>
                  </View>
                  <ScrollView
                    style={styles.scroll}
                    bounces={false}
                    showsVerticalScrollIndicator={false}
                  >
                    <Body size={13} color={c.ink3} style={styles.body}>
                      {current.body}
                    </Body>
                  </ScrollView>
                  <View style={styles.actions}>
                    <View style={styles.dots}>
                      {tour.steps.map((_, i) => (
                        <View
                          key={i}
                          style={[
                            styles.dot,
                            {
                              backgroundColor: i === step ? c.ink : c.ink4,
                              width: i === step ? 14 : 5,
                            },
                          ]}
                        />
                      ))}
                    </View>
                    {step > 0 && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setStep(step - 1)}
                        style={[styles.action, { borderColor: ghost.border }]}
                      >
                        <Body
                          size={ACTION_SIZE}
                          color={ghost.fg}
                          style={styles.actionLabel}
                          maxFontSizeMultiplier={ACTION_CAP}
                        >
                          Back
                        </Body>
                      </Pressable>
                    )}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => (isLast ? finish('completed') : setStep(step + 1))}
                      style={[
                        styles.action,
                        { backgroundColor: primary.bg, borderColor: primary.border },
                      ]}
                    >
                      <Body
                        size={ACTION_SIZE}
                        color={primary.fg}
                        style={styles.actionLabel}
                        maxFontSizeMultiplier={ACTION_CAP}
                      >
                        {isLast ? 'Done' : 'Next'}
                      </Body>
                    </Pressable>
                  </View>
                </>
              ) : null}
            </View>
          </Animated.View>
        </View>
      </Modal>
    </>
  );
}

/**
 * The tour's own buttons are chrome — Back / Next / Done / No thanks / Start
 * tour are the shared small button's 13pt label, and they are the ONLY way
 * out of a modal that covers the whole app. The step title and body stay
 * uncapped.
 */
const ACTION_SIZE = 13;
const ACTION_CAP = capTo(ACTION_SIZE, TYPE_CEILING.control);

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;
/** The Tour pill's label, in points. Body content: uncapped, as it always was. */
const TOUR_PILL_LABEL = 11;

/**
 * The vertical margin that hands the Tour pill's 44pt frame back to the
 * screen around it: the frame is the target VoiceOver outlines and a finger
 * hits (a real frame, not hitSlop, which never reaches past the pill's
 * parent), while the screens that place the pill (Home, Items, Orders) lay
 * out around the pill's own height, as before. The pill is its label's line
 * (Body draws 1.5 lines, and React Native grows the line with the text size),
 * 4pt of padding above and below and a 1pt border; once that is taller than
 * the frame the margin is 0 and the frame is the pill.
 */
function tourPillFrameMargin(fontScale: number): number {
  const scale = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const pill = TOUR_PILL_LABEL * 1.5 * scale + 2 * 4 + 2 * 1;
  return -Math.max(0, (MIN_TAP - pill) / 2);
}

const styles = StyleSheet.create({
  // minHeight / minWidth, never a fixed size: the frame is at least 44pt and
  // is the pill itself once the pill outgrows it.
  pillFrame: {
    minHeight: MIN_TAP,
    minWidth: MIN_TAP,
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  fill: { flex: 1 },
  dim: { position: 'absolute' },
  ring: {
    position: 'absolute',
    borderWidth: 2,
    borderRadius: 14,
  },
  cardSlot: { position: 'absolute' },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
  },
  cardFloating: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  // Head and actions are PINNED (flexShrink: 0) either side of the scroll
  // region, so the X and Next/Done stay on screen at every text size.
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  // The X's 44pt frame (a real target and VoiceOver outline, not hitSlop
  // around a 15pt glyph). The negative margin, (44 - 15) / 2, hands the
  // frame's extra size back, so the head lays out around a 15pt X as before.
  closeFrame: {
    minWidth: 44,
    minHeight: 44,
    margin: -14.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { flex: 1, paddingRight: 8 },
  // The only child that yields when the card hits its maxHeight.
  scroll: { flexShrink: 1 },
  // lineHeight stays PINNED at 19, deliberately. It was removed on the premise
  // that a fixed leading makes copy overlap at accessibility sizes; that is not
  // how React Native behaves — it scales lineHeight by the same effective font
  // multiplier it scales fontSize by, on both renderers. So the pinned value
  // never overlapped, and dropping it only changed the leading at DEFAULT size
  // (Body would derive 18.75 at 12.5pt and 19.5 at 13pt).
  body: { marginTop: 6, lineHeight: 19 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 14,
    flexShrink: 0,
  },
  spacer: { flex: 1 },
  dots: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  dot: { height: 5, borderRadius: 999 },
  // The shared button's look (tones.ts buttonTone, radius 10) at the iOS
  // minimum target: minHeight, not a fixed height. The borderless one keeps a
  // transparent 1pt edge so both sit on one line at one height.
  action: {
    minHeight: MIN_TAP,
    borderWidth: 1,
    borderRadius: BUTTON_RADIUS.sm,
    paddingHorizontal: 16,
    paddingVertical: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: { fontFamily: FONT.display },
});
