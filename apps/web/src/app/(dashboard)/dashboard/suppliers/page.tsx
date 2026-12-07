import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { checkModuleAccess } from '@/lib/modules/module-gate';
import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { SuppliersManager } from '@/components/suppliers/suppliers-manager';
import { requireOrgContext } from '@/lib/auth/session';
import { loadSuppliersRiskView } from '@/lib/supplier-risk/list-risk';
import { withContext } from '@/server/services/context';

export const metadata: Metadata = { title: 'Suppliers' };
import { SuppliersService } from '@/server/services/suppliers';

import { can } from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';
import '@/styles/liquid-glass/pages/po.css';

/** The page area (DESIGN-SPEC 5.3 and 4): max 1320, 16 px gutters on a phone. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

interface SuppliersPageProps {
  searchParams: Promise<{ view?: string }>;
}

export default async function SuppliersPage({ searchParams }: SuppliersPageProps) {
  const moduleAccess = await checkModuleAccess('suppliers');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="suppliers" access={moduleAccess} />;
  }
  // The page asks what its sidebar entry asks (suppliers:read), before any
  // supplier is read. The context is the request-cached one the dashboard
  // layout already read.
  if (!can(await requireOrgContext(), 'suppliers:read')) redirect('/dashboard');
  const params = await searchParams;
  const isArchivedView = params.view === 'archived';
  const [ctx, svc] = await Promise.all([requireOrgContext(), SuppliersService.forCurrentUser()]);
  const canManage = can(ctx, 'suppliers:manage');
  // The vendor reviews (owners and admins only; null for everyone else, so no
  // Risk column and no Review control). Never throws: the list opens even
  // when the reviews cannot be read, and then says "Could not check".
  const [rows, risk] = await Promise.all([
    svc.list({ includeArchived: isArchivedView }),
    withContext().then(loadSuppliersRiskView),
  ]);

  return (
    // The header (h1, subline, Active / Archived, New supplier) is drawn by
    // SuppliersManager, which also holds the New supplier dialog it opens.
    <div className={PAGE} data-glass-page="ops" data-glass-view="suppliers">
      <SuppliersManager
        view={isArchivedView ? 'archived' : 'active'}
        canManage={canManage}
        risk={risk}
        initial={rows.map((r) => ({
          id: r.id as string,
          name: r.name as string,
          contact_name: (r.contact_name as string | null) ?? null,
          email: (r.email as string | null) ?? null,
          phone: (r.phone as string | null) ?? null,
          website: (r.website as string | null) ?? null,
          notes: (r.notes as string | null) ?? null,
        }))}
      />
    </div>
  );
}
