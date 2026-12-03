import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { DEFAULT_MODULE_IDS, type ModuleId, type Permission, type Role } from '@stockpilot/core';
import { describe, expect, it, vi } from 'vitest';

import { screenCallback } from './__fixtures__/screen-functions';
import {
  ADMIN_NOT_AVAILABLE,
  ADMIN_RESTRICTED_TITLE,
  adminGateView,
  ACCESS_NOT_SYNCED_TITLE,
  ACCESS_UNREADABLE_TITLE,
} from './admin-gate-view';
import { createSequenceGuard } from './debounced-list-load';
import {
  drawerEntryAccess,
  NOT_SYNCED_YET,
  permissionAccess,
  SAVED_ACCESS_UNREADABLE,
  type ScreenAccessInputs,
} from './screen-access';

// drawer-nav maps icon names to lucide components; the icons are irrelevant
// here and the native package does not load under node.
vi.mock('./nav-icons', () => ({ NAV_ICONS: new Proxy({}, { get: () => () => null }) }));

/**
 * THE PHONE'S ADMIN SCREENS FOLLOW THE PERMISSION, NOT THE ROLE.
 *
 * The web's Admin pages open on organization:update (the /dashboard/admin
 * layout), and the side menu's Admin links follow the same permission (core
 * registry). The phone's Admin screens used to check the role themselves
 * (useRole().isAdmin), so an admin whose permission was removed still saw
 * them and a member granted it was turned away. Each screen now asks the side
 * menu's own rule (useAdminGate, screen-access.ts drawerEntryAccess), and
 * Settings > Integrations asks integrations:manage, the permission the web's
 * Integrations page checks.
 */

