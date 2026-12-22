import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { ServiceError, mfaGateError } from '../context';
import { aal2DatabaseRefusal } from './aal2-database-refusal';

describe('aal2DatabaseRefusal', () => {
  it('turns a 42501 with the hint aal2_required into the step-up refusal', () => {
    const e = aal2DatabaseRefusal({ code: '42501', hint: 'aal2_required' });
    expect(e).toBeInstanceOf(ServiceError);
    expect(e?.code).toBe('forbidden');
    expect(e?.details).toEqual({ reason: 'aal2_required' });
    // The same refusal every other step-up gate answers.
    expect(e?.message).toBe(mfaGateError({ mfaEnrolled: true }).message);
  });

  it('accepts the hint with surrounding spaces', () => {
    expect(aal2DatabaseRefusal({ code: '42501', hint: ' aal2_required ' })?.details).toEqual({
      reason: 'aal2_required',
    });
  });

  it('leaves a 42501 with no hint to the call site', () => {
    expect(aal2DatabaseRefusal({ code: '42501', hint: null })).toBeNull();
    expect(aal2DatabaseRefusal({ code: '42501' })).toBeNull();
    expect(aal2DatabaseRefusal({ code: '42501', hint: '' })).toBeNull();
  });

  it('leaves a 42501 with another hint to the call site', () => {
    expect(aal2DatabaseRefusal({ code: '42501', hint: 'permission' })).toBeNull();
    expect(aal2DatabaseRefusal({ code: '42501', hint: 'mfa_required' })).toBeNull();
  });

  it('leaves another code with the hint, and an empty error, alone', () => {
    expect(aal2DatabaseRefusal({ code: 'P0001', hint: 'aal2_required' })).toBeNull();
    expect(aal2DatabaseRefusal({ hint: 'aal2_required' })).toBeNull();
    expect(aal2DatabaseRefusal(null)).toBeNull();
    expect(aal2DatabaseRefusal(undefined)).toBeNull();
  });
});
