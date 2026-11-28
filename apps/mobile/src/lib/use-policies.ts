import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNetworkState } from 'expo-network';
import * as React from 'react';

import { readPolicyList } from './policies-api';
import {
  hidePolicyPrompt,
  lastListFor,
  loadPoliciesMenu,
  noteListRead,
  policiesReadGuard,
  promptHidden,
} from './policies-state';
import { networkSaysOffline, policyPromptFor } from './policy-view';
import { usePoliciesState, useWho } from './use-policies-menu';

/**
 * POLICY SIGN-OFF ON THE PHONE: the hooks of the prompt after sign-in and the
 * two policy screens, over policies-state.ts. The side menu's hook is in
 * use-policies-menu.ts (light: it reads no route).
 */

/** The phone says it has no connection (a definite answer only: unknown reads as online). */
export function useOfflineRef(): React.MutableRefObject<boolean> {
  const offline = networkSaysOffline(useNetworkState());
  const ref = React.useRef(offline);
  React.useEffect(() => {
    ref.current = offline;
  }, [offline]);
  return ref;
}

/**
 * The prompt after sign-in: reads the list once per account and workspace in
 * this run of the app (and again after an acknowledgement), and answers the
 * prompt's words, or null. A read that failed draws nothing.
 */
export function usePolicyPrompt(): {
  prompt: ReturnType<typeof policyPromptFor>;
  hide: () => void;
} {
  const s = usePoliciesState();
  const { userId, orgId } = useWho();
  const offlineRef = useOfflineRef();
  const readFor = React.useRef<string | null>(null);
  const pairNow = React.useRef(`${userId}|${orgId}`);
  React.useEffect(() => {
    pairNow.current = `${userId}|${orgId}`;
  }, [userId, orgId]);

  React.useEffect(() => {
    void loadPoliciesMenu(AsyncStorage);
  }, []);

  React.useEffect(() => {
    if (!userId || !orgId) return;
    const key = `${userId}|${orgId}|${s.changes}`;
    if (readFor.current === key) return;
    readFor.current = key;
    let cancelled = false;
    const pair = `${userId}|${orgId}`;
    const stillCurrent = policiesReadGuard(() => pairNow.current === pair);
    void readPolicyList({ offline: () => offlineRef.current }).then((r) => {
      if (cancelled || r.state !== 'ok') return;
      noteListRead(userId, orgId, r.value, stillCurrent);
    });
    return () => {
      cancelled = true;
      // A read cut off by a change of account or workspace is read again for the new pair.
      if (readFor.current === key) readFor.current = null;
    };
  }, [userId, orgId, s.changes, offlineRef]);

  const hide = React.useCallback(() => {
    if (userId && orgId) hidePolicyPrompt(userId, orgId);
  }, [userId, orgId]);

  // Hidden for now, or stepping aside while the side menu is open.
  const prompt =
    s.drawerOpen || promptHidden(s, userId, orgId) ? null : policyPromptFor(lastListFor(s, userId, orgId), orgId);
  return { prompt, hide };
}
