import { type Href, Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as React from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AccountDisabledScreen } from '@/components/account-disabled-screen';
import { AppearanceFallbackNotice } from '@/components/appearance-fallback-notice';
import { AuthLinkLeftoverReset } from '@/components/auth-link-leftover-reset';
import { BiometricLockScreen } from '@/components/biometric-lock-screen';
import { ColdLaunchSplash } from '@/components/cold-launch-splash';
import { AppErrorBoundary } from '@/components/error-boundary';
import { MfaChallengeScreen } from '@/components/mfa-challenge-screen';
import { BiometricOfferHost } from '@/components/biometric-offer-host';
import { WhatsNew } from '@/components/onboarding/whats-new';
import { UpdatePromptHost } from '@/components/update-prompt-host';
import { clearSessionEnded, signedOutRoute } from '@/lib/account-eviction';
import { installAlertHolds } from '@/lib/alert-holds';
import { AppearanceProvider, useAppearanceReady } from '@/lib/appearance/provider';
import { AppearanceSessionBridge } from '@/lib/appearance/session-bridge';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { ColdLaunchGateProvider } from '@/lib/cold-launch-gate';
import { cycleCountSync } from '@/lib/cycle-count-sync';
import { initDb } from '@/lib/db';
import { recordInstallation } from '@/lib/install-marker';
import type { SessionLike } from '@/lib/mfa-level';
import { pruneRejected } from '@/lib/queue';
import { useHeldOrderSubmissions } from '@/lib/order-storefront/runtime';
import { initSentry, Sentry } from '@/lib/sentry';
import { palette } from '@/lib/theme';
import { useAccountGate } from '@/lib/use-account-gate';
import { useBrandFonts } from '@/lib/use-fonts';
import { useOtaUpdates } from '@/lib/use-ota-updates';
import { usePushNotifications } from '@/lib/use-push-notifications';
import { useSessionRevocation } from '@/lib/use-session-revocation';
import { useActivityBeacon } from '@/lib/use-activity-beacon';
import { useSync } from '@/lib/use-sync';
import { useTheme } from '@/lib/use-theme';

// Initialise crash reporting as early as possible (module load = before the
// first render). No-op until EXPO_PUBLIC_SENTRY_DSN is set; see src/lib/sentry.ts.
initSentry();

// Records this install in storage that goes away with the app (install-marker.ts).
// Started at module load, not awaited: it never delays a start.
void recordInstallation();

// Every native alert holds the phone update pop-up until it is answered
// (alert-holds.ts), from the first alert this JS runtime shows.
installAlertHolds();

// Flips true exactly once per JS runtime = once per COLD launch. A warm resume
// from background does NOT reload this module, so the branded splash never
// re-shows on resume — only on a true hard relaunch.
let coldLaunchHandled = false;

/**
 * How long the first paint waits for the brand fonts (CONFLICTS D24). They are
 * bundled assets and resolve in well under a second, but useBrandFonts() only
 * reports a successful load: a font that fails, or never answers, kept the
 * whole app on a blank background with no way forward. Past this the app goes
 * on in the system fonts (iOS draws an unregistered family in the system face),
 * and the brand fonts take over if they arrive later.
 */
const FONT_GATE_TIMEOUT_MS = 4000;

/**
 * True once the brand fonts are ready, or once FONT_GATE_TIMEOUT_MS has passed
 * without them, whichever comes first. The timer starts only while the fonts
 * are missing and is cleared the moment they arrive.
 */
