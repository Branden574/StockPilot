import { beforeEach, describe, expect, it, vi } from 'vitest';

import { askIfCodeOwed, askServerAboutCode, forgetCodeAsked, isCodeOwedRefusal } from './code-owed-browser';

describe('isCodeOwedRefusal', () => {
  it('is true for a 42501 that carries the hint aal2_required', () => {
    expect(isCodeOwedRefusal({ code: '42501', hint: 'aal2_required', message: 'x' })).toBe(true);
  });

  it('is true for a 403 whose body names aal2_required', () => {
    expect(isCodeOwedRefusal({ message: 'aal2_required' }, 403)).toBe(true);
    expect(isCodeOwedRefusal({ details: 'aal2_required', message: 'x' }, 403)).toBe(true);
  });

  it('is false for a 42501 or a 403 with no such word', () => {
    expect(isCodeOwedRefusal({ code: '42501', hint: null, message: 'permission denied' })).toBe(false);
    expect(isCodeOwedRefusal({ code: '42501', hint: 'permission', message: 'x' })).toBe(false);
    expect(isCodeOwedRefusal({ message: 'forbidden' }, 403)).toBe(false);
  });

  it('is false when the word comes with another status or code', () => {
    expect(isCodeOwedRefusal({ code: 'P0001', hint: 'aal2_required' })).toBe(false);
    expect(isCodeOwedRefusal({ message: 'aal2_required' }, 500)).toBe(false);
  });

  it('is false for nothing, a string and an error of no shape', () => {
    expect(isCodeOwedRefusal(null)).toBe(false);
    expect(isCodeOwedRefusal(undefined)).toBe(false);
    expect(isCodeOwedRefusal('aal2_required')).toBe(false);
    expect(isCodeOwedRefusal(new Error('socket closed'))).toBe(false);
  });

  it('reads an error thrown with the word in its message on a 403 status property', () => {
    const e = Object.assign(new Error('aal2_required'), { status: 403 });
    expect(isCodeOwedRefusal(e)).toBe(true);
  });
});

describe('askServerAboutCode', () => {
  beforeEach(() => forgetCodeAsked());

  it('asks the server once, and not again within the minute', () => {
    const refresh = vi.fn();
    expect(askServerAboutCode(refresh, 1_000)).toBe(true);
    expect(askServerAboutCode(refresh, 30_000)).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(askServerAboutCode(refresh, 61_001)).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('never throws when the refresh does', () => {
    expect(() =>
      askServerAboutCode(() => {
        throw new Error('router gone');
      }),
    ).not.toThrow();
  });
});

describe('askIfCodeOwed', () => {
  beforeEach(() => forgetCodeAsked());

  it('asks the server for a refusal that owes the code, and for nothing else', () => {
    const refresh = vi.fn();
    expect(askIfCodeOwed({ code: '42501', hint: 'permission' }, refresh)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(askIfCodeOwed({ code: '42501', hint: 'aal2_required' }, refresh)).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
