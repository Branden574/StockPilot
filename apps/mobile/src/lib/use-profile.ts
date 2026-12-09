import { type User } from '@supabase/supabase-js';
import * as React from 'react';

import { accountEpoch } from './account-epoch';
import { useAuth } from './auth-context';
import { createSharedReads } from './shared-read';
import { supabase } from './supabase';

export interface Profile {
  fullName: string | null;
  avatarUrl: string | null;
  email: string | null;
  /** Two-letter initials derived from full name or email. Always uppercase. */
  initials: string;
  /**
   * The profile read for this account has answered (or a cached profile is
   * shown). False while the first read is in flight, and after one that failed
   * or timed out, so a screen can tell "no full name yet" from "no full name"
   * (Home's greeting, B71, N16).
   */
  loaded: boolean;
}

function initialsFor(name: string | null | undefined, email: string | null | undefined): string {
  const source = (name && name.trim()) || (email ? email.split('@')[0] : '');
  if (!source) return '··';
  return source
    .split(/[\s._-]+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

const cache = new Map<string, Profile>();

/**
 * Keyed by id AND email: after a verified email change the session user
 * arrives with a new address on the next token refresh, and a cache keyed by
 * id alone would keep serving the old profile (the module-level Map survives
 * refreshes; invalidateProfile has no automatic caller).
 */
function profileCacheKey(user: User): string {
  return `${user.id}:${user.email ?? ''}`;
}

/**
 * One read out at a time per account: Home's chip, the drawer, Settings and
 * the avatar mount together at sign-in, each with nothing cached, and sent
 * four identical reads (simulator walk N2, 2026-12-03). Keyed with the
 * invalidations and the account epoch too, so a screen that mounts after
 * invalidateProfile (a new avatar) or a sign-out never joins a read sent
 * before it.
 */
const profileReads = createSharedReads();
let invalidations = 0;

async function readProfile(user: User, cacheKey: string): Promise<Profile> {
  const startedAt = invalidations;
  const epochAtStart = accountEpoch();
  // user_profiles.id IS the auth.users.id (one-to-one mirror table).
  // The web app's profile loader uses the same .eq('id', userId) shape
  // — keep them in sync so avatars uploaded on web show up here.
  const { data, error } = await supabase
    .from('user_profiles')
    .select('full_name, avatar_url, email')
    .eq('id', user.id)
    .maybeSingle();
  // An answer with an error found nothing: it is not a profile with no name
  // (Home would greet "there" and the profile would be cached that way).
  if (error) throw new Error('the profile could not be read');
  const fullName =
    (data?.full_name as string | undefined) ??
    (user.user_metadata?.full_name as string | undefined) ??
    null;
  const avatarUrl = (data?.avatar_url as string | undefined) ?? null;
  const email = (data?.email as string | undefined) ?? user.email ?? null;
  const next: Profile = {
    fullName,
    avatarUrl,
    email,
    initials: initialsFor(fullName, email),
    loaded: true,
  };
  // Not cached when invalidated while it was out (it may be from before the
  // change), nor after a sign-out, another account or an eviction while it
  // was out (account-epoch.ts): that account's session is over.
  if (invalidations === startedAt && accountEpoch() === epochAtStart) cache.set(cacheKey, next);
  return next;
}

/** How long a screen waits for the profile read: React Native's fetch has no
 *  timeout of its own. */
const PROFILE_READ_TIMEOUT_MS = 15_000;

/**
 * The profile read, shared with the screens asking at the same time (keyed by
 * account, invalidations and account epoch), answered with null when it
 * fails or takes longer than PROFILE_READ_TIMEOUT_MS. The read is then let go
 * (only while it is still the one under the key), so the next screen sends a
 * new one: a read that hung at sign-in never holds the name and avatar for
 * the run. Never rejects.
 */
function readProfileBounded(user: User, cacheKey: string): Promise<Profile | null> {
  const key = `${cacheKey}\u0000${invalidations}\u0000${accountEpoch()}`;
  return new Promise((resolve) => {
    const sent = profileReads.read(key, () => readProfile(user, cacheKey));
    const timer = setTimeout(() => {
      console.warn('[profile] the profile read timed out');
      profileReads.abandon(key, sent);
      resolve(null);
    }, PROFILE_READ_TIMEOUT_MS);
    sent.then(
      (profile) => {
        clearTimeout(timer);
        resolve(profile);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The screens showing a profile that has not loaded, to be read again on request. */
const retryListeners = new Set<() => void>();

/**
 * Read again every profile that has not loaded (its read failed or timed out), once, now. A profile
 * that loaded is left alone. Home calls it when it comes into focus and when the app returns to the
 * foreground: Home stays mounted behind the other tabs, so a failed read at sign-in otherwise kept
 * the greeting without a name until the app was restarted (N48).
 */
export function retryProfileReads(): void {
  for (const retry of [...retryListeners]) retry();
}

/**
 * Fetches the user's profile (full name + avatar URL) from
 * `user_profiles` and keeps it in a small in-memory cache keyed by user
 * id. Used by Home's top-left chip, the drawer's profile footer, the
 * Settings identity card, and the biometric lock screen — so a single
 * fetch on first mount serves every consumer for the session.
 *
 * Avatar URLs come from the `user-avatars` public storage bucket and
 * already resolve to a CDN-cached image; no signing needed.
 */
export function useProfile(): Profile {
  const { user } = useAuth();
  const [profile, setProfile] = React.useState<Profile>(() => {
    // A profile an earlier screen already read is shown from the first frame.
    const cached = user ? cache.get(profileCacheKey(user)) : undefined;
    if (cached) return cached;
    return {
      fullName: (user?.user_metadata?.full_name as string | undefined) ?? null,
      avatarUrl: null,
      email: user?.email ?? null,
      initials: initialsFor(
        (user?.user_metadata?.full_name as string | undefined) ?? null,
        user?.email ?? null,
      ),
      loaded: false,
    };
  });

  React.useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- identity/cache sync: the sync sets clear on sign-out and reseed from the module-level cache; the network set is post-await. Deriving instead of storing would break the invalidateProfile contract (consumers must keep showing the last profile until a remount refetches).
      setProfile({ fullName: null, avatarUrl: null, email: null, initials: '··', loaded: false });
      return;
    }
    const cacheKey = profileCacheKey(user);
    const cached = cache.get(cacheKey);
    if (cached) {
      setProfile(cached);
      return;
    }
    let cancelled = false;
    let loadedHere = false;
    let reading = false;
    const read = () => {
      reading = true;
      void readProfileBounded(user, cacheKey).then((next) => {
        reading = false;
        if (cancelled) return;
        // A read that failed or timed out keeps what is shown, and it stays
        // "not loaded": it found nothing, which is not a profile with no name
        // (Home greets "there" only for that, N16). Home asks again on focus
        // and when the app returns (retryProfileReads, N48).
        if (next) {
          loadedHere = true;
          setProfile(next);
        }
      });
    };
    read();
    const retry = () => {
      if (cancelled || loadedHere || reading) return;
      const known = cache.get(cacheKey);
      if (known) {
        loadedHere = true;
        setProfile(known);
        return;
      }
      read();
    };
    retryListeners.add(retry);
    return () => {
      cancelled = true;
      retryListeners.delete(retry);
    };
  }, [user]);

  return profile;
}

/**
 * Force-refresh the cached profile after a user updates their avatar
 * in Settings. Components consuming useProfile will pick up the new
 * value on their next render.
 */
export function invalidateProfile(user: User | null): void {
  if (!user) return;
  invalidations += 1;
  // Every key for this user, whatever email it was cached under.
  for (const key of cache.keys()) {
    if (key.startsWith(`${user.id}:`)) cache.delete(key);
  }
}
