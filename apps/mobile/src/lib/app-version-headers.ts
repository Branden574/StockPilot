import Constants from 'expo-constants';

/**
 * Which app sent a request (stage 6c-1a): three headers on every call to our
 * API, so the server can COUNT how many requests (today: item photos) each app
 * version and build still sends, and tell when an old build is gone. The
 * server reads them for counting only and never decides anything on them
 * (apps/web/src/lib/app-version-headers.ts).
 *
 *   X-App-Version  the app version of the running bundle (expoConfig.version,
 *                  which is also the runtime an over-the-air update targets)
 *   X-App-Build    the native build number of the installed app (iOS
 *                  CFBundleVersion, Android versionCode), from expo-constants:
 *                  it never changes for one installed binary
 *   X-App-Update   the id of the over-the-air update running, when one is
 *                  (expo-constants' manifest2 is that update's manifest; it
 *                  is null on the store build's own bundle)
 *
 * Only expo-constants, which every build already has, so this ships by OTA
 * (expo-application is not in the binary: never import it here). A value
 * that is missing, long or not plain is left out, never sent; nothing here
 * throws. Read once: none of them changes while the app runs.
 */

const PLAIN = /^[A-Za-z0-9._+-]{1,64}$/;

function plain(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return plain(String(value));
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return PLAIN.test(v) ? v : null;
}

function read(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const c = Constants as unknown as {
      expoConfig?: { version?: unknown } | null;
      platform?: {
        ios?: { buildNumber?: unknown } | null;
        android?: { versionCode?: unknown } | null;
      } | null;
      manifest2?: { id?: unknown } | null;
    };
    const version = plain(c.expoConfig?.version);
    const build = plain(c.platform?.ios?.buildNumber) ?? plain(c.platform?.android?.versionCode);
    const update = plain(c.manifest2?.id);
    if (version) out['X-App-Version'] = version;
    if (build) out['X-App-Build'] = build;
    if (update) out['X-App-Update'] = update;
  } catch {
    // A constant that cannot be read is simply not sent.
  }
  return out;
}

let cached: Record<string, string> | null = null;

/** The app's version headers, for every request to our API. */
export function appVersionHeaders(): Record<string, string> {
  cached ??= read();
  return { ...cached };
}

/** For tests: read the constants again. */
export function resetAppVersionHeadersForTests(): void {
  cached = null;
}
