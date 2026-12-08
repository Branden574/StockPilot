import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { assertAnyPermission, assertPermission, permissionRefusal, ServiceError } from './context';

const ctx = { role: 'staff', permissions: new Set<string>(), mfaRequired: false, mfaSatisfied: true } as never;

function thrown(fn: () => void): ServiceError {
  try {
    fn();
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error('did not throw');
}

describe('a refused permission check', () => {
  it('says one plain sentence and keeps the permission name off the answer, on the error', () => {
    const e = thrown(() => assertPermission(ctx, 'orders:approve'));
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe('You do not have access to do that.');
    expect(e.details).toBeUndefined();
    expect(e.missingPermission).toBe('orders:approve');
  });

  it('says the same sentence for an any-of check and keeps every name on the error', () => {
    const e = thrown(() => assertAnyPermission(ctx, ['items:update', 'sports:manage']));
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe('You do not have access to do that.');
    expect(e.details).toBeUndefined();
    expect(e.missingPermission).toBe('items:update or sports:manage');
  });

  it('is the one helper the hand-written refusals use', () => {
    const e = permissionRefusal('reports:read');
    expect(e).toBeInstanceOf(ServiceError);
    expect(e.message).toBe('You do not have access to do that.');
    expect(e.details).toBeUndefined();
    expect(e.missingPermission).toBe('reports:read');
  });
});
