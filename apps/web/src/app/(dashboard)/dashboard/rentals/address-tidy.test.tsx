import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AddressTidy } from './address-tidy';

/**
 * The framework swaps in its own replaceState and, when the state object it is
 * handed carries its marker (the current history state always does), it writes
 * the address bar only and never tells the router. The router then writes its
 * old address back on its next update. Passing null lets the framework keep its
 * own state and update the router too, as the inventory table does.
 */
describe('AddressTidy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('rewrites the address with null state so the router is told', () => {
    window.history.replaceState({ marker: 'framework-state' }, '', '/dashboard/rentals?page=999');
    const spy = vi.spyOn(window.history, 'replaceState');
    render(<AddressTidy href="/dashboard/rentals?page=3" />);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(null, '', '/dashboard/rentals?page=3');
    expect(window.location.pathname + window.location.search).toBe('/dashboard/rentals?page=3');
  });

  it('leaves the address alone when it already matches', () => {
    window.history.replaceState(null, '', '/dashboard/rentals?page=3');
    const spy = vi.spyOn(window.history, 'replaceState');
    render(<AddressTidy href="/dashboard/rentals?page=3" />);
    expect(spy).not.toHaveBeenCalled();
  });
});
