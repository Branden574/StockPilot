-- 0633_purchase_order_status_line_by_line.sql
--
-- One function is restated: public.recompute_po_status(uuid). No table, column,
-- index, trigger, rule or privilege changes, and no row is updated by this file.
--
-- ── WHAT WAS WRONG ────────────────────────────────────────────────────────
-- The function decides a purchase order's receiving status after every
-- receipt and every reversal. It added up the quantities ordered and the
-- quantities received over all lines of the order and called the order
-- 'received' when the received total reached the ordered total. While a line
-- could not be received past its ordered quantity, that was the same thing as
-- "every line is complete". Since 0285 a line may be received past its ordered
-- quantity (vendors over-ship), so the two are no longer the same: extra units
-- on one line could make the totals match while another line was still short.
-- The order then showed 'received', left the receive lists, and the short line
-- could not be received any more (po_already_closed); the only way back was
-- reversing the whole receipt that had gone over.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
-- When something has been received (the received total is above zero), the
-- order is 'received' only when no line of the order has received less than it
-- ordered; otherwise it is 'partially_received'. A line received past its
-- ordered quantity counts as complete (the 0285 decision stands). The count of
-- lines is taken the same way as before: only lines whose organization is the
-- order's own organization.
--
-- ── WHAT DOES NOT CHANGE ──────────────────────────────────────────────────
--   * The "nothing received" branch (received total at or below zero): the
--     roll-back to 'ordered', or to 'expected_inbound' for an import-created
--     order, with received_at cleared, is as it was.
--   * The guards are word for word as they were: the nothing-received branch
--     never moves a draft or a cancelled order, and the other two branches
--     never move a cancelled one.
--   * received_at handling, the return values, the language, search_path and
--     INVOKER (not security definer) are as they were.
--   * Kit lines are not excluded: a kit cannot be put on an order (the order
--     line check refuses it), so there is no such line to treat differently.
--   * An order whose vendor will never send the rest stays 'partially_received'
--     (as it already did when nothing else was over-received); closing an order
--     short is a separate product decision and is not made here.
--   * Orders already 'received' are untouched: nothing is recalculated until
--     the next receipt or reversal on that order.
--   * Clients only read the status; every value it can take is already known to
--     every web and phone client, so web and phone need no change and may be
--     released in any order relative to this file.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- None stated here. CREATE OR REPLACE keeps the function's existing privileges
-- (0359 revoked them from public and anon and granted execute to authenticated
-- and service_role), so repeating them is not needed.
--
-- ── RUNNING IT ────────────────────────────────────────────────────────────
-- Safe to run twice: the second run replaces the function with the same text.
-- CREATE OR REPLACE FUNCTION takes no table lock; lock_timeout 900ms bounds the
-- brief catalog lock on the function row. Latest earlier definition: 0359
-- section 5 (earlier: 0012, 0183, 0349).

set lock_timeout = '900ms';

create or replace function public.recompute_po_status(p_po_id uuid)
returns text
language plpgsql
set search_path = public
as $function$
declare
  v_any_short      boolean;
  v_total_received numeric;
  v_status         text;
begin
  select coalesce(bool_or(i.quantity_received < i.quantity_ordered), false),
         coalesce(sum(i.quantity_received), 0)
    into v_any_short, v_total_received
    from public.purchase_order_items i
    join public.purchase_orders p on p.id = i.purchase_order_id
    where i.purchase_order_id = p_po_id
      and i.organization_id = p.organization_id;

  if v_total_received <= 0 then
    -- Nothing received (or fully reversed): roll back to the OPEN state this
    -- PO had before the receipt — 'expected_inbound' for a never-ordered
    -- import-created PO (0349), 'ordered' for everything else — and clear
    -- received_at so the PO can accept fresh receipts again. Never touch
    -- draft/cancelled POs.
    update public.purchase_orders p
      set status = case
                     when p.ordered_at is null
                      and exists (
                        select 1 from public.po_imports i
                         where i.approved_po_id = p.id
                      ) then 'expected_inbound'
                     else 'ordered'
                   end,
          received_at = null
      where p.id = p_po_id and p.status not in ('draft', 'cancelled')
      returning p.status into v_status;
    -- No row matched (draft/cancelled/missing): report the same constant the
    -- pre-0349 function did, so callers see no new shape.
    return coalesce(v_status, 'ordered');
  elsif not v_any_short then
    update public.purchase_orders
      set status = 'received', received_at = coalesce(received_at, now())
      where id = p_po_id and status not in ('cancelled');
    return 'received';
  else
    -- Partially received: clear any stale full-receipt timestamp (e.g. after a
    -- reversal dropped it below complete).
    update public.purchase_orders
      set status = 'partially_received', received_at = null
      where id = p_po_id and status not in ('cancelled');
    return 'partially_received';
  end if;
end$function$;

reset lock_timeout;
