import { MODULE_REGISTRY, type ModuleId } from '@stockpilot/core';
import { describe, expect, it, vi } from 'vitest';

import { drawerSectionsFor, POLICIES_DRAWER_HREF, withPoliciesItem } from './drawer-nav';

// drawer-nav maps icon names to lucide components; the icons are irrelevant
// here and the native package does not load under node.
vi.mock('./nav-icons', () => ({ NAV_ICONS: new Proxy({}, { get: () => () => null }) }));

const EVERY_MODULE = new Set(Object.keys(MODULE_REGISTRY) as ModuleId[]);

/**
 * Policies (security tools part 8) in the side menu: a phone-only row at the
 * end of WORKSPACE, only once the member has had a policy in this workspace
 * (policies-state.ts), whatever their role, modules or permissions.
 */
describe('the Policies row', () => {
  it('is absent until the member has had a policy, and changes nothing else', () => {
    const sections = drawerSectionsFor('staff', EVERY_MODULE);
    expect(withPoliciesItem(sections, false, 'Policies')).toBe(sections);
  });

  it('sits at the end of WORKSPACE for every role, nowhere else', () => {
    for (const role of ['owner', 'admin', 'manager', 'staff', 'viewer'] as const) {
      const sections = withPoliciesItem(drawerSectionsFor(role, EVERY_MODULE), true, 'Policies');
      const workspace = sections.find((s) => s.label === 'WORKSPACE')!;
      expect(workspace.items.at(-1)).toMatchObject({ href: POLICIES_DRAWER_HREF, label: 'Policies' });
      const all = sections.flatMap((s) => s.items).filter((i) => i.href === POLICIES_DRAWER_HREF);
      expect(all, role).toHaveLength(1);
    }
  });

  it('with no WORKSPACE section (no module offers one), it makes one at the end', () => {
    const sections = withPoliciesItem([{ label: 'INVENTORY', items: [] }], true, 'Policies');
    expect(sections.map((s) => s.label)).toEqual(['INVENTORY', 'WORKSPACE']);
  });
});
