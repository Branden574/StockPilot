import {
  can,
  canDistributeBundles,
  canPostReceipt,
  dbPermissionRefusedCopy,
  RECEIVE_MANAGER_ONLY_COPY,
  roleCanReceivePurchaseOrders,
  type Permission,
  type Role,
} from '@stockpilot/core';

/**
 * COSMETIC write-CTA gate for mobile screens, driven by the effective
 * permission set from useEffectivePermissions().
 *
 * `undefined` (perms not loaded yet — fresh install, offline before first
 * sync) falls back to SHOWING the CTA, i.e. today's behavior: like the
 * drawer's nav gating, this is cosmetic only — the API independently
 * enforces permissions server-side (assertPermission + RLS), so a briefly
 * over-shown button 403s on use rather than leaking a capability. Once the
 * set loads, the CTA follows the real grant.
 */
export function showWriteCta(
  perms: ReadonlySet<Permission> | undefined,
  permission: Permission,
): boolean {
  return perms === undefined ? true : perms.has(permission);
}

/**
 * The same gate for a screen that ALSO knows the member's role — ONE rule for
 * every control on that screen that the server checks with the same
 * permission. The item screen had two for 'stock:adjust': its quick adjust
 * used showWriteCta, while "Remove from rack" used "manager or above, else the
 * role's defaults with overrides". They disagreed both ways: a manager whose
 * stock:adjust an admin revoked (a 0207 override; only the owner is immune)
 * still saw "Remove from rack", and a viewer saw the quick-adjust buttons for
 * as long as the permission set took to load.
 *
 *   • Effective set loaded → it decides. It is the set the server's
 *     assertPermission checks, overrides included, whatever the role.
 *   • Not loaded, role known → the role's static defaults (core's can()
 *     without a set), so a viewer is never offered a write meanwhile.
 *   • Neither known → show, as showWriteCta does: the API is the real gate.
 *
 * Cosmetic like showWriteCta; the route refuses on its own.
 */
export function showWriteCtaForRole(
  role: Role | null,
  perms: ReadonlySet<Permission> | undefined,
  permission: Permission,
): boolean {
  if (perms !== undefined) return perms.has(permission);
  if (role !== null) return can({ role }, permission);
  return true;
}

/**
 * The bundle screen's Distribute section. Unlike the other write CTAs it is
 * NOT shown while the role is unknown: the server refuses distribution below
 * manager (0101) although staff hold `bundles:distribute`, so the section
 * appears only when the role is known to be manager or above AND the permission
 * holds (the loaded effective set when there is one, else the role's defaults).
 * The same rule as the web bundle page (core canDistributeBundles), so the
 * phone never offers a distribution it would queue and see refused.
 *
 * KNOWN LIMIT, KEPT ON PURPOSE (review F5, 2026-09-27). The role is cached in
 * memory only (role-cache.ts), so after a cold start with no connection it
 * stays unknown and a manager does not see Distribute until the role is read:
 * the next time a screen that reads it (this one included) opens with a
 * connection. The section is simply absent meanwhile; nothing on the screen
 * says the person cannot distribute. Showing it on the permission alone would
 * offer staff a distribution the server refuses, which is what this gate fixed.
 * The What's New entry for this change says it needs a connection.
 */
export function showDistributeCta(
  role: Role | null,
  perms: ReadonlySet<Permission> | undefined,
): boolean {
  if (role === null) return false;
  return canDistributeBundles(perms === undefined ? { role } : { role, permissions: perms });
}

/**
 * The purchase order screen's Scan, quantities and Post receipt. Like
 * Distribute, NOT shown while the role is unknown: the database posts a
 * receipt only for a manager or above (post_receipt_v2's own check, and the
 * order's row lock), although staff hold stock:adjust. Offered when the role
 * is known and core canPostReceipt holds (manager or above with stock:adjust
 * and purchase_orders:read;
 * the saved effective set when there is one, else the role's defaults): the
 * rule ReceivingService.postReceipt and the web page ask, from the same role
 * and permissions /api/v1/me/permissions sends.
 * Cosmetic: the route refuses on its own.
 */
export function showReceiveCta(
  role: Role | null,
  perms: ReadonlySet<Permission> | undefined,
): boolean {
  if (role === null) return false;
  return canPostReceipt(perms === undefined ? { role } : { role, permissions: perms });
}

/**
 * The notice the purchase order screen shows where receiving would be, for a
 * member it does not offer receiving to: the missing permission without
 * stock:adjust (the words the server's refusal maps to), who receives for a
 * role below manager, and none while the role is unknown or when receiving is
 * offered.
 */
export function receiveNoticeFor(
  role: Role | null,
  perms: ReadonlySet<Permission> | undefined,
): string | null {
  if (!showWriteCtaForRole(role, perms, 'stock:adjust')) {
    return dbPermissionRefusedCopy('receipt_post');
  }
  if (role === null || roleCanReceivePurchaseOrders(role)) return null;
  return RECEIVE_MANAGER_ONLY_COPY;
}

/**
 * The Home screen's Bundles card subtitle, for EVERY role.
 *
 * It read "Distribute kits & assembled stock" to everyone (simulator walk
 * 2026-09-27), which offered staff an action the bundle screen withholds from
 * them (showDistributeCta above: manager or above). The card opens the bundle
 * list, which every role may read, so it names what is there and no action.
 * Role-neutral rather than gated, so Home needs no role or permission read
 * for one line, and the words never depend on whether those reads arrived.
 */
export const HOME_BUNDLES_SUBTITLE = 'Kits and assembled stock';
