import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { LocationsManager } from '@/components/locations/locations-manager';
import { requireOrgContext } from '@/lib/auth/session';
import { getWarehousesForRequest } from '@/lib/dashboard/request-cache';
import { isNextControlFlowError } from '@/lib/error-reporter';
import { scopeLocationsToWarehouse } from '@/lib/locations/scope';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { getActiveWarehouseFilter } from '@/lib/warehouse-filter';
import { LocationsService } from '@/server/services/locations';

import { can } from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';

// The tab names the page ("Locations · StockPilot"); before, it read the
// group's "Dashboard" (CONFLICTS D16).
export const metadata: Metadata = { title: 'Locations' };

/** The page area (DESIGN-SPEC 4 and 5.3), the same box the other pages use. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

interface LocationsPageProps {
  searchParams: Promise<{ view?: string }>;
}

export default async function LocationsPage({ searchParams }: LocationsPageProps) {
  const params = await searchParams;
  const isArchivedView = params.view === 'archived';
  // The heading follows a Settings > Navigation rename of this page's sidebar
  // entry, as the sidebar and the crumb do (PLAN rule 10): a lookup of the
  // request-cached org row the dashboard layout already read, so nothing new
  // is read; a failed lookup keeps the page's own word.
  // The page asks what its sidebar entry asks (locations:read), before any
  // location is read. The context is the request-cached one the dashboard
  // layout already read.
  if (!can(await requireOrgContext(), 'locations:read')) redirect('/dashboard');
  const [ctx, svc, warehouseFilter, title] = await Promise.all([
    requireOrgContext(),
    LocationsService.forCurrentUser(),
    getActiveWarehouseFilter(),
    effectiveNavLabel('/dashboard/locations', 'Locations').catch((e: unknown) => {
      if (isNextControlFlowError(e)) throw e;
      return 'Locations';
    }),
  ]);
  const canManage = can(ctx, 'locations:manage');
  const [rows, warehouses] = await Promise.all([
    svc.list({ includeArchived: isArchivedView }),
    getWarehousesForRequest(ctx.organizationId),
  ]);
  const warehouseNames = new Map(warehouses.map((w) => [w.id, w.name]));
  // Honor the global warehouse selector: rows tied to another warehouse are
  // hidden; rows tied to the selected one (or to none) stay.
  const scoped = scopeLocationsToWarehouse(
    rows as Array<(typeof rows)[number] & { warehouse_id: string | null }>,
    warehouseFilter,
  );

  return (
    // The header (h1, subline, Active / Archived, New location) is drawn by
    // LocationsManager, which holds the dialog New location opens.
    <div className={PAGE} data-glass-page="ops" data-glass-view="locations">
      <LocationsManager
        view={isArchivedView ? 'archived' : 'active'}
        title={title}
        canManage={canManage}
        initial={scoped.map((r) => ({
          id: r.id as string,
          name: r.name as string,
          type: (r.type as string | null) ?? null,
          kind: (r.kind as string | null) ?? null,
          notes: (r.notes as string | null) ?? null,
          warehouseName: r.warehouse_id ? (warehouseNames.get(r.warehouse_id) ?? null) : null,
        }))}
      />
    </div>
  );
}
