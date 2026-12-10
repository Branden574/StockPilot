import AsyncStorage from '@react-native-async-storage/async-storage';

import type { CreateControlOffer } from './screen-access';
import { liveOutboxScope } from './session-scope';
import { setUpHoldIn } from './set-up-hold';
import { supabase } from './supabase';

/**
 * Mobile onboarding state + tour registry (owner PRD §11/§13). Shares the
 * web's user_onboarding table (mig 0259, RLS owner-only) so completing a
 * tour on either platform is remembered on both. Writes go direct through
 * the user-authed supabase client — this is user-owned preference data, not
 * org-permissioned inventory (which must use the REST API).
 */

export interface MobileTourStep {
  title: string;
  body: string;
  /** Registered spotlight target (lib/tour-targets); absent/unmeasurable = plain step. */
  targetId?: string;
}

export interface MobileTourDefinition {
  id: string;
  version: number;
  name: string;
  steps: MobileTourStep[];
}

interface Entry {
  v?: number;
}

export interface MobileTourState {
  completed: Record<string, Entry | undefined>;
  dismissed: Record<string, Entry | undefined>;
}

/**
 * The saved tour state of the account the app is open for: the account the
 * snapshot pull reads for (sync.ts pullSnapshot), read from the stored
 * session. Nothing is read while that session still owes its authenticator
 * code, or while the authenticator set-up hold is up (set-up-hold.ts): the
 * app is not open then, and the tour that asked is not on screen. It reads
 * again when it mounts once the app opens.
 */
export async function getTourState(): Promise<MobileTourState> {
  // Fail open: worst case a tour is offered once more.
  return (await readTourStateForOffer()) ?? { completed: {}, dismissed: {} };
}

/**
 * The saved tour state as the tour's OFFER reads it (mobile-tour.tsx): as
 * getTourState, but null when the read failed (no connection, an error
 * answer, a throw) instead of "nothing seen". Offline, that answer offered a
 * tour the member had already finished or waved off, at every cold start
 * (simulator walk N, step 6: "The tour was offered again while offline").
 * The tour then offers nothing until a read answers, when the connection
 * comes back. Not signed in, still owing the authenticator code, or held for
 * set-up: null too, without a request (N69), so nothing is offered for an
 * account not known yet; the tour reads again once it is. The answers kept on
 * this phone for the account (keepAnswer) are merged in.
 */
export async function readTourStateForOffer(): Promise<MobileTourState | null> {
  try {
    const { userId, stepUpOwed } = await liveOutboxScope();
    // N69: an account not known yet, still owing its code or held is
    // "could not read", never "nothing seen": that answer set an offer for a
    // tour already waved off, shown once the app opened. The tour reads again
    // when the account or its gate changes (mobile-tour.tsx gateKey).
    if (!userId || stepUpOwed || setUpHoldIn(userId)) return null;
    const { data, error } = await supabase
      .from('user_onboarding')
      .select('completed_tours, dismissed_tours')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return null;
    const kept = await readKeptAnswers(userId);
    return {
      completed: mergeByVersion(
        kept.completed,
        (data?.completed_tours as MobileTourState['completed']) ?? {},
      ),
      dismissed: mergeByVersion(
        kept.dismissed,
        (data?.dismissed_tours as MobileTourState['dismissed']) ?? {},
      ),
    };
  } catch {
    return null;
  }
}

/**
 * THE ANSWER IS KEPT ON THIS PHONE TOO, PER ACCOUNT (docket N69). A tour
 * finished or waved off came back after a restart (simulator walk C,
 * 2026-12-09); the server write is best effort, so the offer no longer
 * depends on it alone. One record per account (the key names the account),
 * so another account on a shared phone is still offered its tours. Merged
 * with the saved row per tour: the higher version wins, whichever side
 * holds it (on a tie the saved row's entry is kept).
 */
/** Per tour id, keep the entry with the higher version (review of #1029). */
function mergeByVersion(
  kept: MobileTourState['completed'],
  server: MobileTourState['completed'],
): MobileTourState['completed'] {
  const out: MobileTourState['completed'] = { ...server };
  for (const [id, entry] of Object.entries(kept)) {
    const theirs = out[id];
    if (!theirs || (entry?.v ?? 0) > (theirs?.v ?? 0)) out[id] = entry;
  }
  return out;
}