function useFontGate(): boolean {
  const fontsReady = useBrandFonts();
  const [waitedOut, setWaitedOut] = React.useState(false);
  React.useEffect(() => {
    if (fontsReady || waitedOut) return;
    const timer = setTimeout(() => setWaitedOut(true), FONT_GATE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [fontsReady, waitedOut]);
  return fontsReady || waitedOut;
}

/** The splash's always-dark ground: the dark palette's page, in either mode. */
const SPLASH_GROUND = palette('dark').paper;

function RootLayout() {
  // Phone updates (B44): expo-updates downloads a new update in the
  // background, and the app asks before it restarts into it ("Update ready",
  // shown by UpdatePromptHost below). Nothing restarts the app by itself.
  useOtaUpdates();

  // Initialise SQLite + cycle-count sync engine once at app start so any
  // screen that calls getDb() / useSyncStatus() can assume both are
  // ready. Idempotent — initDb() short-circuits if the DB is already
  // open.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Tracks which of the two awaits below actually failed. Both used to
      // share one catch labelled "db init failed", so a pruneRejected()
      // failure — the DB itself opened fine — was misreported as a db-init
      // problem, sending anyone debugging it toward the wrong subsystem.
      let dbReady = false;
      try {
        await initDb();
        dbReady = true;
        // RETENTION for terminally rejected offline work. Those rows are kept
        // on purpose (wipeForSignOut spares them) so the operator and support
        // can still see what was never sent — but "kept" cannot mean "kept
        // forever": on a shared warehouse device they would otherwise
        // accumulate for the life of the install, carrying one user's payloads
        // past every later sign-in. Best-effort and never fatal.
        await pruneRejected();
      } catch (e) {
        console.warn(dbReady ? '[init] rejected-work prune failed' : '[init] db init failed', e);
      }
      if (!cancelled) {
        cycleCountSync.start();
      }
    })();
    return () => {
      cancelled = true;
      cycleCountSync.stop();
    };
  }, []);

  const fontsReady = useFontGate();
  // The person's appearance is read from this phone before the first paint
  // (one AsyncStorage read; on the first start of the new JS with no record
  // of its own, also the signed-in person's row), all inside the same 4 s as
  // the fonts, then the rollout's default Design (Liquid Glass under
  // 'default'), so a Classic chooser or a fixed Dark/Light Theme never shows
  // a frame of another look first. It holds only what is drawn (below), never
  // AuthProvider. Only the ready flag: the sync status never re-renders
  // RootLayout.
  const appearanceReady = useAppearanceReady();
  const { mode, c } = useTheme();

  // Cold-launch branded splash (fire-once). `isCold` is computed once; the
  // splash overlays the app, then cross-dissolves to reveal whatever RootGate
  // shows underneath (the Face-ID lock on a locked cold launch).
  const [isCold] = React.useState(() => {
    if (coldLaunchHandled) return false;
    coldLaunchHandled = true;
    return true;
  });
  const [splashVisible, setSplashVisible] = React.useState(isCold);
  const [splashActive, setSplashActive] = React.useState(isCold);

  if (!fontsReady) {
    // Hold splash-style background until the three brand fonts are
    // resolved (or the font gate gives up on them) — avoids a flash of
    // system fallback type which would shift every line of copy. On a cold
    // launch use the splash's dark paper so there's no light flash before
    // the (dark) branded splash; otherwise the page of the device's mode, so
    // a dark-mode reload is not lit up by a light frame.
    return <View style={{ flex: 1, backgroundColor: isCold ? SPLASH_GROUND : c.paper }} />;
  }

  // AuthProvider mounts here, the moment the fonts are ready, exactly as it
  // did before the appearance layer, whatever the appearance read is doing.
  // auth-js checks the stored session inside its own initialize() and
  // announces a refresh the server refused as SIGNED_OUT to the listeners
  // subscribed at that moment only; the first-start wait reads the session
  // and the row, which both wait for that initialize(), so a listener mounted
  // after the wait would miss it (and with it the sign-in routing and the
  // order caches' cleanup). Until the appearance is ready the ground is the
  // same held page as the font gate's (splashVisible is still isCold) and
  // nothing else is drawn.
  return (
    <GestureHandlerRootView
      style={{ flex: 1, backgroundColor: splashVisible ? SPLASH_GROUND : c.paper }}
    >
      <AuthProvider>
        {/* Tells the appearance who is signed in (adopt the account's choice,
            or save this phone's). Renders nothing. */}
        <AppearanceSessionBridge />
        {appearanceReady ? (
          <>
            <StatusBar style={splashVisible || mode === 'dark' ? 'light' : 'dark'} />
            <ColdLaunchGateProvider splashActive={splashActive} splashOnScreen={splashVisible}>
              <AppErrorBoundary>
                <RootGate />
              </AppErrorBoundary>
            </ColdLaunchGateProvider>
          </>
        ) : null}
      </AuthProvider>

      {appearanceReady ? (
        <>
          {/* After a crash in Liquid Glass this launch opened classic once
              (plan 5.6): say so, and offer Liquid Glass back or the classic
              design for good. Renders nothing otherwise. */}
          <AppearanceFallbackNotice />

          {/* Stacked ON TOP for a blank-frame-free crossfade: the splash fades its
              own opacity to 0, revealing RootGate (incl. the Face-ID lock) which is
              always rendered underneath. */}
          {splashVisible ? (
            <ColdLaunchSplash
              onHandoff={() => setSplashActive(false)}
              onDone={() => setSplashVisible(false)}
            />
          ) : null}
        </>
      ) : null}
    </GestureHandlerRootView>
  );
}

