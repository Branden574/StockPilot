import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import * as LocalAuthentication from 'expo-local-authentication';
import { describe, expect, it, vi } from 'vitest';

import { biometricOutcome, promptBiometric, promptBiometricOutcome } from './biometric';

vi.mock('expo-local-authentication', () => ({
  authenticateAsync: vi.fn(),
  hasHardwareAsync: vi.fn(),
  isEnrolledAsync: vi.fn(),
  supportedAuthenticationTypesAsync: vi.fn(),
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));
// biometric.ts reads Platform since N67 (Touch ID on an iPhone).
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

/**
 * N68: the system sheet's own "Use password instead" (its cancel button) is
 * the same choice as the lock screen's button of that name. It used to read
 * as a failed match ("That didn't verify. Try again.").
 */
describe('biometricOutcome', () => {
  it('a passed prompt unlocks', () => {
    expect(biometricOutcome({ success: true })).toBe('unlocked');
  });

  it("the sheet's Use password instead (user_cancel) and its fallback button choose the password", () => {
    expect(biometricOutcome({ success: false, error: 'user_cancel' })).toBe('use_password');
    expect(biometricOutcome({ success: false, error: 'user_fallback' })).toBe('use_password');
  });

  it('the system or the app closing the sheet is an interruption, not a choice', () => {
    expect(biometricOutcome({ success: false, error: 'system_cancel' })).toBe('interrupted');
    expect(biometricOutcome({ success: false, error: 'app_cancel' })).toBe('interrupted');
  });

  it('anything else is a failed check', () => {
    for (const error of ['authentication_failed', 'lockout', 'not_enrolled', 'unknown: 7, x']) {
      expect(biometricOutcome({ success: false, error }), error).toBe('failed');
    }
    expect(biometricOutcome({ success: false })).toBe('failed');
  });

  it('a success result is the only way to unlock, whatever else it carries', () => {
    expect(biometricOutcome({ success: false, error: 'user_cancel' })).not.toBe('unlocked');
  });
});

describe('promptBiometricOutcome and promptBiometric', () => {
  const auth = vi.mocked(LocalAuthentication.authenticateAsync);

  it('reads the sheet result into an outcome', async () => {
    auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' } as never);
    await expect(promptBiometricOutcome('Unlock StockPilot')).resolves.toBe('use_password');
    auth.mockResolvedValueOnce({ success: true } as never);
    await expect(promptBiometricOutcome('Unlock StockPilot')).resolves.toBe('unlocked');
  });

  it('promptBiometric still answers only whether it passed', async () => {
    auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' } as never);
    await expect(promptBiometric('x')).resolves.toBe(false);
    auth.mockResolvedValueOnce({ success: true } as never);
    await expect(promptBiometric('x')).resolves.toBe(true);
  });
});

describe('the lock screen wiring', () => {
  const root = path.resolve(__dirname, '../..');
  const lock = readFileSync(path.join(root, 'src/components/biometric-lock-screen.tsx'), 'utf8');
  const ctx = readFileSync(path.join(root, 'src/lib/auth-context.tsx'), 'utf8');

  it('unlock lifts the lock only on an unlocked outcome', () => {
    const unlock = ctx.slice(
      ctx.indexOf("const unlock: AuthState['unlock']"),
      ctx.indexOf("const enableBiometric: AuthState['enableBiometric']"),
    );
    expect(unlock).toContain("const outcome = await promptBiometricOutcome('Unlock StockPilot');");
    expect(unlock).toContain("if (outcome === 'unlocked') setLocked(false);");
    expect(unlock.match(/setLocked\(false\)/g) ?? []).toHaveLength(1);
  });

  it("the sheet's Use password instead takes the lock screen's own way out", () => {
    expect(lock).toContain("if (outcome === 'use_password') {");
    expect(lock).toContain('await signOutToFallback();');
    expect(lock).toContain("if (outcome !== 'unlocked') setFailedOnce(true);");
  });

  it('Unlock stays disabled until the sign-out has answered, and comes back after a throw', () => {
    const body = lock.slice(
      lock.indexOf('const tryUnlock'),
      lock.indexOf('}, [busy, unlock, signOutToFallback]);'),
    );
    expect(body).toMatch(
      /try \{[\s\S]*await signOutToFallback\(\);[\s\S]*\} finally \{\s*setBusy\(false\);\s*\}/,
    );
    expect(body.match(/setBusy\(false\)/g)).toHaveLength(1);
  });
});
