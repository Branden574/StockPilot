import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * N155 (review of #1087, note 2): the Face ID / Touch ID sheet draws nothing
 * until its own capability read returns. The offer host holds the app's
 * one-interruption slot while the sheet is open, so a read that rejected left
 * the slot held (tours, What's New and the update pop-up kept away) until
 * sign-out. A failed read must answer the sheet quietly: onDismiss is called,
 * which clears the offer and releases the slot, exactly like "Not now".
 */

const rt = vi.hoisted(() => ({
  slots: [] as { v?: unknown }[],
  cursor: 0,
  pending: [] as (() => void | (() => void))[],
}));

vi.mock('react', () => {
  const useState = (init: unknown) => {
    const i = rt.cursor++;
    if (!rt.slots[i]) rt.slots[i] = { v: init };
    const slot = rt.slots[i];
    return [slot.v, (n: unknown) => void (slot.v = n)];
  };
  const useEffect = (fn: () => void | (() => void)) => {
    rt.cursor++;
    rt.pending.push(fn);
  };
  return { useState, useEffect };
});
vi.mock('react/jsx-runtime', () => ({ jsx: () => null, jsxs: () => null, Fragment: null }));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: (s: unknown) => s, absoluteFill: {} },
  View: 'View',
}));
vi.mock('lucide-react-native', () => ({ Fingerprint: 'Fingerprint', ScanFace: 'ScanFace' }));
vi.mock('@/components/ui/button', () => ({ Button: 'Button' }));
vi.mock('@/components/ui/modal', () => ({ Modal: 'Modal' }));
vi.mock('@/components/ui/text', () => ({
  Body: 'Body',
  Display: 'Display',
  Em: 'Em',
  Eyebrow: 'Eyebrow',
}));
vi.mock('@/components/ui/glass/parts', () => ({ GlassSheetBackdrop: 'GlassSheetBackdrop' }));
vi.mock('@/components/ui/glass/primitive-styles', () => ({
  GLASS_SHEET_CARD: {},
  glassScrim: () => ({}),
}));
vi.mock('@/components/ui/glass/use-glass', () => ({ useGlass: () => null }));
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ enableBiometric: async () => true }) }));
vi.mock('@/lib/theme', () => ({ FONT: { display: 'x' }, SHADOW: { sheet: {} } }));
vi.mock('@/lib/use-theme', () => ({ useTheme: () => ({ c: {}, mode: 'light' }) }));

const bio = vi.hoisted(() => ({
  read: (async () => ({
    hasHardware: true,
    isEnrolled: true,
    label: 'Face ID',
  })) as () => Promise<unknown>,
}));
vi.mock('@/lib/biometric', () => ({ getBiometricCapability: () => bio.read() }));

const { BiometricOptInSheet } = await import('../components/biometric-optin-sheet');

async function open(onDismiss: () => void): Promise<void> {
  rt.cursor = 0;
  rt.pending = [];
  BiometricOptInSheet({ visible: true, onDismiss });
  for (const fn of rt.pending) fn();
  await new Promise((r) => setTimeout(r, 0));
}

describe('BiometricOptInSheet capability read (N155)', () => {
  beforeEach(() => {
    rt.slots = [];
  });

  it('answers the sheet quietly when the capability read rejects', async () => {
    bio.read = async () => {
      throw new Error('probe failed');
    };
    const onDismiss = vi.fn();
    await open(onDismiss);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('does not answer the sheet when the read succeeds with hardware enrolled', async () => {
    bio.read = async () => ({ hasHardware: true, isEnrolled: true, label: 'Face ID' });
    const onDismiss = vi.fn();
    await open(onDismiss);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
