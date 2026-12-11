import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// N99 (printed paper is white in a dark theme), N106 (nothing but the sheet takes part in print layout) and N104 (the
// sheet's @page and grid follow the Avery numbers). Print CSS cannot be applied in jsdom, so these read the rules the
// component renders; the PDFs in the PR show the behaviour.

vi.mock('jsbarcode', () => ({ default: vi.fn() }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,') } }));

import { LabelSheet } from './label-sheet';
import { TEMPLATES } from './label-templates';

const ITEMS = [
  { id: 'i-1', name: 'Wireless mouse', sku: 'SP-MOUSE-001', barcode: '0123456789012' },
];
afterEach(() => vi.unstubAllEnvs());

function css(container: HTMLElement): string {
  return Array.from(container.ownerDocument.querySelectorAll('style'))
    .map((s) => s.textContent ?? '')
    .join('\n');
}
const rule = (all: string, selector: string) => {
  const at = all.indexOf(selector);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return all.slice(at, all.indexOf('}', at));
};

describe('the printed page is white paper in any theme (N99)', () => {
  it('the root element opts out of a dark color-scheme in print', () => {
    // A dark theme sets color-scheme: dark on <html>. Chrome then paints the page canvas, which includes the page margin
    // around the sheet, in the dark canvas colour even though html and body are white: 21 % dark pixels on a Letter page.
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="medium" />);
    expect(css(container)).toMatch(/html\s*\{[^}]*color-scheme:\s*light\s*!important/);
  });

  it('the order print page does the same', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(
      join(__dirname, '../../app/(dashboard)/dashboard/orders/[id]/print/page.tsx'),
      'utf8',
    );
    expect(src.slice(src.indexOf('@media print'))).toMatch(
      /html\s*\{[^}]*color-scheme:\s*light\s*!important/,
    );
  });
});

describe('only the sheet takes part in print layout (N106)', () => {
  const SELECTOR =
    'body :not(.label-print-page):not(.label-print-page *):not(:has(.label-print-page))';

  it('a box that is a child of <html>, beside head and body, is hidden too', () => {
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="thermal-50x30" />);
    expect(rule(css(container), 'html > :not(head):not(body)')).toMatch(
      /display:\s*none\s*!important/,
    );
  });

  it('the print rule hides every box that is not the sheet, inside it or around it', () => {
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="thermal-50x30" />);
    const block = rule(css(container), SELECTOR);
    expect(block).toMatch(/display:\s*none\s*!important/);
  });
});

describe('the sheet follows the Avery numbers (N104)', () => {
  it('a sheet prints on Letter with the top margin as the page margin and no side margin to shrink into', () => {
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="small" />);
    expect(css(container)).toMatch(/size:\s*letter;\s*margin:\s*0\.5in 0 0;/);
  });

  it('the grid carries the side margin and separate column and row gaps', () => {
    const t = TEMPLATES.medium;
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="medium" />);
    const grid = container.querySelector('.label-grid') as HTMLElement;
    expect(grid.style.gap).toBe(`${t.rowGapIn}in ${t.columnGapIn}in`);
    expect(css(container)).toContain(`margin-left: ${t.sideIn}in`);
  });

  it('a roll has no page margin and no side margin', () => {
    const { container } = render(<LabelSheet items={ITEMS} copies={1} template="thermal-50x30" />);
    expect(css(container)).toMatch(/size:\s*50mm 30mm;\s*margin:\s*0;/);
  });
});
