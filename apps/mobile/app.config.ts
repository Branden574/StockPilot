import type { ExpoConfig } from 'expo/config';

/** The version of the App Store binary built from this tree (see `version` below). */
export const STORE_VERSION = '1.5.0';

const PLAIN_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * The `version` this config resolves, and with runtimeVersion.policy
 * 'appVersion' the runtime version a phone update is published for.
 *
 * STORE_VERSION, unless OTA_LEGACY_RUNTIME names an OLDER runtime: then that
 * runtime, so `pnpm release:ota` (scripts/release-ota.sh) can publish the same
 * JavaScript a second time for the phones still on that App Store binary. Only
 * that script sets it, for that one publish. It throws, so that nothing builds
 * or publishes, when the value is empty, not three plain numbers, not older
 * than STORE_VERSION, or set in an EAS build (EAS_BUILD): a store binary
 * always carries STORE_VERSION. release-ota-legacy.test.ts pins this, and that
 * no eas.json build profile sets the name.
 */
export function resolveAppVersion(env: Record<string, string | undefined> = process.env): string {
  const legacy = env.OTA_LEGACY_RUNTIME;
  if (legacy === undefined) return STORE_VERSION;
  if (env.EAS_BUILD) {
    throw new Error('OTA_LEGACY_RUNTIME is set in an EAS build. Store builds always carry STORE_VERSION; remove it from the build environment.');
  }
  const old = PLAIN_VERSION.exec(legacy);
  const store = PLAIN_VERSION.exec(STORE_VERSION);
  if (!old || !store) {
    throw new Error(`OTA_LEGACY_RUNTIME must be a runtime version such as 1.4.0, not '${legacy}'.`);
  }
  for (let i = 1; i <= 3; i++) {
    const a = Number(old[i]);
    const b = Number(store[i]);
    if (a !== b) {
      if (a < b) return legacy;
      break;
    }
  }
  throw new Error(`OTA_LEGACY_RUNTIME ${legacy} is not older than the store version ${STORE_VERSION}.`);
}

