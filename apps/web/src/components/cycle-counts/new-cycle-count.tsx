'use client';

import * as React from 'react';

import { FilteredCountForm } from '@/components/cycle-counts/filtered-count-form';
import { SelectionConfirm, type CountMember } from '@/components/cycle-counts/selection-confirm';
import { StartCycleCountForm } from '@/components/cycle-counts/start-cycle-count-form';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { useCountPicks } from '@/lib/cycle-counts/use-count-selection';

export type NewCountMode = 'selection' | 'warehouse' | 'filter';
type Mode = NewCountMode;

/**
 * Client shell for the New cycle count screen. Three modes:
 *   • selection — pick the exact items to count with the embedded
 *     Inventory/Books picker (searches in place; also reads any picks
 *     made via the Items/Books pages' select-mode from the shared
 *     sessionStorage-backed count-selection store).
 *   • warehouse — the original "snapshot a whole warehouse / the org" form.
 *   • filter — every record in one warehouse that matches a type choice and
 *     "fewer than N on hand" (F14-5, filtered-count-form.tsx). Opened
 *     directly by ?mode=filter.
 *
 * Defaults to selection mode when the store has picks, otherwise warehouse,
 * unless the page asked for a mode.
 * A mounted gate avoids a hydration mismatch (the store rehydrates from
 * sessionStorage on the client, so picks are empty during SSR).
 *
 * The modes are a segmented switch (DESIGN-SPEC 6.5): buttons that say which
 * one is chosen (aria-pressed).
 */
export function NewCycleCount({
  warehouses,
  members,
  canAssign,
  sportsEnabled = false,
  booksEnabled = false,
  initialMode,
}: {
  warehouses: Array<{ id: string; name: string }>;
  members: CountMember[];
  canAssign: boolean;
  /** Org has the sports module — unlocks counting by product group. */
  sportsEnabled?: boolean;
  /** Org has the Books module: Filter inventory offers the type choice. */
  booksEnabled?: boolean;
  /** The mode the page asked for (?mode=filter). */
  initialMode?: NewCountMode;
}) {
  const picks = useCountPicks();
  const [mounted, setMounted] = React.useState(false);
  const [override, setOverride] = React.useState<Mode | null>(initialMode ?? null);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- mount flag gates the sessionStorage-backed selection store past hydration
  React.useEffect(() => setMounted(true), []);

  if (!mounted) {
    // Stable placeholder so SSR and first client render agree.
    return <div className="text-muted-foreground text-[13px]">Loading…</div>;
  }

  const mode: Mode = override ?? (picks.length > 0 ? 'selection' : 'warehouse');

  return (
    <div className="flex flex-col gap-4">
      <SegmentedTabs
        semantics="nav"
        aria-label="Scope"
        activeId={mode}
        items={[
          {
            id: 'selection',
            label: `Selected items${picks.length > 0 ? ` (${picks.length})` : ''}`,
          },
          { id: 'warehouse', label: 'Whole warehouse' },
          { id: 'filter', label: 'Filter inventory' },
        ]}
        onSelect={(id) =>
          setOverride(id === 'selection' ? 'selection' : id === 'filter' ? 'filter' : 'warehouse')
        }
      />

      {mode === 'selection' ? (
        <SelectionConfirm
          members={members}
          canAssign={canAssign}
          warehouses={warehouses}
          sportsEnabled={sportsEnabled}
        />
      ) : mode === 'filter' ? (
        <FilteredCountForm
          warehouses={warehouses}
          members={members}
          canAssign={canAssign}
          booksEnabled={booksEnabled}
        />
      ) : (
        <StartCycleCountForm warehouses={warehouses} />
      )}
    </div>
  );
}
