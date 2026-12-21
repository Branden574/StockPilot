import { describe, expect, it } from 'vitest';

import { orderByPlan } from './order-plan';

const r = (id: string) => ({ id });

describe('orderByPlan', () => {
  it('writes the rows in plan order, each once', () => {
    expect(orderByPlan(['c', 'a', 'b'], [r('a'), r('b'), r('c')]).map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
  it('appends a row the plan does not hold, after the planned rows, in the order read', () => {
    expect(orderByPlan(['b', 'a'], [r('a'), r('z'), r('b'), r('y')]).map((x) => x.id)).toEqual(['b', 'a', 'z', 'y']);
  });
  it('skips a planned id the read did not return', () => {
    expect(orderByPlan(['b', 'gone', 'a'], [r('a'), r('b')]).map((x) => x.id)).toEqual(['b', 'a']);
  });
  it('a planned id listed twice, or a row read twice, is written once', () => {
    expect(orderByPlan(['a', 'a', 'b'], [r('b'), r('a'), r('a')]).map((x) => x.id)).toEqual(['a', 'b']);
  });
  it('an empty plan keeps the read order', () => {
    expect(orderByPlan([], [r('b'), r('a')]).map((x) => x.id)).toEqual(['b', 'a']);
  });
});
