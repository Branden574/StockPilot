// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// N110 in real Chrome, print media. The order print page's own print CSS (the text of its <style>) on a page shaped like
// the dashboard (a shell, a sidebar, a top bar and a main around the slip), with a stray absolutely positioned box added
// at several depths. Everything that is not the slip, what is inside it or what holds it must take no part in print
// layout, and the slip must stay as wide as the page lets it; without the new rules the strays stay and a box past the
// page's edge makes Chrome shrink the whole slip to fit. Skipped where there is no Chrome (the production-build PDFs in
// the PR are the main proof).
const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC = readFileSync(join(__dirname, 'page.tsx'), 'utf8');

function printCss(): string {
  const at = SRC.indexOf('<style>{`') + '<style>{`'.length;
  return SRC.slice(at, SRC.indexOf('`}</style>', at));
}

const STRAY =
  '<div class="stray" style="position:absolute;left:1400px;top:40px;width:40px;height:40px">x</div>';
const SLIP =
  '<div class="print-slip"><header data-print-slip-header="">Packing Slip</header><table><tbody><tr><td>row</td></tr></tbody></table><section>Received by</section></div>';
const PAGE = (styles: string) =>
  `<!doctype html><html><head><style>${styles}</style></head><body><div id="shell">${STRAY}<aside>nav</aside><div id="col"><header>top</header><main><div id="mainbox">${STRAY}${SLIP}</div></main></div></div>${STRAY}</body></html>`;

describe('a stray absolutely positioned box is out of print layout on the order print page (real Chrome)', () => {
  it.skipIf(!existsSync(CHROME))(
    'the strays and the dashboard chrome are gone, the slip and what holds it stay; without the rules the strays stay',
    async () => {
      const css = printCss();
      const { chromium } = await import('@playwright/test');
      const browser = await chromium.launch({ executablePath: CHROME, headless: true });
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const read = () =>
          p.evaluate(() => ({
            strays: [...document.querySelectorAll('.stray')].map(
              (e) => getComputedStyle(e).display,
            ),
            held: [
              '#shell',
              '#col',
              'main',
              '#mainbox',
              '.print-slip',
              '[data-print-slip-header]',
              'td',
              'section',
            ].map((q) => getComputedStyle(document.querySelector(q) as Element).display),
            chrome: ['aside', '#col > header'].map(
              (q) => getComputedStyle(document.querySelector(q) as Element).display,
            ),
          }));
        const addHtmlChild = () =>
          p.evaluate((h) => {
            const d = document.createElement('div');
            d.innerHTML = h;
            document.documentElement.appendChild(d.firstElementChild as Element);
          }, STRAY);

        await p.setContent(PAGE(css));
        await addHtmlChild();
        await p.emulateMedia({ media: 'print' });
        const withRules = await read();
        expect(withRules.strays).toEqual(['none', 'none', 'none', 'none']);
        expect(withRules.held).not.toContain('none');
        expect(withRules.chrome).toEqual(['none', 'none']);

        // The slip's own header and everything inside the slip is untouched by the new rules.
        const without = css
          .replace(/body :not\(\.print-slip\)[^{]*\{[^}]*\}/, '')
          .replace(/html > :not\(head\)[^{]*\{[^}]*\}/, '');
        expect(without).not.toBe(css);
        await p.setContent(PAGE(without));
        await addHtmlChild();
        await p.emulateMedia({ media: 'print' });
        expect((await read()).strays).toEqual(['block', 'block', 'block', 'block']);
      } finally {
        await browser.close();
      }
    },
    60000,
  );
});