/**
 * The appearance (the Design, Liquid Glass or Classic, and the Theme, Light,
 * Dark or System) sits above everything RootLayout draws, so useTheme()
 * answers from the first render. It renders
 * RootLayout once and never keys it: changing the appearance re-renders the
 * tree like a device Light/Dark change, and RootLayout's mount-only effect
 * (initDb, pruneRejected, the cycle-count sync engine) and RootGate's hooks
 * (push registration, useSync, the account gate) are never restarted by it.
 */
function AppearanceRoot() {
  return (
    <AppearanceProvider>
      <RootLayout />
    </AppearanceProvider>
  );
}

// Sentry.wrap enables the native error boundary + touch/navigation context on
// the root. It is a transparent pass-through when Sentry has no DSN.
export default Sentry.wrap(AppearanceRoot);

/**
 * Whether a session that owes its second step owes it as a passkey only
 * (mfa-level.ts passkeyOnlySession). Required when asked, like the set-up
 * screen in RootGate: asked only for a session that owes its second step.
 */
function passkeyOnly(session: SessionLike): boolean {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- asked only for a session that owes its second step
  const { passkeyOnlySession } = require('@/lib/mfa-level') as typeof import('@/lib/mfa-level');
  return passkeyOnlySession(session);
}

/**
 * The policy prompt (components/policy-prompt.tsx), required when the
 * signed-in shell first draws it, like the set-up screen. Unlike the
 * set-up screen it is needed on every signed-in launch (its list read starts
 * at the shell's first draw), so this only keeps the module out of the
 * startup bundle's first evaluation; it is not off the launch path.
 */
function policyPrompt(segments: readonly string[]): React.ReactElement {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded once the signed-in shell is drawn, off the launch path
  const { PolicyPrompt } = require('@/components/policy-prompt') as typeof import('@/components/policy-prompt');
  return <PolicyPrompt segments={segments} />;
}

