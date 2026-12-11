'use client';

import { Printer } from 'lucide-react';
import * as React from 'react';

import { StatePanel } from '@/components/patterns/state-panel';
import { isLiquidGlassEnabled } from '@/components/theme/appearance-flag';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useScrollStop } from '@/components/ui/use-scroll-stop';

import { TEMPLATES, type LabelFormat, type Template } from './label-templates';

export type { LabelFormat, Template } from './label-templates';

interface LabelItem {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
}

interface Props {
  items: LabelItem[];
  copies: number;
  template: Template;
  format?: LabelFormat;
}

export function LabelSheet({
  items,
  copies: initialCopies,
  template: initialTemplate,
  format: initialFormat = 'barcode',
}: Props) {
  const [copies, setCopies] = React.useState(initialCopies);
  const [template, setTemplate] = React.useState<Template>(initialTemplate);
  const [format, setFormat] = React.useState<LabelFormat>(initialFormat);

  const expanded = React.useMemo(() => {
    const out: LabelItem[] = [];
    for (const item of items) {
      for (let i = 0; i < copies; i++) out.push(item);
    }
    return out;
  }, [items, copies]);

  if (items.length === 0) {
    return (
      <StatePanel
        kind="empty"
        size="sm"
        headingLevel={null}
        className="print:hidden"
        title={
          <>
            No items selected. Go to the inventory list, pick rows, and use the &quot;Print
            labels&quot; bulk action.
          </>
        }
      />
    );
  }

  const tpl = TEMPLATES[template];

  return (
    <>
      {/* The sheet's controls, on screen only (the labels print alone). */}
      <div
        data-slot="label-sheet-controls"
        className="border-border bg-card flex flex-wrap items-end gap-3 rounded-lg border p-3 sm:px-[18px] print:hidden"
      >
        <div className={CONTROL_FIELD}>
          <Label htmlFor="label-sheet-template" className="text-muted-foreground text-[12px]">
            Template
          </Label>
          <select
            id="label-sheet-template"
            value={template}
            onChange={(e) => setTemplate(e.target.value as Template)}
            className={NATIVE_SELECT}
          >
            {(Object.keys(TEMPLATES) as Template[]).map((t) => (
              <option key={t} value={t}>
                {TEMPLATES[t].label}
              </option>
            ))}
          </select>
        </div>
        <div className={CONTROL_FIELD}>
          <Label htmlFor="label-sheet-format" className="text-muted-foreground text-[12px]">
            Format
          </Label>
          <select
            id="label-sheet-format"
            value={format}
            onChange={(e) => setFormat(e.target.value as LabelFormat)}
            className={NATIVE_SELECT}
          >
            <option value="barcode">Barcode (Code 128)</option>
            <option value="qr">QR code</option>
          </select>
        </div>
        <div className={CONTROL_FIELD}>
          <Label htmlFor="label-sheet-copies" className="text-muted-foreground text-[12px]">
            Copies per item
          </Label>
          <Input
            id="label-sheet-copies"
            type="number"
            min={1}
            max={20}
            value={copies}
            onChange={(e) => setCopies(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
            className="w-24"
          />
        </div>
        <div className="ml-auto">
          {/* Committing the sheet to paper: the ink primary. */}
          <Button onClick={() => window.print()}>
            <Printer className="h-4 w-4" /> Print
          </Button>
        </div>
      </div>

      {/* The sheet on screen sits on the recessed well, so its white labels
          read as paper in both themes. On paper the well draws nothing and
          the print rules below give the page to the labels alone. */}
      <PreviewWell>
        <div className="label-print-page">
          <div
            className={tpl.kind === 'thermal' ? 'label-grid label-grid--thermal' : 'label-grid'}
            style={
              tpl.kind === 'thermal'
                ? // One label per printed page — stack vertically; the print CSS
                  // page-breaks after each cell so the roll advances label by label.
                  { display: 'flex', flexDirection: 'column', gap: '8px' }
                : {
                    display: 'grid',
                    gridTemplateColumns: `repeat(${tpl.perRow}, ${tpl.widthIn}in)`,
                    gap: `${tpl.rowGapIn}in ${tpl.columnGapIn}in`,
                  }
            }
          >
            {expanded.map((it, idx) => (
              <LabelCell
                key={`${it.id}-${idx}-${format}`}
                item={it}
                widthIn={tpl.widthIn}
                heightIn={tpl.heightIn}
                format={format}
              />
            ))}
          </div>
        </div>
      </PreviewWell>

      {/*
        Print stylesheet: hides everything outside the label sheet and removes
        the dashboard chrome's body lock so the sheet can flow across pages.
        @page follows the template: Avery sheets print on US Letter with a
        0.5in margin; thermal-roll templates make the PAGE the label (e.g.
        "50mm 80mm", zero margin) and break after every cell so each label
        lands on its own stock — that's what roll printers like the Phomemo
        M120 expect. The on-screen dashed cut guide never prints on thermal
        (it would ink a frame onto the die-cut label).
      */}
      <style jsx global>{`
        @media print {
          @page {
            size: ${tpl.pageSize};
            margin: ${tpl.kind === 'thermal' ? '0' : `${tpl.topIn}in 0 0`};
          }
          /* A dark theme sets color-scheme: dark on the root, and Chrome then paints the page canvas (the margin around
             the sheet) in the dark canvas colour although html and body are white (N99). Paper is white. */
          html {
            color-scheme: light !important;
          }
          html,
          body {
            background: #fff !important;
            height: auto !important;
            overflow: visible !important;
            /* The shell locks the body with an inline position: fixed (N103). A fixed box is one page
               high and repeats on every page, so a sheet of more than one page printed only its first. */
            position: static !important;
          }
          body * {
            visibility: hidden !important;
          }
          /* Screen-reader-only text takes no room on paper. With the body static, an absolutely positioned
             box that has no positioned ancestor (the loading status line is one) is placed against the page;
             one that lands past the edge of a narrow roll label made Chrome shrink the whole label to fit. */
          body .sr-only {
            display: none !important;
          }
          /* The sidebar and the top bar take no room on paper either (the top bar's unread badge is another
             absolutely positioned box that shrank a tall roll label). The labels page has no aside or header. */
          aside,
          header {
            display: none !important;
          }
          /* Nothing but the sheet, what is inside it and what holds it takes part in print layout (N106). The two
             rules above name the boxes that once made Chrome shrink a roll label; this closes the class for every box
             inside the body (an absolutely positioned one with no positioned parent, added later) and, with the next
             rule, for a box that is a direct child of the html element beside head and body. */
          body :not(.label-print-page):not(.label-print-page *):not(:has(.label-print-page)) {
            display: none !important;
          }
          html > :not(head):not(body) {
            display: none !important;
          }
          .label-print-page,
          .label-print-page * {
            visibility: visible !important;
          }
          .label-print-page {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            background: #fff;
            color: #000;
          }
          /* A sheet can now run past one page (N103): a label never starts on one page and ends on the next. */
          .label-cell {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          /* Avery's side margin: the first label starts this far from the left edge of the sheet (N104). */
          .label-grid {
            margin-left: ${tpl.kind === 'thermal' ? 0 : tpl.sideIn}in;
          }
          .label-grid--thermal {
            display: block !important;
          }
          .label-grid--thermal .label-cell {
            border: none !important;
            page-break-after: always;
            break-after: page;
          }
          .label-grid--thermal .label-cell:last-child {
            page-break-after: auto;
            break-after: auto;
          }
        }
      `}</style>
    </>
  );
}

/**
 * The sheet's well on screen. A sheet is often wider than the screen (one
 * Medium label is 4 inches, 384 px; a row of two is 780 px), so the well
 * scrolls sideways on a phone, and on a tablet once a row holds two labels.
 * While it does it is a region named "Label sheet preview" in the Tab order,
 * so a keyboard can reach it and the arrow keys scroll it (the shared Table's
 * rule, useScrollStop). While the sheet fits it is a plain box.
 */
function PreviewWell({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const { overflows, stop } = useScrollStop(ref);
  return (
    <div
      ref={ref}
      data-slot="label-sheet-preview"
      // Liquid Glass leaves the sheet as it is: its classic tokens are
      // declared again inside it (tokens.generated.css, REVISION-DEFAULT R6).
      // Only in a build with Liquid Glass: under `off` the sheet is today's
      // markup (R5).
      data-appearance-exempt={isLiquidGlassEnabled() ? '' : undefined}
      role={overflows ? 'region' : undefined}
      aria-label={overflows ? 'Label sheet preview' : undefined}
      tabIndex={stop ? 0 : undefined}
      className="border-border bg-sunk overflow-x-auto rounded-lg border p-4 sm:p-6 print:overflow-visible print:rounded-none print:border-0 print:bg-transparent print:p-0"
    >
      {children}
    </div>
  );
}

function LabelCell({
  item,
  widthIn,
  heightIn,
  format,
}: {
  item: LabelItem;
  widthIn: number;
  heightIn: number;
  format: LabelFormat;
}) {
  const barcodeRef = React.useRef<SVGSVGElement | null>(null);
  const [qrDataUrl, setQrDataUrl] = React.useState<string | null>(null);

  // Barcode (Code-128) path.
  React.useEffect(() => {
    if (format !== 'barcode') return;
    let cancelled = false;
    (async () => {
      const { default: JsBarcode } = await import('jsbarcode');
      if (cancelled || !barcodeRef.current) return;
      const value = item.barcode?.trim() || item.sku;
      try {
        JsBarcode(barcodeRef.current, value, {
          format: 'CODE128',
          displayValue: false,
          margin: 0,
          height: Math.max(28, heightIn * 36),
          width: 1.4,
        });
      } catch {
        // Bad characters for CODE128 → fall back to plain text only.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [format, item.barcode, item.sku, heightIn]);

  // QR path. Encodes the public deep-link URL so a printed batch QR
  // resolves to the same /p/items/[id] page when scanned. Render via
  // PNG data URL inside an <img> — sharper than canvas at the small
  // 1-inch print size and avoids innerHTML-style SVG injection.
  React.useEffect(() => {
    if (format !== 'qr') return;
    let cancelled = false;
    (async () => {
      const { default: QRCode } = await import('qrcode');
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const url = `${origin}/p/items/${item.id}`;
      try {
        const dataUrl = await QRCode.toDataURL(url, {
          margin: 1,
          width: 600, // generous so print rasterizes crisply at 1in
          errorCorrectionLevel: 'M',
        });
        if (!cancelled) setQrDataUrl(dataUrl);
      } catch {
        if (!cancelled) setQrDataUrl(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [format, item.id]);

  const encodedHeight =
    format === 'qr' ? (heightIn >= 2 ? '70%' : '60%') : heightIn >= 2 ? '50%' : '55%';

  return (
    <div
      className="label-cell"
      style={{
        width: `${widthIn}in`,
        height: `${heightIn}in`,
        border: '1px dashed #d4d4d8',
        boxSizing: 'border-box',
        padding: '0.08in',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        background: '#fff',
        color: '#000',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      }}
    >
      <div
        style={{
          fontSize: heightIn >= 2 ? 12 : 10,
          fontWeight: 600,
          lineHeight: 1.15,
          maxHeight: heightIn >= 2 ? '0.55in' : '0.32in',
          overflow: 'hidden',
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          WebkitLineClamp: heightIn >= 2 ? 3 : 2,
        }}
      >
        {item.name}
      </div>
      {format === 'qr' ? (
        <div
          style={{
            width: encodedHeight,
            height: encodedHeight,
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt=""
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          ) : null}
        </div>
      ) : (
        <svg ref={barcodeRef} style={{ width: '100%', height: encodedHeight }} aria-hidden />
      )}
      <div
        style={{
          fontFamily: 'ui-monospace, Menlo, monospace',
          fontSize: heightIn >= 2 ? 11 : 9,
          letterSpacing: 0.5,
          textAlign: 'center',
        }}
      >
        {item.barcode?.trim() || item.sku}
      </div>
    </div>
  );
}

/**
 * One control with its label stacked above it, never wider than the card: on a
 * phone a long template name used to push its select past the card's edge, and
 * a short label (Format) sat beside its select instead of above it.
 */
const CONTROL_FIELD = 'flex min-w-0 max-w-full flex-col gap-1.5';
/** A native select in the shared input look (32 px, 44 px and 16 px text on a
 *  phone, the stronger hairline, the visible focus ring). */
const NATIVE_SELECT =
  'border-line-strong bg-card text-foreground focus-visible:ring-ring focus-visible:ring-offset-background h-8 max-w-full rounded-md border px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base';
