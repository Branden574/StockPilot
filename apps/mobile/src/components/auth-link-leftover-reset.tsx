import { useNavigation, useRoute } from 'expo-router';
import * as React from 'react';

import { clearAuthLinkLeftover, type RootRouteNavigation } from '@/lib/link-leftover';

/**
 * Mounted by RootGate beside its Stack and nowhere else, so it unmounts when
 * a gate replaces the Stack. On the way out it clears a link's auth-group
 * leftover from the root route (lib/link-leftover.ts), and the Stack mounts
 * again on its first screen. Draws nothing.
 */
export function AuthLinkLeftoverReset(): null {
  const navigation = useNavigation() as unknown as RootRouteNavigation;
  const { key } = useRoute();
  React.useEffect(
    () => () => {
      clearAuthLinkLeftover(navigation, key);
    },
    [navigation, key],
  );
  return null;
}
