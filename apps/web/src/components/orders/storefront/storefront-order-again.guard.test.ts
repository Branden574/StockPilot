import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Order again (F6-6) goes through the cart's own `add` action, refuses while a
 * send holds the cart, never raises a line marked not orderable, and the
 * strips show only on the unfiltered All view.
 */
const src = readFileSync(path.resolve(__dirname, './orders-storefront.tsx'), 'utf8');

describe('Order again wiring', () => {
  it('adds each planned line at its old quantity through the cart, after the lock check', () => {
    const body = src.slice(src.indexOf('const handleOrderAgain'), src.indexOf('const handleDec'));
    expect(body.indexOf('if (prefillWaits)')).toBeGreaterThan(-1);
    expect(body.indexOf('refuseAddWhileLocked(liveKey)')).toBeLessThan(body.indexOf('orderAgainPlan('));
    expect(body).toContain("dispatch({ type: 'add', itemId: l.itemId, quantity: l.quantity })");
    expect(body).toContain('notOrderableRef.current.has(id)');
  });

  it('shows the strips only on the unfiltered All view, and only when the page started the read', () => {
    expect(src).toContain('{browsingAll && recentOrdersPromise ? (');
  });
});
