-- supabase/tests/0500_invite_charter_list_and_seed_lookup.test.sql
-- pgTAP proof for 0500:
--   * the invite insert rule checks every element of charter_ids against the
--     invite's organization, as it checks charter_id;
--   * the first-stock trigger uses a warehouse's Unplaced location only for
--     a warehouse of the item's own organization (else the organization's
--     own org-level Unplaced bucket), and looks it up with the organization
--     term.
-- Made-up data only; namespace 51000000; begin/rollback.

begin;

select plan(9);

\set orgA  '\'51000000-0000-0000-0000-00000000000a\''
\set orgB  '\'51000000-0000-0000-0000-00000000000b\''
\set adm   '\'51000000-0000-0000-0000-0000000000a1\''
\set whA   '\'51000000-0000-0000-0000-0000000000d1\''
\set whB   '\'51000000-0000-0000-0000-0000000000d2\''
\set chA1  '\'51000000-0000-0000-0000-0000000000c1\''
\set chA2  '\'51000000-0000-0000-0000-0000000000c2\''
\set chB   '\'51000000-0000-0000-0000-0000000000c3\''
\set itX   '\'51000000-0000-0000-0000-0000000000e1\''
\set itA   '\'51000000-0000-0000-0000-0000000000e2\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:adm, 's100-adm@s100.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S100 Org A', 's100-org-a'),
  (:orgB, 'S100 Org B', 's100-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :adm, 'admin', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'S100 Main', 'WH-S100A', 'active'),
  (:whB, :orgB, 'S100 Other', 'WH-S100B', 'active');
insert into public.charters (id, organization_id, name) values
  (:chA1, :orgA, 'S100 Charter One'),
  (:chA2, :orgA, 'S100 Charter Two'),
  (:chB,  :orgB, 'S100 Other Charter');

-- One insert as the admin (authenticated), always undone: 'ok' or
-- '<sqlstate>|<message>'.
create function pg_temp.invite(p_charter_id uuid, p_charter_ids uuid[]) returns text language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', '51000000-0000-0000-0000-0000000000a1', true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    insert into public.organization_invites (organization_id, email, role, token, expires_at, warehouse_id, charter_id, charter_ids, invited_by)
    values ('51000000-0000-0000-0000-00000000000a', 's100-new@s100.test', 'staff', md5(random()::text),
            now() + interval '7 days', '51000000-0000-0000-0000-0000000000d1', p_charter_id, p_charter_ids,
            '51000000-0000-0000-0000-0000000000a1');
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XXS10', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  if v_state = 'XXS10' then return 'ok'; end if;
  return v_state || '|' || v_msg;
end $$;

-- ══ Invites ═══════════════════════════════════════════════════════════════
select is(
  pg_temp.invite(null, array[:chB]::uuid[]) || ' / ' || pg_temp.invite(null, array[:chA1, :chB]::uuid[]),
  '42501|new row violates row-level security policy for table "organization_invites" / '
  '42501|new row violates row-level security policy for table "organization_invites"',
  'V1: an invite whose charter list holds a charter of another organization is refused, at the first element or a later one');
select is(
  pg_temp.invite(:chA1, array[:chA1, :chB]::uuid[]),
  '42501|new row violates row-level security policy for table "organization_invites"',
  'V2: the charter list is checked even when the single charter is the organization''s own');
select is(
  pg_temp.invite(null, array[:chA1, :chA2]::uuid[]) || ' / ' || pg_temp.invite(:chA1, array[:chA1]::uuid[])
  || ' / ' || pg_temp.invite(null, null) || ' / ' || pg_temp.invite(null, array[]::uuid[]),
  'ok / ok / ok / ok',
  'V3: an invite for the organization''s own charters, for one of them, for all charters (no list) and with an empty list is added as before');
select is(
  pg_temp.invite(:chB, null),
  '42501|new row violates row-level security policy for table "organization_invites"',
  'V4: a single charter of another organization is refused, as before');

-- ══ First stock ═══════════════════════════════════════════════════════════
-- An item of organization A that names organization B's warehouse (only the
-- server's client can write one; the API's insert rule refuses it).
select count(*)::int as "locB" from public.locations where organization_id = :orgB \gset
set local role to 'service_role';
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itX, :orgA, :whB, 'S100-X', 'Odd item', 5, 'active', 'none');
reset role;
select is(
  (select string_agg(coalesce(l.organization_id::text, '-') || '/' || coalesce(l.warehouse_id::text, 'org-level') || '/' || l.kind || '/' || s.quantity::text, ', ')
     from public.item_stock_levels s join public.locations l on l.id = s.location_id
    where s.item_id = :itX),
  '51000000-0000-0000-0000-00000000000a/org-level/unplaced/5.0000',
  'T1: the opening stock of an item whose warehouse is another organization''s goes to its own organization''s org-level Unplaced bucket');
