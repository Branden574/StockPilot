import type { Role } from './roles';
import { isAdminRole, ROLE_LABELS } from './terminology';

export const PERMISSIONS = [
  'organization:update',
  'billing:read',
  'billing:manage',
  'members:read',
  'members:invite',
  'members:remove',
  'members:update_role',
  'members:assign_categories',
  // Rentals: read is the auditor-grantable surface gate (list + detail pages).
  // Staff+ hold it by default (they already hold rentals:create); a viewer can
  // be granted it to see check-outs without being able to create or edit them.
  'rentals:read',
  'rentals:create',
  'rentals:manage',
  'items:read',
  'items:create',
  'items:update',
  'items:delete',
  'items:import',
  'items:export',
  'stock:adjust',
  'stock:transfer',
  // Movement notes: managers+ (or a granted staff/viewer) can ADD or EDIT the
  // free-text note on an existing stock_movement. The ledger stays append-only —
  // the edit path is a SECURITY DEFINER RPC (mig 0274) that touches ONLY the
  // notes column; quantity/type/actor/timestamp are never mutated. Every edit
  // is audited. Grantable so an admin can hand a specific staff/viewer temporary
  // note-correction rights and revoke later.
  'movements:edit_notes',
  'locations:read',
  'locations:manage',
  'categories:read',
  'categories:manage',
  'suppliers:read',
  'suppliers:manage',
  'purchase_orders:read',
  'purchase_orders:manage',
  'reports:read',
  'reports:export',
  'activity_logs:read',
  // Cycle counts: most actions (start, record, post) gate on stock:adjust
  // because they emit stock_movements. ASSIGN is a manager+-only call so
  // a staff/viewer can't reroute work to someone else. READ opens the list
  // and detail pages without any write ability — grantable to a viewer so
  // an auditor can inspect count history.
  'cycle_counts:read',
  'cycle_counts:assign',
  // Bundles: managers+ define and pre-assemble kit templates; staff+ run
  // distributions. Splitting the perms lets ops staff ship kits at events
  // without giving them write access to the kit recipe itself. READ opens
  // the bundles surface without recipe or distribution rights.
  'bundles:read',
  'bundles:manage',
  'bundles:distribute',
  // Order requests: viewer+ can SUBMIT a request (the explicit fix that
  // unlocks read-only users for ordering). Manager+ can approve / deny /
  // change status / mark delivered / regenerate the public token.
  'orders:request',
  'orders:approve',
  'orders:assign_delivery',
  // Ordering visibility (owner brief 2026-10-26, migration 0413): choose which
  // items and books appear in Place an Order and which are hidden from NEW
  // ordering. Managers, admins and owners hold it by default; staff and
  // viewers do not. PLATFORM-MANAGED (see PLATFORM_MANAGED_PERMISSIONS below):
  // only StockPilot support may allow it to, deny it to or reset it for one
  // member, and an explicit deny holds for the owner too. Holding it grants
  // nothing else (no stock edits, approvals or access changes).
  'orders:manage_catalog_visibility',
  // Public request links (public_requests module): create/disable the shared
  // /r/<token> links and curate exactly which items each link's catalog
  // exposes (per-link allowlist, public pool, qty caps). Admin-only by
  // default — a link config mistake exposes catalog data to anyone holding
  // the URL, the same blast radius as rotating the org token
  // (organization:update, also admin+).
  'public_links:manage',
  // B2B customers (b2b_portal module): manage customer accounts, portal user
  // invites, price lists, and per-customer catalogs. Manager+ — the same
  // people who approve the orders those customers place.
  'customers:manage',
  // Schedule events: manager+ creates/edits/deletes calendar entries.
  // Viewers can still read the calendar (RLS allows org members) but
  // can't mutate it. Without this gate, a viewer could call the
  // server actions directly and silently change anyone's events.
  // READ is the page/nav gate for the calendar itself — admin/manager by
  // default, grantable to staff/viewer for read-only calendar access.
  'schedule:read',
  'schedule:manage',
  // AI assistant configuration (embeddings backfill, model selection,
  // anything that burns external API quota). Admin-only so a manager
  // can't accidentally rerun a Gemini-heavy backfill across the whole
  // inventory. Used by /dashboard/settings/ai and the AI tile on
  // /dashboard/settings. Owners + admins.
  'ai:manage',
  // Connector integrations (QuickBooks Online export, future connectors).
  // Connect/disconnect a per-org connection + view sync health. Admin-only
  // (owner + admin via ALL_PERMISSIONS) because OAuth tokens grant external
  // accounting access; a manager must not be able to wire up or tear down
  // an export pipeline. Gated by the off-by-default `integrations` module.
  // Used by /dashboard/settings/integrations.
  'integrations:manage',
  // Carrier shipping (EasyPost labels + tracking). Connect the carrier
  // connection, buy labels, and view tracking. Admin-only (owner + admin via
  // ALL_PERMISSIONS) because the EasyPost API key buys real postage; a manager
  // must not be able to wire up the carrier or spend on labels. Gated by the
  // off-by-default `shipping` module. Mirrors `integrations:manage`.
  'shipping:manage',
  // Returns / RMA. Create a return from a fulfilled order, approve/deny it,
  // receive it (which pushes inventory back via restock or writes it off via
  // scrap), and close it. Granted to owner + admin (via ALL_PERMISSIONS) AND
  // MANAGER — warehouse managers physically handle returned goods and run the
  // disposition — but NOT staff/viewer. Gated by the off-by-default `returns`
  // module. READ opens the returns list/detail read-only — admin/manager by
  // default (mirrors who could see it before), grantable to an auditor.
  'returns:read',
  'returns:manage',
  // Sports module (self-contained, NO lot_serial dependency — owner decision
  // 2026-07-27): create sports categories/subcategories, edit tracking
  // profiles and size scales, override product grouping, and change an
  // item's tracking mode. Gated by the off-by-default `sports` module.
  'sports:manage',
  // Maintenance requests (maintenance_requests module — ACE only for now).
  // submit: create + view own + reopen own draft + add photos pre-archive.
  // read_all: see every request in the org (NOT internal notes, NOT config).
  // manage: assign a local StockPilot owner, internal notes, archive/correct.
  //   "Local owner" is a STOCKPILOT coordinator — never a Zendesk assignee.
  // configure: owner-only (filtered from admin below) — access grants,
  //   categories, notification audiences, share-link-in-email toggle.
  'maintenance_requests:submit',
  'maintenance_requests:read_all',
  'maintenance_requests:manage',
  'maintenance_requests:configure',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL_PERMISSIONS: Permission[] = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ALL_PERMISSIONS,
  admin: ALL_PERMISSIONS.filter(
    (p) => p !== 'billing:manage' && p !== 'maintenance_requests:configure',
  ),
  manager: [
    'members:read',
    'members:assign_categories',
    'items:read',
    'items:create',
    'items:update',
    'items:import',
    'items:export',
    'stock:adjust',
    'stock:transfer',
    'movements:edit_notes',
    'locations:read',
    'locations:manage',
    'categories:read',
    'categories:manage',
    'suppliers:read',
    'suppliers:manage',
    'purchase_orders:read',
    'purchase_orders:manage',
    'reports:read',
    'reports:export',
    'activity_logs:read',
    'cycle_counts:read',
    'cycle_counts:assign',
    'bundles:read',
    'bundles:manage',
    'bundles:distribute',
    'orders:request',
    'orders:approve',
    'orders:assign_delivery',
    // Ordering visibility: managers choose what Place an Order offers (0413
    // seeds the matching role_default_permissions row).
    'orders:manage_catalog_visibility',
    // Managers run the B2B relationships whose orders they approve.
    'customers:manage',
    'schedule:read',
    'schedule:manage',
    'rentals:read',
    'rentals:create',
    'rentals:manage',
    // Warehouse managers physically receive returned goods and run the
    // restock/scrap disposition, so they get full returns control. Staff and
    // viewers do not.
    'returns:read',
    'returns:manage',
    'sports:manage',
    'maintenance_requests:submit',
    'maintenance_requests:read_all',
    'maintenance_requests:manage',
  ],
  staff: [
    'members:read',
    'items:read',
    'items:create',
    'items:update',
    'items:import',
    'stock:adjust',
    'stock:transfer',
    'locations:read',
    'categories:read',
    'suppliers:read',
    'purchase_orders:read',
    'reports:read',
    // Staff hold the read perms for the surfaces they can already write to
    // (stock:adjust ⇒ cycle counts, bundles:distribute ⇒ bundles,
    // rentals:create ⇒ rentals) — zero behavior change, the pages simply gate
    // on :read now. NOT schedule:read / returns:read (those were manager+).
    'cycle_counts:read',
    'bundles:read',
    'bundles:distribute',
    'orders:request',
    'rentals:read',
    'rentals:create',
    'maintenance_requests:submit',
  ],
  viewer: [
    'members:read',
    'items:read',
    'locations:read',
    'categories:read',
    'suppliers:read',
    'purchase_orders:read',
    'orders:request',
    'maintenance_requests:submit',
  ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Effective-permission gate for a resolved request context. Reads the
 * caller's pre-computed effective permission set (static role defaults with
 * org-level role + per-user overrides already applied — see
 * effectivePermissions() and the app's loadEffectivePermissions()) rather than
 * the static `hasPermission(role, …)`. This is the app-layer twin of the SQL
 * has_permission(); use it for every request-scoped gate so configurable
 * overrides take effect. `hasPermission(role, …)` stays only where the role's
 * defaults are the point (the roles reference matrix) or where it cannot hand
 * a revoke back; apps/web's permission-fallback.guard.test.ts names each site
 * and why.
 */
export function can(
  ctx: { readonly role: Role; readonly permissions?: ReadonlySet<Permission> },
  permission: Permission,
): boolean {
  // Real request contexts (withContext / withApiContext / requireOrgContext)
  // carry the effective set, so overrides apply. Synthetic system contexts
  // (cron jobs, OAuth callbacks, tests) omit it and fall back to the static
  // role defaults — exactly their prior behavior, no override awareness needed.
  if (ctx.permissions) return ctx.permissions.has(permission);
  // A platform-managed key is decided per member (an explicit deny takes it
  // from a manager or the owner), so the role default alone never proves it:
  // without an effective set, fail closed.
  if (isPlatformManagedPermission(permission)) return false;
  return hasPermission(ctx.role, permission);
}

/**
 * Whether to OFFER Distribute on a bundle (web bundle page, phone bundle
 * screen). The permission alone is not enough: staff hold `bundles:distribute`
 * by default (commit 90195343), but the database has refused anyone below
 * manager since 0101 (`has_org_role(org, 'manager')` in distribute_bundle),
 * which raised the check on the mistaken premise that the permission was
 * manager-only. A staff member saw Distribute and got "Permission denied".
 * The control now follows both: the permission (overrides apply) AND manager
 * or above, so the screen offers exactly what the database accepts.
 */
export function canDistributeBundles(ctx: {
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
}): boolean {
  return roleCanHandOutKits(ctx.role) && can(ctx, 'bundles:distribute');
}

/**
 * Whether to OFFER New, Edit, Archive, Restore and Assemble on the kits pages
 * (B158 t). bundles:manage alone is not enough: the bundles_insert and
 * bundles_update policies admit manager or above only (0140), and
 * assemble_bundle asks has_org_role(org, 'manager') itself, so staff granted
 * bundles:manage by an override were offered buttons the database refused.
 * The control follows both, as canDistributeBundles does: the permission
 * (overrides apply) AND manager or above (the same role floor).
 */
export function canManageBundles(ctx: {
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
}): boolean {
  return roleCanHandOutKits(ctx.role) && can(ctx, 'bundles:manage');
}

/**
 * Whether a member's ROLE lets them hand out a kit, whatever their
 * permissions. distribute_bundle's body reads the kit with SELECT ... FOR
 * UPDATE, which the bundles_update policy's USING filters (manager or above),
 * and then asks has_org_role(org, 'manager') itself, so below manager the
 * database refuses every hand-out: from the Bundles page, the API and the
 * Schedule's completion alike. The permission is asked beside it where the
 * database asks it (canDistributeBundles above; the Schedule's completion
 * needs the role only, 0415). Every app check of the role floor (the bundle
 * page and the phone's Distribute, BundlesService.distribute and
 * ScheduleService.update) asks this one function, so a change of that floor
 * in the database is made here once. A role that is not one of the five
 * (unknown, empty, null or missing) answers false, so every check refuses.
 */
export function roleCanHandOutKits(role: Role): boolean {
  return ROLE_LABELS[role]?.isManager === true;
}

/**
 * Whether a member's ROLE lets them post a receipt on a purchase order,
 * whatever their permissions. post_receipt_v2 locks the purchase order with
 * SELECT ... FOR UPDATE, which purchase_orders_select and purchase_orders_update
 * filter (purchase_orders:read, and manager or purchase_orders:manage), and
 * then asks has_org_role(org, 'manager') itself, so below manager the
 * database refuses every receipt, a grant of purchase_orders:manage included. A role that is not one of the five answers
 * false.
 */
export function roleCanReceivePurchaseOrders(role: Role): boolean {
  return ROLE_LABELS[role]?.isManager === true;
}

/**
 * Whether a member may post a receipt: the rule the database applies, asked
 * in one place by ReceivingService.postReceipt, the web purchase order page
 * and the phone's purchase order screen.
 *   - manager or above (roleCanReceivePurchaseOrders: post_receipt_v2's own
 *     check, and the order's row lock);
 *   - stock:adjust (the post_receipt_v2 wrapper asks has_permission; an
 *     override applies through the effective set);
 *   - purchase_orders:read (the order's row lock reads it under
 *     purchase_orders_select, so a member without it gets po_not_found).
 * A grant of purchase_orders:manage below manager stops at the role check.
 * Reversing a receipt asks the same rule: reverse_receipt's wrapper asks
 * has_permission(stock:adjust), its body asks has_org_role(org, 'manager')
 * and locks the receipt's purchase order as the caller, so
 * ReceivingService.reverseReceipt and the web's Reverse ask this function
 * too (the phone does not reverse receipts).
 * supabase/tests/receipt_post_rule.test.sql pins the database's side for
 * every role and override, for a post and for a reversal, and
 * receipt-post-rule.parity.test.ts in apps/web checks this function against
 * the same table.
 */
export function canPostReceipt(ctx: {
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
}): boolean {
  return (
    roleCanReceivePurchaseOrders(ctx.role) &&
    can(ctx, 'stock:adjust') &&
    can(ctx, 'purchase_orders:read')
  );
}

/** Said where Receive would be, and as the refusal of a receipt post, to a
 *  member below manager. Web and phone. */
export const RECEIVE_MANAGER_ONLY_COPY = 'Only a manager can receive purchase orders.';

/** The refusal of a receipt reversal to a member below manager (canPostReceipt
 *  is false for them while they hold stock:adjust). */
export const REVERSE_MANAGER_ONLY_COPY = 'Only a manager can reverse a receipt.';

/**
 * Whether to OFFER changes to the organization's setup: its warehouses, its
 * charters and their links, and the public request settings (the message on
 * every public request page and which warehouses take public requests). The
 * permission alone is not enough: an owner or admin can give
 * organization:update ('Edit organization details') to a manager, staff member
 * or viewer, but every write policy on these rows asks the admin role
 * (organizations_update, charters_admin_write and warehouses_admin_write in
 * 0140, wc_admin_write in 0321). Such a member's change was refused, or
 * changed no row while the screen said it was saved (B99). The controls and
 * the services follow both: owner or admin AND the permission, so a revoked
 * admin is refused too.
 */
export function canEditOrganizationSetup(ctx: {
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
}): boolean {
  return isAdminRole(ctx.role) && can(ctx, 'organization:update');
}

/**
 * Whether to OFFER a setting that is stored on a row only an owner or admin
 * may write: the automatic archiving, deletion and reordering settings (the
 * module row's settings; the module rules ask the admin role) and the email
 * routing and procedure category rules (admin and organization:update). The
 * permission alone is not enough: items:update, items:delete and
 * purchase_orders:manage can be held by a manager, but the row rule asks the
 * admin role, so such a member's save changed no row. The controls and the
 * actions follow both: owner or admin AND the permission.
 */
export function canEditAdminOnlySetting(
  ctx: {
    readonly role: Role;
    readonly permissions?: ReadonlySet<Permission>;
  },
  permission: Permission,
): boolean {
  return isAdminRole(ctx.role) && can(ctx, permission);
}

/** Said to a member below admin who holds the permission of an admin-only setting. */
export const ADMIN_ONLY_SETTING_COPY =
  'Only owners and admins can change this setting. Nothing was saved.';

export function assertPermission(role: Role, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new Error(`Permission denied: ${role} cannot ${permission}`);
  }
}

// ── Configurable permissions (org-level overrides) ─────────────────────────
// Admins/owners can grant or revoke individual permissions per role and per
// user on top of the static ROLE_PERMISSIONS defaults above. Resolution order
// (last wins): static default → role override → user override. Owner is
// immutable — always all permissions — so an org can never lock itself out.
//
// IMPORTANT: these deltas are also resolved in SQL by public.has_permission()
// (migration 0207) for RLS. The static defaults are mirrored into the global
// `role_default_permissions` table by that migration; a change to
// ROLE_PERMISSIONS here REQUIRES a matching migration so the two agree. pgTAP
// (0207 tests) asserts parity.

const PERMISSION_SET = new Set<string>(PERMISSIONS);

/**
 * PLATFORM-MANAGED permissions (ordering visibility, migration 0413). Only
 * StockPilot support, through the platform console, may give one member an
 * explicit allow or deny, or reset them to their role default; ordinary
 * owners and admins use their default but cannot delegate it. For these keys,
 * for EVERY role including the owner, resolution is: explicit user deny, then
 * explicit user allow, then the role default. Role-level overrides of them are
 * ignored here and refused by the database.
 *
 * The SQL twin is public._platform_managed_permissions(); the parity test in
 * permissions.test.ts reads it from the migrations. The database refuses every
 * write of these keys to user_permission_overrides, role_permission_overrides
 * and role_default_permissions except from platform_set_permission_exception
 * (tg_platform_managed_permission_guard, 42501 permission_platform_managed).
 */
export const PLATFORM_MANAGED_PERMISSIONS = ['orders:manage_catalog_visibility'] as const;
export type PlatformManagedPermission = (typeof PLATFORM_MANAGED_PERMISSIONS)[number];

export function isPlatformManagedPermission(
  permission: string,
): permission is PlatformManagedPermission {
  return (PLATFORM_MANAGED_PERMISSIONS as readonly string[]).includes(permission);
}

/** The words every org-level permission editor answers for a platform-managed
 *  key (the database raises the same sentence). */
export const PLATFORM_MANAGED_PERMISSION_COPY = 'This permission is managed by StockPilot support.';

/**
 * A FALLBACK set (an override read that failed, a static role default) with
 * every platform-managed key removed: without the member's own rows nobody
 * can tell whether StockPilot denied it, so such a set never grants it.
 * Returns a new set.
 */
export function withoutPlatformManaged(permissions: ReadonlySet<Permission>): Set<Permission> {
  const out = new Set<Permission>(permissions);
  for (const key of PLATFORM_MANAGED_PERMISSIONS) out.delete(key);
  return out;
}

export interface PermissionOverride {
  permission: Permission;
  /** true = grant a permission the role lacks; false = revoke one it has. */
  granted: boolean;
}

/**
 * Resolves a role's effective permission set after applying org-level role
 * overrides and per-user overrides. Pure — the DB equivalent is
 * public.has_permission() (and, for the platform-managed keys,
 * public.can_manage_order_catalog()). Unknown permission strings (e.g. a
 * deleted perm still referenced by a stale override row) are ignored
 * defensively.
 *
 * Platform-managed keys (PLATFORM_MANAGED_PERMISSIONS): role overrides are
 * ignored for every role, and a user override applies to every role,
 * the owner included.
 */
export function effectivePermissions(
  role: Role,
  roleOverrides: readonly PermissionOverride[] = [],
  userOverrides: readonly PermissionOverride[] = [],
): Set<Permission> {
  // Owner is never editable — always the full set. This is the lockout escape
  // hatch: even if every other role is stripped bare, the owner can fix it.
  // The one exception is a platform-managed key StockPilot support explicitly
  // denied to this member (the owner's brief: "an explicit deny overrides the
  // normal manager/admin/owner default"). That key edits no permission, so
  // the escape hatch is intact.
  if (role === 'owner') {
    const set = new Set<Permission>(ALL_PERMISSIONS);
    for (const o of userOverrides) {
      if (!o.granted && isPlatformManagedPermission(o.permission)) set.delete(o.permission);
    }
    return set;
  }

  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  const apply = (overrides: readonly PermissionOverride[], level: 'role' | 'user'): void => {
    for (const o of overrides) {
      if (!PERMISSION_SET.has(o.permission)) continue; // defensive: skip unknown
      // Only the platform sets a platform-managed key, and only per member.
      if (level === 'role' && isPlatformManagedPermission(o.permission)) continue;
      if (o.granted) set.add(o.permission);
      else set.delete(o.permission);
    }
  };
  apply(roleOverrides, 'role'); // role-level first…
  apply(userOverrides, 'user'); // …then user-level wins
  return set;
}

/**
 * Permissions whose GRANT is fully effective end-to-end today — i.e. the
 * app-layer gate is the sole write-enforcer (reads/exports: RLS already lets
 * any org member through), OR the write-path RLS has been migrated to
 * has_permission(). Granting anything NOT in this set still passes the app
 * gate but the row-level write may be blocked by has_org_role until its RLS is
 * migrated (P3). A REVOKE always takes effect at the app gate, which is
 * checked before the DB write, regardless of this set: every gate reads the
 * member's effective set (apps/web's permission-fallback guard keeps the
 * role's static defaults out of them), and an override set the app cannot read
 * refuses the request instead of falling back to the role's defaults (docket
 * S19). The database enforces a revoke only where the path asks
 * has_permission() without a role floor beside it: a has_org_role() OR term
 * admits that role whatever its overrides say. The matrix UI uses this set to
 * warn admins which grants are "rolling out".
 *
 * Exceptions inside this set, stated here so a grant is not read as wider than
 * it is: the settings screens of automatic archiving (items:update), automatic
 * deletion of archived items (items:delete) and automatic reordering
 * (purchase_orders:manage) save to the module row's settings, which the
 * database lets only an owner or admin write, so the screens and their
 * actions ask the admin role as well (canEditAdminOnlySetting). The same holds
 * for organization:update, which is not in this set: email routing, procedure
 * categories and the organization's setup need the admin role beside it.
 */
export const FULLY_GRANTABLE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  // Reads — RLS allows any active org member; app gate is the only restriction.
  'members:read',
  'items:read',
  'locations:read',
  'categories:read',
  'suppliers:read',
  // RLS enforces it (purchase_orders_select), and binds managers and admins
  // too: no purchase order policy widens the read.
  'purchase_orders:read',
  'reports:read',
  'activity_logs:read',
  'billing:read',
  // Auditor read surfaces (mig 0279) — RLS read floors verified per table:
  // bundles / returns SELECT policies allow any active org member; schedule
  // allows org members (with a warehouse condition); rentals and (since S48)
  // cycle_counts reads are warehouse-scoped like items:read, so an auditor
  // who needs every warehouse gets the all-warehouses flag. Within the
  // member's warehouses the app-layer gate is the sole restriction, so a
  // grant is fully effective there. cycle_counts and cycle_count_lines also
  // ask for cycle_counts:read or stock:adjust in the database (0513).
  'cycle_counts:read',
  'schedule:read',
  'bundles:read',
  'rentals:read',
  'returns:read',
  // Exports — no row write; app gate is the sole enforcer.
  'items:export',
  'reports:export',
  // Write paths whose RLS has been migrated to has_permission():
  //   purchase orders (mig 0208); items/stock/locations/categories/suppliers/
  //   orders (mig 0212). Granting any of these to a role/user is fully
  //   effective end-to-end.
  //
  //   'orders:approve' was HALF true here from 0212 until 0348. 0212 migrated
  //   the order_requests RLS, so Deny (a plain UPDATE) honoured a grant — but
  //   every approval path is a SECURITY DEFINER RPC (approve_order_request,
  //   approve_partial, close_partial, resume_fulfillment, reopen_picking,
  //   assign_picking, cancel_order_request) and those still gated on
  //   has_org_role('manager'), a pure role-rank lookup that never reads the
  //   override tables. A granted staff member saw the Approve button (this set
  //   suppresses the matrix's "Grant rolling out" badge) and got "Only
  //   managers can approve requests". Migration 0348 gives all seven
  //   `has_org_role('manager') OR has_permission(org,'orders:approve')`, so the
  //   claim this comment makes is now true for it. Migration 0390 removes the
  //   has_org_role term from those seven, hold_order_stock,
  //   revise_order_needed_by, order_readiness_facts and the three order
  //   policies, and assign_order_delivery / mark_order_in_transit ask
  //   orders:approve too, so a REVOKE is effective in the database for every
  //   approval-class action: approve, deny, approve partial, cancel other
  //   people's orders, hold stock, change needed-by, pick slip, packing slips,
  //   stage, assign the picker or the driver, mark in transit, reopen, resume
  //   and close. Still decided by manager ROLE in the database, so a manager
  //   whose orders:approve is removed keeps them there: finishing or
  //   releasing picking someone else claimed (complete_picking,
  //   partial_pick_line, release_picking; both apps still offer it by role),
  //   recording a paper signature (confirm_physical_signature: a manager or
  //   the assigned driver; neither app offers it to such a manager unless
  //   they are the driver, follow-up 4) and the shortfall PO drafter. Order
  //   attachments follow orders:approve and write access to the order's
  //   warehouse in the database (0576) and in both apps. Neither app offers a
  //   viewer an approval-class action even with the grant: the app refuses
  //   every write for a viewer (assertWarehouseAccess). Before adding a
  //   permission to this set, check the RPCs the feature calls, not just its
  //   table RLS.
  'purchase_orders:manage',
  'items:create',
  'items:update',
  'items:delete',
  'stock:adjust',
  // Movement note editing — the write path is a has_permission-gated SECURITY
  // DEFINER RPC (mig 0274), so a grant is fully effective end-to-end.
  'movements:edit_notes',
  'locations:manage',
  'categories:manage',
  'suppliers:manage',
  'orders:approve',
  //   public request links (mig 0261) — RLS is has_permission-based from day
  //   one, so a grant is fully effective end-to-end.
  'public_links:manage',
  // Sports module — the write-path RLS in 0294 uses has_permission(), so a
  // grant is fully effective end-to-end.
  'sports:manage',
  // Maintenance requests (mig 0314) — RLS is has_permission-based from day
  // one, so grants are fully effective end-to-end. configure stays out:
  // owner-only by design (C2), not a rollout gap.
  'maintenance_requests:submit',
  'maintenance_requests:read_all',
  'maintenance_requests:manage',
  // Returns (mig 0394, returns RX-1): every RMA write is a SECURITY DEFINER
  // function that gates on has_permission(org,'returns:manage') plus write
  // access to the order's warehouse (create, approve, deny, receive, cancel,
  // plan, close, and the restated ledger.process_return_disposition); the
  // four raw write policies and the two API guards hold the same pair, so
  // the warehouse bounds a grant on every path. A grant is fully effective
  // end-to-end, and a revoke is effective in the database.
  'returns:manage',
  // Ordering visibility (mig 0413): the one write path,
  // set_order_catalog_visibility, gates on can_manage_order_catalog, which is
  // has_permission plus the explicit deny, and the item scope is read access.
  // Platform-managed: only StockPilot support grants it, per member.
  'orders:manage_catalog_visibility',
  // Integrations and shipping (mig 0545): the integration tables' row rules
  // ask has_permission (rls_orgs_with_permission) with no role floor. EasyPost
  // connection rows follow shipping:manage and every other provider's follow
  // integrations:manage, as the services gate them; webhook endpoints and
  // deliveries follow integrations:manage; a failed export's replay takes
  // either key. connection_mappings and carrier_shipments are written by the
  // service role only, and a member's own write can never set a connection's
  // Vault pointer or change its id or provider. The OAuth callbacks check the
  // member's effective set before their service-role writes. So a grant is
  // fully effective end-to-end, and a revoke is effective in the database.
  'integrations:manage',
  'shipping:manage',
]);

