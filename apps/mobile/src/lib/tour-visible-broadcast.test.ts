import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Start tour drew nothing and left Home ignoring every tap until a relaunch
 * (simulator walk F7 step 6, walk F6 step 1b), for a member who still had a
 * What's New to see.
 *
 * What's New waits while a tour's offer is up: it subscribes to the tour
 * lock and opens on the first notice that no tour is visible
 * (whats-new.tsx tryOpen). The tour broadcast its visibility from an effect
 * keyed on the PHASE, whose cleanup set it false. Start tour (offer ->
 * running) re-ran that effect: the cleanup said "no tour visible" for an
 * instant, What's New opened in that instant, and the tour's Modal then hid
 * itself for What's New (!whatsNewOpen) with its phase stuck on running.
 * What's New's Modal was presented while the tour's was still up and then
 * dismissed under it: neither was drawn, and the app took no taps.
 *
 * useBroadcastTourVisible (tour-targets.ts) says "not visible" only when the
 * tour really stops being on screen, or unmounts.
 */

// A small stand-in for React's passive effects, for one component: on each
// render, the effects whose deps changed run their cleanups first, then their
// bodies, in order (as React does); unmount runs every cleanup.
type Effect = { deps: unknown[] | undefined; cleanup: void | (() => void) };
const fx = vi.hoisted(() => ({
  slots: [] as Effect[],
  pending: [] as { i: number; fn: () => void | (() => void); deps: unknown[] | undefined }[],
  cursor: 0,
}));
vi.mock('react', () => ({
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    fx.pending.push({ i: fx.cursor++, fn, deps });
  },
  useState: (v: unknown) => [v, () => undefined],
  useCallback: (fn: unknown) => fn,
  useSyncExternalStore: (_s: unknown, get: () => unknown) => get(),
}));

function render(hook: () => void): void {
  fx.cursor = 0;
  fx.pending = [];
  hook();
  const changed = fx.pending.filter(({ i, deps }) => {
    const prev = fx.slots[i];
    if (!prev || !deps || !prev.deps) return true;
    return deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps![k]));
  });
  for (const { i } of changed) {
    const c = fx.slots[i]?.cleanup;
    if (typeof c === 'function') c();
  }
  for (const { i, fn, deps } of changed) fx.slots[i] = { deps, cleanup: fn() };
}

function unmount(): void {
  for (const s of fx.slots) if (typeof s?.cleanup === 'function') s.cleanup();
  fx.slots = [];
}

const React = await import('react');
const targets = await import('./tour-targets');

/** What's New while a tour is up, as whats-new.tsx waits: open on the first notice of no tour. */
function waitingWhatsNew() {
  let opened = false;
  let unsub: (() => void) | undefined;
  const tryOpen = () => {
    if (targets.isAnyTourVisible()) return;
    unsub?.();
    unsub = undefined;
    opened = true;
  };
  unsub = targets.subscribeTourVisibility(tryOpen);
  return { opened: () => opened, stop: () => unsub?.() };
}

beforeEach(() => {
  unmount();
  for (const id of ['mobile-home', 'mobile-inventory']) targets.setTourVisible(id, false);
});

describe('useBroadcastTourVisible', () => {
  it('Start tour (offer -> running) never says "no tour visible" to a waiting What\'s New', () => {
    const shown = (phase: 'idle' | 'offer' | 'running') => phase !== 'idle';
    render(() => targets.useBroadcastTourVisible('mobile-home', shown('offer')));
    expect(targets.isAnyTourVisible()).toBe(true);

    const whatsNew = waitingWhatsNew();
    render(() => targets.useBroadcastTourVisible('mobile-home', shown('running')));
    expect(whatsNew.opened()).toBe(false);
    expect(targets.isAnyTourVisible()).toBe(true);

    // Done / the X: the tour leaves the screen, and What's New has its turn.
    render(() => targets.useBroadcastTourVisible('mobile-home', shown('idle')));
    expect(targets.isAnyTourVisible()).toBe(false);
    expect(whatsNew.opened()).toBe(true);
    whatsNew.stop();
  });

  it('leaves the lock when the screen unmounts with the tour up', () => {
    render(() => targets.useBroadcastTourVisible('mobile-home', true));
    expect(targets.isAnyTourVisible()).toBe(true);
    unmount();
    expect(targets.isAnyTourVisible()).toBe(false);
  });

  it('a new tour id releases the old one and holds the new one', () => {
    render(() => targets.useBroadcastTourVisible('mobile-home', true));
    render(() => targets.useBroadcastTourVisible('mobile-inventory', true));
    expect(targets.isAnyTourVisibleExcept('mobile-inventory')).toBe(false);
    expect(targets.isAnyTourVisible()).toBe(true);
  });

  it("the old broadcast (an effect on the phase, cleared in its cleanup) opened What's New mid-tour", () => {
    // The pattern mobile-tour.tsx had, kept here as the record of the cause.
    const useOldBroadcast = (phase: string) => {
      React.useEffect(() => {
        targets.setTourVisible('mobile-home', phase !== 'idle');
        return () => targets.setTourVisible('mobile-home', false);
      }, [phase]);
    };
    render(() => useOldBroadcast('offer'));
    const whatsNew = waitingWhatsNew();
    render(() => useOldBroadcast('running'));
    expect(whatsNew.opened()).toBe(true); // the bug: opened while the tour was starting
    expect(targets.isAnyTourVisible()).toBe(true);
    whatsNew.stop();
  });
});

describe('mobile-tour.tsx wiring', () => {
  const src = readFileSync(
    path.resolve(__dirname, '../components/onboarding/mobile-tour.tsx'),
    'utf8',
  );

  it('broadcasts through useBroadcastTourVisible, keyed on whether the tour is on screen', () => {
    expect(src).toMatch(/useBroadcastTourVisible\(tour\.id, tourOnScreen\)/);
    expect(src).toMatch(/const tourOnScreen = isFocused && phase !== 'idle' && !offerHeld;/);
  });

  it('has no effect of its own that clears the lock in a cleanup', () => {
    expect(src).not.toMatch(/return \(\) => setTourVisible\(/);
    expect(src).not.toMatch(/\bsetTourVisible\b/);
  });

  it("the Modal shows on the same condition the lock is held on, and yields to What's New and the update pop-up", () => {
    expect(src).toMatch(/visible=\{tourOnScreen && !whatsNewOpen && !updatePromptOpen && !biometricOfferOpen\}/);
  });
});
