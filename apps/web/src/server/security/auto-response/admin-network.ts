import 'server-only';

import { headers } from 'next/headers';
import { after } from 'next/server';

import { clientSourceHash } from '@/lib/client-ip';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { readAdminNetworkNoteAnswer } from '@stockpilot/core';

import { callAutoResponse } from './calls';

/**
 * THE PLATFORM ADMIN'S NETWORK NOTE (design 2.5; CONTRACT 4, requirement 7).
 * Automatic response never slows a source the platform admin was seen on
 * that day: the database keeps the day's source hashes of the admin's
 * requests (platform_admin_networks), and decide and in_force read them.
 *
 * Noted ONLY from the platform console's layout, right after its full
 * platform-admin gate (requirePlatformAdmin: the allowlist, the verified
 * account and AAL2) has passed, so only a request that proved the second
 * factor is ever noted. NEVER after a sign-in with a password alone, and never
 * from a sign-in path (the design's second place to note is dropped):
 * auto-response.guard.test.ts holds that the layout is the one caller and
 * that its call follows the gate.
 *
 * At most once in 15 minutes for a source on an instance; the call runs
 * after the response (after()), so the console never waits on it. The hash
 * is 0472's daily source hash (lib/client-ip.ts); no address is kept or sent.
 * Never throws.
 */

/** A source is noted at most once in this long on an instance. */
export const ADMIN_NETWORK_NOTE_EVERY_MS = 15 * 60 * 1000;
/** The note's time limit. */
export const ADMIN_NETWORK_NOTE_TIMEOUT_MS = 3_000;
/** The most sources an instance remembers noting (the oldest go first). */
const REMEMBER_MOST = 64;

const noted = new Map<string, number>();
let lastReport = 0;

/** For this module's tests: forget what was noted. */
export function __resetAdminNetworkNoteForTests(): void {
  noted.clear();
  lastReport = 0;
}

function remember(hash: string, at: number): void {
  noted.delete(hash);
  noted.set(hash, at);
  while (noted.size > REMEMBER_MOST) {
    const oldest = noted.keys().next().value;
    if (oldest === undefined) break;
    noted.delete(oldest);
  }
}

async function note(hash: string): Promise<void> {
  let ok = false;
  try {
    const admin = createAdminClient();
    const call = await callAutoResponse(ADMIN_NETWORK_NOTE_TIMEOUT_MS, (signal) =>
      admin.rpc('platform_admin_network_note', { p_source_hash: hash }).abortSignal(signal),
    );
    ok = call.ok && readAdminNetworkNoteAnswer(call.data)?.noted === true;
  } catch {
    ok = false;
  }
  if (ok) return;
  // Not noted: the next console page tries again, and a source decision for
  // that day reads "cannot tell" until one is noted.
  noted.delete(hash);
  const now = Date.now();
  if (now - lastReport >= 60 * 60 * 1000) {
    lastReport = now;
    void reportError(new Error('The platform admin network could not be noted'), {
      tag: 'auto-response.admin-network',
      level: 'warning',
    });
  }
}

/**
 * Notes this request's source as the platform admin's, after the response.
 * Call ONLY right after requirePlatformAdmin() has returned.
 */
export async function noteAdminNetworkAfterConsoleGate(): Promise<void> {
  try {
    const hash = clientSourceHash(await headers());
    if (hash === null) return;
    const now = Date.now();
    const last = noted.get(hash);
    if (last !== undefined && now - last < ADMIN_NETWORK_NOTE_EVERY_MS) return;
    remember(hash, now);
    try {
      after(() => note(hash));
    } catch {
      // No request to run after: nothing is noted, and nothing is remembered.
      noted.delete(hash);
    }
  } catch {
    // No headers: nothing is noted.
  }
}
