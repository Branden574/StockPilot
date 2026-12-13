-- 0560_receipts_and_po_lines_follow_warehouse_access.sql
--
-- Receipts, their lines and lots, and purchase order lines follow warehouse
-- access, as the other stock tables do. The read rule of each of the four
-- tables is replaced, and the rule for all commands on the three receipt
-- tables is replaced by one rule per command. No row of any table changes, and
-- no table, column, function, trigger or privilege is created, changed or
-- dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- receipts_select          FOR SELECT TO authenticated
--     a receipt of an organization the member belongs to, whose warehouse is
--     one of the member's warehouses (public.my_warehouse_ids(): every
--     warehouse of the organization for manager rank and above, the assigned
--     warehouses for staff and viewers). A member with no assigned warehouse
--     reads no receipt.
-- receipt_lines_select     FOR SELECT TO authenticated
--     a line of a receipt the member may read.
-- receipt_line_lots_select FOR SELECT TO authenticated
--     a lot of a receipt line the member may read.
-- purchase_order_items_select  FOR SELECT TO authenticated
--     a line of an organization where the member is manager rank or above, or
--     whose purchase order the member may read (the purchase order is read
--     under the member's own rules: purchase_orders_select, which asks
--     membership, purchase_orders:read and the destination warehouse; an order
--     with no destination, or a destination place in no warehouse, is readable
--     by every holder of purchase_orders:read).
-- receipts_insert / _update / _delete                  (TO authenticated)
-- receipt_lines_insert / _update / _delete
-- receipt_line_lots_insert / _update / _delete
--     staff rank or above in the organization, who is manager rank there or
--     has write access to the receipt's warehouse (user_can_access_warehouse
--     'write': staff assigned to it, never a viewer); a receipt's lines and
--     lots are judged through their receipt. New and changed receipts must
--     also name a warehouse of their own organization (as before).
-- The old rule for all commands on each receipt table is dropped because a
-- rule for all commands also answers reads, and rules of one command add up:
-- a narrowed read rule beside it would change nothing. The write terms are
-- the old ones (staff rank, the warehouse of the organization) plus the
-- warehouse term. purchase_order_items_insert, _update and _delete (0491) are
-- not touched.
-- The membership and warehouse questions of the read rules are asked through
-- the set helpers (rls_member_org_ids, rls_manager_org_ids, my_warehouse_ids),
-- which the planner answers once per statement, where has_org_role,
-- is_org_member and user_can_access_warehouse would be called once per row
-- (many times slower on a list of thousands of lines). A line or a lot is
-- judged through its parent by an EXISTS read under the member's own row
-- security, so one rule decides at each level. The write rules, which run on a
-- few rows, keep the per-row gates.
-- Each rule is restated whole in USING and in WITH CHECK, with every column of
-- its own table qualified, and dropped and created, never altered. Rows that
-- already exist are not touched.
-- The receipt functions post_receipt_v2 and reverse_receipt run as the caller
-- and demand manager rank in their bodies, so they pass the manager terms.
-- Service-role clients are not row-secured.
-- lot_pick_events, which names an item and an order rather than a receipt, and
-- purchase_orders itself are not changed.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s10b_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file was
--      written against (md5 of prosrc), SECURITY DEFINER, owned by postgres,
--      search_path public and executable by authenticated; the two receipt
--      functions still run as their caller; row level security is on and not
--      forced on the five tables; each table holds exactly the rules this file
--      replaces or keeps (fingerprint of the deparsed rules, and their count);
--      the triggers are as expected; authenticated and service_role hold
--      select, insert, update and delete on the four tables. A second run
--      stops here.
--   1. The lock prelude (LOCKS below).
--   2. The rules and their comments.
--   3. Post-check (55000, hint s10b_postcheck): the four tables hold exactly
--      the new rules, purchase_orders its own, the helpers, receipt functions,
--      triggers and privileges are unchanged, the comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- the policy's table (receipts, receipt_lines, receipt_line_lots,
-- purchase_order_items) and, through supautils (image 17.6.1.166), ACCESS
-- EXCLUSIVE on every existing table supautils.policy_grants lists for this
-- role (auth, storage and realtime tables), as 0514 and earlier files
-- measured. The new line rule reads public.purchase_orders, which the parser
-- opens ACCESS SHARE until the commit: the prelude takes that lock too. The
-- preflight deparses the rules in a block that is always undone, whose first
-- statement takes ACCESS SHARE on every table a rule names NOWAIT (a table
-- held ACCESS EXCLUSIVE by someone else fails the file at once with 55P03,
-- nothing applied, and it never waits there holding another table), so the
-- preflight ends holding no table lock. The prelude takes all the locks at
-- once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing, and no later statement takes a new table lock: the file never waits
-- while holding one, so it cannot deadlock with a receipt post (which holds the
-- purchase order, then lines and receipts). From the prelude to the commit
-- (ms), reads and writes of the four tables, sign-ins, token refreshes and
-- storage and realtime requests wait for the hold. lock_timeout 900ms bounds
-- anything unforeseen.
-- scripts/db-concurrency/0560_migration_lock_footprint.sh measures all of this.
-- The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s10b_preflight or s10b_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367). A write
-- the rules refuse is 42501; a read the rules do not allow returns no row.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number. Of those, none may change a rule, a trigger or a
-- privilege of the five tables, or the bodies of has_org_role,
-- user_can_access_warehouse, warehouse_in_org, rls_member_org_ids,
-- rls_manager_org_ids or my_warehouse_ids; the preflight refuses if one did.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre560$
declare
  v_bad     text := '';
  v_found   text;
  v_trig    text;
  v_priv    text;
  r         record;
  v_priv_want constant text := 'authenticated=tttt service_role=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, search_path public. That authenticated may
  -- call them is checked in the next block, which reads no catalog table.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.rls_member_org_ids()', '68860888450deeef2bbf628712c5b971'),
        ('public.rls_manager_org_ids()', '7414b7d514144687e01ec6b41cb407dd'),
        ('public.my_warehouse_ids()', 'eacc28d3bd2d1ebd09242f61b8a094ad')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  -- The receipt functions write and remove receipts, lines and lots as their
  -- caller (the manager terms of the new rules are what lets them through).
  for r in
    select v.sig, p.oid as poid, p.prosecdef
      from (values ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'),
                   ('ledger.reverse_receipt(uuid,text)')) v(sig)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.prosecdef then
      v_bad := v_bad || format(' %s drifted (missing or not running as its caller);', r.sig);
    end if;
  end loop;

  -- Row level security is on and not forced on the five tables.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'),
                   ('public.purchase_order_items'), ('public.purchase_orders')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the five tables, deparsed in a block that is always undone,
  -- with search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. Deparsing a
  -- rule opens the tables it names (ACCESS SHARE until this block is undone):
  -- take them all NOWAIT first, so that a table held ACCESS EXCLUSIVE by
  -- someone else fails this block at once (55P03, nothing applied) and the
  -- file never waits here holding a lock on another one. The fingerprint is
  -- the md5 of the rules' text (name, command, kind, roles, USING, WITH CHECK,
  -- in name order) and the number of rules.
  begin
    perform set_config('search_path', 'public, extensions', true);
    lock table only public.receipts, public.receipt_lines, public.receipt_line_lots,
                    public.purchase_order_items, public.purchase_orders, public.locations
      in access share mode nowait;
    for r in
      select v.tbl, v.want,
             (select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                                    || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                                          from unnest(pol.polroles) x)
                                    || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                                    || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                                    E'\n' order by pol.polname))
                     || '/' || count(*)
                from pg_policy pol where pol.polrelid = to_regclass(v.tbl)) as got
        from (values
          ('public.receipts',             '45660fcd54fd6d805005f358ab7fbd59/2'),
          ('public.receipt_lines',        'b4aff3bcb54972a611d842c79bb29522/2'),
          ('public.receipt_line_lots',    '91341bb51948c147428098846b4da8d2/2'),
          ('public.purchase_order_items', '3071dd12d77be3330f1b8656a52ede61/4'),
          ('public.purchase_orders',      '3d3e6e72f02b665766d2ef5dcd09aade/3')
        ) v(tbl, want)
    loop
      if r.got is distinct from r.want then
        v_bad := v_bad || format(' %s(policies) drifted (found %s);', r.tbl, coalesce(r.got, 'none'));
      end if;
    end loop;
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;

  -- The triggers of the four tables (this file changes none).
  select string_agg(t.tgrelid::regclass::text || '=' || t.names, '; ' order by t.tgrelid::regclass::text)
    into v_trig
    from (select t0.tgrelid, string_agg(t0.tgname || ':' || t0.tgenabled::text, ',' order by t0.tgname collate "C") as names
            from pg_trigger t0
           where t0.tgrelid in (to_regclass('public.receipts'), to_regclass('public.receipt_lines'),
                                to_regclass('public.receipt_line_lots'), to_regclass('public.purchase_order_items'))
             and not t0.tgisinternal
           group by t0.tgrelid) t;
  if v_trig is distinct from 'purchase_order_items=trg_zz_purchase_order_items_guard:O; '
     || 'receipt_line_lots=trg_zz_receipt_line_lots_guard:O; receipt_lines=trg_zz_receipt_lines_guard:O; '
     || 'receipts=receipts_updated_at:O,trg_notify_receipt_posted:O,trg_zz_receipts_guard:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
    v_bad := v_bad || format(' triggers drifted (%s);', coalesce(v_trig, 'none'));
  end if;

  -- The privileges (this file changes none): the two roles the app runs as
  -- hold all four on each of the four tables. The whole matrix, anon
  -- included, is kept for the post-check.
  select string_agg(r2.role || '=' || x.s, ' ' order by r2.role)
    into v_priv
    from (values ('authenticated'), ('service_role')) r2(role)
    cross join lateral (
      select string_agg(case when has_table_privilege(r2.role, t.tbl, 'select') then 't' else 'f' end
                        || case when has_table_privilege(r2.role, t.tbl, 'insert') then 't' else 'f' end
                        || case when has_table_privilege(r2.role, t.tbl, 'update') then 't' else 'f' end
                        || case when has_table_privilege(r2.role, t.tbl, 'delete') then 't' else 'f' end, '/' order by t.tbl) as s
        from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'),
                     ('public.purchase_order_items')) t(tbl)) x;
  if v_priv is distinct from 'authenticated=tttt/tttt/tttt/tttt service_role=tttt/tttt/tttt/tttt' then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;
  perform set_config('s10b.priv_before',
    (select string_agg(r3.role || '=' || y.s, ' ' order by r3.role)
       from (values ('anon'), ('authenticated'), ('service_role')) r3(role)
       cross join lateral (
         select string_agg(case when has_table_privilege(r3.role, t.tbl, 'select') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'insert') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'update') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'delete') then 't' else 'f' end, '/' order by t.tbl) as s
           from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'),
                        ('public.purchase_order_items')) t(tbl)) y), true);

  if v_bad <> '' then
    raise exception 's10b_preflight:%', v_bad using errcode = '55000', hint = 's10b_preflight';
  end if;
