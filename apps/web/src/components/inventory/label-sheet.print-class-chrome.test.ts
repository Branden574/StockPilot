// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { TEMPLATES } from './label-templates';

// N106 in real Chrome, print media. The label sheet's own print CSS (the text of its <style jsx global>, filled in for a
// 50 x 30 mm roll) on a page shaped like the dashboard (a shell and a main around the sheet), with a stray absolutely
// positioned box added at three depths. The roll label must stay 50 x 30 mm and the strays must take no part in layout;
// without the rule they do. Skipped where there is no Chrome (the production-build PDFs in the PR are the main proof).
const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC = readFileSync(join(__dirname, 'label-sheet.tsx'), 'utf8');

function printCss(template: 'thermal-50x30' | 'medium'): string {
  const tpl = TEMPLATES[template];
  const at = SRC.indexOf('<style jsx global>{`') + '<style jsx global>{`'.length;
  const body = SRC.slice(at, SRC.indexOf('`}</style>', at));
  return new Function('tpl', `return \`${body}\`;`)(tpl) as string;
}

describe('a stray absolutely positioned box is out of print layout (real Chrome)', () => {
  it.skipIf(!existsSync(CHROME))(
    'the roll label keeps its size and the strays are gone; without the rule they stay',
    async () => {
      const tpl = TEMPLATES['thermal-50x30'];
      const css = printCss('thermal-50x30');
      const stray =
        '<div class="stray" style="position:absolute;left:600px;top:40px;width:40px;height:40px">x</div>';
      const sheet = `<div class="label-print-page"><div class="label-grid label-grid--thermal"><div class="label-cell" style="width:${tpl.widthIn}in;height:${tpl.heightIn}in;box-sizing:border-box;border:1px solid #000">a</div></div></div>`;
      const page = (styles: string) =>
        `<!doctype html><html><head><style>${styles}</style></head><body><div id="shell">${stray}<main>${stray}${sheet}</main></div>${stray}</body></html>`;
      const { chromium } = await import('@playwright/test');
      const browser = await chromium.launch({ executablePath: CHROME, headless: true });
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const read = () =>
          p.evaluate(() => ({
            strays: [...document.querySelectorAll('.stray')].map(
              (e) => getComputedStyle(e).display,
            ),
            held: ['#shell', 'main', '.label-print-page', '.label-cell'].map(
              (q) => getComputedStyle(document.querySelector(q) as Element).display,
            ),
            label: (() => {
              const r = (document.querySelector('.label-cell') as Element).getBoundingClientRect();
              return [Math.round(r.width), Math.round(r.height)];
            })(),
          }));
        const addHtmlChild = () =>
          p.evaluate((h) => {
            const d = document.createElement('div');
            d.innerHTML = h;
            document.documentElement.appendChild(d.firstElementChild as Element);
          }, stray);
        await p.setContent(page(css));
        await addHtmlChild();
        await p.emulateMedia({ media: 'print' });
        const withRule = await read();
        expect(withRule.strays).toEqual(['none', 'none', 'none', 'none']);
        expect(withRule.held).not.toContain('none');
        expect(withRule.label).toEqual([189, 113]); // 50 x 30 mm at 96 dpi

        const without = css
          .replace(/body :not\(\.label-print-page\)[^{]*\{[^}]*\}/, '')
          .replace(/html > :not\(head\)[^{]*\{[^}]*\}/, '');
        expect(without).not.toBe(css);
        await p.setContent(page(without));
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
