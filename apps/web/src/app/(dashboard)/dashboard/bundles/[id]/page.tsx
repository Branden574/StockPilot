import { Edit } from 'lucide-react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { ArchiveBundleButton } from '@/components/bundles/archive-bundle-button';
import { AssembleBundleModal } from '@/components/bundles/assemble-bundle-modal';
import { DistributeBundleModal } from '@/components/bundles/distribute-bundle-modal';
import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { DetailSection } from '@/components/patterns/detail-section';
import { KeyValueList, KeyValueRow } from '@/components/patterns/key-value-row';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can, canDistributeBundles, canManageBundles } from '@stockpilot/core';
import { requireOrgContext } from '@/lib/auth/session';
import { reportError } from '@/lib/error-reporter';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { createClient } from '@/lib/supabase/server';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { BundlesService } from '@/server/services/bundles';
import { ServiceError } from '@/server/services/context';
import { readOpenEventsForKit, type KitHandOutEvent } from '@/server/services/kit-hand-out-events';
import { WarehousesService } from '@/server/services/warehouses';
import { formatNumber, formatRelative } from '@/lib/utils';

import { IntentLink } from '@/components/ui/intent-link';
// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';

/** The page area (DESIGN-SPEC 4 and 5.3), as on the bundle list. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

export default async function BundleDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63).
  notFoundUnlessUuid(id);
  // Bundles off (a stale link) is the module-off panel, before anything is read:
  // the read below would refuse with module_disabled and reach the error page (B66).
  const moduleAccess = await checkModuleAccess('bundles');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="bundles" access={moduleAccess} />;
  }
  const ctx = await requireOrgContext();
  // New, Edit, Archive and Assemble need manager or above as well as
  // bundles:manage, as the database does (canManageBundles, B158 t).
  const canManage = canManageBundles(ctx);
  // Same visibility gate as the bundles list page — without it, an UNgranted
  // viewer could still open any bundle's recipe + distribution history by
  // direct URL (bundles RLS is org-member-wide). Holding bundles:distribute
  // still OPENS the page, as it does the list.
  if (
    !can(ctx, 'bundles:read') &&
    !can(ctx, 'bundles:distribute') &&
    !can(ctx, 'bundles:manage')
  ) {
    redirect('/dashboard');
  }
  // The Distribute BUTTON is offered only where the database will accept it:
  // bundles:distribute AND manager or above (0101). Staff hold the permission
  // by default and were shown a button that answered "Permission denied".
  const canDistribute = canDistributeBundles(ctx);

  const svc = await BundlesService.forCurrentUser();
  let detail;
  try {
    detail = await svc.get(id);
  } catch (e) {
    // Only a missing bundle is Page not found. A failed read reaches the error
    // page, which says the page could not be loaded, offers Try again and
    // reports it; it used to tell the person the bundle did not exist (B66).
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    throw e;
  }

  const [whs, recent, upcomingEvents, eventCandidates] = await Promise.all([
    (await WarehousesService.forCurrentUser()).listNames(),
    svc.recentDistributions({ bundleId: id, limit: 20 }),
    fetchUpcomingEvents(ctx.organizationId),
    // Read only for the person who is offered Distribute.
    canDistribute ? fetchOpenEventsForKit(ctx.organizationId, id) : Promise.resolve([]),
  ]);

  const warehouseMap = new Map(whs.map((w) => [w.id, w.name]));

  return (
    <div className={PAGE} data-glass-page="ops" data-glass-view="bundle">
      {/* The record's header (DESIGN-SPEC 6.1): the name never truncates and
          wraps instead; when the actions do not fit beside it they move under
          it, so the title is never squeezed by its actions. */}
      <PageHeader
        variant="item"
        back={<PageHeaderBackLink href="/dashboard/bundles">← Back to bundles</PageHeaderBackLink>}
        title={detail.bundle.name}
        titleAside={
          <div className="flex flex-wrap items-center gap-2">
            {detail.bundle.archived_at ? (
              <Badge variant="outline">Archived</Badge>
            ) : detail.bundle.is_active ? (
              <Badge variant="success">Active</Badge>
            ) : (
              <Badge variant="warning">Inactive</Badge>
            )}
            {detail.bundle.preassembly_enabled && <Badge variant="outline">Pre-assembly</Badge>}
          </div>
        }
        meta={
          detail.bundle.sku ? (
            <span className="font-mono text-[12.5px]">{detail.bundle.sku}</span>
          ) : undefined
        }
        actions={
          canManage ? (
            <>
              <Button asChild variant="outline">
                <Link href={`/dashboard/bundles/${id}/edit`}>
                  <Edit className="h-3.5 w-3.5" />
                  Edit
                </Link>
              </Button>
              {!detail.bundle.archived_at && (
                <ArchiveBundleButton bundleId={id} bundleName={detail.bundle.name} />
              )}
            </>
          ) : null
        }
        commitAction={
          canDistribute && detail.bundle.is_active && !detail.bundle.archived_at ? (
            <DistributeBundleModal
              bundleId={id}
              bundleName={detail.bundle.name}
              warehouses={whs}
              preferredWarehouseId={
                detail.bundle.preassembly_enabled &&
                detail.phantom?.deletedAt == null &&
                (detail.phantom?.quantityOnHand ?? 0) > 0
                  ? (detail.phantom?.warehouseId ?? null)
                  : null
              }
              upcomingEvents={upcomingEvents}
              eventCandidates={eventCandidates}
            />
          ) : null
        }
      >
        {detail.bundle.description && (
          <p className="text-muted-foreground mt-2 max-w-2xl text-[13.5px] [overflow-wrap:anywhere]">
            {detail.bundle.description}
          </p>
        )}
      </PageHeader>

      {/* Two columns from lg (the record page's 1.7 : 1 split with a 280 px
          rail), one column below. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <DetailSection
            headingId="bundle-components-heading"
            title={`Components (${detail.components.length})`}
            flush
          >
            {detail.components.length === 0 ? (
              <StatePanel
                kind="empty"
                surface="plain"
                icon={null}
                headingLevel={null}
                title="No components — edit this bundle to add some."
              />
            ) : (
              <Table
                scrollLabelledBy="bundle-components-heading"
                className="sm:min-w-[480px] [&_td]:max-sm:px-2 [&_td]:max-sm:first:pl-4 [&_td]:max-sm:last:pr-4 [&_th]:max-sm:px-2 [&_th]:max-sm:first:pl-4 [&_th]:max-sm:last:pr-4"
              >
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Item</TableHead>
                    <TableHead className="text-right">Qty / kit</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead className="text-center">Optional</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.components.map((c) => (
                    <TableRow key={c.itemId}>
                      <TableCell>
                        {c.itemId ? (
                          <IntentLink
                            href={`/dashboard/inventory/${c.itemId}`}
                            className="group block min-w-0"
                          >
                            <div className="text-foreground font-medium [overflow-wrap:anywhere] group-hover:underline">
                              {c.itemName}
                            </div>
                            <div className="text-muted-foreground font-mono text-[11.5px]">
                              {c.itemSku}
                            </div>
                          </IntentLink>
                        ) : (
                          <span className="text-muted-foreground italic">Deleted item</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {formatNumber(c.quantity)}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-right font-mono tabular-nums">
                        {formatNumber(c.itemQuantityOnHand)}
                      </TableCell>
                      <TableCell className="text-center">
                        {c.isOptional ? (
                          <Badge variant="outline">Optional</Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </DetailSection>

          <DetailSection
            headingId="bundle-distributions-heading"
            title="Recent distributions"
            flush
          >
            {recent.length === 0 ? (
              <StatePanel
                kind="empty"
                surface="plain"
                icon={null}
                headingLevel={null}
                title="No distributions yet."
              />
            ) : (
              <Table scrollLabelledBy="bundle-distributions-heading" className="min-w-[560px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>When</TableHead>
                    <TableHead>Warehouse</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead>Flags</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {recent.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                        {formatRelative(d.distributed_at)}
                      </TableCell>
                      <TableCell className="text-[12.5px] text-[var(--ed-ink-2)]">
                        {warehouseMap.get(d.warehouse_id) ?? '—'}
                      </TableCell>
                      <TableCell className="text-right font-mono tabular-nums">
                        {formatNumber(Number(d.quantity))}
                      </TableCell>
                      <TableCell
                        className="text-muted-foreground max-w-[280px] truncate text-[12.5px]"
                        title={d.notes ?? undefined}
                      >
                        {d.notes ?? '—'}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {d.shortage_recorded && <Badge variant="destructive">Shortage</Badge>}
                          {d.schedule_event_id && <Badge variant="outline">Event</Badge>}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </DetailSection>
        </div>

        <aside aria-label="Bundle details" className="flex min-w-0 flex-col gap-4">
          {detail.bundle.preassembly_enabled && (
            <DetailSection title="Pre-assembled stock">
              <div className="text-foreground text-[24px] font-medium tabular-nums leading-8 tracking-[-0.02em] [font-family:var(--font-display)]">
                {formatNumber(detail.phantom?.quantityOnHand ?? 0)}
              </div>
              <div className="text-muted-foreground mt-0.5 text-[12px]">
                kits ready{' '}
                {detail.phantom?.warehouseId
                  ? `at ${warehouseMap.get(detail.phantom.warehouseId) ?? 'a warehouse'}`
                  : ''}
              </div>
              {canManage && (
                <div className="mt-3.5">
                  <AssembleBundleModal
                    bundleId={id}
                    bundleName={detail.bundle.name}
                    warehouses={whs}
                    lockedWarehouseId={detail.phantom?.warehouseId ?? null}
                  />
                </div>
              )}
            </DetailSection>
          )}

          <DetailSection title="Audit" flush>
            <KeyValueList>
              <KeyValueRow label="Created">{formatRelative(detail.bundle.created_at)}</KeyValueRow>
              <KeyValueRow label="Updated">{formatRelative(detail.bundle.updated_at)}</KeyValueRow>
            </KeyValueList>
          </DetailSection>
        </aside>
      </div>
    </div>
  );
}

/**
 * The next month's open events of THIS organization, for Distribute's event
 * picker. RLS (is_org_member) lets a member of two organizations read both,
 * so the read names the page's organization: without it the other one's
 * events were offered, and distribute_bundle refuses them (B92).
 */
async function fetchUpcomingEvents(
  organizationId: string,
): Promise<Array<{ id: string; title: string; startsAt: string }>> {
  try {
    const supabase = await createClient();
    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const untilIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data } = await supabase
      .from('schedule_events')
      .select('id, title, starts_at')
      .eq('organization_id', organizationId)
      .gte('starts_at', sinceIso)
      .lte('starts_at', untilIso)
      .in('status', ['scheduled', 'in_progress'])
      .order('starts_at', { ascending: true })
      .limit(20);
    return (data ?? []).map((e) => ({
      id: e.id as string,
      title: e.title as string,
      startsAt: e.starts_at as string,
    }));
  } catch {
    return [];
  }
}

/**
 * B162: the open events that name this kit and have no hand-out yet, so
 * Distribute can ask which event a hand-out is for. null when they could not
 * be read (reported): the form then asks, and the server checks again.
 */
async function fetchOpenEventsForKit(
  organizationId: string,
  bundleId: string,
): Promise<KitHandOutEvent[] | null> {
  try {
    return await readOpenEventsForKit(await createClient(), organizationId, bundleId);
  } catch (e) {
    void reportError(e, {
      tag: 'bundles.open_events_for_kit',
      organizationId,
      level: 'warning',
    });
    return null;
  }
}
