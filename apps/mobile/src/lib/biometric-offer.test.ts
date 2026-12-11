import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  biometricOfferPending,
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
    expect(biometricOfferPending()).toBe(false);
    offerBiometricOptIn();
    expect(biometricOfferPending()).toBe(true);
    clearBiometricOffer();
    expect(biometricOfferPending()).toBe(false);
  });

  it('tells subscribers on a change and not on a repeat', () => {
    let calls = 0;
    const off = subscribeBiometricOffer(() => (calls += 1));
    offerBiometricOptIn();
    offerBiometricOptIn();
    clearBiometricOffer();
    clearBiometricOffer();
    off();
    offerBiometricOptIn();
    expect(calls).toBe(2);
  });
});

describe('offerDecision', () => {
  const cap = { hasHardware: true, isEnrolled: true };
  it('shows only for a signed-in user with biometrics available and not yet enabled', () => {
    expect(offerDecision({ pending: true, userId: 'u', cap, enabled: false })).toBe('show');
  });
  it('does nothing when nothing was marked', () => {
    expect(offerDecision({ pending: false, userId: 'u', cap, enabled: false })).toBe('none');
  });
  it('waits for the reads, and for the session', () => {
    expect(offerDecision({ pending: true, userId: 'u', cap: null, enabled: false })).toBe('wait');
    expect(offerDecision({ pending: true, userId: 'u', cap, enabled: null })).toBe('wait');
    expect(offerDecision({ pending: true, userId: null, cap, enabled: false })).toBe('wait');
  });
  it('drops the offer when there is no hardware, no enrolment, or it is already on', () => {
    expect(
      offerDecision({
        pending: true,
        userId: 'u',
        cap: { hasHardware: false, isEnrolled: false },
        enabled: false,
      }),
    ).toBe('drop');
    expect(
      offerDecision({
        pending: true,
        userId: 'u',
        cap: { hasHardware: true, isEnrolled: false },
        enabled: false,
      }),
    ).toBe('drop');
    expect(offerDecision({ pending: true, userId: 'u', cap, enabled: true })).toBe('drop');
  });
});

describe('wiring', () => {
  it('the sheet is not mounted inside the auth group (the redirect unmounts that screen)', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    expect(signIn).not.toContain('<BiometricOptInSheet');
    expect(signIn).toContain('offerBiometricOptIn();');
  });

  it('the offer is marked only after a password sign-in succeeded, never on a failure', () => {
    const signIn = read('app/(auth)/sign-in.tsx');
    const submit = signIn.slice(signIn.indexOf('async function submit()'));
    const failed = submit.indexOf('if (res.error)');
    const marked = submit.indexOf('offerBiometricOptIn();');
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
