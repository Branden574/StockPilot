import { notFound, redirect } from 'next/navigation';

import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { DigitalPick } from '@/components/orders/digital-pick';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { requireOrgContext } from '@/lib/auth/session';
import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { detailRequesterName } from '@/lib/orders/requester-name';
import { createClient } from '@/lib/supabase/server';
import { isManagerOrAbove, type OrderReadinessResult, type PickRackOption } from '@stockpilot/core';
import { isNextControlFlowError, reportError } from '@/lib/error-reporter';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { LotsService } from '@/server/services/lots';
import type { FefoSuggestion } from '@/server/services/lots';
import { OrderReadinessService } from '@/server/services/order-readiness';
import { OrderRequestsService } from '@/server/services/order-requests';
import { ServiceError } from '@/server/services/context';
// Liquid Glass's composition of the order pages (the order and this pick),
// scoped to the glass root and this page's data-glass-page root; inert in
// Classic.
import '@/styles/liquid-glass/pages/order-detail.css';

export const dynamic = 'force-dynamic';

export default async function DigitalPickPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63).
  notFoundUnlessUuid(id);
  // Orders off (a stale link) is the module-off panel, before anything is read:
  // the read below would refuse with module_disabled and reach the error page (B66).
  const moduleAccess = await checkModuleAccess('orders');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="orders" access={moduleAccess} />;
  }
  const ctx = await requireOrgContext();
  // ORDER READINESS (F2-2): the completion confirm projects complete_picking
  // over it with what the picker enters (core digitalPickCompletionConfirm).
  // Started here, beside the order read and never after it, so it adds no
  // round trip of its own to this page; it is awaited below only when the
  // viewer can pick, and dropped unread otherwise (the function answers any
  // member of the order's org, so a dropped answer discloses nothing).
  // `result` never rejects (a failed read is `{ state: 'failed' }`); a
  // service that cannot start is a failed read too, so the confirm still
  // speaks ("Stock couldn't be checked").
  const readinessRead: Promise<OrderReadinessResult> = OrderReadinessService.forCurrentUser()
    .then((readinessSvc) => readinessSvc.result(id))
    .catch((e: unknown): OrderReadinessResult => {
      if (isNextControlFlowError(e)) throw e;
      void reportError(e, {
        tag: 'orders.readiness_failed',
        level: 'warning',
        organizationId: ctx.organizationId,
      });
      return { state: 'failed', message: 'Could not check readiness.' };
    });
  readinessRead.catch(() => {});
  const svc = await OrderRequestsService.forCurrentUser();
  // THE RACKS (0495): where each line will be taken from, in the draw order,
  // for the rack choice. Started beside the order read like readiness, used
  // only when the viewer picks. A refusal (no access, module off) or a fault
  // is null: the pick still works and draws in the automatic order; only a
  // fault is reported.
  const racksRead: Promise<PickRackOption[] | null> = (async () => svc.pickRackOptions(id))().catch((e: unknown) => {
    if (isNextControlFlowError(e)) throw e;
    if (!(e instanceof ServiceError) || e.code === 'internal_error') {
      void reportError(e, {
        tag: 'orders.pick_racks_failed',
        level: 'warning',
        organizationId: ctx.organizationId,
      });
    }
    return null;
  });
  racksRead.catch(() => {});
  const detail = await svc.get(id).catch((e: unknown) => {
    // Only a missing order is Page not found. A failed read reaches the error
    // page, which says the page could not be loaded, offers Try again and
    // reports it; it used to tell the person the order did not exist (B66).
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    throw e;
  });

  if (
    detail.request.status !== 'pick_slip_generated' &&
    detail.request.status !== 'picking_in_progress'
  ) {
    redirect(`/dashboard/orders/${id}`);
  }

  // Picking claim/lock: the server RPCs already reject a write from anyone but
  // the assigned picker or a manager+, but render a read-only notice here so a
  // non-picker doesn't stare at editable inputs that will just error. Mirrors
  // the shared state machine's picking-phase gate.
  const assignedPickerId = detail.request.assigned_picker_id;
  // Pick permission (manager+ or the claimant) is necessary but NOT sufficient:
  // the picker must also have WRITE access to the order's warehouse, or the
  // pick-quantity writes would just error. Gating here keeps an out-of-scope
  // viewer from staring at editable inputs. Mirrors the shared state machine's
  // viewerCanPick gate on the order-detail panel.
  const wa = await getWarehouseAccess(ctx);
  const hasWhWrite = wa.hasAllAccess || wa.writableIds.includes(detail.request.warehouse_id);
  const canPick =
    (isManagerOrAbove(ctx.role) ||
      (assignedPickerId !== null && assignedPickerId === ctx.userId)) &&
    hasWhWrite;
  let assignedPickerName: string | null = null;
  if (!canPick && assignedPickerId) {
    const supabase = await createClient();
    const { data: pk } = await supabase
      .from('user_profiles')
      .select('full_name, email')
      .eq('id', assignedPickerId)
      .maybeSingle();
    assignedPickerName = pk
      ? (pk.full_name as string | null)?.trim() || (pk.email as string | null) || null
      : null;
  }

  // Awaited only for a viewer who picks (the confirm is theirs, and its
  // numbers are stock numbers); in flight since the order read began.
  const readiness = canPick ? await readinessRead : null;
  const rackOptions = canPick ? await racksRead : null;

  // Phase 5: advisory FEFO picking hint. Only build the per-item suggestion
  // map when the lot_serial module is enabled — fail closed otherwise so the
  // existing pick/stock logic is completely untouched for non-food orgs.
  const { enabled: lotSerialEnabled } = await checkModuleAccess('lot_serial');
  let fefoByItemId: Record<string, FefoSuggestion[]> = {};
  if (lotSerialEnabled) {
    const lotItemIds = Array.from(
      new Set(detail.lines.filter((l) => l.item?.tracking_type === 'lot').map((l) => l.item!.id)),
    );
    if (lotItemIds.length > 0) {
      const lotsSvc = await LotsService.forCurrentUser();
      // ONE aging scan for all lot-tracked items (avoids the per-item N+1).
      fefoByItemId = await lotsSvc.getFefoSuggestionsByItems(lotItemIds);
    }
  }

  // The workbench page (DESIGN-SPEC 7.7): the shared page header with its
  // back link, then the pick card. The header is PageHeader's div, never a
  // <header> (the shell's top bar owns that element).
  return (
    <div
      data-glass-page="order-pick"
      className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
    >
      <PageHeader
        back={
          <PageHeaderBackLink href={`/dashboard/orders/${id}`}>← Back to order</PageHeaderBackLink>
        }
        title="Pick slip"
        subline={
          <>
            Order <span className="font-mono">#{id.slice(0, 8).toUpperCase()}</span> ·{' '}
            {detailRequesterName(detail) ?? detail.requesterEmail ?? '—'}
          </>
        }
      />
      <div>
        <DigitalPick
          orderId={id}
          initialLines={detail.lines}
          canPick={canPick}
          assignedPickerName={assignedPickerName}
          readiness={readiness}
          lotSerial={lotSerialEnabled ? { enabled: true, fefoByItemId } : undefined}
          rackOptions={canPick ? rackOptions : undefined}
        />
      </div>
    </div>
  );
}
