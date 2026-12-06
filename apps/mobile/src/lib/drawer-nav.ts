import {
  MODULE_REGISTRY,
  type ModuleId,
  type NavSectionKey,
  type Permission,
  resolveSurface,
  type Role,
} from '@stockpilot/core';
import type { LucideIcon } from 'lucide-react-native';

import { NAV_ICONS } from './nav-icons';

/**
 * Drawer nav, derived from the shared @stockpilot/core MODULE_REGISTRY rather
 * than a hand-maintained array. `resolveSurface('mobile_drawer', …)` returns
 * the role-filtered, module-gated, sort-ordered nav; we map its icon-name
 * strings to lucide components and its section keys to the UPPERCASE headers
 * the drawer has always used. The web sidebar already derives the same way
 * (Task 9), so the two surfaces stay 1:1 with the registry.
 *
 * The `mobile_drawer` placements were first transcribed 1:1 from the old
 * static DRAWER_SECTIONS (sections, items, labels and the "TAB" badge — see
 * `inTabs`). Since the owner's decision of 2026-10-19 the drawer groups its
 * links like the web sidebar (Inventory, Fulfillment, Purchasing, Insights,
 * Workspace, Tools, Admin) and orders them as the approved "Five groups"
 * preview; drawer-nav.test.ts and core's resolve.test.ts pin that order.
 */
export interface DrawerNavItem {
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
  /** True iff this item is also reachable as a bottom tab (renders a "TAB" badge). */
  inTabs?: boolean;
}

export interface DrawerNavSection {
  label?: string;
  items: DrawerNavItem[];
}

// Mobile uses UPPERCASE section headers (matches today's drawer). The overview
// section renders with no header. FULFILLMENT, PURCHASING and INSIGHTS are the
// owner's regroup of 2026-10-19, the same sections as the web sidebar. Typed
// by the registry's own key list, so a section added there fails to compile
// here until it has a header, instead of drawing its links under none.
const SECTION_LABEL: Record<NavSectionKey, string | undefined> = {
  overview: undefined,
  inventory: 'INVENTORY',
  fulfillment: 'FULFILLMENT',
  purchasing: 'PURCHASING',
  insights: 'INSIGHTS',
  workspace: 'WORKSPACE',
  tools: 'TOOLS',
  admin: 'ADMIN',
};

/**
 * Set of `mobile_drawer` hrefs whose placement is `mobileTabEligible`. Drives
 * the "TAB" badge in the drawer. resolveSurface doesn't carry the flag through
 * (it's not navigation-relevant), so we read it straight off the registry.
 * Today that's: '/', '/inventory', '/books', '/receive', '/scan'.
 */
const TAB_ELIGIBLE_HREFS: Set<string> = new Set(
  Object.values(MODULE_REGISTRY).flatMap((def) =>
    def.placements
      .filter((p) => p.surface === 'mobile_drawer' && p.mobileTabEligible)
      .map((p) => p.href),
  ),
);

export function drawerSectionsFor(
  role: Role,
  enabledModules: Set<ModuleId>,
  permissions?: ReadonlySet<Permission>,
): DrawerNavSection[] {
  return resolveSurface('mobile_drawer', { role, enabledModules, permissions }).map((sec) => ({
    label: SECTION_LABEL[sec.section],
    items: sec.items.map((it) => ({
      id: `${it.moduleId}:${it.href}`,
      href: it.href,
      label: it.label,
      icon: NAV_ICONS[it.iconName] ?? NAV_ICONS.Box,
      inTabs: TAB_ELIGIBLE_HREFS.has(it.href),
    })),
  }));
}

/**
 * POLICIES (security tools part 8): a phone-only row, not in the registry
 * (the web lists its member page on the Security page and in its banner, not
 * in the sidebar). It goes at the end of WORKSPACE, after Settings and the
 * registry's own rows there, and only for a member who has had a policy in
 * this workspace on this phone (policies-state.ts policiesInMenu: the first
 * list read that held one). Every member may read their own policies, so it
 * asks no role, module or permission. The label is core's
 * (POLICY_MEMBER_COPY.pageTitle), never typed in the drawer.
 */
export const POLICIES_DRAWER_HREF = '/policies';

export function withPoliciesItem(
  sections: DrawerNavSection[],
  show: boolean,
  label: string,
): DrawerNavSection[] {
  if (!show) return sections;
  const item: DrawerNavItem = {
    id: `policies:${POLICIES_DRAWER_HREF}`,
    href: POLICIES_DRAWER_HREF,
    label,
    icon: NAV_ICONS.FileCheck ?? NAV_ICONS.Box,
  };
  const at = sections.findIndex((s) => s.label === SECTION_LABEL.workspace);
  if (at === -1) return [...sections, { label: SECTION_LABEL.workspace, items: [item] }];
  return sections.map((s, i) => (i === at ? { ...s, items: [...s.items, item] } : s));
}

/**
 * Whether the side menu lists `href` for this member: the very rule that draws
 * the menu (drawerSectionsFor, core resolveSurface on the mobile_drawer
 * surface). A screen reached another way (a Home card, a deep link, a
 * notification) asks this, so it never opens for a member the menu hides it
 * from, and the two can never disagree (screen-access.ts).
 */
export function drawerOffers(
  href: string,
  role: Role,
  enabledModules: Set<ModuleId>,
  permissions?: ReadonlySet<Permission>,
): boolean {
  return drawerSectionsFor(role, enabledModules, permissions).some((section) =>
    section.items.some((item) => item.href === href),
  );
}
