import { describe, expect, it } from 'vitest';
import { MODULE_REGISTRY, type ModuleId } from '@stockpilot/core';

import {
  assertModuleEnabled,
  moduleTurnedOffMessage,
  serviceErrorStatus,
  ServiceError,
  type ServiceContext,
} from './context';

const ctx = (mods: string[]): ServiceContext => ({
  organizationId: 'o', userId: 'u', role: 'admin',
  supabase: {} as never, mfaRequired: false, mfaSatisfied: true,
  enabledModules: new Set(mods as never),
});

describe('assertModuleEnabled', () => {
  it('passes when the module is enabled', () => {
    expect(() => assertModuleEnabled(ctx(['orders']), 'orders')).not.toThrow();
  });
  it('throws module_disabled when an optional module is off', () => {
    try { assertModuleEnabled(ctx([]), 'orders'); throw new Error('should have thrown'); }
    catch (e) { expect(e).toBeInstanceOf(ServiceError); expect((e as ServiceError).code).toBe('module_disabled'); }
  });
  it('treats a core module as enabled even if absent from the set', () => {
    expect(() => assertModuleEnabled(ctx([]), 'inventory')).not.toThrow();
  });
  it('serviceErrorStatus maps codes to HTTP', () => {
    expect(serviceErrorStatus('module_disabled')).toBe(403);
    expect(serviceErrorStatus('forbidden')).toBe(403);
    expect(serviceErrorStatus('not_found')).toBe(404);
    expect(serviceErrorStatus('validation_error')).toBe(400);
    expect(serviceErrorStatus('conflict')).toBe(409);
    expect(serviceErrorStatus('unauthenticated')).toBe(401);
    expect(serviceErrorStatus('internal_error')).toBe(500);
  });
});

/**
 * B158 (o): a turned-off feature answered "Module not enabled for this
 * organization: bundles", the module's id in a line that reads like code, and
 * toasts and the phone's alerts showed it as it is. The sentence names the
 * feature now. Every module that can be turned off is listed, so a new one
 * gets its sentence read before it ships.
 */
describe('the sentence for a feature that is turned off', () => {
  const SENTENCES: Record<string, string> = {
    books: 'Books are turned off for this organization.',
    rentals: 'Rentals are turned off for this organization.',
    bundles: 'Kits are turned off for this organization.',
    orders: 'Orders are turned off for this organization.',
    cycle_counts: 'Cycle counts are turned off for this organization.',
    procedures: 'Procedures are turned off for this organization.',
    purchase_orders: 'Purchase orders are turned off for this organization.',
    receiving: 'Receiving is turned off for this organization.',
    po_imports: 'PO imports are turned off for this organization.',
    suppliers: 'Suppliers are turned off for this organization.',
    schedule: 'Schedule is turned off for this organization.',
    ai: 'AI Assistant is turned off for this organization.',
    public_requests: 'Public requests are turned off for this organization.',
    integrations: 'Integrations are turned off for this organization.',
    shipping: 'Shipping is turned off for this organization.',
    returns: 'Returns are turned off for this organization.',
    b2b_portal: 'B2B customer accounts are turned off for this organization.',
    planning: 'Demand Planning is turned off for this organization.',
    price_tracking: 'Price monitoring is turned off for this organization.',
    live_tracking: 'Live tracking is turned off for this organization.',
    zendesk: 'Zendesk is turned off for this organization.',
    maintenance_requests: 'Maintenance requests are turned off for this organization.',
    lot_serial: 'Lot & serial tracking is turned off for this organization.',
    reports_advanced: 'Advanced reports are turned off for this organization.',
    ai_shelf_scan: 'AI shelf scan is turned off for this organization.',
    instant_size_count: 'Instant size count is turned off for this organization.',
    sports: 'Sports inventory is turned off for this organization.',
    api_access: 'API access is turned off for this organization.',
  };
  const gated = (Object.keys(MODULE_REGISTRY) as ModuleId[]).filter(
    (id) => MODULE_REGISTRY[id].tier !== 'core',
  );

  it('lists every module that can be turned off', () => {
    expect([...gated].sort()).toEqual(Object.keys(SENTENCES).sort());
  });

  it.each(Object.entries(SENTENCES))('%s: %s', (id, sentence) => {
    expect(moduleTurnedOffMessage(id as ModuleId)).toBe(sentence);
    let thrown: unknown;
    try {
      assertModuleEnabled(ctx([]), id as ModuleId);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ServiceError);
    expect((thrown as ServiceError).code).toBe('module_disabled');
    expect((thrown as ServiceError).message).toBe(sentence);
  });

  it("never carries a module's id or the old wording", () => {
    for (const id of gated) {
      const sentence = moduleTurnedOffMessage(id);
      expect(sentence).not.toMatch(/Module not enabled|workspace|_/);
      expect(sentence.endsWith(' turned off for this organization.')).toBe(true);
    }
  });
});
