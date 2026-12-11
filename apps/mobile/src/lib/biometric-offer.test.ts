import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  BIOMETRIC_OFFER_LOCK_ID,
  biometricOfferFor,
  clearBiometricOffer,
  offerBiometricOptIn,
  offerDecision,
  subscribeBiometricOffer,
} from './biometric-offer';

/**
 * N116: the Face ID / Touch ID opt-in sheet never appeared after a password
 * sign-in. The sheet was mounted inside the sign-in screen; the moment the
 * session exists, RootGate's effect runs router.replace('/') and the (auth)
 * screen unmounts, before the capability and opt-in reads finished, so the
 * sheet's state was set on a screen that was gone. The offer now lives in a
 * small store the sign-in screen writes to and RootGate's host reads, so it
 * survives that redirect.
 */

const root = path.resolve(__dirname, '../..');
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');

beforeEach(() => clearBiometricOffer());

describe('the offer store', () => {
  it('is empty until a password sign-in marks it, and clears', () => {
    expect(biometricOfferFor()).toBeNull();
    offerBiometricOptIn('user-a');
    expect(biometricOfferFor()).toBe('user-a');
    clearBiometricOffer();
    expect(biometricOfferFor()).toBeNull();
  });

  it('marks nothing without an account id', () => {
    offerBiometricOptIn(null);
    offerBiometricOptIn(undefined);
    offerBiometricOptIn('');
    expect(biometricOfferFor()).toBeNull();
  });

  it("keeps the account it was marked for, so user A's marker never shows for user B (R2)", () => {
    offerBiometricOptIn('user-a');
    expect(biometricOfferFor()).toBe('user-a');
    expect(biometricOfferFor()).not.toBe('user-b');
    // A later password sign-in by B replaces it with B's own.
    offerBiometricOptIn('user-b');
    expect(biometricOfferFor()).toBe('user-b');
  });

  it('tells subscribers on a change and not on a repeat', () => {
    let calls = 0;
    const off = subscribeBiometricOffer(() => (calls += 1));
    offerBiometricOptIn('user-a');
    offerBiometricOptIn('user-a');
    clearBiometricOffer();
    clearBiometricOffer();
    off();
    offerBiometricOptIn('user-a');
    expect(calls).toBe(2);
  });
});

describe('offerDecision', () => {
  const cap = { hasHardware: true, isEnrolled: true };
  it('shows only for a signed-in user with biometrics available and not yet enabled', () => {
    expect(offerDecision({ pendingFor: 'u', userId: 'u', cap, enabled: false })).toBe('show');
  });
  it('does nothing when nothing was marked', () => {
    expect(offerDecision({ pendingFor: null, userId: 'u', cap, enabled: false })).toBe('none');
  });
  it('waits for the reads, and for the session', () => {
    expect(offerDecision({ pendingFor: 'u', userId: 'u', cap: null, enabled: false })).toBe('wait');
    expect(offerDecision({ pendingFor: 'u', userId: 'u', cap, enabled: null })).toBe('wait');
    expect(offerDecision({ pendingFor: 'u', userId: null, cap, enabled: false })).toBe('wait');
  });
  it('drops the offer when there is no hardware, no enrolment, or it is already on', () => {
    expect(
      offerDecision({
        pendingFor: 'u',
        userId: 'u',
        cap: { hasHardware: false, isEnrolled: false },
        enabled: false,
      }),
    ).toBe('drop');
    expect(
      offerDecision({
        pendingFor: 'u',
        userId: 'u',
        cap: { hasHardware: true, isEnrolled: false },
        enabled: false,
      }),
    ).toBe('drop');
    expect(offerDecision({ pendingFor: 'u', userId: 'u', cap, enabled: true })).toBe('drop');
  });
});

describe('offerDecision, whose marker it is (R2)', () => {
  const cap = { hasHardware: true, isEnrolled: true };
  it('drops a marker made for another account, even when everything else says show', () => {
    expect(offerDecision({ pendingFor: 'a', userId: 'b', cap, enabled: false })).toBe('drop');
  });
  it('drops it before the reads are in, so another account never waits on it', () => {
    expect(offerDecision({ pendingFor: 'a', userId: 'b', cap: null, enabled: null })).toBe('drop');
  });
  it('shows for the account that typed the password', () => {
    expect(offerDecision({ pendingFor: 'a', userId: 'a', cap, enabled: false })).toBe('show');
  });
});

