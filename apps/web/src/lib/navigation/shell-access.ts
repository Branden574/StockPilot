import {
  can,
  countStartAllowed,
  resolveSurface,
  type ModuleId,
  type Permission,
  type Role,
} from '@stockpilot/core';

/**
 * Who is looking, as the shell knows it (the values the sidebar is drawn
 * from): the role, the effective permissions and the organization's modules.
 * The g / n shortcuts, the command search (command-palette.tsx) and the Help
 * page's tours list only what this person can open.
 *
 * No client boundary here: the shell's client components and the server
 * pages ask the one set of rules.
 */
export interface ShellAccess {
  role: Role;
  /** Effective permissions. Omitted: the role's defaults, as in the sidebar. */
  permissions?: readonly string[];
  enabledModules: readonly string[];
}

interface ResolvedAccess {
  ctx: { role: Role; permissions?: ReadonlySet<Permission> };
  modules: ReadonlySet<ModuleId>;
  /** Every link the sidebar would draw for this person. */
  sidebar: ReadonlySet<string>;
}

type PageRule = (access: ResolvedAccess, href: string) => boolean;

const always: PageRule = () => true;
/** The page applies the sidebar link's own rule, so the two cannot drift. */
const asInSidebar: PageRule = (a, href) => a.sidebar.has(href);
const moduleOn =
  (id: ModuleId): PageRule =>
  (a) =>
    a.modules.has(id);

/**
 * One rule per destination: the rule the PAGE itself applies when it is
 * opened (named beside each), never a stricter one. A destination is listed
 * for exactly the people its page lets in.
 */
const PAGE_RULES: Record<string, PageRule> = {
  '/dashboard': always,
  '/dashboard/settings': always,
  // inventory/page.tsx: items:read.
  '/dashboard/inventory': asInSidebar,
  // inventory/staging/page.tsx: items:read.
  '/dashboard/inventory/staging': asInSidebar,
  // categories/page.tsx: categories:read.
  '/dashboard/categories': asInSidebar,
  // locations/page.tsx: locations:read.
  '/dashboard/locations': asInSidebar,
  // suppliers/page.tsx: the module and suppliers:read (the sidebar draws the
  // link only when the module is on).
  '/dashboard/suppliers': asInSidebar,
  // The page asks for its module only (ModuleUnavailable). Procedures is
  // read by every member, though its sidebar link is for editors.
  '/dashboard/books': moduleOn('books'),
  '/dashboard/orders': moduleOn('orders'),
  '/dashboard/procedures': moduleOn('procedures'),
  // movements/page.tsx: activity_logs:read.
  '/dashboard/movements': asInSidebar,
  // team/page.tsx: members:invite.
  '/dashboard/team': asInSidebar,
  // reports/layout.tsx: reports:read.
  '/dashboard/reports': asInSidebar,
  // cycle-counts/page.tsx: the module, and cycle_counts:read or stock:adjust.
  '/dashboard/cycle-counts': asInSidebar,
  // purchase-orders/layout.tsx and page.tsx: the module and purchase_orders:read.
  '/dashboard/purchase-orders': asInSidebar,
  // ai/page.tsx: the module and items:update.
  '/dashboard/ai': asInSidebar,
  // maintenance/page.tsx: the module, and maintenance_requests:submit,
  // read_all or manage.
  '/dashboard/maintenance': asInSidebar,
  // inventory/new/page.tsx: items:create.
  '/dashboard/inventory/new': (a) => can(a.ctx, 'items:create'),
  // orders/new/page.tsx: orders:request and the module.
  '/dashboard/orders/new': (a) => a.modules.has('orders') && can(a.ctx, 'orders:request'),
  // purchase-orders/layout.tsx (purchase_orders:read), imports/layout.tsx
  // (purchase_orders:manage) and imports/page.tsx (the module); the sidebar
  // link asks the module and purchase_orders:manage.
  '/dashboard/purchase-orders/imports': (a, href) =>
    a.sidebar.has(href) && can(a.ctx, 'purchase_orders:read'),
  // settings/navigation/page.tsx: organization:update.
  '/dashboard/settings/navigation': (a) => can(a.ctx, 'organization:update'),
  // purchase-orders/new/page.tsx under the section layout, and the module
  // the save asks for.
  '/dashboard/purchase-orders/new': (a) =>
    a.modules.has('purchase_orders') &&
    can(a.ctx, 'purchase_orders:read') &&
    can(a.ctx, 'purchase_orders:manage'),
  // The server's own start rule (assertCountStartFloors) as a yes or no.
  '/dashboard/cycle-counts/new': (a) =>
    countStartAllowed({
      role: a.ctx.role,
      permissions: a.ctx.permissions,
      cycleCountsEnabled: a.modules.has('cycle_counts'),
    }),
};

/**
 * Answers "can this person open that page?" for the destinations the
 * shortcuts, the command search and the Help page's tours offer. A destination with no rule here is
 * not offered (a test holds every listed href to a rule).
 */
export function shellAccessFilter(access: ShellAccess): (href: string) => boolean {
  const permissions = access.permissions ? new Set(access.permissions as Permission[]) : undefined;
  const modules = new Set(access.enabledModules as ModuleId[]);
  const resolved: ResolvedAccess = {
    ctx: { role: access.role, permissions },
    modules,
    sidebar: new Set(
      resolveSurface('web_sidebar', { role: access.role, enabledModules: modules, permissions })
        .flatMap((section) => section.items)
        .map((item) => item.href),
    ),
  };
  return (href) => PAGE_RULES[href]?.(resolved, href) ?? false;
}
