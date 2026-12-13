import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  FULLY_GRANTABLE_PERMISSIONS,
  hasPermission,
  isPlatformManagedPermission,
  PERMISSIONS,
  PERMISSION_META,
} from '@stockpilot/core';

vi.mock('@/server/actions/permissions', () => ({
  setRolePermissionOverrideAction: vi.fn(async () => ({ ok: true, data: null })),
  setUserPermissionOverrideAction: vi.fn(async () => ({ ok: true, data: null })),
  applyAuditorPresetAction: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock('sonner', () => ({
  toast: { loading: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

import { RolePermissionMatrix } from './role-permission-matrix';

const label = (who: string, perm: (typeof PERMISSIONS)[number]) =>
  `${who} — ${PERMISSION_META[perm].label}`;

/**
 * Manage integrations and Manage shipping are fully grantable: the integration
 * tables' row rules ask has_permission, so a grant to a manager, or to one
 * member, carries no "grant rolling out" mark. A key still rolling out keeps
 * the mark, which the control box in each case shows.
 */
describe('RolePermissionMatrix: Manage integrations and Manage shipping are fully grantable', () => {
  const ROLLING_OUT = 'Grant takes full effect after the row-level enforcement rollout';
  const KEYS = ['integrations:manage', 'shipping:manage'] as const;
  /** A key a manager lacks by default that is still rolling out. */
  const STILL_ROLLING = PERMISSIONS.find(
    (p) =>
      !FULLY_GRANTABLE_PERMISSIONS.has(p) &&
      !hasPermission('manager', p) &&
      !isPlatformManagedPermission(p) &&
      !(KEYS as readonly string[]).includes(p),
  )!;
  const badgeIn = (box: HTMLElement) => within(box.closest('td')!).queryByLabelText(ROLLING_OUT);

  it.each(KEYS)('a manager role given %s shows no rolling-out mark', (key) => {
    render(
      <RolePermissionMatrix
        roleOverrides={[
          { role: 'manager', permission: key, granted: true },
          { role: 'manager', permission: STILL_ROLLING, granted: true },
        ]}
        userOverrides={[]}
        members={[]}
      />,
    );
    const box = screen.getByRole('checkbox', { name: label('Manager', key) });
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(badgeIn(box)).toBeNull();
    const control = screen.getByRole('checkbox', { name: label('Manager', STILL_ROLLING) });
    expect(control).toHaveAttribute('aria-checked', 'true');
    expect(badgeIn(control)).not.toBeNull();
  });

  it.each(KEYS)('a member given %s shows no rolling-out mark', (key) => {
    render(
      <RolePermissionMatrix
        roleOverrides={[]}
        userOverrides={[
          { user_id: 'u-mgr', permission: key, granted: true },
          { user_id: 'u-mgr', permission: STILL_ROLLING, granted: true },
        ]}
        members={[{ userId: 'u-mgr', name: 'Morgan', role: 'manager' }]}
      />,
    );
    const panel = screen.getByRole('region', { name: 'Permissions for Morgan' });
    const box = within(panel).getByRole('checkbox', { name: label('Morgan', key) });
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(badgeIn(box)).toBeNull();
    const control = within(panel).getByRole('checkbox', { name: label('Morgan', STILL_ROLLING) });
    expect(badgeIn(control)).not.toBeNull();
  });
});