/**
 * Human-readable metadata for each permission. Powers the
 * /dashboard/settings/roles reference page. Keep `group` consistent
 * inside a feature area — the page groups + sorts by it.
 */
export interface PermissionMeta {
  group: string;
  label: string;
  description: string;
}

export const PERMISSION_META: Record<Permission, PermissionMeta> = {
  'organization:update': {
    group: 'Organization',
    label: 'Edit organization details',
    description: 'Rename the workspace, change terminology labels. Also opens the Admin section.',
  },
  'billing:read': {
    group: 'Organization',
    label: 'View billing',
    description: 'See current plan, invoices, payment method.',
  },
  'billing:manage': {
    group: 'Organization',
    label: 'Manage billing',
    description: 'Change plan, update payment method, cancel subscription.',
  },
  'activity_logs:read': {
    group: 'Organization',
    label: 'View audit log',
    description: 'See every privileged action across the org.',
  },

  'members:read': {
    group: 'Members',
    label: 'View members',
    description: 'See who is in the workspace and their roles.',
  },
  'members:invite': {
    group: 'Members',
    label: 'Invite members',
    description: 'Send invitations to new users.',
  },
  'members:remove': {
    group: 'Members',
    label: 'Remove members',
    description: 'Revoke a member’s access.',
  },
  'members:update_role': {
    group: 'Members',
    label: 'Change member roles',
    description: 'Promote, demote, or reassign team members.',
  },
  'members:assign_categories': {
    group: 'Members',
    label: 'Restrict viewer category access',
    description:
      'Grant or revoke a viewer’s access to specific inventory categories.',
  },

  'items:read': {
    group: 'Items',
    label: 'View items',
    description: 'Browse the inventory list, books, item details.',
  },
  'items:create': {
    group: 'Items',
    label: 'Create items',
    description: 'Add new items (and sized variants) to inventory.',
  },
  'items:update': {
    group: 'Items',
    label: 'Edit items',
    description: 'Change item details, prices, rack, supplier.',
  },
  'items:delete': {
    group: 'Items',
    label: 'Delete items',
    description: 'Soft-delete items from inventory.',
  },
  'items:import': {
    group: 'Items',
    label: 'Import CSV',
    description: 'Bulk-create items from a CSV upload.',
  },
  'items:export': {
    group: 'Items',
    label: 'Export items',
    description: 'Download Items and Books as PDF, Excel or CSV files.',
  },

  'stock:adjust': {
    group: 'Stock',
    label: 'Adjust on-hand',
    description: 'Add or remove stock with an audited movement.',
  },
  'stock:transfer': {
    group: 'Stock',
    label: 'Transfer stock',
    description: 'Move stock between locations or warehouses.',
  },
  'movements:edit_notes': {
    group: 'Stock',
    label: 'Edit movement notes',
    description:
      'Add or change the note on a stock movement. Every change is recorded in the audit log.',
  },

  'locations:read': {
    group: 'Locations',
    label: 'View locations',
    description: 'See the locations list.',
  },
  'locations:manage': {
    group: 'Locations',
    label: 'Manage locations',
    description: 'Create, rename, archive locations.',
  },

  'categories:read': {
    group: 'Categories',
    label: 'View categories',
    description: 'See the category list and assignments.',
  },
  'categories:manage': {
    group: 'Categories',
    label: 'Manage categories',
    description: 'Create, edit, archive categories. Flag size variants.',
  },

  'suppliers:read': {
    group: 'Suppliers',
    label: 'View suppliers',
    description: 'See the suppliers list.',
  },
  'suppliers:manage': {
    group: 'Suppliers',
    label: 'Manage suppliers',
    description: 'Create, edit, archive suppliers.',
  },

  'purchase_orders:read': {
    group: 'Purchase orders',
    label: 'View purchase orders',
    description: 'See draft, approved, in-transit, received POs.',
  },
  'purchase_orders:manage': {
    group: 'Purchase orders',
    label: 'Manage purchase orders',
    description: 'Create, approve, and cancel POs. Receiving a PO needs a manager or above.',
  },

  'reports:read': {
    group: 'Reports',
    label: 'View reports',
    description: 'Open the reports dashboard.',
  },
  'reports:export': {
    group: 'Reports',
    label: 'Export reports',
    description: 'Download reports as CSV or PDF.',
  },

  'cycle_counts:read': {
    group: 'Cycle counts',
    label: 'View cycle counts',
    description: 'Open the cycle counts list and see count details and history.',
  },
  'cycle_counts:assign': {
    group: 'Cycle counts',
    label: 'Assign cycle counts',
    description: 'Route a cycle count to another team member.',
  },

  'bundles:read': {
    group: 'Bundles',
    label: 'View bundles',
    description: 'See bundle (kit) recipes and past distributions.',
  },
  'bundles:manage': {
    group: 'Bundles',
    label: 'Manage bundles',
    description: 'Define and edit bundle (kit) recipes.',
  },
  'bundles:distribute': {
    group: 'Bundles',
    label: 'Distribute bundles',
    description: 'Run a bundle distribution (ship kits at events).',
  },

  'orders:request': {
    group: 'Order requests',
    label: 'Submit order requests',
    description: 'Submit a request for goods. Includes viewers.',
  },
  'orders:approve': {
    group: 'Order requests',
    label: 'Approve / fulfill orders',
    description: 'Approve, deny, ship, and mark delivered.',
  },
  'orders:assign_delivery': {
    group: 'Order requests',
    label: 'Assign deliveries',
    description: 'Assign a staged delivery to a driver. Manager+ only.',
  },
  'orders:manage_catalog_visibility': {
    group: 'Order requests',
    label: 'Manage order items',
    description:
      "Choose which items and books appear in Place an Order. Does not allow editing stock, approving orders or changing anyone's access.",
  },
  'public_links:manage': {
    group: 'Order requests',
    label: 'Manage public request links',
    description:
      'Create and disable public order-request links and curate which items each link exposes.',
  },

  'customers:manage': {
    group: 'Customers',
    label: 'Manage B2B customers',
    description:
      'Create customer accounts, invite portal users, and set their price lists and catalogs.',
  },

  'schedule:read': {
    group: 'Schedule',
    label: 'View schedule',
    description: 'Open the calendar and see scheduled events.',
  },
  'schedule:manage': {
    group: 'Schedule',
    label: 'Manage schedule',
    description: 'Create, edit, delete calendar entries.',
  },

  'ai:manage': {
    group: 'Organization',
    label: 'Manage AI assistant',
    description: 'Run semantic-search embeddings backfill and configure AI features.',
  },

  'integrations:manage': {
    group: 'Organization',
    label: 'Manage integrations',
    description: 'Connect, disconnect, and monitor connectors like QuickBooks Online.',
  },

  'shipping:manage': {
    group: 'Organization',
    label: 'Manage shipping',
    description: 'Connect a carrier (EasyPost), buy shipping labels, and view tracking.',
  },

  'returns:read': {
    group: 'Returns',
    label: 'View returns',
    description: 'See return (RMA) requests, their line items, and status.',
  },
  'returns:manage': {
    group: 'Returns',
    label: 'Manage returns',
    description:
      'Create a return from a fulfilled order, approve/deny it, receive it (restock or scrap), and close it.',
  },

  'rentals:read': {
    group: 'Rentals',
    label: 'View rentals',
    description: 'See active and past check-outs of circulating assets.',
  },
  'rentals:create': {
    group: 'Rentals',
    label: 'Check items out and back in',
    description:
      'Create a rental (check out circulating assets like canopies) and mark them returned.',
  },
  'rentals:manage': {
    group: 'Rentals',
    label: 'Cancel and edit rentals',
    description:
      'Cancel an active rental, edit lines on an active rental. Manager+ only.',
  },

  'sports:manage': {
    group: 'Inventory',
    label: 'Manage sports products',
    description:
      'Create sports categories and subcategories, edit tracking profiles and size scales, override product grouping, and change an item tracking mode.',
  },

  'maintenance_requests:submit': {
    group: 'Maintenance',
    label: 'Submit maintenance requests',
    description: 'Create maintenance requests, view own requests and photos, reopen the email draft.',
  },
  'maintenance_requests:read_all': {
    group: 'Maintenance',
    label: 'View all maintenance requests',
    description: 'See every maintenance request in the organization, with search and filters.',
  },
  'maintenance_requests:manage': {
    group: 'Maintenance',
    label: 'Manage maintenance requests',
    description: 'Assign a StockPilot owner, add internal notes, archive or correct requests.',
  },
  'maintenance_requests:configure': {
    group: 'Maintenance',
    label: 'Configure maintenance requests',
    description: 'Owner only: access grants, categories, notification audiences, share-link settings.',
  },
};

// Every group used in PERMISSION_META must appear here. The two consumers
// (settings/roles page + role-permission-matrix) append any unlisted group
// alphabetically at the END, so an omission doesn't hide a group — it just
// renders out of place. Keep this list exhaustive so ordering is intentional.
export const PERMISSION_GROUP_ORDER: ReadonlyArray<string> = [
  'Items',
  'Inventory',
  'Stock',
  'Locations',
  'Categories',
  'Suppliers',
  'Purchase orders',
  'Order requests',
  'Customers',
  'Returns',
  'Rentals',
  'Cycle counts',
  'Bundles',
  'Schedule',
  'Maintenance',
  'Reports',
  'Members',
  'Organization',
];
