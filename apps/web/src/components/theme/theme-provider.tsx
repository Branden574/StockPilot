'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ReactNode } from 'react';

/**
 * next-themes, with its first-paint script switched off: it is rendered as
 * `type="text/plain"`, which a browser neither runs nor checks against the
 * Content Security Policy. The same work is done by our own script
 * (theme-script.ts), which app/layout.tsx renders in <head> and the stricter
 * policy allows by its hash (docket B17 step 2). theme-script.test.tsx reads
 * the text/plain copy to prove the two do the same thing.
 */
const INERT_SCRIPT_PROPS = { type: 'text/plain' } as const;

/**
 * Takes children only, on purpose (B17 review N2): the head script hard-codes
 * these settings (class attribute, storage key `theme`, default system,
 * system on, no forced theme, no value map). A caller passing forcedTheme,
 * storageKey, attribute or value would make next-themes and the first paint
 * disagree, so the props are not accepted at all; change both together (and
 * the script's hash) if a setting must change.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={INERT_SCRIPT_PROPS}
    >
      {children}
    </NextThemesProvider>
  );
}
