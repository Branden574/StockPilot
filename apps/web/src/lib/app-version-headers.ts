/**
 * Which phone app sent a request, for COUNTING ONLY (stage 6c-1a).
 *
 * The phone app sends three headers on every API call (apps/mobile
 * src/lib/app-version-headers.ts):
 *
 *   X-App-Version   the app version of the bundle it runs ("1.4.0")
 *   X-App-Build     the native build number of the installed app ("57")
 *   X-App-Update    the id of the over-the-air update it runs, when it runs one
 *
 * The person's phone chooses these words, so the server never trusts them:
 * they are never an input to a permission, a limit, a refusal or a branch of
 * any decision. They are only written down (on the audit event of a phone
 * item photo) so that a read-only query can later count how many photos each
 * app version still sends, and tell when old builds are gone.
 *
 * Each value is kept only when it is short and made of plain characters;
 * anything else (too long, spaces, quotes, control characters, other
 * scripts) reads as null, never as an error. Nothing here throws.
 */

export interface AppVersionHeaders {
  /** The app version ("1.4.0"), or null when absent or not plain. */
  version: string | null;
  /** The native build number ("57"), or null when absent or not plain. */
  build: string | null;
  /** The over-the-air update id (a uuid), or null when absent or not plain. */
  update: string | null;
}

/** Longest value kept for each header. */
export const APP_VERSION_MAX_CHARS = 32;
export const APP_BUILD_MAX_CHARS = 32;
export const APP_UPDATE_MAX_CHARS = 64;

/** Letters, digits, dot, dash, underscore and plus: what a version, a build number and an update id use. */
const PLAIN = /^[A-Za-z0-9._+-]+$/;

/** The headers a request carries, stated structurally (a Headers, or a test's stand-in). */
export interface HeaderReader {
  get(name: string): string | null;
}

function plain(raw: string | null | undefined, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > max) return null;
  return PLAIN.test(value) ? value : null;
}

/** The three app headers of a request, each sanitised; null for anything not plain. */
export function readAppVersionHeaders(headers: HeaderReader | null | undefined): AppVersionHeaders {
  const read = (name: string): string | null => {
    try {
      return headers?.get(name) ?? null;
    } catch {
      return null;
    }
  };
  return {
    version: plain(read('x-app-version'), APP_VERSION_MAX_CHARS),
    build: plain(read('x-app-build'), APP_BUILD_MAX_CHARS),
    update: plain(read('x-app-update'), APP_UPDATE_MAX_CHARS),
  };
}
