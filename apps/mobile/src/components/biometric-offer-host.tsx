import * as React from 'react';

import { BiometricOptInSheet } from '@/components/biometric-optin-sheet';
import { useAuth } from '@/lib/auth-context';
import {
  biometricOfferPending,
  clearBiometricOffer,
  offerDecision,
  subscribeBiometricOffer,
} from '@/lib/biometric-offer';
import { getBiometricCapability, isBiometricEnabledForUser } from '@/lib/biometric';

/**
 * Shows the "use Face ID next time?" sheet once after a password sign-in (N116).
 *
 * Mounted in RootGate beside the Stack, behind the same gates as What's New (a
 * code screen, the Face ID lock and the set-up hold all replace it), so it
 * comes only once the person is in the app. It used to live inside the sign-in
 * screen, which the root redirect unmounts the moment the session exists. It
 * draws nothing unless an offer was marked and biometrics are available and
 * not yet on for this user, and it never touches the sign-in, the code step or
 * sign-out: a read that fails just drops the offer.
 */
export function BiometricOfferHost() {
  const { session } = useAuth();
  const userId = session?.user?.id ?? null;
  const pending = React.useSyncExternalStore(
    subscribeBiometricOffer,
    biometricOfferPending,
    biometricOfferPending,
  );
  const [cap, setCap] = React.useState<{ hasHardware: boolean; isEnrolled: boolean } | null>(null);
  const [enabled, setEnabled] = React.useState<boolean | null>(null);

  // Signed out (or switched user) with an offer waiting: it is not theirs.
  React.useEffect(() => {
    if (!userId) clearBiometricOffer();
  }, [userId]);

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

  const decision = offerDecision({ pending, userId, cap, enabled });

  React.useEffect(() => {
    if (decision === 'drop') clearBiometricOffer();
  }, [decision]);

  // The sheet's own enable and "Not now" both answer it.
  const answered = React.useCallback(() => {
    setCap(null);
    setEnabled(null);
    clearBiometricOffer();
  }, []);

  return <BiometricOptInSheet visible={decision === 'show'} onDismiss={answered} />;
}