end
$pre560$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre560$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.rls_member_org_ids()',
    'public.rls_manager_org_ids()',
    'public.my_warehouse_ids()']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's10b_preflight:%', v_bad using errcode = '55000', hint = 's10b_preflight';
  end if;
end
$pre560$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.purchase_orders: ACCESS SHARE (the parser opens it for the new
--     line rule);
--   * the four tables: ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock560$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.purchase_orders in access share mode nowait;
      lock table only public.purchase_order_items in access exclusive mode nowait;
      lock table only public.receipts in access exclusive mode nowait;
      lock table only public.receipt_lines in access exclusive mode nowait;
      lock table only public.receipt_line_lots in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock560$;

-- ═══ 2. The rules ══════════════════════════════════════════════════════════
-- The old read rules and the old rules for all commands are dropped, and the
-- new rules created in their place, in this one transaction.
drop policy receipts_select on public.receipts;
drop policy receipts_write on public.receipts;
drop policy receipt_lines_select on public.receipt_lines;
drop policy receipt_lines_write on public.receipt_lines;
drop policy receipt_line_lots_select on public.receipt_line_lots;
drop policy receipt_line_lots_write on public.receipt_line_lots;
drop policy purchase_order_items_select on public.purchase_order_items;

-- ── receipts ────────────────────────────────────────────────────────────────
create policy receipts_select on public.receipts
  for select to authenticated
  using (
    receipts.organization_id in (select public.rls_member_org_ids())
    and receipts.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
  );

