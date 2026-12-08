import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: boolean | null;
  }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

import { StatStrip, StatStripItem, StatStripLink, stageGrid } from './stat-strip';

describe('StatStrip', () => {
  it('prints each figure with its label and sub-line, in the page`s words', () => {
    render(
      <StatStrip>
        <StatStripItem label="Open POs" value="6" sub="2 overdue" subTone="destructive" />
        <StatStripItem label="Committed value" value="$13,945.00" />
      </StatStrip>,
    );
    expect(screen.getByText('Open POs')).toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();
    expect(screen.getByText('2 overdue')).toHaveClass('text-destructive');
    // No sub-line element when the page passes none.
    const second = screen.getByText('Committed value').parentElement!;
    expect(second.children).toHaveLength(2);
  });

  it('drops the right hairline after the last cell and clips the outer ones (no double line)', () => {
    const { container } = render(
      <StatStrip>
        <StatStripItem label="On hand" value="24" />
        <StatStripItem label="Coverage" value="7 days" valueTone="destructive" />
      </StatStrip>,
    );
    const root = container.querySelector('[data-slot="stat-strip"]')!;
    expect(root).toHaveClass('overflow-hidden');
    const grid = root.firstElementChild!;
    expect(grid.className).toContain('[&>*:last-child]:border-r-0');
    expect(grid.className).toContain('-mr-px');
    expect(grid.className).toContain('-mb-px');
    expect(screen.getByText('7 days')).toHaveClass('text-destructive');
  });

  it('uses the variant`s column minimum', () => {
    const { container, rerender } = render(<StatStrip variant="detail" />);
    expect(
      container.querySelector('[data-slot="stat-strip"]')!.firstElementChild!.className,
    ).toContain('150px');
    rerender(<StatStrip variant="overview" />);
    expect(
      container.querySelector('[data-slot="stat-strip"]')!.firstElementChild!.className,
    ).toContain('180px');
  });

  // FX4 (DESIGN-SPEC 6.8 and 7.6: the stage strip is one row): in the 130 px
  // auto-fit grid the nine Orders stages wrapped 8 + 1 at 1440 (Denied/Cancelled
  // alone on a second row) and 7 + 2 at 1280. The stage strip is now its own
  // size container: from 880 px of its own width (the nine stages need about
  // 870 px at their own widths) its tiles sit in one row at their own widths,
  // sharing the spare room; narrower, the strip picks its own columns (R9,
  // below). The overview and detail strips are unchanged.
  it('lays the stages in one content-sized row once the strip`s own width holds them', () => {
    const { container, rerender } = render(
      <StatStrip as="nav" variant="stages" aria-label="Status">
        <StatStripLink href="/dashboard/orders?status=all_active" label="All active" />
        <StatStripLink href="/dashboard/orders?status=denied_cancelled" label="Denied/Cancelled" />
      </StatStrip>,
    );
    const root = () => container.querySelector('[data-slot="stat-strip"]')!;
    expect(root()).toHaveClass('@container');
    const tiles = root().firstElementChild!;
    expect(tiles).toHaveClass(
      'grid',
      '@min-[880px]:flex',
      '@min-[880px]:flex-wrap',
      '@min-[880px]:[&>*]:flex-[1_0_auto]',
    );
    // R9: no auto-fit grid under the one-row width; it left one tile alone.
    expect(tiles.className).not.toContain('auto-fit');
    // The hairline rules still hold in either layout.
    expect(tiles).toHaveClass('-mb-px', '-mr-px', '[&>*:last-child]:border-r-0');
    for (const variant of ['overview', 'detail'] as const) {
      rerender(<StatStrip variant={variant} />);
      expect(root()).not.toHaveClass('@container');
      expect(root().firstElementChild!.className).not.toContain('flex');
      // Only the stage strip carries the per-band columns.
      expect(root().firstElementChild!.className).toContain('auto-fit');
      expect(root().firstElementChild!.getAttribute('style')).toBeNull();
    }
  });

  // R9: below its one-row width the 130 px auto-fit grid left one tile alone
  // on the last row. Orders' nine stages wrapped 4 + 4 + 1 in windows of about
  // 816 to 940 px with the sidebar pinned (and 2 + 2 + 2 + 2 + 1 on a phone);
  // Maintenance's seven wrapped 6 + 1 at about 1,076 to 1,170 px (and
  // 3 + 3 + 1, 2 + 2 + 2 + 1 narrower). The strip now sets, for each width
  // band where 1 to 6 tiles of at least 130 px fit, how many columns it uses.
  describe('stage rows below the one-row width (R9)', () => {
    const FITS = [1, 2, 3, 4, 5, 6] as const;
    /** The strip's own width where `fit` tiles of 130 px first fit (the band's container query). */
    const BAND_FROM: Record<number, number> = { 1: 0, 2: 259, 3: 389, 4: 519, 5: 649, 6: 779 };
    /** Sidebar 228 px + the page's 32 px padding each side + the strip's 1 px border each side. */
    const CHROME = 228 + 64 + 2;
    /** Which band a window of `px` puts the strip in, with the sidebar pinned. */
    const fitAt = (windowPx: number) =>
      [...FITS].reverse().find((m) => windowPx - CHROME >= BAND_FROM[m]!)!;
    /** The rows `count` tiles make in that band: [first row, ..., last row]. */
    function rows(count: number, fit: number): number[] {
      const { columns, spanFirst } = stageGrid(count, fit);
      const out: number[] = spanFirst ? [1] : [];
      for (let left = spanFirst ? count - 1 : count; left > 0; left -= columns) {
        out.push(Math.min(columns, left));
      }
      return out;
    }

    it('Orders, nine stages, 816 to 940 px windows beside the sidebar: 3 + 3 + 3, not 4 + 4 + 1', () => {
      for (const w of [816, 880, 940]) {
        expect(fitAt(w), `${w} px`).toBe(4);
        expect(w - CHROME, `${w} px`).toBeLessThan(880);
        expect(rows(9, fitAt(w)), `${w} px`).toEqual([3, 3, 3]);
      }
    });

    it('Maintenance, seven statuses, 1,076 to 1,170 px windows beside the sidebar: 4 + 3, not 6 + 1', () => {
      for (const w of [1076, 1120, 1170]) {
        expect(fitAt(w), `${w} px`).toBe(6);
        expect(w - CHROME, `${w} px`).toBeLessThan(880);
        expect(rows(7, fitAt(w)), `${w} px`).toEqual([4, 3]);
      }
    });

    it('as few rows as the width allows, as even as they can be', () => {
      // Orders (nine stages).
      expect(FITS.map((m) => stageGrid(9, m).columns)).toEqual([1, 2, 3, 3, 5, 5]);
      // Maintenance (seven statuses).
      expect(FITS.map((m) => stageGrid(7, m).columns)).toEqual([1, 2, 3, 4, 4, 4]);
      // Fewer tiles than fit: one row of them all.
      expect(stageGrid(3, 6)).toEqual({ columns: 3, spanFirst: false });
      expect(stageGrid(1, 6)).toEqual({ columns: 1, spanFirst: false });
    });

    it('where one tile would still be left alone, the first tile takes the whole first row', () => {
      // Nine in two columns (a phone), seven in two or three.
      expect(stageGrid(9, 2)).toEqual({ columns: 2, spanFirst: true });
      expect(rows(9, 2)).toEqual([1, 2, 2, 2, 2]);
      expect(stageGrid(7, 2)).toEqual({ columns: 2, spanFirst: true });
      expect(stageGrid(7, 3)).toEqual({ columns: 3, spanFirst: true });
      expect(rows(7, 3)).toEqual([1, 3, 3]);
      // Everywhere else the rows already end with two or more.
      expect(stageGrid(9, 4)).toEqual({ columns: 3, spanFirst: false });
      expect(stageGrid(7, 6)).toEqual({ columns: 4, spanFirst: false });
      // A one-column stack is not a lone tile.
      expect(stageGrid(9, 1)).toEqual({ columns: 1, spanFirst: false });
    });

    it('never leaves one tile alone on the last row, never uses more columns or rows than needed', () => {
      for (let n = 1; n <= 24; n++) {
        for (const m of FITS) {
          const { columns } = stageGrid(n, m);
          expect(columns, `${n} tiles, ${m} fit`).toBeLessThanOrEqual(m);
          expect(columns, `${n} tiles, ${m} fit`).toBeGreaterThanOrEqual(1);
          const made = rows(n, m);
          expect(
            made.reduce((a, b) => a + b, 0),
            `${n} tiles, ${m} fit`,
          ).toBe(n);
          expect(made, `${n} tiles, ${m} fit`).toHaveLength(Math.ceil(n / m));
          if (columns > 1 && n > columns) {
            expect(made[made.length - 1], `${n} tiles, ${m} fit`).toBeGreaterThan(1);
          }
        }
      }
    });

    function grid(labels: string[], { gaps = false }: { gaps?: boolean } = {}) {
      const { container } = render(
        <StatStrip as="nav" variant="stages" aria-label="Status">
          {gaps ? null : undefined}
          {labels.map((l) => (
            <StatStripLink key={l} href={`/dashboard/orders?status=${l}`} label={l} />
          ))}
          {gaps ? false : undefined}
        </StatStrip>,
      );
      return container.querySelector<HTMLElement>('[data-slot="stat-strip"]')!
        .firstElementChild as HTMLElement;
    }
    const vars = (el: HTMLElement, name: 'cols' | 'first') =>
      FITS.map((m) => el.style.getPropertyValue(`--stage-${name}-${m}`));

    it('hands each width band its columns and the first tile`s span (Orders: nine)', () => {
      const el = grid(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
      expect(vars(el, 'cols')).toEqual(['1', '2', '3', '3', '5', '5']);
      expect(vars(el, 'first')).toEqual(['auto', '1 / -1', 'auto', 'auto', 'auto', 'auto']);
    });

    it('counts the tiles it is given, not the elements a page leaves out (Maintenance: seven)', () => {
      const el = grid(['a', 'b', 'c', 'd', 'e', 'f', 'g'], { gaps: true });
      expect(el.children).toHaveLength(7);
      expect(vars(el, 'cols')).toEqual(['1', '2', '3', '4', '4', '4']);
      expect(vars(el, 'first')).toEqual(['auto', '1 / -1', '1 / -1', 'auto', 'auto', 'auto']);
    });

    it('applies each band from the container width where that many 130 px tiles fit', () => {
      const el = grid(['a', 'b', 'c']);
      // The grid overhangs the strip's content box by 1 px, so m tiles of
      // 130 px fit from 130m - 1 px of container width: 259, 389, 519, 649
      // and 779 for two to six (the steps the auto-fit grid had).
      expect(el).toHaveClass(
        'grid-cols-[repeat(var(--stage-cols-1),minmax(0,1fr))]',
        '[&>:first-child]:[grid-column:var(--stage-first-1)]',
      );
      for (const m of [2, 3, 4, 5, 6]) {
        expect(BAND_FROM[m]).toBe(130 * m - 1);
        expect(el).toHaveClass(
          `@min-[${BAND_FROM[m]}px]:grid-cols-[repeat(var(--stage-cols-${m}),minmax(0,1fr))]`,
          `@min-[${BAND_FROM[m]}px]:[&>:first-child]:[grid-column:var(--stage-first-${m})]`,
        );
      }
    });
  });

  it('as a nav of stage links: named, aria-current on the current stage, hrefs kept, counts only where given', () => {
    render(
      <StatStrip as="nav" variant="stages" aria-label="Status">
        <StatStripLink href="/dashboard/orders?status=pending" label="Needs approval" active />
        <StatStripLink href="/dashboard/orders?status=picking" label="Picking" prefetch={false} />
      </StatStrip>,
    );
    const nav = screen.getByRole('navigation', { name: 'Status' });
    const current = within(nav).getByRole('link', { name: 'Needs approval' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveAttribute('href', '/dashboard/orders?status=pending');
    const picking = within(nav).getByRole('link', { name: 'Picking' });
    expect(picking).not.toHaveAttribute('aria-current');
    expect(picking).toHaveAttribute('data-prefetch', 'false');
    expect(picking.textContent).toBe('Picking');
  });

  it('draws a stage`s focus ring inside the tile, so the clipped strip cannot cut it', () => {
    const { container } = render(
      <StatStrip as="nav" variant="stages" aria-label="Status">
        <StatStripLink href="/dashboard/orders?status=pending" label="Needs approval" active />
        <StatStripLink href="/dashboard/orders?status=picking" label="Picking" />
      </StatStrip>,
    );
    // The strip clips at its rounded edge (overflow-hidden) and each tile
    // fills its row, which cuts the global ring drawn 4 px outside a control.
    expect(container.querySelector('[data-slot="stat-strip"]')).toHaveClass('overflow-hidden');
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveClass('focus-visible:ring-inset', 'focus-visible:ring-offset-0');
    }
  });

  it('keeps 12 px between the figure and the stage bar in its bottom padding (81.75 px strip)', () => {
    render(
      <StatStrip as="nav" variant="stages" aria-label="Status">
        <StatStripLink href="/dashboard/orders?status=pending" label="Needs approval" count={3} />
      </StatStrip>,
    );
    const link = screen.getByRole('link', { name: /Needs approval/ });
    // 12 top + 14 bottom: the 2 px bar sits absolutely in the bottom padding.
    expect(link).toHaveClass('pt-3', 'pb-3.5');
    expect(link).not.toHaveClass('py-3');
    expect(link.querySelector('span[aria-hidden]')).toHaveClass('absolute', 'bottom-0', 'h-0.5');
  });

  it('clips its 1 px overhang without a scroll position, so focusing the last stage cannot shift the strip', () => {
    const { container } = render(
      <StatStrip as="nav" variant="stages" aria-label="Status">
        <StatStripLink href="/dashboard/orders?status=pending" label="Needs approval" />
        <StatStripLink href="/dashboard/orders?status=completed" label="Completed" />
      </StatStrip>,
    );
    // overflow: hidden is a scroll container: focus on a stage in the last
    // column or row scrolled the strip by the overhang and left it there.
    // overflow: clip (where supported) clips the same box and cannot scroll;
    // hidden stays as the fallback.
    expect(container.querySelector('[data-slot="stat-strip"]')).toHaveClass(
      'overflow-hidden',
      'supports-[overflow:clip]:overflow-clip',
    );
  });
});
