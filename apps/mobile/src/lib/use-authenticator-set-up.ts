import * as React from 'react';

import { canSeeAuthenticatorSetUp, type AuthenticatorSetUpState } from '@stockpilot/core';

import { loadAuthenticatorSetUp } from './authenticator-set-up';
import { createSequenceGuard } from './debounced-list-load';
import { supabase } from './supabase';
import { useEffectivePermissions } from './use-effective-permissions';
import { useRole } from './use-role';

/**
 * The Team screen's Authenticator set-up list (migration 0628), read by its
 * own effect beside the member list's (both start together on mount: neither
 * waits for the other), and only for an owner or admin who holds Invite
 * members (core canSeeAuthenticatorSetUp; nothing is read for anyone else).
 * The state is kept with the workspace and account it was read for and shown
 * only for both, so a workspace switch never shows the previous workspace's
 * list. A read that failed is a state of its own (`{ kind: 'failed' }`); a
 * newer read replaces an older one that lands later (the sequence guard). A
 * pull to refresh on the screen (`pulling`) reads it again.
 */
export function useAuthenticatorSetUp(
  orgId: string | null,
  userId: string | null,
  pulling = false,
): { state: AuthenticatorSetUpState | null; reload: () => Promise<void> } {
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  const offered = canSeeAuthenticatorSetUp(role, permissions);
  const [held, setHeld] = React.useState<{
    orgId: string;
    userId: string | null;
    state: AuthenticatorSetUpState;
  } | null>(null);
  const guard = React.useRef(createSequenceGuard());

  const reload = React.useCallback(async () => {
    const token = guard.current.next();
    if (!orgId || !offered) return;
    const state = await loadAuthenticatorSetUp(supabase, orgId, offered);
    if (!guard.current.isCurrent(token)) return;
    setHeld(state ? { orgId, userId, state } : null);
  }, [orgId, userId, offered]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  // A pull to refresh on the screen reads the list again with the members.
  React.useEffect(() => {
    if (pulling) void reload();
  }, [pulling, reload]);

  return {
    state:
      offered && held !== null && held.orgId === orgId && held.userId === userId
        ? held.state
        : null,
    reload,
  };
}
