import { ROLE_LABELS, type Role } from '@stockpilot/core';

/**
 * The role shown under the user's name in the dashboard menu. Core labels the
 * owner and admins alike "Super Admin", so the owner is marked "(Owner)": an
 * admin can tell from the menu that they are not the owner, which the account
 * deletion text turns on ("if you are the only owner", A3 review). The viewer
 * role is "Viewer", the name the Team table and the Roles page use (N21); core
 * labels it "Read-Only Auditor", which the menu used to show.
 */
export function userMenuRoleLabel(role: Role): string {
  if (role === 'viewer') return 'Viewer';
  const label = ROLE_LABELS[role].label;
  return role === 'owner' ? `${label} (Owner)` : label;
}
