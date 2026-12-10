import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { getBiometricCapability } from './biometric';
import {
  biometricName,
  enableFirstMessage,
  lockSentenceLead,
  signInFirstMessage,
} from './biometric-wording';

/**
 * N67: a Touch ID iPhone was told about Face ID twice, on the lock screen
 * ("Look at your screen to unlock.") and on sign-in ("...then enable Face ID
 * in Settings."). The words now follow the device's own biometric type.
 */

const platform = vi.hoisted(() => ({ OS: 'ios' as 'ios' | 'android' }));
vi.mock('react-native', () => ({ Platform: platform }));

const la = vi.hoisted(() => ({
  types: [] as number[],
  hasHardwareAsync: vi.fn(async () => true),
  isEnrolledAsync: vi.fn(async () => true),
}));
vi.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  hasHardwareAsync: la.hasHardwareAsync,
  isEnrolledAsync: la.isEnrolledAsync,
  supportedAuthenticationTypesAsync: async () => la.types,
  authenticateAsync: vi.fn(),
}));
vi.mock('expo-secure-store', () => ({}));

describe('getBiometricCapability names the type the device has', () => {
  it('a fingerprint on an iPhone is Touch ID', async () => {
    platform.OS = 'ios';
    la.types = [1];
    expect((await getBiometricCapability()).label).toBe('Touch ID');
  });
  it('a fingerprint on Android stays Fingerprint', async () => {
    platform.OS = 'android';
    la.types = [1];
    expect((await getBiometricCapability()).label).toBe('Fingerprint');
  });
  it('a face is Face ID', async () => {
    platform.OS = 'ios';
    la.types = [2];
    expect((await getBiometricCapability()).label).toBe('Face ID');
  });
});

describe('biometricName', () => {
  it('names only Face ID and Touch ID', () => {
    expect(biometricName('Face ID')).toBe('Face ID');
    expect(biometricName('Touch ID')).toBe('Touch ID');
    expect(biometricName('Fingerprint')).toBeNull();
    expect(biometricName('Iris')).toBeNull();
    expect(biometricName('Biometric')).toBeNull();
    expect(biometricName(null)).toBeNull();
    expect(biometricName(undefined)).toBeNull();
  });
});

describe('the lock screen sentence (before "unlock.")', () => {
  it('Face ID looks, Touch ID touches, anything else is neutral', () => {
    expect(lockSentenceLead('Face ID')).toBe('Look at your screen to');
    expect(lockSentenceLead('Touch ID')).toBe('Use Touch ID to');
    expect(lockSentenceLead('Fingerprint')).toBe('Confirm it’s you to');
    expect(lockSentenceLead(null)).toBe('Confirm it’s you to');
  });
});

describe('the sign-in sentences', () => {
  it('name the device type, or say biometric unlock', () => {
    expect(signInFirstMessage('Touch ID')).toBe(
      'Sign in with your password first, then enable Touch ID in Settings.',
    );
    expect(signInFirstMessage('Face ID')).toBe(
      'Sign in with your password first, then enable Face ID in Settings.',
    );
    expect(signInFirstMessage('Biometric')).toBe(
      'Sign in with your password first, then enable biometric unlock in Settings.',
    );
    expect(enableFirstMessage('Touch ID')).toBe(
      'Enable Touch ID for this account in Settings · Security first.',
    );
    expect(enableFirstMessage('Face ID')).toBe(
      'Enable Face ID for this account in Settings · Security first.',
    );
    expect(enableFirstMessage('Fingerprint')).toBe(
      'Enable biometric unlock for this account in Settings · Security first.',
    );
  });
});

describe('the screens use them', () => {
  const root = path.resolve(__dirname, '../..');
  const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
  const lock = read('src/components/biometric-lock-screen.tsx');
  const signIn = read('app/(auth)/sign-in.tsx');
  const optIn = read('src/components/biometric-optin-sheet.tsx');

  it('the lock screen says the sentence for its type, and no fixed Face ID one', () => {
    expect(lock).toContain('{lockSentenceLead(cap?.label)} <Em>unlock.</Em>');
    expect(lock).not.toContain('Look at your screen');
  });
  it('sign-in uses the probed type, never a fixed Face ID', () => {
    expect(signIn).toContain('setError(signInFirstMessage(bioLabel));');
    expect(signIn).toContain('setError(enableFirstMessage(bioLabel));');
    expect(signIn).not.toContain('enable Face ID');
    expect(signIn).not.toContain('Enable Face ID');
  });
  // Review of #1027: Settings named Face ID while the device was still being
  // read, and sign-in drew the face glyph on "Sign in with Touch ID".
  it('Settings is neutral until the device type is known', () => {
    const settings = read('app/(drawer)/settings.tsx');
    expect(settings).toContain("const biometricLabel = cap?.label ?? 'Biometric';");
    expect(settings).not.toContain("?? 'Face ID'");
  });
  it('sign-in draws the fingerprint glyph for Touch ID and Fingerprint', () => {
    expect(signIn).toContain(
      "const BioIcon = bioLabel === 'Fingerprint' || bioLabel === 'Touch ID' ? Fingerprint : ScanFace;",
    );
    expect(signIn).toContain('leading={<BioIcon size={20} color={c.ink} strokeWidth={1.4} />}');
    expect(signIn).not.toContain('leading={<ScanFace');
  });
  it('Touch ID draws the fingerprint glyph, as Fingerprint does', () => {
    for (const src of [lock, optIn]) {
      expect(src).toMatch(
        /isFingerprint = cap\??\.label === 'Fingerprint' \|\| cap\??\.label === 'Touch ID';/,
      );
    }
  });
});
