import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { CategoriesGridSkeleton } from '@/components/categories/categories-grid-skeleton';
import { CategoriesHeader } from '@/components/categories/categories-header';
import { CategoriesManager } from '@/components/categories/categories-manager';
import { requireOrgContext } from '@/lib/auth/session';
import { isNextControlFlowError } from '@/lib/error-reporter';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { moduleAnswer } from '@/lib/modules/module-state';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { CategoriesService } from '@/server/services/categories';

import { can, type SubcategoryTrackingProfile, type TrackingMode } from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';

// The tab names the page ("Categories · StockPilot"); before, it read the
// group's "Dashboard" (CONFLICTS D16).
export const metadata: Metadata = { title: 'Categories' };

/** The page area (DESIGN-SPEC 4 and 5.3), the same box the other pages use. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

interface CategoriesPageProps {
  searchParams: Promise<{ view?: string }>;
}

export default async function CategoriesPage({ searchParams }: CategoriesPageProps) {
  // The page asks what its sidebar entry asks (categories:read), before the
  // header paints and before any category is read. The context is the
  // request-cached one the dashboard layout already read.
  if (!can(await requireOrgContext(), 'categories:read')) redirect('/dashboard');
  // The heading follows a Settings > Navigation rename of this page's sidebar
  // entry, as the sidebar and the crumb do (PLAN rule 10). The lookup reads
  // the request-cached context and org row the dashboard layout already read,
  // so nothing new is read and the header still paints at once; a failed
  // lookup keeps the page's own word instead of failing the page.
  const [params, title] = await Promise.all([
    searchParams,
    effectiveNavLabel('/dashboard/categories', 'Categories').catch((e: unknown) => {
      if (isNextControlFlowError(e)) throw e;
      return 'Categories';
    }),
  ]);
  const isArchivedView = params.view === 'archived';

  const view = isArchivedView ? 'archived' : 'active';

  return (
    <div className={PAGE} data-glass-page="ops" data-glass-view="categories">
      {/* The header paints at once: the fallback draws it with the toggle,
          and the manager draws the same header with its buttons (they open
          its dialogs) when the list arrives. Only the cards stream. */}
      <Suspense
        fallback={
          <>
            <CategoriesHeader view={view} title={title} />
            <CategoriesGridSkeleton />
          </>
        }
      >
        <CategoriesSection isArchivedView={isArchivedView} title={title} />
      </Suspense>
    </div>
  );
}

/**
 * Inner async Server Component: the awaited category list fetch lives here so
 * the page heading and description paint immediately (the Suspense fallback
 * draws them) and only the cards stream. Same component, same props as before.
 */
async function CategoriesSection({
  isArchivedView,
  title,
}: {
  isArchivedView: boolean;
  title: string;
}) {
  const [ctx, svc] = await Promise.all([
    requireOrgContext(),
    CategoriesService.forCurrentUser(),
  ]);
  const canManage = can(ctx, 'categories:manage');
  // Public-catalog visibility (P3): the per-category Public / Internal-only
  // toggle is gated on public_links:manage (the server action re-asserts).
  const canManagePublicVisibility = can(ctx, 'public_links:manage');
  // Sports Task 12: subcategory + tracking-profile administration is gated on
  // the sports module AND sports:manage. The server re-asserts both on every
  // write (CategoriesService.assertSportsWriteAllowed / setupSportsDefaults).
  // moduleAnswer: a state that could not be read is this page's error state
  // with Try again, never the editor drawn as if the module were off.
  const [sportsEnabled, rows] = await Promise.all([
    checkModuleAccess('sports').then(moduleAnswer),
    svc.list({ includeArchived: isArchivedView }),
  ]);
  const canManageSports = can(ctx, 'sports:manage');

  return (
    <CategoriesManager
      view={isArchivedView ? 'archived' : 'active'}
      title={title}
      canManage={canManage}
      canManagePublicVisibility={canManagePublicVisibility}
      sportsEnabled={sportsEnabled}
      canManageSports={canManageSports}
      initial={rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        description: (r.description as string | null) ?? null,
        color: (r.color as string | null) ?? null,
        supports_sizes: Boolean(r.supports_sizes),
        public_visibility:
          ((r.public_visibility as string | null) ?? 'public') === 'internal_only'
            ? ('internal_only' as const)
            : ('public' as const),
        parent_id: (r.parent_id as string | null) ?? null,
        tracking_mode: (r.tracking_mode as TrackingMode | null) ?? null,
        sports_subcategory_key: (r.sports_subcategory_key as string | null) ?? null,
        tracking_profile: (r.tracking_profile as SubcategoryTrackingProfile | null) ?? null,
        default_unit_of_measure: (r.default_unit_of_measure as string | null) ?? null,
      }))}
    />
  );
}
