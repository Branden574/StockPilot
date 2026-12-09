import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Embedded cycle-count picker — WIRING PINS for app/cycle-count/new.tsx.
 * The query PLAN is pure + tested in count-picker.test.ts, but the screen
 * applies it to the Supabase builder inline (the vitest config deliberately
 * excludes app/ screens from compilation — same seam as
 * expected-exclusion-screens.test.ts). These source-level assertions pin
 * the load-bearing wiring so a refactor can't silently drop it:
 *
 *   1. the screen queries through the tested plan (countPickerPlan) and
 *      applies ALL of its visibility predicates — active lifecycle, not
 *      deleted, not awaiting first receipt, workspace warehouse scope;
 *   2. checked state reads/writes the SHARED count-selection store, so the
 *      legacy Items/Books select-mode path converges (arrives pre-checked);
 *   3. the dead-end "go to Items and come back" copy is gone.
 */

const screen = readFileSync(
  path.resolve(__dirname, '../../app/cycle-count/new.tsx'),
  'utf8',
);

describe('cycle-count/new.tsx — embedded picker wiring (mobile twin of 7b738cdc)', () => {
  it('queries through the tested plan and applies every visibility predicate', () => {
    expect(screen).toContain('countPickerPlan(tab, q, offset)');
    expect(screen).toContain(".eq('awaiting_first_receipt', plan.awaitingFirstReceipt)");
    expect(screen).toContain(".is('deleted_at', null)");
    expect(screen).toContain(".eq('status', plan.lifecycle)");
    expect(screen).toContain('.range(plan.range.from, plan.range.to)');
    // Word-AND search: every plan or-group must reach the builder.
    expect(screen).toContain('for (const group of plan.orGroups) req = req.or(group);');
    // 0369 (D8): the countable predicate, applied from the plan.
    expect(screen).toContain(".eq('is_rental', plan.isRental)");
    expect(screen).toContain(".eq('is_bundle', plan.isBundle)");
  });

  it('tells the counter when the start left picks out (rentals, kits, archived)', () => {
    // /api/v1/cycle-counts answers `skipped`; the web toasts it, the phone
    // ignored it and a picked rental or kit just vanished from the count.
    expect(screen).toContain('cycleCountStartedMessage(res.lineCount, res.skipped)');
    expect(screen).toMatch(/if \(res\.skipped > 0\)/);
  });

  it('scopes to the workspace warehouse, matching the tabs\' select-mode path', () => {
    expect(screen).toContain("if (activeWarehouseId) req = req.eq('warehouse_id', activeWarehouseId);");
  });

  it('checked state IS the shared count-selection store (both entry paths converge)', () => {
    // Toggling writes the store the Items/Books select-mode uses…
    expect(screen).toContain('countSelection.toggle(pickFromRow(row))');
    // …and each row subscribes per-id, so Items-tab picks arrive pre-checked.
    expect(screen).toContain('useIsPicked(row.id)');
  });

  it('load-more is staleness-guarded like page 1 (seq captured before the await, checked after)', () => {
    // Page 1 already drops stale responses via the monotonic seqRef; the
    // load-more path must use the SAME guard or a late page-2 response from
    // a previous tab/query appends stale rows onto the fresh list.
    const loadMoreSrc = screen.slice(screen.indexOf('async function loadMore'));
    expect(loadMoreSrc).toContain('const seq = seqRef.current;');
    expect(loadMoreSrc).toContain('seq === seqRef.current');
    // …and the guard wraps the append (rows/total only change when current).
    expect(loadMoreSrc).toMatch(
      /if \(seq === seqRef\.current && res\) \{\s*setRows\(\(prev\) => mergeRows\(prev, res\.rows\)\);\s*setTotal\(res\.count\);/,
    );
  });

  it('the dead-end copy is gone and Start stays disabled at zero picks', () => {
    expect(screen).not.toContain('Go to Items or Books');
    expect(screen).not.toContain('then come back');
    // Off too for anyone who cannot start a count (B42).
    expect(screen).toContain('disabled={busy || picks.length === 0 || managerOnly}');
    // The unchanged start contract: scope='selection' via POST /api/v1/cycle-counts.
    expect(screen).toContain("scope: 'selection'");
    expect(screen).toContain("'/api/v1/cycle-counts'");
  });

  it('at the accessibility text sizes the on hand figure sits under the name (N44)', () => {
    // Beside the name, "NN on hand" took the row and the name shrank to one letter on a
    // 375 pt phone at the largest size; past shouldStackRow's scale it goes under the name.
    const row = screen.slice(screen.indexOf('const PickerRow = React.memo'), screen.indexOf('function CounterPicker'));
    expect(row).toContain('shouldStackRow(useWindowDimensions().fontScale)');
    expect(row).toContain('{stacked ? onHand : null}');
    expect(row).toContain('{stacked ? null : onHand}');
  });

  it('the rows are laid out again after a live text size change (N51)', () => {
    // A text size changed while New count is open left each row at its old measured height
    // (on hand cut off, line tops clipped) until the screen was opened again. Same cure as the
    // other lists (docket B10): key what was measured on fontScaleKey, so a change remounts it.
    expect(screen).toContain("import { fontScaleKey, footerReservation, shouldStackRow } from '@/lib/dynamic-type-layout';");
    const picker = screen.slice(screen.indexOf('function ItemPicker'), screen.indexOf('const PickerRow = React.memo'));
    expect(picker).toContain('fontScaleKey(useWindowDimensions().fontScale)');
    expect(picker).toContain('key={`${row.id}-${scaleKey}`}');
  });
});
