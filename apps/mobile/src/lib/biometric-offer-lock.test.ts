import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R1 (review of #1087): the Face ID / Touch ID sheet is a member of the app's
 * one-interruption lock. On a first password sign-in with the Home tour
 * unanswered, the sheet and the tour's offer both asked for a sheet at once;
 * iOS never drew the tour's, which kept What's New away until Home lost focus.
 *
 * This renders the real host (components/biometric-offer-host.tsx) on a small
 * hook runtime (state, effects with deps and cleanups, external stores) and
 * checks the lock in tour-targets.ts: the host opens only when the slot is
 * free, holds it until answered, and gives it up when answered or unmounted.
 */

type Slot = { kind: 'state'; v: unknown } | { kind: 'effect'; deps?: unknown[]; cleanup?: unknown };
const rt = vi.hoisted(() => ({
  slots: [] as Slot[],
  cursor: 0,
  dirty: false,
  pending: [] as { i: number; fn: () => void | (() => void); deps?: unknown[] }[],
  subs: [] as { store: unknown; fn: () => void }[],
}));

vi.mock('react', () => {
  const useState = (init: unknown) => {
    const i = rt.cursor++;
    if (!rt.slots[i])
      rt.slots[i] = {
        kind: 'state',
        v: typeof init === 'function' ? (init as () => unknown)() : init,
      };
    const slot = rt.slots[i] as { kind: 'state'; v: unknown };
    return [
      slot.v,
      (n: unknown) => {
        const next = typeof n === 'function' ? (n as (p: unknown) => unknown)(slot.v) : n;
        if (!Object.is(next, slot.v)) {
          slot.v = next;
          rt.dirty = true;
        }
      },
    ];
  };
  const useEffect = (fn: () => void | (() => void), deps?: unknown[]) => {
    const i = rt.cursor++;
    rt.pending.push({ i, fn, deps });
  };
  return {
    useState,
    useEffect,
    useCallback: (fn: unknown) => fn,
    createElement: (type: (p: unknown) => unknown, props: unknown) => type(props),
    useSyncExternalStore: (subscribe: (cb: () => void) => () => void, get: () => unknown) => {
      const i = rt.cursor++;
      if (!rt.slots[i]) {
        rt.slots[i] = { kind: 'effect' };
        rt.subs.push({ store: i, fn: () => undefined });
        subscribe(() => {
          rt.dirty = true;
        });
      }
      return get();
    },
  };
});

// The host's one JSX element: calling the sheet stand-in records its props.
vi.mock('react/jsx-runtime', () => ({
  jsx: (type: (p: unknown) => unknown, props: unknown) => type(props),
  jsxs: (type: (p: unknown) => unknown, props: unknown) => type(props),
  Fragment: null,
}));

const sheet = vi.hoisted(() => ({ visible: false, onDismiss: (() => undefined) as () => void }));
vi.mock('@/components/biometric-optin-sheet', () => ({
  BiometricOptInSheet: (p: { visible: boolean; onDismiss: () => void }) => {
    sheet.visible = p.visible;
    sheet.onDismiss = p.onDismiss;
    return null;
  },
}));
const auth = vi.hoisted(() => ({ userId: 'user-a' as string | null }));
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ session: auth.userId ? { user: { id: auth.userId } } : null }),
}));
vi.mock('@/lib/biometric', () => ({
  getBiometricCapability: async () => ({ hasHardware: true, isEnrolled: true, label: 'Face ID' }),
  isBiometricEnabledForUser: async () => false,
}));

// The phone's '@/' alias is Metro's; vitest has none, so point the two real modules at their files.
vi.mock('@/lib/biometric-offer', () => import('./biometric-offer'));
vi.mock('@/lib/tour-targets', () => import('./tour-targets'));

const { BiometricOfferHost } = await import('../components/biometric-offer-host');
const offer = await import('./biometric-offer');
const targets = await import('./tour-targets');

function renderOnce(): void {
  rt.cursor = 0;
  rt.pending = [];
  BiometricOfferHost();
  const changed = rt.pending.filter(({ i, deps }) => {
    const prev = rt.slots[i] as { deps?: unknown[] } | undefined;
    if (!prev || !('deps' in prev) || !deps || !prev.deps) return true;
    return deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps![k]));
  });
  for (const { i } of changed) {
    const c = (rt.slots[i] as { cleanup?: unknown } | undefined)?.cleanup;
    if (typeof c === 'function') c();
  }
  for (const { i, fn, deps } of changed) rt.slots[i] = { kind: 'effect', deps, cleanup: fn() };
}

/** Render until nothing changes, letting the async reads (capability, opt-in) settle. */
async function settle(): Promise<void> {
  for (let n = 0; n < 12; n++) {
    rt.dirty = false;
    renderOnce();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    if (!rt.dirty) {
      renderOnce();
      if (!rt.dirty) return;
    }
  }
}

function unmount(): void {
  for (const s of rt.slots) {
    const c = (s as { cleanup?: unknown } | undefined)?.cleanup;
    if (typeof c === 'function') c();
  }
  rt.slots = [];
}

beforeEach(() => {
  unmount();
  rt.subs = [];
  offer.clearBiometricOffer();
  targets.setTourVisible('home-tour', false);
  targets.setTourVisible('other-holder', false);
  targets.setWhatsNewOpen(false);
  auth.userId = 'user-a';
  sheet.visible = false;
});

describe('the Face ID offer host and the one-interruption lock', () => {
  it('opens when the slot is free, and holds BIOMETRIC_OFFER_LOCK_ID while open', async () => {
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(sheet.visible).toBe(true);
    expect(targets.isAnyTourVisibleExcept('someone-else')).toBe(true);
    expect(targets.isAnyTourVisibleExcept(offer.BIOMETRIC_OFFER_LOCK_ID)).toBe(false);
  });

  it("does not open while a tour's offer holds the slot, and opens once it is released", async () => {
    targets.setTourVisible('home-tour', true);
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(sheet.visible).toBe(false);
    targets.setTourVisible('home-tour', false);
    await settle();
    expect(sheet.visible).toBe(true);
  });

  it("does not open while What's New is up", async () => {
    targets.setWhatsNewOpen(true);
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(sheet.visible).toBe(false);
    targets.setWhatsNewOpen(false);
    await settle();
    expect(sheet.visible).toBe(true);
  });

  it('keeps the slot once open even if another holder asks later (held until answered)', async () => {
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(sheet.visible).toBe(true);
    targets.setTourVisible('other-holder', true);
    await settle();
    expect(sheet.visible).toBe(true);
  });

  it('gives the slot up when answered', async () => {
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(sheet.visible).toBe(true);
    sheet.onDismiss();
    await settle();
    expect(sheet.visible).toBe(false);
    expect(targets.isAnyTourVisibleExcept('someone-else')).toBe(false);
  });

  it('gives the slot up when the host unmounts with the sheet open', async () => {
    offer.offerBiometricOptIn('user-a');
    await settle();
    expect(targets.isAnyTourVisibleExcept('someone-else')).toBe(true);
    unmount();
    expect(targets.isAnyTourVisibleExcept('someone-else')).toBe(false);
  });

  it("never opens for another account's marker (user A's marker, user B signed in)", async () => {
    offer.offerBiometricOptIn('user-a');
    auth.userId = 'user-b';
    await settle();
    expect(sheet.visible).toBe(false);
    expect(offer.biometricOfferFor()).toBeNull();
    expect(targets.isAnyTourVisibleExcept('someone-else')).toBe(false);
  });
});
