'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ThemeProviderProps } from 'next-themes';

/**
 * next-themes, with its first-paint script switched off: it is rendered as
 * `type="text/plain"`, which a browser neither runs nor checks against the
 * Content Security Policy. The same work is done by our own script
 * (theme-script.ts), which app/layout.tsx renders in <head> and the stricter
 * policy allows by its hash (docket B17 step 2). theme-script.test.tsx reads
 * the text/plain copy to prove the two do the same thing.
 */
const INERT_SCRIPT_PROPS = { type: 'text/plain' } as const;

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      scriptProps={INERT_SCRIPT_PROPS}
      {...props}
    >
      {children}
    </NextThemesProvider>
  );
}
