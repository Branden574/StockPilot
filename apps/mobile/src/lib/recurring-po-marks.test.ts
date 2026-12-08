import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  destinationBlocksRuns,
  recurringSupplierLabel,
  type RecurringDestinationRow,
} from './recurring-po-marks';

/**
 * Recurring purchase orders: the supplier and destination marks. The words
 * are the web list's (components/po/recurring-templates-panel.tsx), copied
 * character for character; the first block reads that file and fails when
 * either side changes a word. The second block pins the rules that decide
 * each mark, taken from the same file and lib/purchase-orders/unoffered-choice.ts.
 */

const web = readFileSync(
  path.resolve(__dirname, '../../../web/src/components/po/recurring-templates-panel.tsx'),
  'utf8',
);
const webRules = readFileSync(
  path.resolve(__dirname, '../../../web/src/lib/purchase-orders/unoffered-choice.ts'),
  'utf8',
);

describe('the phone words are the web words', () => {
  it('the web file still holds every supplier word', () => {
    expect(web).toContain('return `${unoffered.name} (archived)`;');
    expect(web).toContain("'Archived supplier'");
    expect(web).toContain("'Supplier unknown'");
    expect(web).toContain("return 'No supplier';");
  });

  it('the web file still holds both destination sentences', () => {
    expect(web).toContain(
      'destination.name ? `Its destination, "${destination.name}",` : \'Its destination\'',
    );
    expect(web).toContain(
      '`${subject} was deleted, so it creates no purchase order. Edit it to choose another destination.`',
    );
    expect(web).toContain(
      "`${subject} isn't linked to a warehouse, so it creates no purchase order. Edit it to choose another destination.`",
    );
  });

  it('the phone says the supplier words the web says', () => {
    expect(
      recurringSupplierLabel({
        supplierId: 'a',
        supplier: { name: 'Acme', deleted_at: '2026-01-01' },
      }),
    ).toBe('Acme (archived)');
    expect(
      recurringSupplierLabel({
        supplierId: 'a',
        supplier: { name: null, deleted_at: '2026-01-01' },
      }),
    ).toBe('Archived supplier');
    expect(recurringSupplierLabel({ supplierId: 'a', supplier: null })).toBe('Supplier unknown');
    expect(recurringSupplierLabel({ supplierId: null, supplier: null })).toBe('No supplier');
  });

  it('the phone says the destination sentences the web says', () => {
    expect(
      destinationBlocksRuns('d', {
        d: { name: 'Back Dock', deleted_at: '2026-01-01', warehouse_id: 'w' },
      }),
    ).toBe(
      'Its destination, "Back Dock", was deleted, so it creates no purchase order. Edit it to choose another destination.',
    );
    expect(
      destinationBlocksRuns('d', {
        d: { name: 'Back Dock', deleted_at: null, warehouse_id: null },
      }),
    ).toBe(
      'Its destination, "Back Dock", isn\'t linked to a warehouse, so it creates no purchase order. Edit it to choose another destination.',
    );
    expect(
      destinationBlocksRuns('d', {
        d: { name: '  ', deleted_at: '2026-01-01', warehouse_id: null },
      }),
    ).toBe(
      'Its destination was deleted, so it creates no purchase order. Edit it to choose another destination.',
    );
  });
});

describe('the rules that decide each mark', () => {
  it('the web decides by deleted_at first, then a missing warehouse, never by kind', () => {
    expect(webRules).toContain(
      "if (row.deleted_at) return { name, why: 'deleted', saveRefuses: 'deleted' };",
    );
    expect(webRules).toContain("saveRefuses: 'no_warehouse'");
  });

  const live: RecurringDestinationRow = { name: 'Main', deleted_at: null, warehouse_id: 'w1' };

  it('no destination, a live linked one, or one the phone could not read: no mark', () => {
    expect(destinationBlocksRuns(null, {})).toBeNull();
    expect(destinationBlocksRuns('d', { d: live })).toBeNull();
    expect(destinationBlocksRuns('d', {})).toBeNull();
    expect(destinationBlocksRuns('d', null)).toBeNull();
  });

  it('a deleted destination wins over a missing warehouse', () => {
    expect(
      destinationBlocksRuns('d', {
        d: { name: 'X', deleted_at: '2026-01-01', warehouse_id: null },
      }),
    ).toContain('was deleted');
  });

  it('an active supplier shows its name', () => {
    expect(
      recurringSupplierLabel({ supplierId: 'a', supplier: { name: 'Acme', deleted_at: null } }),
    ).toBe('Acme');
  });

  it('an archived supplier is told by deleted_at, with the name trimmed', () => {
    expect(
      recurringSupplierLabel({
        supplierId: 'a',
        supplier: { name: '  ', deleted_at: '2026-01-01' },
      }),
    ).toBe('Archived supplier');
  });
});

describe('the screen reads and shows the marks', () => {
  const screen = readFileSync(
    path.resolve(__dirname, '../../app/(drawer)/recurring-pos.tsx'),
    'utf8',
  ).replace(/\s+/g, ' ');

  it('reads the supplier id, its archived state and the destination id', () => {
    expect(screen).toContain('supplier_id, destination_location_id');
    expect(screen).toContain('supplier:suppliers(name, deleted_at)');
  });

  it('reads the destinations through the batched id read, in the organization', () => {
    expect(screen).toContain('readRecurringDestinations( supabase, activeOrgId,');
    const reader = readFileSync(path.resolve(__dirname, './recurring-po-marks.ts'), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(reader).toContain("'locations', 'id, name, deleted_at, warehouse_id'");
    expect(reader).toContain(".eq('organization_id', orgId)");
    expect(reader).toContain(".in('id', batch)");
  });

  it('shows both marks from the shared helper, and a failed destination read never fails the list', () => {
    expect(screen).toContain('recurringSupplierLabel(');
    expect(screen).toContain('destinationBlocksRuns(');
    expect(screen).toContain('[recurring-pos] destination read failed');
  });
});
