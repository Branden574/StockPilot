'use client';

import { Sparkles, X } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { useSessionUserId } from '@/components/dashboard/session-user';
import { hiddenTwinSelector, isGlassShowing } from '@/components/theme/appearance-cookie';
import { Button } from '@/components/ui/button';
import { readTourState, recordTourOutcome } from '@/lib/onboarding/tour-state-cache';
import type { TourDefinition, TourStep } from '@/lib/onboarding/types';
import { setActiveTour } from '@/lib/onboarding/tour-broadcast';
import { capture } from '@/lib/analytics';

/**
 * Spotlight tour engine (owner PRD, spec §2/§12/§16). Mount <PageTour
 * tour={…} /> on a page: on a user's FIRST visit it offers (never forces) the
 * tour via a small prompt; completion/dismissal persist server-side (mig
 * 0259) so it offers exactly once per version, and the "Tour" pill stays for
 * replays. Steps target live DOM via selectors; unrendered targets are
 * skipped (missing modules/permissions must never break a tour).
 *
 * Accessibility: card is role=dialog with focus moved in; Esc dismisses,
 * ←/→ navigate; prefers-reduced-motion drops the movement transitions.
 */

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads an external system (the media query) once on mount
    setReduced(mq.matches);
    const fn = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  return reduced;
}

/**
 * Card position for a spotlit step. Prefers below the target, then above,
 * then BESIDE it — a target as tall as the viewport (the sidebar, a full
 * table) has no room above or below, and the old logic parked the card at
 * `top: bottom-of-target + 14` = past the screen edge (owner-reported:
 * dashboard tour step 2 highlighted the sidebar with no card in sight).
 * Every branch clamps into the viewport.
 */
function cardPosition(rect: Rect | null, placement?: 'top' | 'bottom'): React.CSSProperties {
  if (!rect) return { left: '50%', top: '40%', transform: 'translate(-50%, -50%)' };
  const W = window.innerWidth;
  const H = window.innerHeight;
  const CARD_W = 380;
  const CARD_H = 250; // estimate — cards are text-sized, this bounds clamping
  const GAP = 14;
  const left = Math.max(8, Math.min(rect.left, W - CARD_W));
  const spaceBelow = H - (rect.top + rect.height);
  const spaceAbove = rect.top;
  if (placement === 'top' && spaceAbove >= CARD_H) {
    return { left, bottom: H - rect.top + GAP };
  }
  if (spaceBelow >= CARD_H) {
    return { left, top: rect.top + rect.height + GAP };
  }
  if (spaceAbove >= CARD_H) {
    return { left, bottom: H - rect.top + GAP };
  }
  // Tall target: sit beside it (right edge preferred), vertically clamped.
  const sideLeft = Math.max(8, Math.min(rect.left + rect.width + GAP, W - CARD_W));
  return { left: sideLeft, top: Math.max(16, Math.min(rect.top + 24, H - CARD_H - 16)) };
}

/**
 * A step's target: its first match inside the page (`main`), else its first
 * match anywhere. A tour explains the page it runs on, but the shell's sidebar
 * and top bar come before `main` in the document, so the first match alone
 * can be a shell control: the Navigation tour's "eye toggle" step
 * (`button[aria-label^="Hide "]`) used to spotlight the top bar's "Hide
 * sidebar" instead of the editor's eye toggles. A selector that matches only
 * outside the page (`#dashboard-sidebar …`) still finds its one match.
 *
 * Appearance twins (Liquid Glass): a page can hold two copies of a target,
 * one of them hidden by styles/liquid-glass/visibility.css, and a hidden twin
 * has no box to spotlight. So the twin the page is not showing is skipped,
 * with everything inside it: a [data-glass-only] element in Classic (Classic
 * under the default rollout carries the Reports hub's glass links before its
 * Classic tiles, REPORTS_TOUR's `main a[href^="/dashboard/reports/"]`), a
 * [data-classic-only] one in glass. Nothing else changes in Classic: under the
 * `off` rollout no glass-only element is rendered and <html> never shows
 * glass, so the rule above is main's exactly, and Classic under opt-in or
 * default differs from it only by the skipped glass twins
 * (page-tour.target.test.tsx; page-tour.twins.test.tsx lists the tour steps
 * that match a twin).
 *
 * In glass a drawn match comes first (an element that renders no box has no
 * client rects), then the rule above; where no match is drawn (a test DOM has
 * no layout), the first match by the rule above.
 */
export function findTarget(selector: string): Element | null {
  const glass = isGlassShowing();
  const hiddenTwin = hiddenTwinSelector(glass);
  const all = Array.from(document.querySelectorAll(selector)).filter(
    (el) => el.closest(hiddenTwin) === null,
  );
  const first = (list: Element[]) =>
    list.find((el) => el.closest('main') !== null) ?? list[0] ?? null;
  if (!glass) return first(all);
  return first(all.filter((el) => el.getClientRects().length > 0)) ?? first(all);
}

