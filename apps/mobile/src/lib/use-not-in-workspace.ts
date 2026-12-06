import * as React from 'react';

import { useAuth } from './auth-context';
import { accountInNoWorkspace, subscribeSetUpInputs } from './set-up-inputs';

/**
 * Whether the signed-in member is in no workspace (set-up-inputs.ts
 * accountInNoWorkspace: this run's membership answer lists none and the
 * account was found live after it). Home, Inventory and the Books tab say
 * NOT_IN_WORKSPACE_COPY (proposed-copy.ts) then, in place of a list that "did
 * not load"; they ask it only with no workspace shown and none loading. It
 * follows every answer and account check as it lands (subscribeSetUpInputs),
 * so a member added back loses the line with the answer that lists the
 * workspace again.
 */
export function useNotInWorkspace(): boolean {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  return React.useSyncExternalStore(subscribeSetUpInputs, () => accountInNoWorkspace(userId));
}