const config: ExpoConfig = {
  name: 'StockPilot',
  slug: 'stockpilot',
  scheme: 'stockpilot',
  // ⚠️ THIS BUMP IS LOAD-BEARING — do not lower it to "re-reach" old runtimes.
  // 1.1.0 adds react-native-document-scanner-plugin (a NATIVE TurboModule; its
  // JS entry calls TurboModuleRegistry.getEnforcing at import time) + expo-print
  // for the PO "Scan Document" flow. runtimeVersion.policy is 'appVersion', so
  // keeping the old version here would let `pnpm release:ota` push this JS onto
  // existing 1.0.x binaries that DON'T contain the native module — crashing them
  // on import. With 1.1.0, OTA updates from this tree only ever land on builds
  // that actually ship the scanner. OTA hotfixes for LIVE 1.0.x users must be
  // published from a commit before this bump.
  // History: 1.0.3 = first universal (iPhone+iPad+Mac) build, LIVE on the App
  // Store; 1.0.2 added expo-document-picker; 1.0.1 added @sentry/react-native.
  //
  // 1.3.0 (2026-08-14) carries the NATIVE Outlook transport. It is the first
  // build to declare `ms-outlook` in LSApplicationQueriesSchemes below, which
  // is what lets `canOpenURL` answer truthfully — 1.2.0 and earlier return
  // false even when Outlook is installed, so those builds hand the draft to
  // the browser. That declaration is native config and CANNOT be delivered by
  // an OTA, which is the whole reason this version exists.
  //
  // 1.4.0 ADDS react-native-vision-camera + Nitro, for the hands-free size
  // gate. Frame-processor pixel access is native code, so it CANNOT ship over
  // the air — this bump is not optional. Shipping the module without it is the
  // crash-on-launch from builds #31/#32: the new binary inherits the old
  // runtime's OTA history and gets served a bundle importing a module it does
  // not contain.
  //
  // (The 1.4.0 binary that shipped, iOS build 54 from 79e126619, still holds
  // vision-camera and Nitro; the size count was reverted in #177/#178 and the
  // packages left the tree, so later 1.4.0 updates simply never load them.)
  //
  // 1.5.0 (store build prepared 2026-12-06) is the first binary since build
  // 54. What only a new binary can deliver, compared with build 54:
  //   - the plain launch screen (B150, #586): a transparent pixel on the
  //     loading animation's ground instead of the icon, and, because the
  //     restart screen follows the installed binary (src/lib/launch-look.ts),
  //     the plain restart screen too;
  //   - Liquid Glass embedded as OPT-IN (eas.json build.production.env): the
  //     JavaScript inside the binary, which runs until the first phone update
  //     arrives, offers Liquid Glass without turning it on; build 54 embeds no
  //     rollout, which the app reads as off;
  //   - the Expo SDK 57 native code at its current patches (expo 57.0.12 ->
  //     57.0.22, React Native 0.86.2 -> 0.86.3, #196/#395) and expo-glass-effect
  //     57.0.3 as a direct dependency (#486), which phones so far ran as
  //     JavaScript over the build 54 native code;
  //   - no vision-camera / Nitro pods (removed in #177, #178 and SP-105).
  // Its embedded JavaScript also carries everything already sent to 1.4.0 by
  // phone updates, the Settings > Delete my account sheet (#777) included.
  //
  // BUMPING THIS SPLITS THE OTA AUDIENCE. runtimeVersion.policy is
  // 'appVersion', so an update published from this tree reaches 1.5.0
  // installs only. Phones on the 1.4.0 binary keep receiving updates because
  // `pnpm release:ota` publishes every update twice: for 1.5.0, and for 1.4.0
  // with OTA_LEGACY_RUNTIME=1.4.0 (resolveAppVersion above), after checking
  // that this tree's native surface still matches the 1.4.0 binary
  // (scripts/ota-legacy/). Retire the 1.4.0 leg in scripts/release-ota.sh
  // once those phones have upgraded.
  version: resolveAppVersion(),
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  // `newArchEnabled` used to live here. Expo SDK 55 REMOVED it from the app
  // config schema (and from @expo/config-plugins and expo-build-properties)
  // because SDK 54 was the last release that could run the Legacy
  // Architecture at all — the New Architecture is now the only one, so the
  // flag has nothing left to switch. Do not re-add it; it is no longer a
  // valid ExpoConfig key and will fail typecheck.
  icon: './assets/icon.png',
  updates: {
    url: 'https://u.expo.dev/68235e4f-fd32-4c8c-a2b5-9f9df663e6cc',
  },
  runtimeVersion: {
    policy: 'appVersion',
  },
  // NOTE: the root-level `splash` key used to live here. Expo SDK 56 dropped it
  // from ExpoConfig AND from @expo/prebuild-config (grep the installed
  // @expo/prebuild-config@56 build output — it contains no splash handling at
  // all), so leaving it would silently produce a default white launch screen.
  // The launch screen is now set by the 'expo-splash-screen' plugin below.
  ios: {
    // Universal app: runs natively on iPhone + iPad, and on Apple-Silicon Macs
    // as a "Designed for iPad" app (enabled via a checkbox in App Store Connect
    // — no separate Mac build). NOTE: enabling iPad makes the App Store listing
    // REQUIRE iPad screenshots (13" iPad Pro) before this build can be submitted.
    supportsTablet: true,
    bundleIdentifier: 'app.stockpilot.mobile',
    // Do NOT hand-edit this for releases. eas.json `production` sets
    // `autoIncrement: true` with `cli.appVersionSource: 'remote'`, so EAS owns
    // the real build number remotely (it bumps on every production build). This
    // literal '1' is only the local/dev fallback; bumping it by hand has no
    // effect on store builds and just creates confusing drift. See
    // docs/runbooks/mobile-ota.md.
    buildNumber: '1',
    infoPlist: {
      NSCameraUsageDescription: 'StockPilot uses the camera to scan barcodes, QR codes, and documents.',
      NSPhotoLibraryUsageDescription: 'StockPilot uses your photo library to attach images to inventory items.',
      // Shown by iOS when the app first invokes LocalAuthentication
      // (Face ID specifically). Required — the app will crash on first
      // Face ID prompt without this string. Touch ID + passcode do not
      // need it but having it doesn't hurt.
      NSFaceIDUsageDescription: 'StockPilot uses Face ID to sign you in securely without re-entering your password.',
      // Declares the app does not use non-exempt encryption. Required
      // by Apple's export-compliance prompt at submit time; setting it
      // here means TestFlight/App Store builds skip the question.
      ITSAppUsesNonExemptEncryption: false,
      // Schemes this app is allowed to ASK about. Since iOS 9,
      // Linking.canOpenURL() returns false for any scheme missing from this
      // list EVEN WHEN THE APP IS INSTALLED — so without `ms-outlook` the
      // maintenance screen can never detect native Outlook and always falls
      // back to the browser (which is the bug being fixed). Declaring a
      // scheme grants no ability to open anything the user hasn't asked for;
      // it only makes the probe answer truthfully.
      // NOTE: this is NATIVE config. It reaches devices only through a NEW
      // BINARY (EAS build) — `pnpm release:ota` cannot deliver it, and on an
      // OTA-only 1.2.0 build the fallback path stays in force.
      LSApplicationQueriesSchemes: ['ms-outlook'],
    },
  },
  android: {
    package: 'app.stockpilot.mobile',
    versionCode: 1,
    adaptiveIcon: {
      foregroundImage: './assets/icon.png',
      backgroundColor: '#0a0f1f',
    },
    permissions: [
      'CAMERA',
      'READ_MEDIA_IMAGES',
    ],
  },
  plugins: [
    // sitemap:false — never ship the route-map screen (/_sitemap, also
    // linked from Unmatched Route) in production; owner flagged it as
    // unnecessary internal exposure. Honored at bundle time (getRoutesCore
    // options.sitemap !== false), so OTA delivers it.
    ['expo-router', { sitemap: false }],
    [
      'expo-camera',
      {
        cameraPermission: 'Allow StockPilot to access your camera for scanning barcodes.',
        // The app only scans barcodes / captures photos — it never records
        // audio or video. Opt out of the microphone permission so Apple
        // doesn't see a usage string for a capability we don't exercise
        // (App Store Guideline 5.1.1 — unused-permission rejection).
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      'expo-image-picker',
      {
        photosPermission: 'Allow StockPilot to access your photos for attaching to inventory items.',
      },
    ],
    // Native document scanner (iOS VisionKit / Android ML Kit) used by the PO
    // "Scan Document" attachment flow. Its config plugin writes
    // NSCameraUsageDescription — keep this string identical to the
    // ios.infoPlist one above so neither side silently wins.
    [
      'react-native-document-scanner-plugin',
      {
        cameraPermission: 'StockPilot uses the camera to scan barcodes, QR codes, and documents.',
      },
    ],
    'expo-secure-store',
    'expo-sqlite',
    // Required from Expo SDK 56 on — expo-image gained a config plugin and
    // `expo install --fix` / expo-doctor now refuse the project without it. It
    // only writes one Podfile property (`expo-image.disable-libdav1d`, left at
    // its default `false` so the bundled AV1 decoder stays linked); there is no
    // behaviour change from adding it.
    'expo-image',
    // Required from Expo SDK 57 on — expo-status-bar's config plugin is now
    // part of expo-doctor's plugin-presence check. Listed with NO props on
    // purpose: the plugin's own implementation gates every write on
    // `hidden != null` / `style != null`, so a props-less entry is a verified
    // no-op for both the iOS Info.plist and the Android styles. The status bar
    // is still driven at runtime by <StatusBar style={...} /> in
    // app/_layout.tsx; giving the plugin a `style` here would bake a
    // launch-time value into the native project and fight that.
    'expo-status-bar',
    // The launch screen: what iOS (and Android) draw from the tap until the
    // app's first frame, about half a second. It is a plain ground in exactly
    // the colour of the loading animation's ground (palette('dark').paper in
    // src/lib/theme.ts: the ground app/_layout.tsx holds while the fonts load,
    // and the one cold-launch-splash.tsx draws its grid and beam on). With the
    // two colours equal, the launch runs straight from the launch screen into
    // the animation with no logo frame and no colour step.
    //
    // The image is one fully transparent pixel drawn 1 point wide, so nothing
    // shows. It is there because the plugin writes the background colour into
    // the iOS storyboard only when an image is set; with no image the
    // storyboard keeps the template's system background (white in light mode,
    // black in dark mode). One `backgroundColor` and no `dark` entry: the same
    // colour in light and dark mode, because the animation is always dark.
    //
    // The launch screen is part of the app binary, so a change here reaches
    // phones only with a new store build, never with a phone update; the
    // restart screen follows the installed binary (src/lib/launch-look.ts).
    // That choice reads the binary's runtime version: 1.4.0 binaries show the
    // icon restart screen, and 1.5.0, the first build with this plain launch
    // screen, shows the plain one.
    // app-config.native-contract.test.ts pins the colour and the image.
    [
      'expo-splash-screen',
      {
        image: './assets/launch-clear.png',
        imageWidth: 1,
        backgroundColor: '#0c0d0a',
      },
    ],
    // Registers the native push module + adds the iOS `aps-environment`
    // entitlement. Without this plugin the build has no push entitlement,
    // so getExpoPushTokenAsync() fails on device and no token is ever
    // registered (the web then shows "No registered devices").
    'expo-notifications',
    [
      'expo-local-authentication',
      {
        // Matches the NSFaceIDUsageDescription above. The Expo plugin
        // injects this if missing; we set both explicitly so EAS/prebuild
        // doesn't surprise us if either side gets edited later.
        faceIDPermission: 'StockPilot uses Face ID to sign you in securely without re-entering your password.',
      },
    ],
    // NOTE: './plugins/with-fmt-consteval-fix.js' used to be listed here. It
    // patched the generated Podfile with FMT_USE_CONSTEVAL=0 because React
    // Native 0.79 pinned fmt 11.0.2, whose consteval format strings Xcode 16+
    // rejects. React Native fixed that upstream in 0.83.5 by bumping to fmt
    // 12.1.0 ("Build: Bump fmt to 12.1.0 to fix Xcode 26.4"), and SDK 55 ships
    // RN 0.83.10 — verified locally: node_modules/react-native/
    // third-party-podspecs/fmt.podspec declares spec.version = "12.1.0". The
    // plugin was therefore deleted along with the @expo/config-plugins
    // devDependency it needed. Do not resurrect it: it injects into the
    // Podfile's post_install block by string-matching `  end\nend\n`, so it is
    // a standing hazard every time the RN Podfile template changes shape.
    // Sentry crash/error reporting. The plugin wires the native SDK and, at
    // build time, uploads source maps when SENTRY_ORG / SENTRY_PROJECT /
    // SENTRY_AUTH_TOKEN are present (set as EAS secrets). With those unset the
    // build still succeeds — it just skips the source-map upload. The runtime
    // DSN is separate (EXPO_PUBLIC_SENTRY_DSN); see src/lib/sentry.ts.
    [
      '@sentry/react-native',
      {
        organization: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        url: 'https://sentry.io/',
      },
    ],
    // Android twin of the iOS LSApplicationQueriesSchemes entry above: adds
    // the <queries> block that lets Linking.canOpenURL see native Outlook on
    // API 30+. No ExpoConfig key exists for <queries>, hence a plugin. It
    // edits the PARSED AndroidManifest (never string-matches generated
    // files), and is idempotent. See the file header for the full rationale.
    './plugins/with-android-outlook-queries.js',
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000',
    eas: {
      projectId: '68235e4f-fd32-4c8c-a2b5-9f9df663e6cc',
    },
  },
  owner: 'branden615',
};

export default config;
