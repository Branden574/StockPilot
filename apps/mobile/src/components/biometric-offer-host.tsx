import * as React from 'react';

import { BiometricOptInSheet } from '@/components/biometric-optin-sheet';
import { useAuth } from '@/lib/auth-context';
import {
  BIOMETRIC_OFFER_LOCK_ID,
  biometricOfferFor,
  clearBiometricOffer,
  offerDecision,
  subscribeBiometricOffer,
} from '@/lib/biometric-offer';
import { getBiometricCapability, isBiometricEnabledForUser } from '@/lib/biometric';
import {
  isAnyTourVisibleExcept,
  isWhatsNewOpen,
  setTourVisible,
  useAnyTourVisibleExcept,
  useWhatsNewOpen,
} from '@/lib/tour-targets';

/**
 * Shows the "use Face ID next time?" sheet once after a password sign-in (N116).
 *
 * Mounted in RootGate beside the Stack, behind the same gates as What's New (a
 * code screen, the Face ID lock and the set-up hold all replace it), so it
 * comes only once the person is in the app. It is also a member of the app's
 * one-interruption lock (lib/tour-targets.ts): it opens only when no tour,
 * What's New or update pop-up has the slot, holds the slot until answered, and
 * the Home tour and What's New step aside for it. It used to live inside the sign-in
 * screen, which the root redirect unmounts the moment the session exists. It
 * draws nothing unless an offer was marked and biometrics are available and
 * not yet on for this user, and it never touches the sign-in, the code step or
 * sign-out: a read that fails just drops the offer.
 */
export function BiometricOfferHost() {
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;
  const pendingFor = React.useSyncExternalStore(
    subscribeBiometricOffer,
    biometricOfferFor,
    biometricOfferFor,
  );
  const pending = pendingFor !== null;
  const [cap, setCap] = React.useState<{ hasHardware: boolean; isEnrolled: boolean } | null>(null);
  const [enabled, setEnabled] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    if (!pending || !userId) return;
    let cancelled = false;
    void (async () => {
      try {
        const probed = await getBiometricCapability();
        const on = await isBiometricEnabledForUser(userId);
        if (cancelled) return;
        setCap({ hasHardware: probed.hasHardware, isEnrolled: probed.isEnrolled });
        setEnabled(on);
      } catch {
        // A failed probe is not worth interrupting anyone: no offer.
        if (!cancelled) clearBiometricOffer();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pending, userId]);

  // An offer marked for another account is dropped by offerDecision below.
  const decision = offerDecision({ pendingFor, userId, cap, enabled });

  // One interruption at a time: open only when no tour, What's New or update
  // pop-up has the slot, then hold it until answered. The lock is read inside
  // the effect (not from the render), so a holder that took the slot in the
  // same commit is seen; the two hooks re-run the effect when the lock changes.
  const slotTaken = useAnyTourVisibleExcept(BIOMETRIC_OFFER_LOCK_ID);
  const whatsNewOpen = useWhatsNewOpen();
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (decision !== 'show') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the open flag follows the decision and the lock, both outside React state
      setOpen(false);
      return;
    }
    if (open) return; // held until answered
    if (isAnyTourVisibleExcept(BIOMETRIC_OFFER_LOCK_ID) || isWhatsNewOpen()) return;
    setTourVisible(BIOMETRIC_OFFER_LOCK_ID, true);
    setOpen(true);
  }, [decision, open, slotTaken, whatsNewOpen]);
  React.useEffect(() => {
    if (!open) setTourVisible(BIOMETRIC_OFFER_LOCK_ID, false);
  }, [open]);
  React.useEffect(() => () => setTourVisible(BIOMETRIC_OFFER_LOCK_ID, false), []);

  React.useEffect(() => {
    if (decision === 'drop') clearBiometricOffer();
  }, [decision]);

  // The sheet's own enable and "Not now" both answer it.
  const answered = React.useCallback(() => {
    setCap(null);
    setEnabled(null);
    clearBiometricOffer();
  }, []);

  return <BiometricOptInSheet visible={open} onDismiss={answered} />;
}