/**
 * Wait briefly for a step's target (streamed/dynamic content). Kept SHORT
 * on purpose: a permanently-absent optional target (e.g. the dismissed
 * Getting-started panel) is skipped in under a second — the owner hit a
 * 4s version of this and Next felt dead while it silently retried.
 */
async function waitForTarget(selector: string): Promise<Element | null> {
  for (let i = 0; i < 3; i++) {
    const el = findTarget(selector);
    if (el) return el;
    await new Promise((r) => setTimeout(r, 250));
  }
  return findTarget(selector);
}

export function PageTour({ tour }: { tour: TourDefinition }) {
  const [phase, setPhase] = React.useState<'idle' | 'offer' | 'running'>('idle');
  const [stepIndex, setStepIndex] = React.useState(0);
  const [rect, setRect] = React.useState<Rect | null>(null);
  const [mounted, setMounted] = React.useState(false);
  const reduced = useReducedMotion();
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const targetRef = React.useRef<Element | null>(null);
  const stepIndexRef = React.useRef(0);
  const goToSeq = React.useRef(0);
  const userId = useSessionUserId();

  // eslint-disable-next-line react-hooks/set-state-in-effect -- the portals need document: mounted after hydration
  React.useEffect(() => setMounted(true), []);

  // Offer once per version: neither completed nor dismissed at >= version.
  // The state is read once per browser session per user, not per page view
  // (lib/onboarding/tour-state-cache.ts). An unreadable state offers nothing
  // this time; it is not kept, so the next page view asks again.
  React.useEffect(() => {
    let cancelled = false;
    void readTourState(userId).then((state) => {
      if (cancelled || !state) return;
      const done = state.completed[tour.id];
      const waved = state.dismissed[tour.id];
      const seen =
        (done && (done.v ?? 0) >= tour.version) || (waved && (waved.v ?? 0) >= tour.version);
      // Never downgrade a deep-link-started tour back to an offer prompt.
      if (!seen) setPhase((p) => (p === 'idle' ? 'offer' : p));
    });
    return () => {
      cancelled = true;
    };
  }, [tour.id, tour.version, userId]);

  const finish = React.useCallback(
    (outcome: 'completed' | 'dismissed') => {
      setPhase('idle');
      setStepIndex(0);
      setRect(null);
      capture(`tour_${outcome}`, {
        tourId: tour.id,
        version: tour.version,
        exitStep: stepIndexRef.current,
      });
      void recordTourOutcome({ tourId: tour.id, version: tour.version, outcome });
    },
    [tour.id, tour.version],
  );

  // Position the spotlight for the current step; skip absent targets.
  const goTo = React.useCallback(
    async (index: number, direction: 1 | -1 = 1) => {
      const run = ++goToSeq.current; // newer navigation cancels this walk
      const steps = tour.steps;
      let i = index;
      while (i >= 0 && i < steps.length) {
        const step = steps[i]!;
        if (!step.target) {
          targetRef.current = null;
          setRect(null);
          stepIndexRef.current = i;
          setStepIndex(i);
          return;
        }
        const el = await waitForTarget(step.target);
        if (goToSeq.current !== run) return; // superseded by a newer click
        // A target with no box is not on screen (the sidebar is closed at phone
        // width): there is nothing to spotlight, so the step is skipped like an
        // absent one. findTarget keeps its rule; this reads the box measured here.
        const box = el ? el.getBoundingClientRect() : null;
        if (el && box && (box.width > 0 || box.height > 0)) {
          el.scrollIntoView({ block: 'center', behavior: 'auto' });
          targetRef.current = el;
          const r = box;
          setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
          stepIndexRef.current = i;
          setStepIndex(i);
          return;
        }
        i += direction; // optional/unrendered target — skip in travel direction
      }
      finish('completed'); // walked off the end
    },
    [tour.steps, finish],
  );

  // Deep-link start: ?tour=<id> (Help center / workflow guides) launches
  // immediately — an explicit link outranks the offer-once persistence.
  React.useEffect(() => {
    const want = new URLSearchParams(window.location.search).get('tour');
    if (want === tour.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reads an external system (the URL) once on mount
      setPhase('running');
      capture('tour_started', { tourId: tour.id, via: 'deep_link' });
      void goTo(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, [tour.id]);

  // Announce while running so tour-reactive UI (e.g. the empty-org sample
  // row on Items) can mount before its step is measured.
  React.useEffect(() => {
    if (phase === 'running') {
      setActiveTour(tour.id);
      return () => setActiveTour(null);
    }
    return undefined;
  }, [phase, tour.id]);

  // Keep the spotlight glued to its element through scroll/resize.
  React.useEffect(() => {
    if (phase !== 'running') return;
    const sync = () => {
      const el = targetRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [phase]);

  // Safety net: a running tour whose step index has no step (registry
  // edited between renders, bad persisted index) must never strand the
  // user under a dimmer with no card.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a recovery path that ends the tour once
    if (phase === 'running' && !tour.steps[stepIndex]) finish('completed');
  }, [phase, stepIndex, tour.steps, finish]);

  // Keyboard: Esc dismiss, arrows navigate. Focus the card per step.
  React.useEffect(() => {
    if (phase !== 'running') return;
    cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish('dismissed');
      if (e.key === 'ArrowRight') void goTo(stepIndex + 1, 1);
      if (e.key === 'ArrowLeft' && stepIndex > 0) void goTo(stepIndex - 1, -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, stepIndex, goTo, finish]);

  if (!mounted) return null;
  const step: TourStep | undefined = tour.steps[stepIndex];
  const transition = reduced ? 'none' : 'all 260ms ease';

  return (
    <>
      {/* Replay affordance — always available (PRD §10/§15). The ghost
          "Tour" of DESIGN-SPEC 6.21: the shared small ghost Button, so below
          sm and on coarse pointers it gets the Button's 44 px touch target
          beside the page header's 32 px actions. The quiet muted words at
          400 and the 14 px glyph are the ones the tour slot already drew. */}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setPhase('running');
          capture('tour_started', { tourId: tour.id, via: 'pill' });
          void goTo(0);
        }}
        className="text-muted-foreground shrink-0 font-normal [&_svg]:size-3.5"
        aria-label={`Start the ${tour.name} tour`}
      >
        <Sparkles strokeWidth={1.6} aria-hidden /> Tour
      </Button>

      {/* First-visit offer (never auto-launch a long tour). */}
      {phase === 'offer' &&
        createPortal(
          <div
            role="dialog"
            data-tour-open
            aria-label={`${tour.name} tour offer`}
            className="bg-card border-line-strong fixed bottom-4 right-4 z-50 w-80 max-w-[calc(100vw-32px)] rounded-lg border p-4 shadow-[0_10px_30px_rgba(0,0,0,0.25)] animate-in fade-in slide-in-from-bottom-2"
          >
            <div className="flex items-start gap-2">
              <Sparkles
                className="text-accent mt-0.5 size-4 shrink-0"
                strokeWidth={1.6}
                aria-hidden
              />
              <div className="text-[13.5px]">
                <p className="font-medium">New here? Take a quick tour.</p>
                <p className="text-muted-foreground mt-0.5 text-[12.5px]">
                  {tour.steps.length} short steps — learn what everything on this page does.
                </p>
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <Button
                size="sm"
                onClick={() => {
                  setPhase('running');
                  capture('tour_started', { tourId: tour.id, via: 'offer' });
                  void goTo(0);
                }}
              >
                Start tour
              </Button>
              <Button size="sm" variant="ghost" onClick={() => finish('dismissed')}>
                No thanks
              </Button>
            </div>
          </div>,
          document.body,
        )}

      {/* Spotlight + step card. */}
      {phase === 'running' &&
        step &&
        createPortal(
          <div className="fixed inset-0 z-[70]" data-tour-open aria-live="polite">
            {/* Dimmer with a punched-out spotlight (giant box-shadow trick). */}
            <div
              aria-hidden
              style={{
                position: 'fixed',
                top: rect ? rect.top - 6 : '50%',
                left: rect ? rect.left - 6 : '50%',
                width: rect ? rect.width + 12 : 0,
                height: rect ? rect.height + 12 : 0,
                borderRadius: 10,
                boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
                transition,
                pointerEvents: 'none',
              }}
            />
            <div
              ref={cardRef}
              role="dialog"
              aria-modal="true"
              aria-label={step.title}
              tabIndex={-1}
              className="bg-card border-line-strong fixed z-[71] w-[min(360px,calc(100vw-32px))] rounded-lg border p-4 shadow-[0_10px_30px_rgba(0,0,0,0.25)] outline-none"
              style={{ transition, ...cardPosition(rect, step.placement) }}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-[14px] font-medium">{step.title}</p>
                <button
                  type="button"
                  aria-label="Exit tour"
                  onClick={() => finish('dismissed')}
                  className="text-muted-foreground hover:text-foreground -m-1 p-1"
                >
                  <X className="size-4" />
                </button>
              </div>
              <p className="text-muted-foreground mt-1.5 text-[13.5px] leading-relaxed">
                {step.body}
              </p>
              <div className="mt-3 flex items-center gap-2">
                {/* Progress dots (PRD §12). */}
                <div className="flex flex-1 items-center gap-1" aria-hidden>
                  {tour.steps.map((_, i) => (
                    <span
                      key={i}
                      className={
                        'h-1.5 rounded-full transition-all ' +
                        (i === stepIndex ? 'bg-primary w-4' : 'w-1.5 bg-[var(--ed-line-strong)]')
                      }
                    />
                  ))}
                </div>
                {stepIndex > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => void goTo(stepIndex - 1, -1)}>
                    Back
                  </Button>
                )}
                {stepIndex < tour.steps.length - 1 ? (
                  <Button size="sm" onClick={() => void goTo(stepIndex + 1, 1)}>
                    Next
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => finish('completed')}>
                    Done
                  </Button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