select is(
  (select count(*)::int from public.locations where organization_id = :orgB),
  :locB,
  'T2: and nothing is created in the other organization');
-- Through the app's path: the organization's admin adds the item with the
-- signed-in client, so the trigger (and the placement helper it calls) run
-- from the caller's request.
select set_config('request.jwt.claim.sub', :adm, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
-- 0538: a signed-in user's item insert that carries stock is refused outside a
-- ledger function (the app inserts at 0 and opens stock through
-- open_item_stock). This test is about where the seed trigger places stock a
-- row carries, so the insert runs inside a simulated ledger transaction (the
-- flag holds this transaction's id: the recipe at 0364's test).
select set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
set local role to 'authenticated';
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA, :orgA, :whA, 'S100-A', 'Main item', 7, 'active', 'none');
reset role;
select set_config('stockpilot.ledger', '', true);
select set_config('request.jwt.claim.sub', '', true);
select is(
  (select string_agg(l.organization_id::text || '/' || l.warehouse_id::text || '/' || l.kind || '/' || s.quantity::text, ', ')
     from public.item_stock_levels s join public.locations l on l.id = s.location_id
    where s.item_id = :itA),
  '51000000-0000-0000-0000-00000000000a/51000000-0000-0000-0000-0000000000d1/unplaced/7.0000',
  'T3: an item the organization''s admin adds (signed-in client) in its own warehouse gets its opening stock in that warehouse''s Unplaced location, as before');

-- ══ R. The restatements ══════════════════════════════════════════════════
-- Re-pinned by 0541: the insert rule also asks members:invite.
select is(
  (select md5(pg_get_expr(polwithcheck, polrelid)) from pg_policy
    where polrelid = 'public.organization_invites'::regclass and polname = 'organization_invites_insert'),
  '35ba08225829cb34ff20a03d17e28a6a',
  'R1: the invite insert rule is 0500''s');
-- Changed on purpose by 0518: the trigger now takes its destination from
-- public._opening_stock_location (shared with open_item_stock), which carries
-- 0500's two terms. This pinned 0500's own body
-- ('89639fc38beccfe7d7956181c62eb0b7', and '79cff11b3a75138078a439d8ef176b83'
-- with the two changes undone); T1 to T3 above still prove the behaviour.
select is(
  (select md5(prosrc) from pg_proc where oid = 'public.tg_seed_initial_level()'::regprocedure)
  || '|' || coalesce(
    (select (position($a$     and exists (select 1 from public.warehouses w
                  where w.id = p_item.warehouse_id and w.organization_id = p_item.organization_id) then
$a$ in prosrc) > 0
             and position($b$      where warehouse_id = p_item.warehouse_id and organization_id = p_item.organization_id
        and kind = 'unplaced' and deleted_at is null
$b$ in prosrc) > 0)::text
       from pg_proc where oid = to_regprocedure('public._opening_stock_location(public.inventory_items)')), 'missing'),
  '87a9306b07f51b9acc55d647632ad2f9|true',
  'R2: the trigger body is 0518''s, and the location function it calls carries 0500''s two terms');

select * from finish();
rollback;