describe('wiring', () => {
  it('the sheet is not mounted inside the auth group (the redirect unmounts that screen)', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    expect(signIn).not.toContain('<BiometricOptInSheet');
    expect(signIn).toContain('offerBiometricOptIn(data.session?.user?.id);');
  });

  it('the offer is marked only after a password sign-in succeeded, never on a failure', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    const submit = signIn.slice(signIn.indexOf('async function submit()'));
    const failed = submit.indexOf('if (res.error)');
    const marked = submit.indexOf('offerBiometricOptIn(');
    expect(failed).toBeGreaterThan(-1);
    expect(marked).toBeGreaterThan(failed);
    // The biometric sign-in path never offers.
    const bio = signIn.slice(
      signIn.indexOf('async function signInWithBiometric()'),
      signIn.indexOf('async function submit()'),
    );
    expect(bio).not.toContain('offerBiometricOptIn');
  });

  it("RootGate mounts the host beside the Stack, behind the same gates as What's New", () => {
    const layout = read('app/_layout.tsx');
    expect(layout).toContain(
      '{session && !loading && !mfaRequired && !locked ? <BiometricOfferHost /> : null}',
    );
  });

  it('the host opens the sheet and clears the offer when it is answered', () => {
    const host = read('src/components/biometric-offer-host.tsx');
    expect(host).toContain('<BiometricOptInSheet');
    expect(host).toContain('clearBiometricOffer()');
  });
});

describe('a new sign-in attempt clears an older offer (R2)', () => {
  it('submit and signInWithBiometric both clear first', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    expect(signIn).toContain('clearBiometricOffer');
    const bio = signIn.slice(
      signIn.indexOf('async function signInWithBiometric()'),
      signIn.indexOf('async function submit()'),
    );
    expect(bio.slice(0, bio.indexOf('{') + 80)).toContain('clearBiometricOffer();');
    const submit = signIn.slice(signIn.indexOf('async function submit()'));
    const cleared = submit.indexOf('clearBiometricOffer();');
    expect(cleared).toBeGreaterThan(-1);
    expect(cleared).toBeLessThan(submit.indexOf('await signIn('));
  });

  it('the marker is bound to the signed-in user read from the local session', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    const submit = signIn.slice(signIn.indexOf('async function submit()'));
    expect(submit).toContain('await supabase.auth.getSession()');
    expect(submit.indexOf('getSession()')).toBeLessThan(submit.indexOf('offerBiometricOptIn('));
  });

  it('auth-context.tsx is not part of this change', () => {
    expect(read('src/lib/auth-context.tsx')).not.toContain('biometric-offer');
  });
});

describe("the one-interruption lock (R1: the sheet holds the slot, a tour and What's New step aside)", () => {
  it('has its own id in the lock', () => {
    expect(BIOMETRIC_OFFER_LOCK_ID).toBe('biometric-offer');
  });

  it('the host opens only when the slot is free, reads the lock inside the effect, and holds it until answered', () => {
    const host = read('src/components/biometric-offer-host.tsx');
    expect(host).toContain('useAnyTourVisibleExcept(BIOMETRIC_OFFER_LOCK_ID)');
    expect(host).toContain('useWhatsNewOpen()');
    expect(host).toContain('isAnyTourVisibleExcept(BIOMETRIC_OFFER_LOCK_ID) || isWhatsNewOpen()');
    expect(host).toContain('setTourVisible(BIOMETRIC_OFFER_LOCK_ID, true)');
    expect(host).toContain('setTourVisible(BIOMETRIC_OFFER_LOCK_ID, false)');
    expect(host).toContain('if (open) return;');
    expect(host).toContain('<BiometricOptInSheet visible={open}');
    // Not the old shape: the sheet no longer opens straight from the decision.
    expect(host).not.toContain("visible={decision === 'show'}");
  });

  it("the tour and What's New step aside while the sheet is up", () => {
    const tour = read('src/components/onboarding/mobile-tour.tsx');
    expect(tour).toContain('useTourVisible(BIOMETRIC_OFFER_LOCK_ID)');
    expect(tour).toContain(
      'visible={tourOnScreen && !whatsNewOpen && !updatePromptOpen && !biometricOfferOpen}',
    );
    const wn = read('src/components/onboarding/whats-new.tsx');
    expect(wn).toContain('useTourVisible(BIOMETRIC_OFFER_LOCK_ID)');
    expect(wn).toContain('visible={open && !updatePromptOpen && !biometricOfferOpen}');
  });
});
