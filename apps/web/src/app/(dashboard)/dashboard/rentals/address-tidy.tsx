'use client';

import { useEffect } from 'react';

/**
 * Rewrites the address bar to `href` without a navigation or a new history
 * entry. The Rentals page shows the page the list answered (a page past the end
 * shows the last one; a leftover page number after the view shrank shows page
 * 1); this keeps the address saying the same thing.
 */
export function AddressTidy({ href }: { href: string }) {
  useEffect(() => {
    const current = window.location.pathname + window.location.search;
    if (current !== href) window.history.replaceState(window.history.state, '', href);
  }, [href]);
  return null;
}
