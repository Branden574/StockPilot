import type { ScreenAccess } from './screen-access';
import { NOT_SYNCED_YET, SAVED_ACCESS_UNREADABLE } from './screen-access';

/**
 * WHAT AN ADMIN SCREEN (AND SETTINGS > INTEGRATIONS) SHOWS, BY THE MEMBER'S
 * ACCESS.
 *
 * The phone's Admin screens open for the member the side menu offers them to
 * (screen-access.ts drawerEntryAccess: organization:update, the permission the
 * web's Admin pages check; Audit log: activity_logs:read), never by role.
 * Settings > Integrations opens on integrations:manage the same way. Each
 * screen answers the access as the Bundles screen does (bundles-gate-view.ts):
 *   - allowed: the screen itself ('open');
 *   - unknown, or not synced yet while the sync asked for is out: the spinner
 *     ('wait');
 *   - denied: the restricted screen, with words that name no role
 *     ('restricted');
 *   - not synced yet, or unreadable: its own message, and a pull (or Refresh)
 *     syncs or reads the saved access again ('message').
 */
export type AdminGateView =
  | { kind: 'open' }
  | { kind: 'wait' }
  | { kind: 'restricted' }
  | { kind: 'message'; title: string; body: string; retry: 'sync' | 'reread' };

/** The title over NOT_SYNCED_YET on these screens. */
export const ACCESS_NOT_SYNCED_TITLE = 'Not synced yet.';
/** The title over SAVED_ACCESS_UNREADABLE on these screens. */
export const ACCESS_UNREADABLE_TITLE = 'Could not check your access.';

export function adminGateView(access: ScreenAccess, pullOut: boolean): AdminGateView {
  switch (access) {
    case 'allowed':
      return { kind: 'open' };
    case 'unknown':
      return { kind: 'wait' };
    case 'denied':
      return { kind: 'restricted' };
    case 'not-synced':
      return pullOut
        ? { kind: 'wait' }
        : { kind: 'message', title: ACCESS_NOT_SYNCED_TITLE, body: NOT_SYNCED_YET, retry: 'sync' };
    case 'unreadable':
      return {
        kind: 'message',
        title: ACCESS_UNREADABLE_TITLE,
        body: SAVED_ACCESS_UNREADABLE,
        retry: 'reread',
      };
  }
}

/** The title of the restricted screen on the seven organization:update screens. */
export const ADMIN_RESTRICTED_TITLE = 'Restricted access';

/**
 * What the restricted screen says, per Admin screen. One form throughout:
 * "<screen> is (are) not available to you in this workspace.", naming no role.
 */
export const ADMIN_NOT_AVAILABLE = {
  '/admin': 'The Admin section is not available to you in this workspace.',
  '/admin/charters': 'Charters are not available to you in this workspace.',
  '/admin/warehouses': 'Warehouse setup is not available to you in this workspace.',
  '/admin/bins': 'Bins are not available to you in this workspace.',
  '/admin/users': 'Users are not available to you in this workspace.',
  '/admin/vendor-mappings': 'Vendor mappings are not available to you in this workspace.',
  '/admin/uom-conversions': 'UoM conversions are not available to you in this workspace.',
} as const;
