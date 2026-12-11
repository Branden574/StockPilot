-- 0537_low_stock_notice_follows_preference.sql (docket N96)
--
-- WHAT A PERSON SAW. Settings > Notifications had a "Low / out of stock"
-- switch (preference key push_low_stock) that nothing read: every owner,
-- admin and manager was told when an item fell below its reorder point or ran
-- out, in the app and by push, whatever the switch said. The switch was hidden
-- (N85, #1064) until it did something.
--
-- WHAT THIS DOES. _notify_low_stock (last written by 0520) skips a recipient
-- whose push_low_stock is false. Same pattern as New order requests (0265,
-- push_order_request_created): a member with the switch on, or with no
-- notification_preferences row at all, is told exactly as before. The push to
-- the phone is sent by the trigger on notifications for every row written
-- (0028, _dispatch_push_for_notification), so one switch stops the in-app
-- notice and the push together.
--
-- WHAT DOES NOT CHANGE. Who is a recipient (_notify_recipients), when the
-- notice fires, its title, body, link and metadata, the kit-item exemption
-- from 0520, the weekly digest's own Low / out of stock setting, and the
-- Stock transfers key (still read by nothing). No stored row is changed by
-- this file: no data is backfilled, no column is added; only notices written
-- from now on are affected.
--
-- ROLLBACK. Re-apply 0520's body: run the `create or replace function
-- public._notify_low_stock()` statement of 0520_kit_stock_item_no_stock_notice.sql
-- (its revoke, grant and comment lines too). Nothing else needs undoing: no
-- data, column or preference was changed by this file.
--
-- A push raises 55000 with hint n96_preflight (the live body is not 0520's,
-- or this file already ran: nothing applied) or n96_postcheck (nothing
-- applied). lock_timeout 900ms bounds anything unforeseen.
--
-- GRANTS. CREATE OR REPLACE keeps the EXECUTE list; stated again below
-- (service_role only, as 0329 and 0520 left it). SECURITY DEFINER with
-- search_path public.

set lock_timeout = '900ms';

do $pre_n96$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()'))
     is distinct from '04ec21b785abd151ce61c3985e6418d3' then
    raise exception 'n96_preflight: _notify_low_stock is not the body 0520 left' using errcode = '55000', hint = 'n96_preflight';
  end if;
end
$pre_n96$;

create or replace function public._notify_low_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
  link_url text;
  notif_title text;
  notif_body text;
  notif_type text;
  fire boolean := false;
begin
  -- A kit item is the one a bundle points at (bundles.phantom_item_id: the row
  -- its pre-assembled kits are counted on); the is_bundle flag alone is not
  -- enough. It is not stock anyone reorders: no notice when it runs low or out.
  if coalesce(new.is_bundle, false) then
    if exists (select 1 from public.bundles b where b.phantom_item_id = new.id) then
      return new;
    end if;
  end if;

  -- Arm 1: low-stock crossing.
  --   reorder_point is set (> 0)
  --   AND previously at or above reorder
  --   AND now below reorder
  if new.reorder_point is not null
     and new.reorder_point > 0
     and old.quantity_on_hand >= new.reorder_point
     and new.quantity_on_hand <  new.reorder_point then
    fire := true;
    if new.quantity_on_hand <= 0 then
      notif_type  := 'inventory.out_of_stock';
      link_url    := '/dashboard/inventory?stock=out&type=all';
      notif_title := new.name || ' is out of stock';
      notif_body  := 'Quantity dropped to 0. Consider restocking.';
    else
      notif_type  := 'inventory.low_stock';
      link_url    := '/dashboard/inventory?stock=low&type=all';
      notif_title := new.name || ' is below reorder point';
      notif_body  := 'On hand ' || new.quantity_on_hand::text ||
                     ' / reorder at ' || new.reorder_point::text || '.';
    end if;
  -- Arm 2: out-of-stock crossing while already below reorder (or with
  -- no reorder_point set). Fires when on-hand transitions strictly
  -- positive -> zero or negative.
  elsif old.quantity_on_hand > 0
     and new.quantity_on_hand <= 0 then
    fire := true;
    notif_type  := 'inventory.out_of_stock';
    link_url    := '/dashboard/inventory?stock=out&type=all';
    notif_title := new.name || ' is out of stock';
    notif_body  := 'Quantity dropped to 0. Consider restocking.';
  end if;

  if not fire then
    return new;
  end if;

  for rec in select user_id from public._notify_recipients(new.organization_id) loop
    -- Per-user opt-out (0265 pattern) for the low / out of stock notice: a
    -- member who turned Low / out of stock off is skipped. A member with no
    -- preferences row, or with the switch on, is told as before. The push to
    -- the phone is sent for every row written, so no row is no push.
    if exists (
      select 1 from public.notification_preferences
      where user_id = rec.user_id and push_low_stock = true
    ) or not exists (
      select 1 from public.notification_preferences where user_id = rec.user_id
    ) then
      insert into public.notifications (
        organization_id, user_id, type, title, body, link, metadata
      ) values (
        new.organization_id,
        rec.user_id,
        notif_type,
        notif_title,
        notif_body,
        link_url,
        jsonb_build_object(
          'item_id', new.id,
          'sku', new.sku,
          'quantity_on_hand', new.quantity_on_hand,
          'reorder_point', new.reorder_point
        )
      );
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public._notify_low_stock() from public, anon, authenticated;
grant execute on function public._notify_low_stock() to service_role;

comment on function public._notify_low_stock() is
  'Trigger function of trg_inventory_items_low_stock (inventory_items, after an update of quantity_on_hand or '
  'reorder_point). Writes one notification for each of the organization''s owners, admins and managers '
  '(_notify_recipients) who have not turned Low / out of stock off (notification_preferences.push_low_stock; no '
  'row or true = told) when an item crosses below its reorder point (inventory.low_stock, or '
  'inventory.out_of_stock when it lands on zero) or goes from above zero to zero (inventory.out_of_stock); only '
  'the crossing is told, not later changes below it. A kit item (is_bundle true and a bundle points at it, 0520) '
  'is left out. SECURITY DEFINER, search_path public, EXECUTE to service_role only (0329).';

do $post_n96$
declare
  v_src text;
  r     record;
begin
  select p.prosrc, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()');
  if r.prosrc is null or position('push_low_stock = true' in r.prosrc) = 0 then
    raise exception 'n96_postcheck: the live body does not read push_low_stock' using errcode = '55000', hint = 'n96_postcheck';
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public']
     or r.roles is distinct from 'postgres,service_role' then
    raise exception 'n96_postcheck: definer %, owner %, settings %, run by %',
      r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), coalesce(r.roles, 'nobody')
      using errcode = '55000', hint = 'n96_postcheck';
  end if;
end
$post_n96$;

reset lock_timeout;
