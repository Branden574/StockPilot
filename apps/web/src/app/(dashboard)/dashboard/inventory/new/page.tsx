import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ItemForm } from '@/components/inventory/item-form';
import { WarehouseBlockedPage } from '@/components/inventory/warehouse-blocked-page';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { forcedWarehouseForPage } from '@/lib/auth/page-warehouse';
import { requireOrgContext } from '@/lib/auth/session';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { moduleAnswer } from '@/lib/modules/module-state';
import { createClient } from '@/lib/supabase/server';
import { getActiveWarehouseFilter } from '@/lib/warehouse-filter';
import { loadItemFormSizeScales, toItemFormCategory } from '@/server/loaders/item-form-sports';
import { CategoriesService } from '@/server/services/categories';
import { ChartersService } from '@/server/services/charters';
import { CustomFieldsService } from '@/server/services/custom-fields';
import { InventoryService } from '@/server/services/inventory';
import { LocationsService } from '@/server/services/locations';
import { SuppliersService } from '@/server/services/suppliers';
import { TagsService } from '@/server/services/tags';
import { WarehousesService } from '@/server/services/warehouses';
import { WarehouseChartersService } from '@/server/services/warehouse-charters';

import { can, resolveTerminology } from '@stockpilot/core';
import { PageTour } from '@/components/onboarding/page-tour';
import { NEW_ITEM_TOUR } from '@/lib/onboarding/tours';

// A tab title of its own (CONFLICTS D16): the page used to inherit the
// dashboard's.
export const metadata: Metadata = { title: 'New item' };

