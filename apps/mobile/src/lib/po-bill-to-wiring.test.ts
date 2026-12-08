import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS for the bill-to line on the phone's purchase order screen (B56).
 * The screen imports native modules, so vitest cannot render it; the read and
 * the line live in lib/po-bill-to.ts (tested there), and these pins keep the
 * screen wired so a failed or slow charter read can never block or delay the
 * order itself:
 *
 *   - the order read takes charter_id as a plain column, never a charters
 *     embed (an embed that failed would fail the whole order read);
 *   - the charter read is started, never awaited, and is not part of the
 *     reads that load() waits for, so setLoading(false) never waits for it;
 *   - a read that answers after the screen moved to another order is dropped.
 */

const ROOT = path.resolve(__dirname, '../..');
function codeOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}
const screen = codeOnly(readFileSync(path.join(ROOT, 'app/po/[id].tsx'), 'utf8')).replace(
  /\s+/g,
  ' ',
);

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  expect(a, start).toBeGreaterThan(-1);
  const b = src.indexOf(end, a + start.length);
  expect(b, end).toBeGreaterThan(a);
  return src.slice(a, b + end.length);
}

const load = () =>
  between(
    screen,
    'const load = React.useCallback(async () => {',
    '}, [id, orgId, loadRunGroups, loadReceiptHistory]);',
  );

describe("the purchase order screen's bill-to line", () => {
  it('reads charter_id as a plain column of the order, never a charters embed', () => {
    const select = between(load(), ".from('purchase_orders') .select(", ')');
    expect(select).toContain('id, po_number, status, charter_id,');
    expect(screen).not.toContain('charters!');
    expect(screen).not.toMatch(/charter:\s*charters/);
  });

  it('imports its read and its line from lib/po-bill-to', () => {
    expect(screen).toMatch(
      /import \{[^}]*\bpoBillToLine\b[^}]*\breadPoBillToCharter\b[^}]*\} from '@\/lib\/po-bill-to';/,
    );
    expect(screen).toContain('charter_id: string | null;');
  });

  it('starts the read after the header is set and never awaits it', () => {
    const body = load();
    const setHeader = body.indexOf('setHeader({ id: r.id as string,');
    const start = body.indexOf('readPoBillToCharter(supabase, orgId, charterId)');
    expect(setHeader).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(setHeader);
    expect(body).not.toMatch(/await\s+(billToRead|readPoBillToCharter)/);
    expect(body).not.toMatch(/await[^;]*setBillTo/);
    expect(body).toContain('charter_id: charterId, });');
    // Not one of the reads load() waits for together.
    expect(body).not.toMatch(/Promise\.all\(\[[^\]]*readPoBillToCharter/);
    // The error and not-found paths are left as they were.
    const notFound = between(body, 'if (!po) {', 'return; }');
    expect(notFound).not.toContain('BillTo');
    const failed = between(body, 'if (poErr || linesErr) {', 'return; }');
    expect(failed).not.toContain('BillTo');
  });

  it('drops an answer that arrives after the screen moved to another order', () => {
    const body = load();
    expect(body).toContain('const billToRun = ++billToRunRef.current;');
    expect(body).toContain('if (billToRun === billToRunRef.current) setBillTo(read);');
  });

  it('builds the line from the header, so it never names another order', () => {
    expect(screen).toContain(
      "const [billTo, setBillTo] = React.useState<BillToCharterRead>({ state: 'none' });",
    );
    expect(screen).toContain(
      'const billToLine = poBillToLine(header?.charter_id ?? null, billTo);',
    );
  });

  it('draws the line under "Supplier · Status" (both looks), only for an order found', () => {
    expect(screen).toContain(
      "{header?.supplier_name ?? 'No supplier'} · {poStatusLabel(header?.status)} </Text> {billToLine ? <Text style={styles.subtitle}>{billToLine}</Text> : null} </View>",
    );
    expect(screen.match(/billToLine \? <Text/g)).toHaveLength(2);
  });
});
