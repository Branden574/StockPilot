import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { isOrderBusyError, orderBusyRefusal } from './order-busy';

describe('isOrderBusyError', () => {
  it.each(['55P03', '57014', '40P01', '55p03', '40p01'])('%s is busy', (code) => {
    expect(isOrderBusyError({ code })).toBe(true);
  });

  it.each([
    null,
    undefined,
    {},
    { code: null },
    { code: '' },
    { code: '23505' },
    { code: 'PGRST301' },
  ])('%j is not busy', (error) => {
    expect(isOrderBusyError(error)).toBe(false);
    expect(orderBusyRefusal(error)).toBeNull();
  });

  it.each([
    [57014, true],
    [23503, false],
    [503, false],
    [{ status: 502 }, false],
    [true, false],
  ])('a code that is not text (%j) is read as text: busy %s', (code, busy) => {
    const error = { code } as unknown as { code?: string | null };
    expect(isOrderBusyError(error)).toBe(busy);
  });
});