create policy receipts_insert on public.receipts
  for insert to authenticated
  with check (
    ( select public.has_org_role(receipts.organization_id, 'staff') )
    and ( select public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) )
    and ( ( select public.has_org_role(receipts.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), receipts.warehouse_id, 'write') )
  );

create policy receipts_update on public.receipts
  for update to authenticated
  using (
    ( select public.has_org_role(receipts.organization_id, 'staff') )
    and ( ( select public.has_org_role(receipts.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), receipts.warehouse_id, 'write') )
  )
  with check (
    ( select public.has_org_role(receipts.organization_id, 'staff') )
    and ( select public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) )
    and ( ( select public.has_org_role(receipts.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), receipts.warehouse_id, 'write') )
  );

create policy receipts_delete on public.receipts
  for delete to authenticated
  using (
    ( select public.has_org_role(receipts.organization_id, 'staff') )
    and ( ( select public.has_org_role(receipts.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), receipts.warehouse_id, 'write') )
  );

-- ── receipt lines ───────────────────────────────────────────────────────────
create policy receipt_lines_select on public.receipt_lines
  for select to authenticated
  using (
    exists (
      select 1
      from public.receipts r
      where r.id = receipt_lines.receipt_id
    )
  );

create policy receipt_lines_insert on public.receipt_lines
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.receipts r
      where r.id = receipt_lines.receipt_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

