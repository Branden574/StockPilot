import { hasPermission, type Permission, type Role } from '@stockpilot/core';

/**
 * Settings > Team's role change on the phone: who is offered it, and the
 * question asked before it is saved.
 *
 * The change itself is saved by the server (members-api.ts, the route the
 * website's Team page shares), which checks members:update_role, makes the
 * change and records it. canChangeMemberRoles only decides whether the phone
 * offers the role picker; the server's answer is what counts.
 *
 * Pure: no platform or network import.
 */

/** "Manager" for 'manager': a role as the role picker spells it. */
export function roleLabel(role: string): string {
  return role ? role[0]!.toUpperCase() + role.slice(1) : role;
}

/**
 * The question asked before a member's role is changed: its title, the line
 * under it, and the two answers. `name` is the member as the role picker
 * names them.
 */
export function roleChangeQuestion(
  name: string,
  role: string,
): { title: string; message: string; change: string; keep: string } {
  return {
    title: `Change ${name}'s role to ${roleLabel(role)}?`,
    message: 'Their access changes right away.',
    change: 'Change role',
    keep: 'Keep role',
  };
}

/**
 * Whether the phone offers the role picker: the member holds
 * members:update_role, the permission the server checks.
 *
 * `permissions` is the EFFECTIVE set from useEffectivePermissions(), which is
 * `undefined` until the persisted set loads (and maps an empty persisted set
 * back to undefined, since no real member holds zero permissions). Falling back
 * to the STATIC role permissions in that window is what keeps every admin from
 * losing the affordance on a cold launch; an empty set here means "unknown",
 * never "revoked".
 */
export function canChangeMemberRoles(
  role: Role | null,
  permissions: ReadonlySet<Permission> | undefined,
): boolean {
  if (!role) return false;
  if (permissions && permissions.size > 0) return permissions.has('members:update_role');
  return hasPermission(role, 'members:update_role');
}