function RootGate() {
  const { session, loading, locked, mfaRequired, setUpHold } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const { c } = useTheme();

  // WHO THE DATA HOOKS RUN FOR (docket S43b): nobody, until the session has
  // entered its authenticator code. A session that still owes the code is a
  // password and nothing more, so push, the sync, the held order requests and
  // the "last seen" beacon below are handed no user while `mfaRequired` is
  // true, and start the moment the code is accepted. mfaRequired is worked out
  // from the session in the same render it arrives in (auth-context.tsx), so
  // there is no render in which they see a session that owes its code.
  //
  // The account gate and the session revocation listener further down keep
  // the session itself: a disabled or signed-out account must still reach a
  // phone that is sitting on the code screen.
  //
  // The same while the authenticator set-up screen holds the app
  // (`setUpHold`, set-up-hold.ts): the data hooks get nobody, and no
  // snapshot pull runs, whatever asks for one (sync.ts). The two drains keep
  // their per-row rule: rows of the held workspace wait (could-not-check
  // tries them, and a row refused for want of an authenticator stays on the
  // phone); rows of another workspace are sent as usual. Nothing queued is
  // dropped.
  const dataUser = session && !mfaRequired && !setUpHold ? session.user : null;

  // Push: no permission prompt, no registration and no tap handler at the
  // code screen. The registration also reads the session's level itself right
  // before it writes (use-push-notifications.ts registerThisDevice), which
  // covers the one caller outside this hook (push-unbind.ts, after a sign-out
  // the session survived).
  usePushNotifications(dataUser);
  useSync(dataUser);
  // Order requests held at this account's last sign-out (phone ordering
  // PO-4): checked at sign-in and on foreground, reads only.
  const seeOrders = React.useCallback(() => router.navigate('/orders' as Href), [router]);
  useHeldOrderSubmissions(dataUser?.id ?? null, seeOrders);
  // "Last seen" for the platform console (web mig 0352): foreground + navigation,
  // never a timer. Silent on every failure.
  useActivityBeacon(dataUser?.id ?? null, segments.join('/'));

  // Mounted HERE, not in DrawerContent: a user sitting on an auth-group screen,
  // a pushed card screen, a full-screen modal or the pre-drawer cold-launch
  // path had no revocation listener at all, so a force-logout simply did not
  // reach them. RootGate is the one component mounted on every screen.
  //
  // The destination also changes, deliberately: the drawer sent a
  // force-logged-out user to '/(auth)/sign-in', this sends them to the same
  // place the unauthenticated redirect below uses, so there is one exit for
  // both. signedOutRoute() picks between them — see the redirect effect.
  const onForcedSignOut = React.useCallback(() => {
    router.replace(signedOutRoute() as Href);
  }, [router]);

  const accountGate = useAccountGate({ onEvicted: onForcedSignOut });
  const revocationOptions = React.useMemo(
    () => ({ onTargeted: accountGate.onSessionRevoked }),
    [accountGate.onSessionRevoked],
  );
  useSessionRevocation(session?.user?.id ?? null, onForcedSignOut, revocationOptions);

  React.useEffect(() => {
    // A disabled account owns the screen: leave the router alone so the
    // redirect below cannot fight the disabled screen (the session-restoration
    // loop this gate exists to prevent).
    if (loading || accountGate.state === 'disabled') return;
    // The code screen has replaced the navigator (below), so there is nothing
    // to navigate: the way back from the auth group runs once the code is
    // accepted and the Stack is mounted again.
    if (session && mfaRequired) return;
    // The same for the set-up screen; the way back runs once it lets go.
    if (session && setUpHold) return;
    const inAuthGroup = segments[0] === '(auth)';
    if (!session && !inAuthGroup) {
      // WHERE depends on WHY. An ordinary signed-out launch gets the marketing
      // screen. A device whose session was REVOKED under it gets sign-in: it
      // cannot know whether it was disabled — GoTrue answers `session_not_found`
      // to anything it asks — and a password grant is the one action that can
      // still find out, because GoTrue answers `user_banned` to that. Sending
      // it to the marketing screen instead is what the end-to-end run observed,
      // and it is a dead end. signedOutRoute() is a pure, STABLE read — this
      // effect depends on `segments` and re-runs before they settle, so a
      // read-and-clear latch answered sign-in once and then overwrote it with
      // the marketing screen on the very next pass.
      //
      // Both `welcome` and `sign-in` are cast: the generated route-type union
      // only refreshes on the next expo build (stays valid afterward).
      router.replace(signedOutRoute() as Href);
    } else if (session && inAuthGroup) {
      // A session again: whatever killed the last one is history, so the next
      // ordinary sign-out gets the marketing screen back. Without this the
      // sign-in destination would be sticky for the rest of the app's life.
      clearSessionEnded();
      router.replace('/');
    }
  }, [session, loading, mfaRequired, setUpHold, segments, router, accountGate.state]);

  // The account gate outranks every other gate, and deliberately does NOT
  // require a session: a disabled user is rejected AT sign-in, so there is no
  // session to test. It also sits above the MFA gate — a disabled account must
  // not be asked for a TOTP code it can never usefully supply.
  if (!loading && accountGate.state === 'disabled') {
    return <AccountDisabledScreen />;
  }

  // A status we could NOT read ('unverified') deliberately renders NOTHING of
  // its own. It used to replace the whole app with a retry button, which meant
  // a GoTrue 5xx — an identity-server blip that says nothing about this account
  // — cut a warehouse phone off from its SQLite cache and its offline outbox,
  // the two things built to keep working without a server. The app now proceeds
  // on its cached session while useAccountGate re-probes in the background; only
  // a DEFINITIVE disabled verdict blocks, above.
  //
  // MFA gate takes precedence over the biometric lock: a fresh password
  // sign-in that owes a TOTP code must complete it before anything else.
  //
  // It does NOT wait for `loading` (docket S43b): a session that owes its
  // code is never handed the navigator, at any point of a launch or a
  // sign-in. The code screen replaces the Stack from the render the session
  // arrives in, under the splash on a cold launch.
  //
  // An account whose only second step is a passkey (every verified factor a
  // bridge, mfa-level.ts bridgeOnlyAccount) owes the same step, and the phone
  // cannot take it yet: a plain screen stands in for the code box, which no
  // code could pass. The gate is the same one. Required here, not imported
  // at the top: loaded only for such an account, never on the launch path.
  if (session && mfaRequired && passkeyOnly(session)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded only for a bridge-only account, off the launch path
    const { PasskeyOnlyNotice } = require('@/components/passkey-only-notice') as typeof import('@/components/passkey-only-notice');
    return <PasskeyOnlyNotice />;
  }
  if (session && mfaRequired) {
    return <MfaChallengeScreen />;
  }

  if (!loading && session && locked) {
    return <BiometricLockScreen />;
  }

  // Authenticator set-up owed in this workspace, or could not be checked
  // (set-up-hold.ts): the set-up screen replaces the navigator. After the
  // lock; like the code screen it does not wait for `loading`, so on a cold
  // launch it is drawn under the splash. Required here, not imported at the
  // top: it is loaded only when a hold comes up, never on the launch path.
  if (session && setUpHold) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded only for a held session, off the launch path
    const { AuthenticatorSetUpScreen } = require('@/components/authenticator-set-up-screen') as typeof import('@/components/authenticator-set-up-screen');
    return <AuthenticatorSetUpScreen state={setUpHold} />;
  }

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: c.paper },
        }}
      >
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(drawer)" />
        <Stack.Screen name="item/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="order/[id]" options={{ presentation: 'card' }} />
        {/* Place an order (phone ordering PO-4). Static routes beside
            order/[id], so /order/new never reaches it with id "new". The
            success screen is reached with router.replace from checkout and
            leaves to Orders, so the back swipe is off there. */}
        <Stack.Screen name="order/new/index" options={{ presentation: 'card' }} />
        <Stack.Screen name="order/new/browse" options={{ presentation: 'card' }} />
        <Stack.Screen name="order/new/checkout" options={{ presentation: 'card' }} />
        <Stack.Screen name="order/new/scan" options={{ presentation: 'card' }} />
        <Stack.Screen name="order/new/placed" options={{ presentation: 'card', gestureEnabled: false }} />
        {/* Manage order items (ordering visibility, 0413): a native screen,
            static beside order/[id] so /order/manage-items never reaches it
            with id "manage-items". Opened from the Orders list and from the
            storefront's top bar. */}
        <Stack.Screen name="order/manage-items" options={{ presentation: 'card' }} />
        <Stack.Screen name="scan-po/index" options={{ presentation: 'card' }} />
        <Stack.Screen name="cycle-count/scan/[id]" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen name="bundles/index" options={{ presentation: 'card' }} />
        <Stack.Screen name="bundles/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="rentals/new" options={{ presentation: 'card' }} />
        <Stack.Screen name="rentals/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="maintenance/new" options={{ presentation: 'card' }} />
        <Stack.Screen name="maintenance/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="exceptions/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="returns/[id]" options={{ presentation: 'card' }} />
        <Stack.Screen name="location/[id]" options={{ presentation: 'card' }} />
        {/* Book Order Totals: pushed over the drawer (or the Reports tab), so
            the shared Reports screen stays underneath and Back returns to it;
            the drill-down is pushed over the list, keeping its filters. */}
        <Stack.Screen name="reports/book-order-totals/index" options={{ presentation: 'card' }} />
        <Stack.Screen name="reports/book-order-totals/[itemId]" options={{ presentation: 'card' }} />
        <Stack.Screen name="schedule/new" options={{ presentation: 'card' }} />
        <Stack.Screen name="ai/chat" options={{ presentation: 'card' }} />
        <Stack.Screen name="zendesk/web" options={{ presentation: 'card' }} />
        {/* Policy sign-off (security tools part 8): policies/index and
            policies/[id] are not listed here; expo-router adds them with the
            Stack's defaults (a card pushed over whatever opened them: the
            side menu, the prompt below, a notice). */}
      </Stack>
      {/* Beside the Stack only, so it unmounts when a gate above replaces the
          Stack: it then clears a link's auth-group leftover from the root
          route (lib/link-leftover.ts, walk F3), and the Stack mounts again on
          its first screen, as with no link. A link that arrives while the
          gate is up is kept. Draws nothing. */}
      <AuthLinkLeftoverReset />
      {/* The quiet policy prompt (security tools part 8): over the Stack, never
          in its place, and only here, after every gate above (disabled
          account, passkey notice, code screen, Face ID lock, authenticator
          set-up hold), so it never comes before the sign-in checks. Not a
          lock: dismissible, and the app works under it. Required here, not
          imported at the top: off the launch path, as the set-up screen is. */}
      {session && !loading && !mfaRequired && !locked ? policyPrompt(segments) : null}
      {/* Global What's New — one mount above every authed route (drawer, tabs,
          and cold deep-links into pushed card screens). MFA/lock states early-
          return above, so this only renders in the normal authed shell. */}
      {session && !loading && !mfaRequired && !locked ? <WhatsNew /> : null}
      {/* The Face ID / Touch ID offer after a password sign-in (N116): here, not
          in the sign-in screen, which the redirect above unmounts. Draws nothing
          unless a password sign-in marked an offer. */}
      {session && !loading && !mfaRequired && !locked ? <BiometricOfferHost /> : null}
      {/* The phone update pop-up's eyes on the screen, and the launch-screen
          overlay while Restart now restarts (update-prompt-host.tsx). Only in
          the signed-in shell, like What's New: never over sign-in, MFA, the
          Face ID lock or a disabled account. */}
      {session && !loading && !mfaRequired && !locked ? (
        <UpdatePromptHost segments={segments} />
      ) : null}
    </>
  );
}
