import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { DEFAULT_MODULE_IDS, type ModuleId, type Permission, type Role } from '@stockpilot/core';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { attrText, parseTsx, tagOf, walkJsx, type JsxNode } from './__fixtures__/jsx-touch-audit';
import { screenCallback } from './__fixtures__/screen-functions';
import {
  ADMIN_NOT_AVAILABLE,
  ADMIN_RESTRICTED_TITLE,
  adminGateView,
  ACCESS_NOT_SYNCED_BODY,
  ACCESS_NOT_SYNCED_TITLE,
  ACCESS_UNREADABLE_TITLE,
} from './admin-gate-view';
import { createSequenceGuard } from './debounced-list-load';
import {
  drawerEntryAccess,
  modulePermissionAccess,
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

function inputs(over: {
  permissions?: Permission[];
  permissionsAnswered?: boolean | 'failed';
  role?: Role | null;
  modules?: ModuleId[];
  modulesAnswered?: false | 'saved' | 'nothing-saved' | 'failed';
}): ScreenAccessInputs {
  return {
    saved: {
      permissions: over.permissions ? new Set(over.permissions) : undefined,
      answered: over.permissionsAnswered ?? true,
    },
    modules: {
      modules: over.modules ? new Set(over.modules) : ALL_MODULES,
      answered: over.modulesAnswered ?? 'saved',
    },
    owner: { ownerId: ME, answered: true },
    liveUserId: ME,
    role: over.role === undefined ? 'admin' : over.role,
    roleLoading: false,
  };
}

const ask = (name: string) =>
  `You do not have access to ${name} in this workspace. Ask someone who manages roles to change your access.`;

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
    expect(ADMIN_RESTRICTED_TITLE).toBe('No access.');
    expect(ADMIN_NOT_AVAILABLE).toEqual({
      '/admin': ask('the Admin section'),
      '/admin/charters': ask('Charters'),
      '/admin/warehouses': ask('Warehouse setup'),
      '/admin/bins': ask('Bins'),
      '/admin/users': ask('Users'),
      '/admin/vendor-mappings': ask('Vendor mappings'),
      '/admin/uom-conversions': ask('UoM conversions'),
    });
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
      body: ACCESS_NOT_SYNCED_BODY.pull,
      retry: 'sync',
    });
    expect(ACCESS_NOT_SYNCED_TITLE).toBe('Not synced yet.');
    expect(ACCESS_NOT_SYNCED_BODY.pull).toBe(
      'This phone has not finished syncing this workspace. Check your connection, then pull down to try again.',
    );
    // Integrations has no pull: its words name its Refresh button.
    expect(adminGateView('not-synced', false, 'refresh')).toMatchObject({
      body: 'This phone has not finished syncing this workspace. Check your connection, then tap Refresh to try again.',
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
      /title="Audit"\s+italic="log\."\s+emptyIcon=\{FileLock\}\s+emptyTitle="Requires audit log access\."\s+emptyBody="Ask someone who manages roles in this workspace to grant audit log access\."/,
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
      "const access = useModulePermissionAccess('integrations', 'integrations:manage');",
    );
    expect(screen).toContain("const gate = useAccessGate(access, 'refresh');");
    expect(screen).toContain("const allowed = gate.view.kind === 'open';");
  });
});

describe('Integrations: not synced and unreadable come first, then the module, then the permission', () => {
  const src = code(INTEGRATIONS);
  // The screen's own words for each state (the EmptyState it draws when it
  // does not open), run with the gate's view and the saved module set.
  const empty = /<EmptyState\s+title=\{([\s\S]*?)\}\s+body=\{([\s\S]*?)\}\s+\/>/.exec(src)!;
  const said = (over: Parameters<typeof inputs>[0]) => {
    const input = inputs(over);
    const view = adminGateView(
      modulePermissionAccess('integrations', 'integrations:manage', input),
      false,
      'refresh',
    );
    const run = (expr: string) =>
      new Function('gate', 'enabled', `return (${expr});`)({ view }, input.modules.modules);
    return { kind: view.kind, title: run(empty[1]!), body: run(empty[2]!) };
  };

  it('a phone that has not synced (no modules saved) says so, never that the module is off', () => {
    const s = said({ permissions: undefined, modules: [], modulesAnswered: 'nothing-saved' });
    expect(s).toEqual({
      kind: 'message',
      title: 'Not synced yet.',
      body: 'This phone has not finished syncing this workspace. Check your connection, then tap Refresh to try again.',
    });
    // Saved permissions but no saved modules: still not synced.
    expect(
      said({ permissions: ['integrations:manage'], modules: [], modulesAnswered: 'nothing-saved' })
        .title,
    ).toBe('Not synced yet.');
  });

  it('access that could not be read says so, before the module', () => {
    const s = said({
      permissions: ['integrations:manage'],
      modules: [],
      modulesAnswered: 'failed',
    });
    expect(s.title).toBe('Could not check your access.');
    expect(s.body).toBe(SAVED_ACCESS_UNREADABLE);
  });

  it('synced, the module off: the module-off words', () => {
    expect(said({ permissions: ['integrations:manage'], modules: [] })).toEqual({
      kind: 'restricted',
      title: 'Integrations is not enabled.',
      body: 'The Integrations module is off for this workspace. An owner can enable it from the web app.',
    });
  });

  it('synced, the module on, the permission not held: No access.', () => {
    expect(said({ permissions: ['items:read'], role: 'admin', modules: ['integrations'] })).toEqual(
      {
        kind: 'restricted',
        title: 'No access.',
        body: 'You do not have permission to manage integrations in this workspace. Ask someone who manages roles to change your access.',
      },
    );
  });

  it('synced, the module on and the permission held: it opens', () => {
    expect(said({ permissions: ['integrations:manage'], modules: ['integrations'] }).kind).toBe(
      'open',
    );
  });
});