/** The page area (DESIGN-SPEC 4 and 5.3), the same box every redesigned page
 *  draws; a form keeps to a reading width inside it. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';
const FORM_WIDTH = 'w-full max-w-[960px]';

export default async function NewItemPage() {
  const ctx = await requireOrgContext();
  // Server-side gate: a viewer (or any role without items:create) typing
  // /dashboard/inventory/new directly into the URL bar still bounces to
  // the inventory list. Service-layer `assertPermission` also blocks
  // submit, but redirecting here means they never see the form to
  // begin with.
  if (!can(ctx, 'items:create')) {
    redirect('/dashboard/inventory');
  }
  const supabase = await createClient();

  const [
    categoriesSvc,
    locationsSvc,
    suppliersSvc,
    tagsSvc,
    warehousesSvc,
    chartersSvc,
    whChartersSvc,
    inventorySvc,
    customFieldsSvc,
    forcedAnswer,
    activeFilter,
    orgRow,
  ] = await Promise.all([
    CategoriesService.forCurrentUser(),
    LocationsService.forCurrentUser(),
    SuppliersService.forCurrentUser(),
    TagsService.forCurrentUser(),
    WarehousesService.forCurrentUser(),
    ChartersService.forCurrentUser(),
    WarehouseChartersService.forCurrentUser(),
    InventoryService.forCurrentUser(),
    CustomFieldsService.forCurrentUser(),
    forcedWarehouseForPage(),
    getActiveWarehouseFilter(),
    supabase.from('organizations').select('terminology').eq('id', ctx.organizationId).maybeSingle(),
  ]);
  // A staff member with no warehouse, or one whose access could not be read,
  // sees why instead of the form (forcedWarehouseForPage); the writes behind
  // the form keep forcedWarehouseId's refusal.
  if (forcedAnswer.blocked) {
    return (
      <WarehouseBlockedPage
        className={PAGE}
        title="New item"
        back={<PageHeaderBackLink href="/dashboard/inventory">← Back to inventory</PageHeaderBackLink>}
        reason={forcedAnswer.reason}
        message={forcedAnswer.message}
      />
    );
  }
  const forced = forcedAnswer.forced;

  const [
    categories,
    locations,
    suppliers,
    tags,
    warehouses,
    charters,
    warehouseCharters,
    recent,
    customFieldDefs,
    { sizeScales, sizeScaleSystems },
  ] = await Promise.all([
    categoriesSvc.list(),
    locationsSvc.list({ sitesOnly: true }),
    suppliersSvc.listForLookups(),
    tagsSvc.list(),
    warehousesSvc.listNames(),
    chartersSvc.list(),
    whChartersSvc.listPairsMayPick().then((r) => r.pairs),
    // Default warehouse + primary location to the user's most-recent
    // item so the form pre-fills the picker for users who always add
    // to the same warehouse. Scoped to product items (the books tab
    // has its own page + scoped lookup).
    inventorySvc.getRecentDefaults('product'),
    customFieldsSvc.listDefinitions('item'),
    // Sports Task 11: every size scale this user can see (system scales + this
    // org's own, per RLS), its values and its size system (US_MENS for a shoe
    // scale, none for apparel). The server fills an omitted size system from
    // the category's scale, so the form needs it to know whether "Size system"
    // still has to be picked. One loader for every page that renders the form
    // (B27): paginated, and a deleted scale reads as no scale, as on the server.
    loadItemFormSizeScales(supabase),
  ]);

  // moduleAnswer: a state that could not be read is this page's error state
  // with Try again, never a form drawn as if the module were off.
  const lotSerialEnabled = moduleAnswer(await checkModuleAccess('lot_serial'));
  const sportsEnabled = moduleAnswer(await checkModuleAccess('sports'));

  // Resolve effective defaults. Precedence:
  //   1. forcedWarehouseId — warehouse-scoped users are locked here.
  //   2. activeFilter — manager/admin sidebar warehouse dropdown.
  //   3. recent.warehouseId — most-recent product this user created.
  //   4. null — show the placeholder.
  const warehouseIds = new Set(warehouses.map((w) => w.id));
  const locationIds = new Set(locations.map((l) => l.id));
  const defaultWarehouseId =
    forced ??
    (activeFilter && warehouseIds.has(activeFilter) ? activeFilter : null) ??
    (recent?.warehouseId && warehouseIds.has(recent.warehouseId) ? recent.warehouseId : null);
  // Only carry the recent primary location forward when its parent
  // warehouse matches the chosen default — picking a bin in another
  // warehouse would just confuse the user.
  const defaultPrimaryLocationId =
    recent?.primaryLocationId &&
    locationIds.has(recent.primaryLocationId) &&
    recent.warehouseId === defaultWarehouseId
      ? recent.primaryLocationId
      : null;

  const terminology = resolveTerminology(
    (orgRow.data?.terminology as Partial<{
      charter_singular: string;
      warehouse_singular: string;
    }> | null) ?? null,
  );

  const canImport = can(ctx, 'items:import');

  return (
    <div className={PAGE}>
      <PageHeader
        className={FORM_WIDTH}
        back={
          <PageHeaderBackLink href="/dashboard/inventory">← Back to inventory</PageHeaderBackLink>
        }
        title="New item"
        // CONFLICTS D7: the old line still promised CSV import "in Phase 5";
        // the import has shipped, so the line points to it for anyone the
        // import page lets in (it redirects without items:import).
        subline={
          <>
            Add a single item.
            {canImport ? (
              <>
                {' To add many at once, '}
                <Link
                  href="/dashboard/inventory/import"
                  className="text-foreground hover:text-accent underline underline-offset-2"
                >
                  import a CSV
                </Link>
                .
              </>
            ) : null}
          </>
        }
        tour={<PageTour tour={NEW_ITEM_TOUR} />}
      />
      {/* One form card at a reading width (the shared form pattern). */}
      <section
        aria-labelledby="new-item-details"
        className={`border-border bg-card text-card-foreground rounded-lg border ${FORM_WIDTH}`}
      >
        <div className="border-border border-b px-[18px] py-3.5">
          <h2 id="new-item-details" className="text-[13.5px] font-medium leading-5">
            Item details
          </h2>
        </div>
        <div className="p-[18px]">
          <ItemForm
            defaults={{
              warehouseId: defaultWarehouseId,
              primaryLocationId: defaultPrimaryLocationId,
            }}
            categories={categories.map(toItemFormCategory)}
            sizeScales={sizeScales}
            sizeScaleSystems={sizeScaleSystems}
            sportsEnabled={sportsEnabled}
            // Gates the tracking-mode override control only. The server
            // re-checks `sports:manage` on every save (resolveModeOverride).
            canManageSports={can(ctx, 'sports:manage')}
            locations={locations.map((l) => ({ id: l.id as string, name: l.name as string }))}
            suppliers={suppliers.map((s) => ({ id: s.id as string, name: s.name as string }))}
            tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
            warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
            charters={charters.map((c) => ({ id: c.id, name: c.name }))}
            warehouseCharters={warehouseCharters}
            forcedWarehouseId={forced}
            warehouseLabel={terminology.warehouse_singular}
            charterLabel={terminology.charter_singular}
            customFieldDefs={customFieldDefs}
            lotSerialEnabled={lotSerialEnabled}
          />
        </div>
      </section>
    </div>
  );
}
