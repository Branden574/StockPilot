import * as React from 'react';
import type { View } from 'react-native';

/**
 * Tour target registry (mobile spotlight v2). RN has no CSS selectors, so
 * screens explicitly register the views a tour may highlight:
 *
 *   const searchRef = useTourTarget('inventory-search');
 *   <View ref={searchRef}>…</View>
 *
 * The engine measures registered targets with measureInWindow at step time —
 * coordinates are window-global, so it works regardless of scroll position
 * or nesting. Unregistered / unmeasurable targets degrade to a plain
 * (un-spotlit) step, never an error: tours must survive any org state.
 */

const registry = new Map<string, React.RefObject<View | null>>();

export function useTourTarget(id: string): React.RefObject<View | null> {
  const ref = React.useRef<View | null>(null);
  React.useEffect(() => {
    registry.set(id, ref);
    return () => {
      // Another instance may have re-registered (list re-mounts) — only
      // delete if we still own the slot.
      if (registry.get(id) === ref) registry.delete(id);
    };
  }, [id]);
  return ref;
}

export interface TargetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function measureTarget(id: string): Promise<TargetRect | null> {
  return new Promise((resolve) => {
    const node = registry.get(id)?.current;
    if (!node) {
      resolve(null);
      return;
    }
    // measureInWindow never rejects; guard with a timeout in case the view
    // is unmounted mid-measure (callback then simply never fires).
    const timer = setTimeout(() => resolve(null), 300);
    node.measureInWindow((x, y, width, height) => {
      clearTimeout(timer);
      // Zero-size = not laid out (display:none equivalents); treat as absent.
      if (!width || !height || !Number.isFinite(x) || !Number.isFinite(y)) {
        resolve(null);
      } else {
        resolve({ x, y, width, height });
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* Tour-active broadcast: screens subscribe so they can adapt while a  */
/* tour runs (e.g. render a labeled SAMPLE row when the list is empty  */
/* so the "tap an item" step has something real to highlight).         */
/* ------------------------------------------------------------------ */

const activeListeners = new Set<(id: string | null) => void>();
let activeTourId: string | null = null;

export function setActiveTour(id: string | null): void {
  activeTourId = id;
  activeListeners.forEach((fn) => fn(id));
}

export function useTourActive(tourId: string): boolean {
  const [active, setActive] = React.useState(activeTourId === tourId);
  React.useEffect(() => {
    const fn = (id: string | null) => setActive(id === tourId);
    activeListeners.add(fn);
    fn(activeTourId);
    return () => {
      activeListeners.delete(fn);
    };
  }, [tourId]);
  return active;
}

/* ------------------------------------------------------------------ */
/* Tour-VISIBILITY broadcast — the mobile analog of web's              */
/* document.querySelector('[data-tour-open]'). Covers BOTH the OFFER   */
/* and RUNNING phases (setActiveTour above only fires while a tour is  */
/* RUNNING), so a global What's New can defer while ANY tour Modal is  */
/* on screen: one interruption at a time (PRD §15).                    */
/* ------------------------------------------------------------------ */

const visibleTours = new Set<string>();
const visibilityListeners = new Set<() => void>();

export function setTourVisible(id: string, visible: boolean): void {
  const had = visibleTours.has(id);
  if (had === visible) return; // no state change → no notify
  if (visible) visibleTours.add(id);
  else visibleTours.delete(id);
  visibilityListeners.forEach((fn) => fn());
}

/**
 * A tour's broadcast of `shown` (its Modal on screen, offer or running) into
 * the lock. It says "not visible" only when the tour really leaves the screen
 * or unmounts, never for an instant between two visible states: What's New
 * waits on this lock and opens on the first notice that no tour is visible.
 * An effect keyed on the phase and cleared in its cleanup said so at Start
 * tour (offer -> running); What's New opened in that instant, the tour's
 * Modal hid for it, and neither was drawn while the app took no taps
 * (simulator walk F7 step 6).
 */
export function useBroadcastTourVisible(id: string, shown: boolean): void {
  React.useEffect(() => {
    setTourVisible(id, shown);
  }, [id, shown]);
  React.useEffect(() => () => setTourVisible(id, false), [id]);
}

export function isAnyTourVisible(): boolean {
  return visibleTours.size > 0;
}

export function subscribeTourVisibility(fn: () => void): () => void {
  visibilityListeners.add(fn);
  return () => {
    visibilityListeners.delete(fn);
  };
}

/* ------------------------------------------------------------------ */
/* The phone update pop-up (ota-update-prompt.ts) is a full member of   */
/* this lock under UPDATE_PROMPT_LOCK_ID. It holds the slot while it is */
/* open and while the app restarts, so What's New (isAnyTourVisible)    */
/* and a tour's Modal (useTourVisible) wait for it, and it waits for    */
/* any other holder before it shows (isAnyTourVisibleExcept).           */
/* ------------------------------------------------------------------ */

export { UPDATE_PROMPT_LOCK_ID } from './ota-update-prompt';

/** True while any holder but `id` is in the lock (a tour's offer or run). */
export function isAnyTourVisibleExcept(id: string): boolean {
  for (const held of visibleTours) if (held !== id) return true;
  return false;
}

/** Reactive isAnyTourVisibleExcept. */
export function useAnyTourVisibleExcept(id: string): boolean {
  const read = React.useCallback(() => isAnyTourVisibleExcept(id), [id]);
  return React.useSyncExternalStore(subscribeTourVisibility, read);
}

/** Reactive: true while `id` holds a place in the lock. */
export function useTourVisible(id: string): boolean {
  const read = React.useCallback(() => visibleTours.has(id), [id]);
  return React.useSyncExternalStore(subscribeTourVisibility, read);
}

/* ------------------------------------------------------------------ */
/* What's New ↔ tour MUTUAL LOCK. isAnyTourVisible (above) lets What's  */
/* New defer to a tour; this lets a tour defer to What's New — so       */
/* whichever presents first holds the one interruption slot and the     */
/* other yields until it clears, in BOTH directions.                    */
/* ------------------------------------------------------------------ */

let whatsNewOpen = false;
const whatsNewListeners = new Set<(open: boolean) => void>();

export function setWhatsNewOpen(open: boolean): void {
  if (whatsNewOpen === open) return;
  whatsNewOpen = open;
  whatsNewListeners.forEach((fn) => fn(open));
}

/** Plain read of setWhatsNewOpen's value, for an effect that must see it as of now. */
export function isWhatsNewOpen(): boolean {
  return whatsNewOpen;
}

/** Reactive: true while the global What's New sheet is on screen. */
export function useWhatsNewOpen(): boolean {
  const [open, setOpen] = React.useState(whatsNewOpen);
  React.useEffect(() => {
    const fn = (o: boolean) => setOpen(o);
    whatsNewListeners.add(fn);
    fn(whatsNewOpen);
    return () => {
      whatsNewListeners.delete(fn);
    };
  }, []);
  return open;
}