describe('a wrapped heading is centred in the access states, and only there', () => {
  const LIST = 'src/components/data-list-screen.tsx';
  const tree = (file: string) => parseTsx(readFileSync(path.join(MOBILE, file), 'utf8'), file);

  // The two headings of the list screen's panels: the empty one and the
  // failed one (No access. comes through the first, Not synced yet. and
  // Could not check your access. through the second).
  function headings() {
    const sf = tree(LIST);
    const found: { child: string; style: string | undefined }[] = [];
    walkJsx(sf, (el) => {
      if (tagOf(el, sf) !== 'Display' || !ts.isJsxElement(el)) return;
      const child = el.children
        .map((c) => c.getText(sf).trim())
        .filter(Boolean)
        .join('');
      if (child === '{failed.title}' || child === '{emptyTitle}') {
        found.push({ child, style: attrText(el, 'style', sf) });
      }
    });
    return { sf, found };
  }

  // The style each heading gets, worked out from the file's own expression and
  // its own `stateHeading` entry.
  function headingStyle(on: boolean): unknown[] {
    const { sf, found } = headings();
    let entry: string | undefined;
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAssignment(n) && n.name.getText(sf) === 'stateHeading') {
        entry = n.initializer.getText(sf);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(entry).toBe("{ textAlign: 'center' }");
    const styles = { stateHeading: new Function(`return (${entry});`)() as object };
    return found.map(
      (h) =>
        new Function('centerStateHeadings', 'styles', `return (${h.style});`)(
          on ? true : undefined,
          styles,
        ) as unknown,
    );
  }

  it('the list screen draws both headings through the one opt-in style', () => {
    const { found } = headings();
    expect(found.map((h) => h.child).sort()).toEqual(['{emptyTitle}', '{failed.title}']);
    for (const h of found) {
      expect(h.style).toBe('centerStateHeadings ? styles.stateHeading : undefined');
    }
  });

  it('prop off: neither heading gets any style, as before', () => {
    expect(headingStyle(false)).toEqual([undefined, undefined]);
  });

  it('prop on: both headings are centred', () => {
    expect(headingStyle(true)).toEqual([{ textAlign: 'center' }, { textAlign: 'center' }]);
  });

  it('the prop is optional and off unless a screen passes it', () => {
    const src = code(LIST).replace(/\s+/g, ' ');
    expect(src).toContain('centerStateHeadings?: boolean;');
    expect(src).toContain(' ItemSeparator, centerStateHeadings, }: {');
    expect(src.match(/styles\.stateHeading/g)).toHaveLength(2);
  });

  it.each(Object.keys(ADMIN_SCREENS))(
    '%s passes it in the restricted and message states only',
    (file) => {
      const sf = tree(file);
      const gated = new Set<JsxNode>();
      const visit = (n: ts.Node): void => {
        if (ts.isIfStatement(n)) {
          const cond = n.expression.getText(sf);
          if (
            cond === "gate.view.kind === 'restricted'" ||
            cond === "gate.view.kind === 'message'"
          ) {
            walkJsx(n.thenStatement, (el) => {
              if (tagOf(el, sf) === 'DataListScreen') gated.add(el);
            });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
      const lists: JsxNode[] = [];
      walkJsx(sf, (el) => {
        if (tagOf(el, sf) === 'DataListScreen') lists.push(el);
      });
      expect(gated.size).toBe(2);
      // The allowed state (and the Admin overview's wait) is drawn too, and
      // keeps its headings as before: a real "No bins yet." or a failed read.
      expect(lists.length).toBeGreaterThan(2);
      for (const el of lists) {
        expect(attrText(el, 'centerStateHeadings', sf)).toBe(gated.has(el) ? 'true' : undefined);
      }
    },
  );
});

describe('members and category access are saved by the server', () => {
  /** Every phone source file (not a test or a fixture), from apps/mobile. */
  function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(path.join(MOBILE, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(path.join(MOBILE, rel)).isDirectory()) {
        if (name !== '__fixtures__' && name !== 'node_modules') sources(rel, out);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        out.push(rel);
      }
    }
    return out;
  }

  /** A table's name as a string, in any of the three quotings. */
  const QUOTED = /(['"`])(organization_members|user_category_assignments)\1/g;
  const STATEMENT =
    /(?:\.from\(\s*|idReadSelect\(\s*[\w.]+,\s*)(['"`])(organization_members|user_category_assignments)\1[^;]*;/g;

  /** How often `src` names one of the tables, and each statement that does. */
  function scan(file: string, src: string) {
    const named = [...src.matchAll(QUOTED)].length;
    const found = [...src.matchAll(STATEMENT)].map((m) => ({
      file,
      table: m[2]!,
      statement: m[0].replace(/\s+/g, ' '),
    }));
    return { file, named, found };
  }
  const isWrite = (statement: string) => /\.(update|insert|upsert|delete)\(/.test(statement);

  const files = [...sources('app'), ...sources('src')]
    .map((file) => scan(file, code(file)))
    .filter((f) => f.named > 0);
  const sites = files.flatMap((f) => f.found);

  it('the phone only reads the two tables, and only in these files', () => {
    // A table named any other way (a const, a helper) would not be read by
    // this scan, so every naming must be one of the statements it found.
    for (const f of files) expect(f.found.length, f.file).toBe(f.named);
    expect([...new Set(sites.map((s) => `${s.file} ${s.table}`))].sort()).toEqual([
      'src/lib/members-api.ts organization_members',
      'src/lib/members-api.ts user_category_assignments',
      'src/lib/org-members.ts organization_members',
      'src/lib/use-role.ts organization_members',
      'src/lib/use-workspace.ts organization_members',
    ]);
    for (const s of sites) {
      expect(isWrite(s.statement), s.file).toBe(false);
      expect(/\.select\(|idReadSelect\(/.test(s.statement), s.file).toBe(true);
    }
  });

  it.each([
    ['single quotes', "'organization_members'"],
    ['double quotes', '"organization_members"'],
    ['a template literal', '`user_category_assignments`'],
  ])('the scan reads a table named in %s, and a save of it as a save', (_label, name) => {
    const read = scan('a.ts', `const r = await supabase.from(${name}).select('id');`);
    expect(read.named).toBe(1);
    expect(read.found).toHaveLength(1);
    expect(isWrite(read.found[0]!.statement)).toBe(false);
    for (const verb of ['update', 'insert', 'upsert', 'delete']) {
      const save = scan('a.ts', `await supabase\n  .from(${name})\n  .${verb}({ role })\n  .eq('id', id);`);
      expect(save.named, verb).toBe(1);
      expect(save.found, verb).toHaveLength(1);
      expect(isWrite(save.found[0]!.statement), verb).toBe(true);
    }
    // Named but not in a statement the scan reads: the counts differ.
    const other = scan('a.ts', `const T = ${name};\nawait supabase.from(T).update({ role });`);
    expect(other.named).toBe(1);
    expect(other.found).toHaveLength(0);
  });

  it('the Users screen saves a role and a category box through the two routes', () => {
    const users = code('app/(drawer)/admin/users.tsx').replace(/\s+/g, ' ');
    expect(users).toContain('result = await changeMemberRole(');
    expect(users).toContain(
      'const saved = await saveMemberCategoryGrant(member.id, categoryId, !isGranted, orgId, userId);',
    );
    const api = code('src/lib/members-api.ts').replace(/\s+/g, ' ');
    expect(api).toContain("return `/api/v1/members/${encodeURIComponent(memberId)}/role`;");
    expect(api).toContain(
      "return `/api/v1/members/${encodeURIComponent(memberId)}/category-access`;",
    );
    expect(api).toContain("method: 'PATCH', body: { role }, orgId, asUserId: userId,");
    expect(api).toContain("method: 'POST', body: { categoryId, granted }, orgId, asUserId: userId,");
  });
});
