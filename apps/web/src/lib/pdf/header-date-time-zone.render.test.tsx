// @vitest-environment node
import { Document, Page, renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it } from 'vitest';

import { BrandedHeader } from './branding';
import { CycleCountSheetPdf } from './cycle-count';
import { InventorySnapshotPdf } from './inventory-snapshot';

/**
 * N73: the date in the branded header (every branded PDF: purchase order,
 * cycle count sheet, inventory snapshot, inventory export, orders export,
 * report tables) is printed in the organization's time zone, as the rest of
 * the app prints dates. It used to be printed in Pacific time always, so for an
 * organization on Eastern time a cycle count sheet made at 1:30 AM on Dec 10
 * said "Dec 09, 2026" in the header and "Made Dec 10, 2026, 1:30 AM EST" in the
 * footer of the same page. All names are made up.
 */

/** 1:30 AM Eastern on Dec 10, 2026; still 10:30 PM on Dec 9 in Pacific. */
const AFTER_EASTERN_MIDNIGHT = new Date('2026-12-10T06:30:00Z');

type PdfTextItem = { str: string };
type PdfPage = { getTextContent: () => Promise<{ items: PdfTextItem[] }> };
type PdfParse = (
  data: Uint8Array,
  options: { pagerender: (page: PdfPage) => Promise<string> },
) => Promise<unknown>;

async function textOf(pdf: Buffer): Promise<string[]> {
  const { default: parse } = (await import('pdf-parse/lib/pdf-parse.js')) as unknown as {
    default: PdfParse;
  };
  const items: string[] = [];
  await parse(new Uint8Array(pdf), {
    pagerender: async (page) => {
      for (const item of (await page.getTextContent()).items) items.push(item.str.trim());
      return '';
    },
  });
  return items.filter(Boolean);
}

describe('branded header date (N73)', () => {
  it("prints the document date in the organization's time zone", async () => {
    const header = (timeZone: string) => (
      <Document>
        <Page size="LETTER">
          <BrandedHeader
            orgName="Example Org"
            orgLogoUrl={null}
            title="Inventory export"
            documentDate={AFTER_EASTERN_MIDNIGHT}
            timeZone={timeZone}
          />
        </Page>
      </Document>
    );
    expect(await textOf(await renderToBuffer(header('America/New_York')))).toContain('Dec 10, 2026');
    expect(await textOf(await renderToBuffer(header('America/Los_Angeles')))).toContain('Dec 09, 2026');
  });

  it('a cycle count sheet states the same day in its header and its Made footer', async () => {
    const text = await textOf(
      await renderToBuffer(
        <CycleCountSheetPdf
          cycle={{
            id: 'cc-1',
            countNumber: 7,
            warehouseId: 'w-1',
            scope: 'warehouse',
            warehouseName: 'North Annex',
            notes: null,
            startedAt: '2026-12-10T06:00:00Z',
            status: 'in_progress',
            timeZone: 'America/New_York',
            generatedAt: AFTER_EASTERN_MIDNIGHT,
          }}
          lines={[
            {
              sku: 'LW-00001',
              name: 'Lab Widget 1',
              unitOfMeasure: 'each',
              location: 'Rack 3-A',
              expectedQuantity: 4,
            },
          ]}
          org={{ name: 'Brightwater Learning Co', logoUrl: null }}
        />,
      ),
    );
    expect(text.join('\n')).toContain('Made Dec 10, 2026, 1:30 AM EST');
    expect(text).toContain('Dec 10, 2026');
    expect(text).not.toContain('Dec 09, 2026');
  });

  it("an inventory snapshot prints its as-of date in the organization's time zone", async () => {
    const text = await textOf(
      await renderToBuffer(
        <InventorySnapshotPdf
          org={{ name: 'Brightwater Learning Co', logoUrl: null }}
          asOf={AFTER_EASTERN_MIDNIGHT.toISOString()}
          timeZone="America/New_York"
          groups={[]}
          totals={{ units: 0, value: 0, itemCount: 0 }}
        />,
      ),
    );
    expect(text.join('\n')).toContain('Dec 10, 2026');
    expect(text.join('\n')).not.toContain('Dec 09, 2026');
  });
});
