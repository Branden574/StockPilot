/**
 * The light/dark first-paint script (docket B17 step 2). app/layout.tsx
 * renders it in <head>, so the `light` or `dark` class and `color-scheme` are
 * on <html> before the first paint, as next-themes' own script did.
 *
 * WHY OUR OWN TEXT: the stricter Content Security Policy (lib/security/csp.ts)
 * allows an inline script only by the request's nonce or by its sha256. The
 * root layout cannot read the nonce (that would make every public page
 * dynamic), so the script goes by its hash, which needs a fixed text we own.
 * next-themes' copy is still rendered by the provider (theme-provider.tsx) but
 * as `type="text/plain"`: a browser neither runs it nor checks it.
 *
 * It does what next-themes 0.4's script does with our provider's props
 * (attribute "class", storage key "theme", default "system", system enabled,
 * color-scheme on, no forced theme, no value map): read the stored theme
 * (empty or missing means "system"), resolve "system" from
 * prefers-color-scheme, remove the `light` and `dark` classes, add the
 * resolved one, and set color-scheme when it is light or dark. Any failure
 * (blocked storage) leaves <html> alone. theme-script.test.tsx runs both
 * scripts over every case and compares the result, so a change to the
 * provider's props or to next-themes fails there.
 *
 * Changing this text changes its sha256: layout.csp-hashes.test.tsx then fails
 * until FIRST_PAINT_SCRIPT_HASHES in lib/security/csp.ts follows it.
 */
export const THEME_FIRST_PAINT_SCRIPT =
  '(function(){var d=document.documentElement;' +
  "function a(t){d.classList.remove('light','dark');d.classList.add(t);" +
  "if(t==='light'||t==='dark')d.style.colorScheme=t}" +
  "try{var t=localStorage.getItem('theme')||'system';" +
  "a(t==='system'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t)" +
  '}catch(e){}})();';
