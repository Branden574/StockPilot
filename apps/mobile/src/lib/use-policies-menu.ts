import AsyncStorage from '@react-native-async-storage/async-storage';
import * as React from 'react';

import { useAuth } from './auth-context';
import { loadPoliciesMenu, policiesInMenu, policiesSnapshot, subscribePolicies } from './policies-state';
import { useWorkspace } from './use-workspace';

/**
 * POLICY SIGN-OFF ON THE PHONE: whether the side menu lists Policies, for the
 * drawer (components/drawer-content.tsx). Light on purpose: it reads the
 * saved menu keys once and never calls a route (the prompt's read and the
 * list screen's read note what they find: policies-state.ts).
 */

export function usePoliciesState() {
  return React.useSyncExternalStore(subscribePolicies, policiesSnapshot, policiesSnapshot);
}

/** The signed-in account and the workspace on screen. */
export function useWho(): { userId: string | null; orgId: string | null } {
  const { user } = useAuth();
  const { activeOrgId } = useWorkspace();
  return { userId: user?.id ?? null, orgId: activeOrgId };
}

/** Whether the side menu lists Policies for this account and workspace (policies-state.ts policiesInMenu). */
export function usePoliciesInMenu(): boolean {
  const s = usePoliciesState();
  const { userId, orgId } = useWho();
  React.useEffect(() => {
    void loadPoliciesMenu(AsyncStorage);
  }, []);
  return policiesInMenu(s, userId, orgId);
}