const MOBILE = path.resolve(__dirname, '../..');
const code = (file: string) =>
  readFileSync(path.join(MOBILE, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const ADMIN_SCREENS = {
  'app/(drawer)/admin/index.tsx': '/admin',
  'app/(drawer)/admin/charters.tsx': '/admin/charters',
  'app/(drawer)/admin/warehouses.tsx': '/admin/warehouses',
  'app/(drawer)/admin/bins.tsx': '/admin/bins',
  'app/(drawer)/admin/users.tsx': '/admin/users',
  'app/(drawer)/admin/vendor-mappings.tsx': '/admin/vendor-mappings',
  'app/(drawer)/admin/uom-conversions.tsx': '/admin/uom-conversions',
  'app/(drawer)/admin/audit.tsx': '/admin/audit',
} as const;
const AUDIT = 'app/(drawer)/admin/audit.tsx';
const SETTINGS = 'app/(drawer)/settings.tsx';
const INTEGRATIONS = 'app/(drawer)/settings/integrations.tsx';

const ALL_MODULES = new Set<ModuleId>(DEFAULT_MODULE_IDS);
const ME = 'u-me';

function inputs(over: { permissions?: Permission[]; role?: Role | null }): ScreenAccessInputs {
  return {
    saved: {
      permissions: over.permissions ? new Set(over.permissions) : undefined,
      answered: true,
    },
    modules: { modules: ALL_MODULES, answered: 'saved' },
    owner: { ownerId: ME, answered: true },
    liveUserId: ME,
    role: over.role === undefined ? 'admin' : over.role,
    roleLoading: false,
  };
}

describe('no Admin screen gates on the role', () => {
  it.each(Object.entries(ADMIN_SCREENS))('%s asks the side menu for %s', (file, href) => {
    const src = code(file);
    expect(src).not.toMatch(/\bisAdmin\b/);
    expect(src).not.toMatch(/\bisAdminRole\b/);
    expect(src).toContain(`const gate = useAdminGate('${href}');`);
    // The restricted screen is the gate's answer, never a role's.
    expect(src).toContain("if (gate.view.kind === 'restricted') {");
    // Not synced yet and unreadable access have their own words and a retry.
    expect(src).toContain("if (gate.view.kind === 'message') {");
    expect(src).toContain('failed={{ title: gate.view.title, body: gate.view.body }}');
    expect(src).toContain('onRefresh={gate.retry}');
  });

  it('Settings and Integrations do not gate on the role either', () => {
    for (const file of [SETTINGS, INTEGRATIONS]) {
      expect(code(file), file).not.toMatch(/\bisAdmin\b/);
    }
  });

  it('the restricted words name no role', () => {
    for (const file of [...Object.keys(ADMIN_SCREENS), SETTINGS, INTEGRATIONS]) {
      const src = code(file);
      expect(src, file).not.toMatch(/owners and admins|admins and owners/i);
      expect(src, file).not.toContain('Admin only.');
      expect(src, file).not.toContain('Admins only.');
      expect(src, file).not.toContain('Ask an admin');
      expect(src, file).not.toContain('your role changed');
    }
    expect(ADMIN_RESTRICTED_TITLE).toBe('Restricted access');
    for (const words of Object.values(ADMIN_NOT_AVAILABLE)) {
      expect(words).toMatch(/ (is|are) not available to you in this workspace\.$/);
    }
    // Each of the seven organization:update screens uses its own entry.
    for (const [file, href] of Object.entries(ADMIN_SCREENS)) {
      if (file === AUDIT) continue;
      expect(code(file)).toContain(`emptyBody={ADMIN_NOT_AVAILABLE['${href}']}`);
    }
  });
});

describe('who an Admin screen opens for', () => {
  it.each(Object.values(ADMIN_SCREENS).filter((h) => h !== '/admin/audit'))(
    '%s: organization:update, whatever the role',
    (href) => {
      const view = (permissions: Permission[], role: Role) =>
        adminGateView(drawerEntryAccess(href, inputs({ permissions, role })), false).kind;
      expect(view(['organization:update'], 'viewer')).toBe('open');
      expect(view(['items:read', 'activity_logs:read'], 'admin')).toBe('restricted');
      expect(view(['items:read'], 'owner')).toBe('restricted');
    },
  );

  it('the four other answers: the spinner, or the words with a retry', () => {
    expect(adminGateView('unknown', false)).toEqual({ kind: 'wait' });
    expect(adminGateView('not-synced', true)).toEqual({ kind: 'wait' });
    expect(adminGateView('not-synced', false)).toEqual({
      kind: 'message',
      title: ACCESS_NOT_SYNCED_TITLE,
      body: NOT_SYNCED_YET,
      retry: 'sync',
    });
    expect(adminGateView('unreadable', false)).toEqual({
      kind: 'message',
      title: ACCESS_UNREADABLE_TITLE,
      body: SAVED_ACCESS_UNREADABLE,
      retry: 'reread',
    });
  });
});

describe('Audit log with saved permissions that lack activity_logs:read', () => {
  const saved = inputs({ permissions: ['items:read', 'organization:update'], role: 'admin' });

  it('shows the restricted screen, even to an admin, and reads nothing', async () => {
    const view = adminGateView(drawerEntryAccess('/admin/audit', saved), false);
    expect(view.kind).toBe('restricted');

    const src = code(AUDIT);
    // The screen's own answer to that view is the restricted screen…
    const restricted = src.slice(src.indexOf("if (gate.view.kind === 'restricted') {"));
    expect(restricted).toMatch(
      /title="Restricted"\s+italic="access\."\s+emptyIcon=\{FileLock\}\s+emptyTitle="Requires audit log access\."\s+emptyBody="Ask someone who manages roles in this workspace to grant the Activity logs permission\."/,
    );
    // …with no pass-through while permissions load and no role shortcut.
    expect(src).toContain("const canView = gate.view.kind === 'open';");
    expect(src).not.toContain('perms === undefined');

    // And its own load reads nothing for it.
    const from = vi.fn();
    const load = screenCallback<() => Promise<void>>(AUDIT, 'load', {
      orgId: 'org-a',
      canView: view.kind === 'open',
      supabase: { from },
      setList: () => undefined,
      setFailed: () => undefined,
      setLoading: () => undefined,
      isRowPersonDeleted: () => false,
      guard: { current: createSequenceGuard() },
      console: { warn: vi.fn() },
    });
    await load();
    expect(from).not.toHaveBeenCalled();
  });

  it('opens for a viewer granted it', () => {
    const granted = inputs({ permissions: ['activity_logs:read'], role: 'viewer' });
    expect(adminGateView(drawerEntryAccess('/admin/audit', granted), false).kind).toBe('open');
  });
});

describe('the Admin overview lists only what the side menu would open', () => {
  const src = code('app/(drawer)/admin/index.tsx');
  const hrefs = [...src.matchAll(/\{ href: '([^']+)', label: /g)].map((m) => m[1]!);
  const filter = /return LINKS\.filter\(\(_, i\) => access\[i\] === 'allowed'\);/;

  it('filters its links by the menu’s answer for each', () => {
    expect(hrefs).toEqual([
      '/admin/charters',
      '/admin/warehouses',
      '/admin/bins',
      '/admin/users',
      '/admin/vendor-mappings',
      '/admin/uom-conversions',
      '/cycle-counts',
      '/admin/audit',
    ]);
    expect(src).toContain('const linkAccess = useDrawerEntriesAccess(LINK_HREFS);');
    expect(src).toMatch(filter);
  });

  it('Audit log and Count history only for a member who can open them', () => {
    const shown = (permissions: Permission[]) =>
      hrefs.filter(
        (h) => drawerEntryAccess(h, inputs({ permissions, role: 'staff' })) === 'allowed',
      );
    expect(shown(['organization:update'])).toEqual([
      '/admin/charters',
      '/admin/warehouses',
      '/admin/bins',
      '/admin/users',
      '/admin/vendor-mappings',
      '/admin/uom-conversions',
    ]);
    expect(shown(['organization:update', 'activity_logs:read', 'cycle_counts:read'])).toEqual(
      hrefs,
    );
  });
});

describe('Settings shows the Integrations row by integrations:manage and the module', () => {
  const src = code(SETTINGS);
  const canExpr = /const canManageIntegrations = ([^;]+);/.exec(src)![1]!;
  const showExpr = /const showIntegrations = ([^;]+);/.exec(src)![1]!;
  const shows = (permissions: Permission[], role: Role, modules: ModuleId[]) => {
    const usePermissionAccess = (perm: Permission) =>
      permissionAccess(perm, inputs({ permissions, role }));
    const canManageIntegrations = new Function('usePermissionAccess', `return (${canExpr});`)(
      usePermissionAccess,
    ) as boolean;
    return new Function('enabledModules', 'canManageIntegrations', `return (${showExpr});`)(
      new Set(modules),
      canManageIntegrations,
    ) as boolean;
  };

  it('the module on and the permission held: shown, whatever the role', () => {
    expect(shows(['integrations:manage'], 'staff', ['integrations'])).toBe(true);
  });
  it('the permission not held: hidden, even for an admin', () => {
    expect(shows(['items:read'], 'admin', ['integrations'])).toBe(false);
  });
  it('the module off: hidden, even with the permission', () => {
    expect(shows(['integrations:manage'], 'owner', [])).toBe(false);
  });
  it('the Integrations screen opens on the same two', () => {
    const screen = code(INTEGRATIONS);
    expect(screen).toContain(
      "const gate = useAccessGate(usePermissionAccess('integrations:manage'));",
    );
    expect(screen).toContain(
      "const allowed = enabled.has('integrations') && gate.view.kind === 'open';",
    );
  });
});
