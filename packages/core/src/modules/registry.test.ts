import { describe, expect, it } from 'vitest';
import { PLAN_IDS, PLANS } from '../constants/plans';
import { PACK_PRESETS } from './presets';
import {
  MODULE_REGISTRY,
  DEFAULT_MODULE_IDS,
  modulesForPack,
  type DomainPack,
  type ModuleId,
} from './registry';

describe('MODULE_REGISTRY', () => {
  it('every module id matches its record key', () => {
    for (const [key, def] of Object.entries(MODULE_REGISTRY)) expect(def.id).toBe(key);
  });
  it('dependsOn references only known modules and is acyclic', () => {
    const ids = new Set(Object.keys(MODULE_REGISTRY));
    for (const def of Object.values(MODULE_REGISTRY))
      for (const dep of def.dependsOn) expect(ids.has(dep)).toBe(true);
    const seenGlobal = new Set<string>();
    const visit = (id: string, stack: Set<string>) => {
      if (stack.has(id)) throw new Error(`cycle through ${id}`);
      if (seenGlobal.has(id)) return;
      stack.add(id);
      for (const d of MODULE_REGISTRY[id as ModuleId].dependsOn) visit(d, stack);
      stack.delete(id);
      seenGlobal.add(id);
    };
    expect(() => Object.keys(MODULE_REGISTRY).forEach((id) => visit(id, new Set()))).not.toThrow();
  });
  it('every nav placement href is unique per surface', () => {
    const seen = new Set<string>();
    for (const def of Object.values(MODULE_REGISTRY))
      for (const p of def.placements) {
        const k = `${p.surface}:${p.href}`;
        expect(seen.has(k)).toBe(false);
        seen.add(k);
      }
  });
  it('DEFAULT_MODULE_IDS = the charter pack set and includes every core module', () => {
    const core = Object.values(MODULE_REGISTRY)
      .filter((m) => m.tier === 'core')
      .map((m) => m.id);
    for (const id of core) expect(DEFAULT_MODULE_IDS).toContain(id);
    expect(modulesForPack('charter_school').sort()).toEqual([...DEFAULT_MODULE_IDS].sort());
  });
  it('integrations is an optional, OFF-by-default module (not in any pack)', () => {
    const integrations = MODULE_REGISTRY['integrations' as ModuleId];
    expect(integrations).toBeDefined();
    expect(integrations.tier).toBe('optional');
    expect(integrations.defaultOnFor).toEqual([]);
    expect(DEFAULT_MODULE_IDS).not.toContain('integrations');
    // OFF for every pack — never auto-enabled.
    expect(modulesForPack('charter_school')).not.toContain('integrations');
    expect(modulesForPack('distribution')).not.toContain('integrations');
    expect(modulesForPack('agriculture_food')).not.toContain('integrations');
    expect(modulesForPack('retail_backroom')).not.toContain('integrations');
    expect(modulesForPack('light_3pl')).not.toContain('integrations');
  });
  it('shipping is an optional, OFF-by-default module (not in any pack)', () => {
    const shipping = MODULE_REGISTRY['shipping' as ModuleId];
    expect(shipping).toBeDefined();
    expect(shipping.tier).toBe('optional');
    expect(shipping.defaultOnFor).toEqual([]);
    expect(shipping.permissions).toContain('shipping:manage');
    expect(shipping.ownsTables).toContain('carrier_shipments');
    expect(DEFAULT_MODULE_IDS).not.toContain('shipping');
    // OFF for every pack — never auto-enabled.
    expect(modulesForPack('charter_school')).not.toContain('shipping');
    expect(modulesForPack('distribution')).not.toContain('shipping');
    expect(modulesForPack('agriculture_food')).not.toContain('shipping');
    expect(modulesForPack('retail_backroom')).not.toContain('shipping');
    expect(modulesForPack('light_3pl')).not.toContain('shipping');
  });
  it('returns is an optional, OFF-by-default module (not in any pack)', () => {
    const returns = MODULE_REGISTRY['returns' as ModuleId];
    expect(returns).toBeDefined();
    expect(returns.tier).toBe('optional');
    expect(returns.defaultOnFor).toEqual([]);
    expect(returns.permissions).toContain('returns:manage');
    expect(returns.ownsTables).toEqual(expect.arrayContaining(['returns', 'return_lines']));
    expect(returns.apiPrefixes).toContain('/api/returns');
    expect(DEFAULT_MODULE_IDS).not.toContain('returns');
    // OFF for every pack — never auto-enabled.
    expect(modulesForPack('charter_school')).not.toContain('returns');
    expect(modulesForPack('distribution')).not.toContain('returns');
    expect(modulesForPack('agriculture_food')).not.toContain('returns');
    expect(modulesForPack('retail_backroom')).not.toContain('returns');
    expect(modulesForPack('light_3pl')).not.toContain('returns');
  });
  it('planning is an optional module on by default for the supply-heavy packs only', () => {
    const planning = MODULE_REGISTRY['planning' as ModuleId];
    expect(planning).toBeDefined();
    expect(planning.tier).toBe('optional');
    // Reuses the PO permission — no new permission axis.
    expect(planning.permissions).toEqual(['purchase_orders:manage']);
    expect(planning.dependsOn).toEqual(expect.arrayContaining(['inventory', 'purchase_orders']));
    expect(planning.surfaces).toEqual(['web']);
    expect(planning.ownsTables).toEqual([]);
    // On by default for distribution / agriculture_food / light_3pl.
    expect(modulesForPack('distribution')).toContain('planning');
    expect(modulesForPack('agriculture_food')).toContain('planning');
    expect(modulesForPack('light_3pl')).toContain('planning');
    // OFF (opt-in) for charter_school + retail_backroom.
    expect(DEFAULT_MODULE_IDS).not.toContain('planning');
    expect(modulesForPack('charter_school')).not.toContain('planning');
    expect(modulesForPack('retail_backroom')).not.toContain('planning');
    // Its single web placement's `requires` is in its permissions array.
    const placement = planning.placements.find((p) => p.surface === 'web_sidebar');
    expect(placement?.href).toBe('/dashboard/planning');
    expect(placement?.requires).toBe('purchase_orders:manage');
  });
  it('covers the current web sidebar hrefs', () => {
    const webHrefs = Object.values(MODULE_REGISTRY)
      .flatMap((m) => m.placements)
      .filter((p) => p.surface === 'web_sidebar')
      .map((p) => p.href);
    for (const href of [
      '/dashboard',
      '/dashboard/inventory',
      '/dashboard/books',
      '/dashboard/categories',
      '/dashboard/tags',
      '/dashboard/movements',
      '/dashboard/rentals',
      '/dashboard/bundles',
      '/dashboard/orders',
      '/dashboard/cycle-counts',
      '/dashboard/procedures',
      '/dashboard/purchase-orders',
      '/dashboard/purchase-orders/imports',
      '/dashboard/locations',
      '/dashboard/suppliers',
      '/dashboard/reports',
      '/dashboard/ai',
      '/dashboard/schedule',
      '/dashboard/notifications',
      '/dashboard/team',
      '/dashboard/support',
      '/dashboard/settings',
      '/dashboard/admin',
      '/dashboard/admin/charters',
      '/dashboard/admin/warehouses',
      '/dashboard/admin/bins',
      '/dashboard/admin/users',
      '/dashboard/admin/vendor-mappings',
      '/dashboard/admin/uom-conversions',
      '/dashboard/admin/reconciliation',
      '/dashboard/audit',
    ])
      expect(webHrefs).toContain(href);
  });
  it('covers the current mobile drawer hrefs', () => {
    const drawerHrefs = Object.values(MODULE_REGISTRY)
      .flatMap((m) => m.placements)
      .filter((p) => p.surface === 'mobile_drawer')
      .map((p) => p.href);
    for (const href of [
      '/',
      '/inventory',
      '/tags',
      '/movements',
      '/categories',
      '/locations',
      '/reports',
      '/notifications',
      '/team',
      '/settings',
      '/admin',
      '/admin/charters',
      '/admin/warehouses',
      '/admin/bins',
      '/admin/users',
      '/admin/vendor-mappings',
      '/admin/uom-conversions',
      '/admin/audit',
      '/scan',
      '/books',
      '/rentals',
      '/bundles',
      '/orders',
      '/cycle-counts',
      '/procedures',
      '/purchase-orders',
      '/receive',
      '/po-imports',
      '/suppliers',
      '/ai',
      '/schedule',
    ])
      expect(drawerHrefs).toContain(href);
  });
  // The inverse of the test above, and the one that actually catches a dead
  // link: the containment check only proves the KNOWN routes are placed, so a
  // placement pointing at a route that does not exist passed it silently. The
  // `sports` module shipped `mobile_drawer` → '/product-groups' with no Expo
  // screen behind it, which is a tap that resolves nowhere for every
  // sports-enabled phone user. This list mirrors apps/mobile/app — adding a
  // drawer placement means adding the screen (or not adding the placement).
  // The dead mobile Reconciliation screen was deleted (S5-C, D9); a drawer
  // entry left behind opens expo-router's "Unmatched Route" for every admin.
  // (apps/mobile's admin-reconciliation-removed.wiring.test.ts checks every
  // drawer href against the real app/ tree too.)
  it('the mobile drawer has no Reconciliation entry (the web page stays)', () => {
    const placements = Object.values(MODULE_REGISTRY).flatMap((m) => m.placements);
    expect(
      placements.filter((p) => p.surface === 'mobile_drawer').map((p) => p.href),
    ).not.toContain('/admin/reconciliation');
    expect(placements.filter((p) => p.surface === 'web_sidebar').map((p) => p.href)).toContain(
      '/dashboard/admin/reconciliation',
    );
  });
  it('no Admin-section placement lacks `requires`; all but Audit log need organization:update', () => {
    const admin = Object.values(MODULE_REGISTRY)
      .flatMap((m) => m.placements)
      .filter((p) => p.section === 'admin');
    expect(admin.length).toBeGreaterThan(0);
    for (const p of admin) {
      expect(p.requires, `${p.surface} ${p.href}`).toBeDefined();
      const isAudit = p.href === '/dashboard/audit' || p.href === '/admin/audit';
      expect(p.requires, `${p.surface} ${p.href}`).toBe(
        isAudit ? 'activity_logs:read' : 'organization:update',
      );
    }
    // The 15 links the web's /dashboard/admin layout and the phone's Admin
    // screens stand behind (8 web, 7 phone).
    expect(admin.filter((p) => p.requires === 'organization:update')).toHaveLength(15);
  });
  it('Exceptions has a mobile drawer twin that mirrors its web sidebar entry (F1-1)', () => {
    const placements = MODULE_REGISTRY.inventory.placements;
    const web = placements.find(
      (p) => p.surface === 'web_sidebar' && p.href === '/dashboard/exceptions',
    );
    const mob = placements.find((p) => p.surface === 'mobile_drawer' && p.href === '/exceptions');
    expect(mob).toBeDefined();
    for (const key of ['section', 'label', 'iconName', 'defaultSortOrder', 'requires'] as const) {
      expect(mob?.[key], key).toBe(web?.[key]);
    }
    expect(mob?.requires).toBe('items:read');
    expect(mob?.iconName).toBe('AlertTriangle');
  });

  // OWNER DECISION 2026-10-19 (sidebar sub-categories): which links sit in the
  // three sections the regroup created, on each surface, and the rule that a
  // module's web link and its phone twin always move together.
  describe('the 2026-10-19 regroup', () => {
    const placementsIn = (surface: 'web_sidebar' | 'mobile_drawer', section: string) =>
      Object.values(MODULE_REGISTRY)
        .flatMap((m) => m.placements)
        .filter((p) => p.surface === surface && p.section === section)
        .map((p) => p.label)
        .sort();

    it.each([
      [
        'fulfillment',
        ['Bundles', 'Orders', 'Rentals', 'Returns'],
        ['Bundles', 'Orders', 'Rentals', 'Returns'],
      ],
      [
        'purchasing',
        ['PO imports', 'Purchase orders', 'Recurring POs', 'Reorder Planning', 'Suppliers'],
        // The phone has no Reorder Planning screen; Receive POs is phone only.
        ['PO imports', 'Purchase orders', 'Receive POs', 'Recurring POs', 'Suppliers'],
      ],
      ['insights', ['AI Assistant', 'Briefing', 'Reports'], ['AI Assistant', 'Reports']],
    ])('%s holds exactly these links (web, then phone)', (section, web, phone) => {
      expect(placementsIn('web_sidebar', section)).toEqual(web);
      expect(placementsIn('mobile_drawer', section)).toEqual(phone);
    });

    it('a module with a link on both surfaces puts both in the same section', () => {
      const apart: string[] = [];
      for (const def of Object.values(MODULE_REGISTRY)) {
        const web = def.placements.filter((p) => p.surface === 'web_sidebar');
        const phone = def.placements.filter((p) => p.surface === 'mobile_drawer');
        for (const p of phone) {
          // The twin is the web link with the same label (Items and Items,
          // Audit log and Audit log), when the module has one.
          const twin = web.find((w) => w.label === p.label);
          if (twin && twin.section !== p.section) {
            apart.push(`${def.id}: ${p.label} web ${twin.section}, phone ${p.section}`);
          }
        }
      }
      expect(apart).toEqual([]);
    });

    it('every moved twin keeps its sort order, gate and icon', () => {
      for (const id of [
        'rentals',
        'bundles',
        'orders',
        'returns',
        'purchase_orders',
        'po_imports',
        'suppliers',
        'reports',
        'ai',
      ] as const) {
        const { placements } = MODULE_REGISTRY[id];
        for (const p of placements.filter((x) => x.surface === 'mobile_drawer')) {
          const twin = placements.find((w) => w.surface === 'web_sidebar' && w.label === p.label);
          expect(twin, `${id}: ${p.label}`).toBeDefined();
          for (const key of [
            'section',
            'defaultSortOrder',
            'requires',
            'requiresAnyOf',
            'iconName',
          ] as const) {
            expect(p[key], `${id}: ${p.label} ${key}`).toEqual(twin?.[key]);
          }
        }
      }
    });
  });

  it('every mobile drawer href resolves to a real Expo route', () => {
    const EXPO_ROUTES = new Set([
      '/',
      '/inventory',
      '/staging',
      '/exceptions',
      '/books',
      '/categories',
      '/tags',
      '/movements',
      '/rentals',
      '/bundles',
      '/orders',
      '/customers',
      '/cycle-counts',
      '/procedures',
      '/receive',
      '/purchase-orders',
      '/recurring-pos',
      '/po-imports',
      '/locations',
      '/suppliers',
      '/reports',
      '/ai',
      '/schedule',
      '/notifications',
      '/team',
      '/settings',
      '/support',
      '/scan',
      '/zendesk',
      '/size-count/new',
      '/admin',
      '/admin/charters',
      '/admin/warehouses',
      '/admin/bins',
      '/admin/users',
      '/admin/vendor-mappings',
      '/admin/uom-conversions',
      '/admin/audit',
      '/maintenance',
      '/returns',
    ]);
    for (const def of Object.values(MODULE_REGISTRY)) {
      for (const p of def.placements) {
        if (p.surface !== 'mobile_drawer') continue;
        expect(
          EXPO_ROUTES.has(p.href),
          `module "${def.id}" places a mobile drawer entry at "${p.href}", which has no Expo screen`,
        ).toBe(true);
      }
    }
  });

  it('each module permissions array is a superset of the requires it uses', () => {
    for (const def of Object.values(MODULE_REGISTRY)) {
      const perms = new Set(def.permissions);
      const used = new Set(def.placements.flatMap((p) => (p.requires ? [p.requires] : [])));
      for (const r of used)
        expect(
          perms.has(r),
          `module "${def.id}" uses requires "${r}" not in its permissions array`,
        ).toBe(true);
    }
  });

  describe('b2b_portal minimum plan', () => {
    it('is the lowest plan on which the portal works (the plan table decides)', () => {
      const lowest = PLAN_IDS.find((id) => PLANS[id].limits.b2bPortal);
      expect(lowest).toBe('business');
      expect(MODULE_REGISTRY.b2b_portal.minPlan).toBe(lowest);
    });

    it('is in no industry template, so a template never asks for it below the plan', () => {
      expect(MODULE_REGISTRY.b2b_portal.defaultOnFor).toEqual([]);
      const packs = Object.keys(PACK_PRESETS) as DomainPack[];
      expect(packs.length).toBeGreaterThan(0);
      for (const pack of packs) expect(modulesForPack(pack)).not.toContain('b2b_portal');
    });

    it('keeps its group on the Modules page and the modules it needs', () => {
      expect(MODULE_REGISTRY.b2b_portal.tier).toBe('optional');
      expect(MODULE_REGISTRY.b2b_portal.dependsOn).toEqual(['orders']);
    });

    it('no module that names a minimum plan names free, and no module needs the portal', () => {
      for (const def of Object.values(MODULE_REGISTRY)) {
        if (def.minPlan !== undefined) expect(PLAN_IDS.indexOf(def.minPlan)).toBeGreaterThan(0);
        expect(def.dependsOn).not.toContain('b2b_portal');
      }
    });
  });

  describe('maintenance_requests module', () => {
    it('is registered as an off-by-default optional module (the zendesk shape)', () => {
      const def = MODULE_REGISTRY.maintenance_requests;
      expect(def.tier).toBe('optional');
      expect(def.defaultOnFor).toEqual([]);
      expect(def.surfaces).toEqual(['web', 'mobile', 'api']);
      expect(def.apiPrefixes).toContain('/api/v1/maintenance-requests');
    });

    it('never enters the default module set (landmine 22)', () => {
      expect(DEFAULT_MODULE_IDS).not.toContain('maintenance_requests');
    });

    it('nav placements gate on requiresAnyOf so read_all-only users still see it', () => {
      const def = MODULE_REGISTRY.maintenance_requests;
      const web = def.placements.find((p) => p.surface === 'web_sidebar');
      const mob = def.placements.find((p) => p.surface === 'mobile_drawer');
      // LITERAL pins (Global Constraint 19): the strings, not the constants.
      expect(web?.href).toBe('/dashboard/maintenance');
      expect(mob?.href).toBe('/maintenance');
      for (const p of [web, mob]) {
        expect(p?.requiresAnyOf).toEqual([
          'maintenance_requests:submit',
          'maintenance_requests:read_all',
          'maintenance_requests:manage',
        ]);
      }
    });
  });
});