create policy receipt_lines_update on public.receipt_lines
  for update to authenticated
  using (
    exists (
      select 1
      from public.receipts r
      where r.id = receipt_lines.receipt_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  )
  with check (
    exists (
      select 1
      from public.receipts r
      where r.id = receipt_lines.receipt_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

create policy receipt_lines_delete on public.receipt_lines
  for delete to authenticated
  using (
    exists (
      select 1
      from public.receipts r
      where r.id = receipt_lines.receipt_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

-- ── receipt lots ────────────────────────────────────────────────────────────
create policy receipt_line_lots_select on public.receipt_line_lots
  for select to authenticated
  using (
    exists (
      select 1
      from public.receipt_lines rl
      where rl.id = receipt_line_lots.receipt_line_id
    )
  );

create policy receipt_line_lots_insert on public.receipt_line_lots
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.receipt_lines rl
      join public.receipts r on r.id = rl.receipt_id
      where rl.id = receipt_line_lots.receipt_line_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

create policy receipt_line_lots_update on public.receipt_line_lots
  for update to authenticated
  using (
    exists (
      select 1
      from public.receipt_lines rl
      join public.receipts r on r.id = rl.receipt_id
      where rl.id = receipt_line_lots.receipt_line_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  )
  with check (
    exists (
      select 1
      from public.receipt_lines rl
      join public.receipts r on r.id = rl.receipt_id
      where rl.id = receipt_line_lots.receipt_line_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

create policy receipt_line_lots_delete on public.receipt_line_lots
  for delete to authenticated
  using (
    exists (
      select 1
      from public.receipt_lines rl
      join public.receipts r on r.id = rl.receipt_id
      where rl.id = receipt_line_lots.receipt_line_id
        and ( select public.has_org_role(r.organization_id, 'staff') )
        and ( ( select public.has_org_role(r.organization_id, 'manager') )
              or public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write') )
    )
  );

-- ── purchase order lines (reads only; writes are 0491's) ─────────────────────
create policy purchase_order_items_select on public.purchase_order_items
  for select to authenticated
  using (
    purchase_order_items.organization_id in (select public.rls_manager_org_ids())
    or exists (
         select 1
         from public.purchase_orders p
         where p.id = purchase_order_items.purchase_order_id
           and p.organization_id = purchase_order_items.organization_id
       )
  );

comment on policy receipts_select on public.receipts is
  'Receipts follow the warehouse: a member of the receipt''s organization whose warehouses include the receipt''s warehouse (every warehouse for manager rank and above, the assigned warehouses for staff and viewers; asked once per statement through the set helpers).';
comment on policy receipts_insert on public.receipts is
  'Receipts follow the warehouse: staff rank or above, who is manager rank or has write access to the receipt''s warehouse; the warehouse must be the organization''s own.';
comment on policy receipts_update on public.receipts is
  'Receipts follow the warehouse: the same terms for the existing row (USING) and the new row (WITH CHECK, which also asks the warehouse to be the organization''s own).';
comment on policy receipts_delete on public.receipts is
  'Receipts follow the warehouse: the same terms as for changing a receipt.';
comment on policy receipt_lines_select on public.receipt_lines is
  'Receipts follow the warehouse: a line of a receipt the member may read (the receipt is read under the member''s own rules).';
comment on policy receipt_lines_insert on public.receipt_lines is
  'Receipts follow the warehouse: staff rank or above, who is manager rank or has write access to the warehouse of the line''s receipt.';
comment on policy receipt_lines_update on public.receipt_lines is
  'Receipts follow the warehouse: the same terms for the existing row (USING) and the new row (WITH CHECK).';
comment on policy receipt_lines_delete on public.receipt_lines is
  'Receipts follow the warehouse: the same terms as for changing a line.';
comment on policy receipt_line_lots_select on public.receipt_line_lots is
  'Receipts follow the warehouse: a lot of a receipt line the member may read (the line is read under the member''s own rules).';
comment on policy receipt_line_lots_insert on public.receipt_line_lots is
  'Receipts follow the warehouse: staff rank or above, who is manager rank or has write access to the warehouse of the lot''s receipt.';
comment on policy receipt_line_lots_update on public.receipt_line_lots is
  'Receipts follow the warehouse: the same terms for the existing row (USING) and the new row (WITH CHECK).';
comment on policy receipt_line_lots_delete on public.receipt_line_lots is
  'Receipts follow the warehouse: the same terms as for changing a lot.';
comment on policy purchase_order_items_select on public.purchase_order_items is
  'Receipts follow the warehouse: manager rank or above in the line''s organization, or a member for whom the line''s purchase order is readable (read under the member''s own rules: purchase_orders:read and the destination warehouse). Writes are purchase_order_items_insert, _update and _delete (0491).';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post560$
declare
  v_bad     text := '';
  v_trig    text;
  v_priv    text;
  v_before  text := nullif(current_setting('s10b.priv_before', true), '');
  r         record;
begin
  -- The rules: the new text only (fingerprint of the deparse, and the count).
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select v.tbl, v.want,
             (select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                                    || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                                          from unnest(pol.polroles) x)
                                    || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                                    || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                                    E'\n' order by pol.polname))
                     || '/' || count(*)
                from pg_policy pol where pol.polrelid = to_regclass(v.tbl)) as got
        from (values
          ('public.receipts',             'a15fd1818f78d5e0014a23227b71a126/4'),
          ('public.receipt_lines',        'b32172912160f10bfa24e92f3f7b0d03/4'),
          ('public.receipt_line_lots',    'c5a90403730a537f9a2bb9ad3c77c0b9/4'),
          ('public.purchase_order_items', '1d18e6fa97413f42790630dfae58067b/4'),
          ('public.purchase_orders',      '3d3e6e72f02b665766d2ef5dcd09aade/3')
        ) v(tbl, want)
    loop
      if r.got is distinct from r.want then
        v_bad := v_bad || format(' %s(policies) drifted (found %s);', r.tbl, coalesce(r.got, 'none'));
      end if;
    end loop;
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.receipts'), to_regclass('public.receipt_lines'),
                              to_regclass('public.receipt_line_lots'), to_regclass('public.purchase_order_items'))
         and obj_description(pol.oid, 'pg_policy') like 'Receipts follow the warehouse:%') <> 13 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.rls_member_org_ids()', '68860888450deeef2bbf628712c5b971'),
        ('public.rls_manager_org_ids()', '7414b7d514144687e01ec6b41cb407dd'),
        ('public.my_warehouse_ids()', 'eacc28d3bd2d1ebd09242f61b8a094ad')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- The receipt functions, unchanged.
  for r in
    select v.sig, p.oid as poid, p.prosecdef
      from (values ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'),
                   ('ledger.reverse_receipt(uuid,text)')) v(sig)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.prosecdef then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'),
                   ('public.purchase_order_items'), ('public.purchase_orders')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, unchanged.
  select string_agg(t.tgrelid::regclass::text || '=' || t.names, '; ' order by t.tgrelid::regclass::text)
    into v_trig
    from (select t0.tgrelid, string_agg(t0.tgname || ':' || t0.tgenabled::text, ',' order by t0.tgname collate "C") as names
            from pg_trigger t0
           where t0.tgrelid in (to_regclass('public.receipts'), to_regclass('public.receipt_lines'),
                                to_regclass('public.receipt_line_lots'), to_regclass('public.purchase_order_items'))
             and not t0.tgisinternal
           group by t0.tgrelid) t;
  if v_trig is distinct from 'purchase_order_items=trg_zz_purchase_order_items_guard:O; '
     || 'receipt_line_lots=trg_zz_receipt_line_lots_guard:O; receipt_lines=trg_zz_receipt_lines_guard:O; '
     || 'receipts=receipts_updated_at:O,trg_notify_receipt_posted:O,trg_zz_receipts_guard:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
    v_bad := v_bad || format(' triggers drifted (%s);', coalesce(v_trig, 'none'));
  end if;

  -- The privileges, unchanged (the matrix the preflight recorded; when the
  -- post-check runs on its own, the two app roles are checked).
  select string_agg(r3.role || '=' || y.s, ' ' order by r3.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r3(role)
    cross join lateral (
      select string_agg(case when has_table_privilege(r3.role, t.tbl, 'select') then 't' else 'f' end
                        || case when has_table_privilege(r3.role, t.tbl, 'insert') then 't' else 'f' end
                        || case when has_table_privilege(r3.role, t.tbl, 'update') then 't' else 'f' end
                        || case when has_table_privilege(r3.role, t.tbl, 'delete') then 't' else 'f' end, '/' order by t.tbl) as s
        from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'),
                     ('public.purchase_order_items')) t(tbl)) y;
  if v_before is not null then
    if v_priv is distinct from v_before then
      v_bad := v_bad || format(' privileges drifted (found %s, before %s);', v_priv, v_before);
    end if;
  elsif v_priv not like '%authenticated=tttt/tttt/tttt/tttt service_role=tttt/tttt/tttt/tttt' then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's10b_postcheck:%', v_bad using errcode = '55000', hint = 's10b_postcheck';
  end if;
end
$post560$;

reset lock_timeout;
