import Link from 'next/link';
import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * A row of figures in one card (DESIGN-SPEC 6.8): the Overview stat strip,
 * a record's stat strip, and the stage strip (status links that look like
 * tiles).
 *
 * The cells flow in an auto-fit grid (180 / 150 px minimum per variant) and
 * wrap on narrow screens. The stage strip is one row (DESIGN-SPEC 6.8 and
 * 7.6): it is its own size container, and from 880 px of its own width its
 * tiles sit in one row at their own widths, sharing the spare room (the nine
 * Orders stages need about 870 px). In a 130 px grid alone the nine wrapped
 * 8 + 1 at 1440 and 7 + 2 at 1280 (FX4), and a content-sized row alone left
 * Denied/Cancelled alone on a row from about 730 to 870 px.
 * Narrower, the stages keep tiles of at least 130 px, but the strip chooses
 * the columns itself (stageGrid): as few rows as fit, as even as they can be,
 * so no tile is left alone on the last row (R9: the auto-fit grid wrapped
 * Orders 4 + 4 + 1 beside the pinned sidebar in windows of about 816 to
 * 940 px and Maintenance 6 + 1 at about 1,076 to 1,170 px; now 3 + 3 + 3 and
 * 4 + 3). Where one tile would still be alone (an odd count in two columns
 * on a phone, seven in three), the first tile, the "All" stage, takes the
 * whole first row.
 * Every cell draws a right and a bottom hairline;
 * the grid overhangs the card's padding box by 1 px on those two sides, so the
 * lines that would sit against the card's own border are clipped, whatever the
 * column count. The last cell also drops its right border (the reference's
 * double line at wide widths, where auto-fit leaves empty tracks after it).
 * The strip clips without being scrollable (overflow: clip where the browser
 * has it): with `hidden`, keyboard focus on a stage in the last column or row
 * scrolled the strip by that 1 px overhang and left it shifted.
 *
 * Figures come from the page; a strip never invents one (no tile without a
 * real number).
 */

export type StatStripVariant = 'overview' | 'detail' | 'stages';

const COLUMNS: Record<StatStripVariant, string> = {
  overview: 'grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]',
  detail: 'grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]',
  // Below 880 px, one band per number of 130 px tiles that fit (1 to 6): the
  // grid overhangs the strip's content box by 1 px, so m tiles fit from
  // 130m - 1 px of container width (the steps the auto-fit grid had). Each
  // band reads its columns and the first tile's span from the custom
  // properties the strip sets for its tile count (stageVars). Written out in
  // full: Tailwind builds only the class names it can read in the source.
  stages: [
    'grid-cols-[repeat(var(--stage-cols-1),minmax(0,1fr))]',
    '@min-[259px]:grid-cols-[repeat(var(--stage-cols-2),minmax(0,1fr))]',
    '@min-[389px]:grid-cols-[repeat(var(--stage-cols-3),minmax(0,1fr))]',
    '@min-[519px]:grid-cols-[repeat(var(--stage-cols-4),minmax(0,1fr))]',
    '@min-[649px]:grid-cols-[repeat(var(--stage-cols-5),minmax(0,1fr))]',
    '@min-[779px]:grid-cols-[repeat(var(--stage-cols-6),minmax(0,1fr))]',
    '[&>:first-child]:[grid-column:var(--stage-first-1)]',
    '@min-[259px]:[&>:first-child]:[grid-column:var(--stage-first-2)]',
    '@min-[389px]:[&>:first-child]:[grid-column:var(--stage-first-3)]',
    '@min-[519px]:[&>:first-child]:[grid-column:var(--stage-first-4)]',
    '@min-[649px]:[&>:first-child]:[grid-column:var(--stage-first-5)]',
    '@min-[779px]:[&>:first-child]:[grid-column:var(--stage-first-6)]',
    '@min-[880px]:flex @min-[880px]:flex-wrap @min-[880px]:[&>*]:flex-[1_0_auto]',
  ].join(' '),
};

/** The width bands of the stage grid: 1 to 6 tiles of 130 px in a row. */
const STAGE_FITS = [1, 2, 3, 4, 5, 6] as const;

/**
 * How `count` stage tiles sit when at most `fit` of them fit in a row: as few
 * rows as `fit` allows, each as full as the others (9 in a band where 4 fit:
 * 3 + 3 + 3, not 4 + 4 + 1). If one tile would still be left alone on the
 * last row (an odd count in two columns, 7 in three), the first tile spans
 * the first row instead and every row after it is full. A single column is a
 * plain stack.
 */
export function stageGrid(count: number, fit: number): { columns: number; spanFirst: boolean } {
  const n = Math.max(0, Math.floor(count));
  const m = Math.max(1, Math.floor(fit));
  if (n <= m) return { columns: Math.max(n, 1), spanFirst: false };
  const columns = Math.ceil(n / Math.ceil(n / m));
  return { columns, spanFirst: columns > 1 && n % columns === 1 };
}

