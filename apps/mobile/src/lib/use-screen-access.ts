import type { Permission } from '@stockpilot/core';
import * as React from 'react';

import { adminGateView, type AdminGateView } from './admin-gate-view';
import { useAuth } from './auth-context';
import { refreshEnabledModules, useEnabledModulesState } from './enabled-modules';
import {
  createControlOffer,
  type CreateControlOffer,
  drawerEntryAccess,
  permissionAccess,
  type ScreenAccess,
  type ScreenAccessInputs,
} from './screen-access';
import { syncNow } from './sync';
import { refreshCacheOwner, useCacheOwnerState } from './use-cache-owner';
import {
  refreshEffectivePermissions,
  useEffectivePermissionsState,
} from './use-effective-permissions';
import { useNotSyncedPull } from './use-not-synced-pull';
import { useRole } from './use-role';

/** What the screen-access rule decides from (screen-access.ts). */
function useScreenAccessInputs(): ScreenAccessInputs {
  const saved = useEffectivePermissionsState();
  const modules = useEnabledModulesState();
  const owner = useCacheOwnerState();
  const { user } = useAuth();
  const { role, loading: roleLoading } = useRole();
  return { saved, modules, owner, liveUserId: user?.id ?? null, role, roleLoading };
}

/**
 * Whether the screen behind this side-menu link opens for the member, by the
 * menu's own rule, decided only from what this account saved
 * (screen-access.ts drawerEntryAccess).
 */
export function useDrawerEntryAccess(href: string): ScreenAccess {
  return drawerEntryAccess(href, useScreenAccessInputs());
}

/**
 * The same answer for each of several side-menu links, in order: for a screen
 * that lists links (the Admin overview), so it offers only what the menu
 * would.
 */
export function useDrawerEntriesAccess(hrefs: readonly string[]): ScreenAccess[] {
  const input = useScreenAccessInputs();
  return hrefs.map((href) => drawerEntryAccess(href, input));
}

/**
 * Whether the member holds this permission, decided only from what this
 * account saved (screen-access.ts permissionAccess).
 */
export function usePermissionAccess(permission: Permission): ScreenAccess {
  const saved = useEffectivePermissionsState();
  const owner = useCacheOwnerState();
  const { user } = useAuth();
  const { role, loading: roleLoading } = useRole();
  return permissionAccess(permission, {
    saved,
    owner,
    liveUserId: user?.id ?? null,
    role,
    roleLoading,
  });
}

/**
 * Whether a control that only leads to a write the server checks with this
 * permission is offered (screen-access.ts createControlOffer): one rule for
 * every create control.
 */
export function useCreateControlOffer(permission: Permission): CreateControlOffer {
  const access = usePermissionAccess(permission);
  const { role, loading: roleLoading } = useRole();
  return createControlOffer(access, permission, role, roleLoading);
}

/**
 * Try again after a read of the saved access failed ('unreadable'): reads the
 * saved permissions, modules and whose cache this is again. Never rejects.
 */
export function retrySavedAccess(): Promise<void> {
  return Promise.all([
    refreshEffectivePermissions(),
    refreshEnabledModules(),
    refreshCacheOwner(),
  ]).then(() => undefined);
}

/**
 * What an Admin screen (or Settings > Integrations) shows for this access
 * (admin-gate-view.ts), with the retry its message offers: a sync when the
 * phone has not synced for this member yet, a fresh read of the saved access
 * when it could not be read. Not synced yet asks for one sync by itself
 * (use-not-synced-pull.ts), with the spinner while it is out.
 */
export function useAccessGate(access: ScreenAccess): {
  view: AdminGateView;
  retrying: boolean;
  retry: () => void;
} {
  const pullOut = useNotSyncedPull(access);
  const view = adminGateView(access, pullOut);
  const retryKind = view.kind === 'message' ? view.retry : null;
  const [retrying, setRetrying] = React.useState(false);
  const retry = React.useCallback(() => {
    if (retryKind === null) return;
    setRetrying(true);
    const again = retryKind === 'reread' ? retrySavedAccess() : syncNow();
    void again.catch(() => undefined).finally(() => setRetrying(false));
  }, [retryKind]);
  return { view, retrying, retry };
}

/** useAccessGate for the screen behind this side-menu link (an Admin screen). */
export function useAdminGate(href: string): ReturnType<typeof useAccessGate> {
  return useAccessGate(useDrawerEntryAccess(href));
}
