import { notFound } from 'next/navigation';

import { readImportPoNumbers } from '@/lib/po-imports/po-number';
import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { PoImportDetail } from '@/components/po-imports/po-import-detail';
import { PoImportsAccessDenied } from '@/components/po-imports/po-imports-access-denied';
import { PoImportLineageNotice } from '@/components/po-imports/po-import-lineage-notice';
import { PoImportRenameButton } from '@/components/po-imports/po-import-rename-button';
import { CategoriesService } from '@/server/services/categories';
import { ChartersService } from '@/server/services/charters';
import { ServiceError } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import { LocationsService } from '@/server/services/locations';
import { PoImportsService } from '@/server/services/po-imports';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehouseChartersService } from '@/server/services/warehouse-charters';
import { WarehousesService } from '@/server/services/warehouses';
import { requireOrgContext } from '@/lib/auth/session';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { reportError } from '@/lib/error-reporter';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { notFoundUnlessUuid } from '@/server/lib/path-id';

import { can, poImportUploaderLabel, resolveOrgTimezone } from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';
import '@/styles/liquid-glass/pages/po.css';

/** The page area (DESIGN-SPEC 4 and 5.3), the same box the imports list draws. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

export default async function PoImportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  // The imports list's own module gate. With PO imports switched off the
  // service refuses every read (assertModuleEnabled), which used to take this
  // page to the error screen; an old link or notification now lands on the
  // module-off panel, as the list does. The module set is the request-cached
  // read the dashboard layout already made, so this adds no query. When that
  // read failed, the page says it could not check and offers Try again, and
  // still reads nothing.
  const moduleAccess = await checkModuleAccess('po_imports');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="po_imports" access={moduleAccess} />;
  }

  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63). The module gate above stays first.
  notFoundUnlessUuid(id);
  // The lineage notice dates a later import of this file as a calendar day,
  // and whose day it is matters: in the server's zone (UTC on Vercel) an
  // evening import in California lands on the next date. So the org's zone,
  // from the request-cached org row (the same read the imports list makes for
  // its Uploaded column). Started before the reads below rather than awaited
  // ahead of them, and an unreadable row falls back to the documented default
  // zone instead of taking the review down (getOrgRowForRequest throws on a
  // read error).
  const ctx = await requireOrgContext();
  // The permission the imports layout asks, asked here too so the page holds
  // itself. requireOrgContext() sends a member who owes the authenticator
  // step to set-up before this is judged.
  if (!can(ctx, 'purchase_orders:manage')) return <PoImportsAccessDenied />;
  const timezoneRead = getOrgRowForRequest(ctx.organizationId)
    .then((org) => resolveOrgTimezone(org?.timezone))
    .catch((e: unknown) => {
      void reportError(e, { tag: 'po_imports.detail.org_timezone_failed', level: 'warning' });
      return resolveOrgTimezone(null);
    });
  const svc = await PoImportsService.forCurrentUser();

  let header, lines, lineage;
  try {
    ({ header, lines, lineage } = await svc.get(id));
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    throw e;
  }

  const [
    suppliers,
    warehouses,
    items,
    charters,
    charterChooser,
    locations,
    categories,
    resolutions,
    uploaders,
    timeZone,
  ] = await Promise.all([
    (await SuppliersService.forCurrentUser()).listForLookups(),
    (await WarehousesService.forCurrentUser()).listNames(),
    // Uncapped lean listing — list({ limit: 500 }) silently truncated the
    // match dropdown for >500-item orgs.
    (await InventoryService.forCurrentUser()).listForMatching(),
    (await ChartersService.forCurrentUser()).list(),
    // Who is choosing: a member who works in only some charters is offered
    // only those for the items (null for a manager or when unreadable).
    (await WarehouseChartersService.forCurrentUser()).charterChooser(),
    (await LocationsService.forCurrentUser()).list({ sitesOnly: true }),
    (await CategoriesService.forCurrentUser()).list(),
    // Task 14: the group/variant verdict per line. Read-only — it resolves
    // identity, it never links or merges anything.
    svc.resolveLineResults(id),
    // Who uploaded it. Never throws: a failed lookup is reported and the
    // label reads "—".
    svc.uploaderProfiles([header.uploaded_by]),
    // Never throws (see above).
    timezoneRead,
  ]);

  // Prefill the expected-delivery picker from the AI-extracted ship/delivery
  // date stored in parsed_json (scan imports only). Only a clean YYYY-MM-DD is
  // accepted — `<input type="date">` rejects anything else.
  const rawExpected =
    (
      header as { parsed_json?: { expectedDate?: string } | null }
    ).parsed_json?.expectedDate?.trim() ?? '';
  const defaultExpectedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawExpected) ? rawExpected : null;

  const {
    entered: enteredPoNumber,
    scanned: scannedPoNumber,
    scannedRejected: scannedPoNumberRejected,
  } = readImportPoNumbers(
    (header as { parsed_json?: unknown }).parsed_json,
  );

  // A line's suggested_item_id (barcode/ISBN/vendor-mapping match — Tasks
  // 2/3) is write-only advisory data until we resolve it to something a
  // human can read. Build the label from the `items` lookup we already load
  // for the match combobox — no extra query. (The suggested item's charter
  // isn't in `listForMatching`'s intentionally lean column set, so it's
  // left out of the label rather than adding a query for it.)
  const itemsById = new Map(items.map((i) => [i.id, i]));
  const linesWithSuggestions = lines.map((l) => {
    const suggested = l.suggested_item_id ? itemsById.get(l.suggested_item_id) : undefined;
    return {
      ...l,
      suggestionLabel: suggested ? `${suggested.name} · ${suggested.sku}` : null,
    };
  });

  return (
    <div className={PAGE} data-glass-page="ops" data-glass-view="po-import">
      {/* The human name is the H1 (mig 0333); an import nobody named still
          titles itself with its filename, exactly as before. The REAL
          uploaded filename always stays on the page as metadata below — it
          is what troubleshooting ("which document was this?") needs. */}
      <PageHeader
        back={
          <PageHeaderBackLink href="/dashboard/purchase-orders/imports">
            ← Back to imports
          </PageHeaderBackLink>
        }
        title={header.display_name ?? header.file_name}
        titleId="po-import-title"
        titleAside={
          <PoImportRenameButton
            poImportId={header.id}
            currentName={header.display_name}
            fileName={header.file_name}
          />
        }
        subline={
          <p className="[overflow-wrap:anywhere]">
            Source file: {header.file_name} · Uploaded by{' '}
            {poImportUploaderLabel(uploaders, header.uploaded_by, header.deleted_users)}
          </p>
        }
      />
      {/* Lineage sits ABOVE the review UI on purpose: on a superseded import
          it changes how everything below it should be read, so it must not
          be reachable only after scrolling past the line table. */}
      <PoImportLineageNotice lineage={lineage} timeZone={timeZone} />
      {header.superseded_at && lineage.successors.length === 0 && (
        // superseded_at is stamped, but the successor row is gone (deleted,
        // or invisible under RLS). Say so plainly rather than offering a
        // link that would 404.
        <p className="text-muted-foreground text-[12.5px]">
          This file was imported again later, so this is no longer the live import for it.
        </p>
      )}
      <PoImportDetail
        header={header}
        lines={linesWithSuggestions}
        suppliers={suppliers.map((s) => ({
          id: s.id as string,
          name: s.name as string,
        }))}
        warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
        charters={charters.map((c) => ({ id: c.id, name: c.name }))}
        charterChooser={charterChooser}
        locations={(locations as Array<{ id: string; name: string; warehouse_id: string | null }>)
          .filter((l) => l.warehouse_id)
          .map((l) => ({ id: l.id, name: l.name, warehouseId: l.warehouse_id as string }))}
        items={items.map((i) => ({
          id: i.id,
          sku: i.sku,
          name: i.name,
          quantityOnHand: Number(i.quantity_on_hand) || 0,
          // createdAt drives the dropdown's SKU-dedupe (oldest row wins).
          createdAt: i.created_at,
        }))}
        defaultExpectedAt={defaultExpectedAt}
        enteredPoNumber={enteredPoNumber}
        scannedPoNumber={scannedPoNumber}
        scannedPoNumberRejected={scannedPoNumberRejected}
        categories={categories.map((c) => ({
          id: c.id as string,
          name: c.name as string,
          sportsSubcategoryKey: (c.sports_subcategory_key as string | null) ?? null,
          // A custom subcategory's own profile, so the Create items review
          // marks the attributes the server will require.
          trackingProfile: c.tracking_profile ?? null,
        }))}
        resolutions={resolutions}
      />
    </div>
  );
}
