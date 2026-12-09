'use client';

import { useSyncExternalStore } from 'react';

/**
 * Runs before first paint. Sets the skip flag so a repeat visitor never sees a
 * frame of the pre-paint curtain. Static string, no interpolation — inline
 * scripts in Next.js require dangerouslySetInnerHTML and the app's CSP allows
 * 'unsafe-inline' for script-src.
 */
export const INTRO_GATE =
  `(function(){try{if(sessionStorage.getItem('stockpilot:intro-seen:v1')==='1')` +
  `document.documentElement.setAttribute('data-li','skip')}catch(e){}})()`;

const subscribe = () => () => {};

/**
 * The gate script, written into the page by the server on a full page load
 * (and kept while the page hydrates, so server and browser agree). A render in
 * the browser after a soft navigation, such as landing on `/` after signing
 * out, renders nothing: the gate only matters for the first paint of a full
 * load, and React 19 logs a development warning for every script element it
 * creates in the browser. No production effect either way.
 */
export function IntroGate() {
  const writtenByServer = useSyncExternalStore(
    subscribe,
    () => false,
    () => true,
  );
  return writtenByServer ? <script dangerouslySetInnerHTML={{ __html: INTRO_GATE }} /> : null;
}
