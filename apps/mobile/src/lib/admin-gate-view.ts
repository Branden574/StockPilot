import type { ScreenAccess } from './screen-access';
import { SAVED_ACCESS_UNREADABLE } from './screen-access';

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
 *   - denied: the restricted screen under the screen's own title, with words
 *     that name no role ('restricted');
 *   - not synced yet, or unreadable: its own message, and a pull (or Refresh)
 *     syncs or reads the saved access again ('message').
 */
export type AdminGateView =
  | { kind: 'open' }
  | { kind: 'wait' }
  | { kind: 'restricted' }
  | { kind: 'message'; title: string; body: string; retry: 'sync' | 'reread' };

/** Not synced yet on these screens: the heading, and its words by how the screen retries. */
export const ACCESS_NOT_SYNCED_TITLE = 'Not synced yet.';
export const ACCESS_NOT_SYNCED_BODY = {
  pull: 'This phone has not finished syncing this workspace. Check your connection, then pull down to try again.',
  refresh:
    'This phone has not finished syncing this workspace. Check your connection, then tap Refresh to try again.',
} as const;
/** The title over SAVED_ACCESS_UNREADABLE on these screens. */
export const ACCESS_UNREADABLE_TITLE = 'Could not check your access.';

export function adminGateView(
  access: ScreenAccess,
  pullOut: boolean,
  retryBy: 'pull' | 'refresh' = 'pull',
): AdminGateView {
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
        : {
            kind: 'message',
            title: ACCESS_NOT_SYNCED_TITLE,
            body: ACCESS_NOT_SYNCED_BODY[retryBy],
            retry: 'sync',
          };
    case 'unreadable':
      return {
        kind: 'message',
        title: ACCESS_UNREADABLE_TITLE,
        body: SAVED_ACCESS_UNREADABLE,
        retry: 'reread',
      };
  }
}

/**
 * The heading of the restricted screen on the seven organization:update
 * screens and Settings > Integrations (the page keeps the screen's own title).
 */
export const ADMIN_RESTRICTED_TITLE = 'No access.';

const noAccessTo = (name: string) =>
  `You do not have access to ${name} in this workspace. Ask someone who manages roles to change your access.`;

/**
 * What the restricted screen says, per Admin screen. One form throughout,
 * naming no role: "You do not have access to <name> in this workspace. Ask
 * someone who manages roles to change your access."
 */
export const ADMIN_NOT_AVAILABLE = {
  '/admin': noAccessTo('the Admin section'),
  '/admin/charters': noAccessTo('Charters'),
  '/admin/warehouses': noAccessTo('Warehouse setup'),
  '/admin/bins': noAccessTo('Bins'),
  '/admin/users': noAccessTo('Users'),
  '/admin/vendor-mappings': noAccessTo('Vendor mappings'),
  '/admin/uom-conversions': noAccessTo('UoM conversions'),
} as const;
