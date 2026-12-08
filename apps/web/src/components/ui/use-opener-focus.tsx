'use client';

import * as React from 'react';

/**
 * Focus return for a dialog or drawer that has no Radix trigger of its own.
 *
 * Radix returns focus on close only to a trigger it rendered itself. The app
 * opens most dialogs from a plain button that sets open state, so there is no
 * trigger and focus fell to the page body after Escape. This remembers the
 * element that had focus at the moment the content opened (the content's
 * children mount only while open, so <OpenerCapture /> placed among them runs
 * then) and, once Radix has had its turn, puts focus back there if nothing
 * else holds it. A caller that passes its own onCloseAutoFocus and prevents
 * the default keeps full control. When the opener has left the page, focus is
 * left where it is.
 */
export function useOpenerFocus(onCloseAutoFocus?: (event: Event) => void) {
  const opener = React.useRef<Element | null>(null);
  const onClose = React.useCallback(
    (event: Event) => {
      onCloseAutoFocus?.(event);
      // The caller took charge of where focus goes.
      if (event.defaultPrevented) return;
      const target = opener.current;
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
          target.focus();
        }
      });
    },
    [onCloseAutoFocus],
  );
  return { opener, onClose };
}

export function OpenerCapture({ openerRef }: { openerRef: React.RefObject<Element | null> }) {
  // Read while rendering, before any field in the content takes focus. A
  // field with autoFocus has focus by the time layout effects run a second
  // time (development builds run every effect twice), so reading there would
  // remember that field instead of the opener.
  const [opener] = React.useState(() =>
    typeof document === 'undefined' ? null : openerOf(document.activeElement),
  );
  // A layout effect runs before Radix moves focus into the content.
  React.useLayoutEffect(() => {
    openerRef.current = opener;
  }, [openerRef, opener]);
  return null;
}

/**
 * A dialog opened from a menu item is opened while that item has focus, and
 * the item leaves the page with the menu. The control to return to is then
 * the button that opened the menu, which the menu names with aria-labelledby.
 */
function openerOf(active: Element | null): Element | null {
  const menu = active?.closest('[role="menu"]');
  const triggerId = menu?.getAttribute('aria-labelledby');
  return (triggerId ? document.getElementById(triggerId) : null) ?? active;
}