/** The custom properties each width band of the stage grid reads. */
function stageVars(count: number): React.CSSProperties {
  const vars: Record<string, string> = {};
  for (const fit of STAGE_FITS) {
    const { columns, spanFirst } = stageGrid(count, fit);
    vars[`--stage-cols-${fit}`] = String(columns);
    vars[`--stage-first-${fit}`] = spanFirst ? '1 / -1' : 'auto';
  }
  return vars as React.CSSProperties;
}

export interface StatStripProps extends React.ComponentProps<'div'> {
  variant?: StatStripVariant;
  /** `nav` for a strip of status links (give it an aria-label). */
  as?: 'div' | 'nav';
}

export function StatStrip({
  variant = 'overview',
  as = 'div',
  className,
  children,
  ...props
}: StatStripProps) {
  const Root = as;
  // The stage tiles the page passed (each StatStripLink is one tile; a null or
  // false the page leaves out is not).
  const stageCount =
    variant === 'stages' ? React.Children.toArray(children).filter(React.isValidElement).length : 0;
  return (
    <Root
      data-slot="stat-strip"
      data-glass="stat-strip"
      data-variant={variant}
      className={cn(
        'border-border bg-card overflow-hidden rounded-lg border supports-[overflow:clip]:overflow-clip',
        // The stage strip lays its tiles out by its own width (one row from 880 px).
        variant === 'stages' && '@container',
        className,
      )}
      {...(props as React.ComponentProps<'div'>)}
    >
      <div
        className={cn(
          '[&>*]:border-border -mb-px -mr-px grid [&>*:last-child]:border-r-0 [&>*]:border-b [&>*]:border-r',
          COLUMNS[variant],
        )}
        style={variant === 'stages' ? stageVars(stageCount) : undefined}
      >
        {children}
      </div>
    </Root>
  );
}

export type StatTone = 'default' | 'muted' | 'accent' | 'warning' | 'destructive';

const TONE_TEXT: Record<StatTone, string> = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  accent: 'text-accent',
  warning: 'text-warning',
  destructive: 'text-destructive',
};

export interface StatStripItemProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  label: React.ReactNode;
  value: React.ReactNode;
  /** The line under the figure. */
  sub?: React.ReactNode;
  subTone?: StatTone;
  /** Colour the figure itself (item Coverage is coloured by status). */
  valueTone?: StatTone;
  /** `detail` sizes for a record's strip; defaults to the overview sizes. */
  size?: 'overview' | 'detail';
}

export function StatStripItem({
  label,
  value,
  sub,
  subTone = 'muted',
  valueTone = 'default',
  size = 'overview',
  className,
  ...props
}: StatStripItemProps) {
  return (
    <div
      data-slot="stat-strip-item"
      className={cn('min-w-0 px-[18px]', size === 'detail' ? 'py-3.5' : 'py-4', className)}
      {...props}
    >
      <div className="text-muted-foreground text-[12.5px] leading-[18.75px]">{label}</div>
      <div
        className={cn(
          'font-medium tabular-nums tracking-[-0.02em] [font-family:var(--font-display)] [overflow-wrap:anywhere]',
          size === 'detail' ? 'text-[22px] leading-[33px]' : 'text-[24px] leading-9',
          TONE_TEXT[valueTone],
        )}
      >
        {value}
      </div>
      {sub != null ? (
        <div className={cn('text-[12px] leading-[18px]', TONE_TEXT[subTone])}>{sub}</div>
      ) : null}
    </div>
  );
}

export interface StatStripLinkProps extends Omit<React.ComponentProps<typeof Link>, 'children'> {
  label: React.ReactNode;
  /** A count the page already has. Absent: nothing is printed. */
  count?: React.ReactNode;
  /** The current stage: `aria-current="page"`, the hover fill and the accent bar. */
  active?: boolean;
}

/**
 * A stage tile that is a link (the Orders tabs as a stage strip): same URL as
 * the tab it replaces, `aria-current="page"` on the current one.
 *
 * The bottom padding keeps 12 px between the figure and the 2 px stage bar
 * that sits in it (DESIGN-SPEC 6.8: 81.75 px strip). The strip clips at its
 * rounded edge and a tile fills its row, so a focused tile draws the app's
 * focus ring inside its own edge.
 */
export function StatStripLink({
  label,
  count,
  active = false,
  className,
  ...props
}: StatStripLinkProps) {
  return (
    <Link
      data-slot="stat-strip-link"
      data-state={active ? 'active' : 'inactive'}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'hover:bg-muted pointer-coarse:min-h-11 relative flex min-w-0 flex-col justify-center gap-0.5 px-4 pb-3.5 pt-3 transition-colors focus-visible:ring-inset focus-visible:ring-offset-0 max-sm:min-h-11',
        active && 'bg-muted',
        className,
      )}
      {...props}
    >
      <span className="text-muted-foreground whitespace-nowrap text-[12.5px] leading-[18.75px]">
        {label}
      </span>
      {count != null ? (
        <span className="text-foreground text-[22px] font-medium tabular-nums leading-[33px] tracking-[-0.02em] [font-family:var(--font-display)]">
          {count}
        </span>
      ) : null}
      <span
        aria-hidden
        className={cn('absolute inset-x-0 bottom-0 h-0.5', active ? 'bg-accent' : 'bg-transparent')}
      />
    </Link>
  );
}