export function keptTourAnswersKey(userId: string): string {
  return `stockpilot.tour-seen.${userId}.v1`;
}

async function readKeptAnswers(userId: string): Promise<MobileTourState> {
  try {
    const raw = await AsyncStorage.getItem(keptTourAnswersKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return { completed: {}, dismissed: {} };
    const p = parsed as Partial<MobileTourState>;
    return {
      completed: p.completed && typeof p.completed === 'object' ? p.completed : {},
      dismissed: p.dismissed && typeof p.dismissed === 'object' ? p.dismissed : {},
    };
  } catch {
    return { completed: {}, dismissed: {} };
  }
}

async function keepAnswer(
  userId: string,
  tourId: string,
  version: number,
  outcome: 'completed' | 'dismissed',
): Promise<void> {
  try {
    const kept = await readKeptAnswers(userId);
    kept[outcome] = { ...kept[outcome], [tourId]: { v: version } };
    await AsyncStorage.setItem(keptTourAnswersKey(userId), JSON.stringify(kept));
  } catch {
    // Best effort: the server row is still written.
  }
}

/** Whether the saved state says this tour (at this version or later) was finished or waved off. */
export function tourSeen(state: MobileTourState, tourId: string, version: number): boolean {
  const done = state.completed[tourId];
  const waved = state.dismissed[tourId];
  return Boolean((done && (done.v ?? 0) >= version) || (waved && (waved.v ?? 0) >= version));
}

/**
 * Whether the tour reads its saved state now (mobile-tour.tsx): not yet read
 * well, and not offline (isOfflineState). A read that fails leaves it unread,
 * so the next return of the connection reads again.
 */
export function tourStateReadDue(readWell: boolean, offline: boolean): boolean {
  return !readWell && !offline;
}

/**
 * Whether an OFFER is held off the screen: offline, the offer waits (its "No
 * thanks" could not be saved, recordTourOutcome needs the connection, so it
 * would be offered again). It comes back with the connection. A tour started
 * from the Tour button or a link runs offline as before.
 */
export function tourOfferHeld(phase: 'idle' | 'offer' | 'running', offline: boolean): boolean {
  return phase === 'offer' && offline;
}

/**
 * Saves a tour's outcome (mobile-tour.tsx finish) for the account the app is
 * open for, asking the same questions as readTourStateForOffer: the row is
 * read before it is written, so nothing is read or saved while the stored
 * session still owes its authenticator code, or while the authenticator
 * set-up hold is up. The navigator can be on screen while a relaunch still
 * owes the code (RootGate draws it while `loading`), so an offer answered then
 * sends nothing.
 */
export async function recordTourOutcome(
  tourId: string,
  version: number,
  outcome: 'completed' | 'dismissed',
): Promise<void> {
  try {
    const { userId, stepUpOwed } = await liveOutboxScope();
    if (!userId || stepUpOwed || setUpHoldIn(userId)) return;
    // On this phone first (N69), so a failed or slow server write cannot
    // bring the offer back.
    await keepAnswer(userId, tourId, version, outcome);
    const field = outcome === 'completed' ? 'completed_tours' : 'dismissed_tours';
    const { data: row } = await supabase
      .from('user_onboarding')
      .select('completed_tours, dismissed_tours')
      .eq('user_id', userId)
      .maybeSingle();
    const current = (row?.[field] as Record<string, unknown> | null) ?? {};
    await supabase.from('user_onboarding').upsert(
      {
        user_id: userId,
        [field]: {
          ...current,
          [tourId]: { v: version, at: new Date().toISOString(), platform: 'mobile' },
        },
      },
      { onConflict: 'user_id' },
    );
  } catch {
    // Best-effort.
  }
}

/* ------------------------------------------------------------------ */
/* Tours (ids namespaced `mobile-*` so web and mobile versions of the  */
/* same page are tracked independently — their steps differ).          */
/* ------------------------------------------------------------------ */

export const MOBILE_HOME_TOUR: MobileTourDefinition = {
  id: 'mobile-home',
  version: 1,
  name: 'app',
  steps: [
    {
      title: 'Welcome to StockPilot',
      body: 'The tabs below cover daily work — Home, Inventory, Scan, Orders. Everything else (schedule, reports, imports, settings) lives in the drawer: tap the menu icon top-left.',
    },
    {
      title: 'Scan is the fast path',
      body: 'Reads barcodes, QR codes, and ISBNs. Point it at a book cover and the AI can identify it even without a barcode.',
      targetId: 'home-scan',
    },
    {
      title: 'Stays in sync with the web',
      body: 'Same data, live. Notifications, orders, and stock changes made here show up on the web app instantly — and your tour progress is shared too.',
    },
  ],
};

export const MOBILE_INVENTORY_TOUR: MobileTourDefinition = {
  id: 'mobile-inventory',
  version: 1,
  name: 'Inventory',
  steps: [
    {
      title: 'Every item, in your pocket',
      body: 'Search by name or SKU — or tap the barcode icon to scan. Items load 50 at a time, so even huge catalogs stay fast.',
      targetId: 'inventory-search',
    },
    {
      title: 'Add from anywhere',
      body: 'The + button creates a new item in seconds — only a name is required. Everything else can come later.',
      targetId: 'inventory-add',
    },
    {
      title: 'Tap an item for everything',
      body: 'Stock levels by location, serial numbers, photos, and movement history — plus Adjust and Transfer if your role allows it.',
      targetId: 'inventory-first-row',
    },
    {
      title: 'On hand vs placed',
      body: 'An item can be on hand but not yet placed on a rack. Only placed stock can be picked for orders — use put-away (web Staging page) to place it.',
    },
  ],
};

/** The Inventory tour without its + step ("Add from anywhere"). */
const MOBILE_INVENTORY_TOUR_WITHOUT_ADD: MobileTourDefinition = {
  ...MOBILE_INVENTORY_TOUR,
  steps: MOBILE_INVENTORY_TOUR.steps.filter((s) => s.targetId !== 'inventory-add'),
};

/**
 * The Inventory tour for a member: the + step only for a member Inventory
 * shows the + to (items:create, B124); for anyone else it would point at a
 * button they do not have. The same object each time for each answer.
 */
export function inventoryTourFor(canCreateItems: boolean): MobileTourDefinition {
  return canCreateItems ? MOBILE_INVENTORY_TOUR : MOBILE_INVENTORY_TOUR_WITHOUT_ADD;
}

/**
 * The Inventory tour Inventory mounts, given the one it holds, whether the +
 * is offered (screen-access.ts createControlOffer) and whether the tour is
 * open (offered or running). None while that answer is not settled, so the
 * tour never starts, and its outcome is never recorded, for a definition
 * chosen by accident; and while the tour is open, the one it started with,
 * so its steps never change under it.
 */
export function inventoryTourToShow(
  held: MobileTourDefinition | null,
  offer: CreateControlOffer,
  tourOpen: boolean,
): MobileTourDefinition | null {
  if (tourOpen && held !== null) return held;
  if (offer === 'pending') return null;
  return inventoryTourFor(offer === 'offered');
}

export const MOBILE_ORDERS_TOUR: MobileTourDefinition = {
  id: 'mobile-orders',
  version: 1,
  name: 'Orders',
  steps: [
    {
      title: 'The queue, wherever you are',
      body: 'Orders move pending → approved → picking → packing → staged → completed. Tap one to see its lines, status, and history.',
    },
    {
      // Phone ordering PO-4. The version stays 1 on purpose: the step is
      // there when someone opens the tour, and What's New announces the
      // feature, so the tour does not launch again for everyone who finished it.
      title: 'Place an order',
      // Shown to everyone who opens the tour, + or not (desk check F6.3).
      body: 'If you can place orders, tap + to place an order request from your phone: search or browse, add items to your cart, then check out. Someone who approves orders reviews it before stock is reserved.',
      targetId: 'orders-place-order',
    },
    {
      title: 'Claim before you pick',
      body: 'Open an order and press “Claim picking” to lock it to you — that is what prevents two people picking the same order. Digital picking then walks you line by line.',
      targetId: 'orders-first-row',
    },
    {
      title: 'Fulfilled means handed over',
      body: 'Picked and staged units are not “fulfilled” yet — hand-over at pickup/delivery (with signature) is what counts units as fulfilled. Shortfalls send the order to Backordered instead of cancelling it.',
    },
  ],
};
