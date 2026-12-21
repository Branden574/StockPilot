-- 0639_policies_evaluate_the_caller_once.sql
--
-- Performance change, no change to who may see or write what. 76 row level security policies on
-- 41 tables are restated (ALTER POLICY) so that the caller is looked up once per statement, not once
-- per row. Every direct call of auth.uid() (100 calls) and of current_setting() (2 calls) in a USING or WITH
-- CHECK expression becomes a scalar sub-select: auth.uid() becomes (select auth.uid()). Nothing else
-- in any expression changes. No row, table, column, function, trigger, grant or other policy is touched.
--
-- ── WHY ───────────────────────────────────────────────────────────────────
-- A call written directly in a policy expression is run again for every row the statement looks at.
-- Written as a scalar sub-select that does not depend on the row, Postgres runs it once for the whole statement
-- (an InitPlan) and reuses the answer. auth.uid() is STABLE: it gives the same answer for the whole statement,
-- so the rows seen and the rows allowed are the same. Where auth.uid() is an argument of a helper next to a
-- column of the row, as in user_can_access_warehouse(auth.uid(), warehouse_id, 'write'), only the auth.uid()
-- argument is wrapped; the helper call itself stays per row. 0140 did the same for the helper calls
-- of the first policies; these are the ones written since, or missed.
-- The two current_setting() calls are the transaction guards of order_submissions_insert and
-- stock_operations_insert (INSERT only: the check runs once per inserted row either way).
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
-- Each policy keeps its name, table, command, roles and PERMISSIVE / RESTRICTIVE kind (ALTER POLICY with no
-- TO clause keeps the roles), and keeps USING only or WITH CHECK only exactly where it had them. Policies are
-- restated with ALTER POLICY, which replaces the expressions in one statement: no policy is ever absent, not
-- even for a moment, and the whole file is one transaction. The new text is the stored text of each policy
-- (read from a database at 0638 with an empty search_path, so every name is schema-qualified) with only the
-- calls wrapped. The preflight and post-check pin each policy by a fingerprint (md5 of command, kind, roles, USING
-- text and WITH CHECK text as the catalog deparses them with an empty search_path), the before value and the
-- after value, so the file applies only to the policies it was written against and ends only if each is as intended.
-- Tables: ai_chat_messages, ai_chat_sessions, approvals, bins, delivery_locations, inventory_items, inventory_stock, item_price_observations, lot_pick_events, mfa_recovery_codes, notification_preferences, notifications, order_submissions, organization_members, po_import_lines, po_imports, procedure_comments, purchase_order_items, purchase_orders, push_tokens, putaway_moves, receipt_line_lots, receipt_lines, receipts, recurring_po_templates, rental_lines, rentals, saved_views, schedule_events, serial_registry, stock_operations, tolerance_profiles, uom_conversions, user_category_assignments, user_login_devices, user_onboarding, user_profiles, user_warehouse_assignments, vendor_item_mappings, warehouse_charters, warehouses.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint policies_wrap_preflight, nothing applied): each of the 76 policies exists and has
--      its before fingerprint or, on a second run, its after fingerprint.
--   1. Lock prelude (LOCKS below).
--   2. The 76 ALTER POLICY statements.
--   3. Post-check (55000, hint policies_wrap_postcheck): each policy has its after fingerprint.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY takes ACCESS EXCLUSIVE on its table and, through supautils (image 17.6.1.166), ACCESS EXCLUSIVE on
-- every existing table supautils.policy_grants lists for this role (auth, storage and realtime tables), as 0623 and
-- the files before it measured. The rules read 2 more tables (locations, procedures), which the parser
-- opens ACCESS SHARE until the commit. The prelude takes all of these at once, NOWAIT, retrying up to 40 times with
-- a 50 to 150 ms pause that holds nothing; no later statement takes a new table lock, so the file never waits
-- while holding one and cannot deadlock. From the prelude to the commit (the 76 statements: tens of
-- milliseconds) reads and writes of the 41 tables, sign-ins and token refreshes wait for the hold. lock_timeout
-- 900ms bounds anything unforeseen. After the 40th busy attempt the file ends with 55P03 and nothing is applied;
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: the preflight accepts a policy already in its after state, the ALTER statements restate the same text,
-- the post-check passes. A policy in neither state stops the file (drift).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0638 (written against the stack at 0638). Nothing else depends on it. No grant rule applies: no table or
-- function is created.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre0639$
declare
  v_bad text := '';
  r     record;
begin
  -- Reading a rule that reads another table opens that table ACCESS SHARE until the end of the transaction. The
  -- read runs in a block that is always rolled back, which gives those locks back, so the file holds nothing
  -- between this check and the lock prelude (and nothing while the prelude waits to retry).
  begin
    perform set_config('search_path', '', true);
    for r in
      select v.tbl, v.pname, v.fp_old, v.fp_new, pol.oid is not null as found,
             md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                || coalesce((select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by x) from unnest(pol.polroles) x), '') || '|'
                || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')) as fp
        from (values
      ('ai_chat_messages', 'ai_chat_messages_delete', '108889b2ed67b49a3fa17cd87aaa24fa', 'dc52bfb17df7050d02de312571cf0fb7'),
      ('ai_chat_messages', 'ai_chat_messages_insert', '804801fa7b493fd0bf74627b5a74e8c6', '750e85e2e58de76494661c138369867b'),
      ('ai_chat_messages', 'ai_chat_messages_select', '1ce27f80d6c0e72cd242329fe4635489', 'a63e380ddc6074db4a271499f179924f'),
      ('ai_chat_sessions', 'ai_chat_sessions_delete', '9fa3e41673002c9ce21e8264f48618b4', '78324ff57af5f78dd1d484e4d5852310'),
      ('ai_chat_sessions', 'ai_chat_sessions_insert', '05a1da1b75c0c7e3add88ef63f1b2318', '893ebbf05ccae3d38e48c67637ca083f'),
      ('ai_chat_sessions', 'ai_chat_sessions_select', '4890e9623576a8f012075416d93d03fe', '17431d9a817926417c6ab809071d58b0'),
      ('ai_chat_sessions', 'ai_chat_sessions_update', '7ffb4611d42d520c8eacd09f18eb4d3d', '8efa5ed47ceb228672565ba09646f049'),
      ('approvals', 'approvals_select', '46e6885062ea40d32945934888845a24', '3928c20af28dc6c5acff3a5e4c8b564f'),
      ('bins', 'bins_delete', '2aa1fb9398c0490633482ad6f9f8d950', '2811e122c7edab2e90031ada3e24f79a'),
      ('bins', 'bins_insert', '25881d57f2537af873bbdfcad11130e0', 'd600a2587e7d250251702cd4057fbb17'),
      ('bins', 'bins_select', 'c7f5c1ad45f4297b9d1c30e4ce8cd986', '7ecc815ddca2eafed82c311cb067f474'),
      ('bins', 'bins_update', 'ae36351e3971be1f8d4c217bd99101ca', '46ecd87ac70d67a9fe2393817f53a584'),
      ('delivery_locations', 'delivery_locations_select', '77b2ae86b8d300275329d5c87ae261bb', 'e63d0293216d60592cbae32e4d575fea'),
      ('inventory_items', 'inventory_items_insert', 'ba780040e1e742e0fe106e702a2948b9', 'c802c8fab1c05dff94a12cafeb260ebe'),
      ('inventory_items', 'inventory_items_update', 'dffcdf952569812570090c30cdb9324f', '9f39ef39416265c6cda9974d4c372b0e'),
      ('inventory_stock', 'inventory_stock_select', '86f4b0b3bf93082a9fa0ab28c8a90138', '84526b737c1779a78b475274f7c5f030'),
      ('item_price_observations', 'item_price_observations_select', '7ddf30da9a8dd183c01c7c7c0e65890b', 'b6adf46a009944ce529e481585563f1c'),
      ('lot_pick_events', 'lot_pick_events_select', 'eaa7c98299bfaf71db4d116c5de0e4a4', '2a8166f02c9ad8cafe866d1d80ba3d44'),
      ('mfa_recovery_codes', 'mfa_recovery_codes_own', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
      ('notification_preferences', 'notification_preferences_self', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
      ('notifications', 'notifications_select_own', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
      ('notifications', 'notifications_update_own', '81f13f798a0fdf700191a7f6b523c14f', 'fad02a4411809e05448cbc407a72c66a'),
      ('order_submissions', 'order_submissions_insert', 'd7180dd04478ab0ba80c1c116c177c2c', 'c04709d3b3188e4630d3c09de4fc8e27'),
      ('organization_members', 'organization_members_delete', '7097c93b38ab6aa677efce9099817557', '06cc745197c3ac7ca0f4b316f163229f'),
      ('po_import_lines', 'po_import_lines_select', '9f7a8e530a84f2b13dc5d355a734b63d', '496a7b693c4c515bb8ed3e1b1cc37f8c'),
      ('po_imports', 'po_imports_select', 'f7e2ec0dbe11c195fefc9dd069fa7c74', '043a4984e48dc94c6bc602da68956782'),
      ('procedure_comments', 'procedure_comments_delete_own', '7a2c1047f91703a87b1068260ff136fd', 'd30013714c176de12e850a3e802ad8a9'),
      ('procedure_comments', 'procedure_comments_insert', '0491eb9354800123e50da77bd6f11112', '8d707e1e7952a0eb989935bc2e6e6c26'),
      ('procedure_comments', 'procedure_comments_update_own', '8041e016cbc0f6dab05692db7dfe5d75', 'e4405905b6e7cf4f87aae3ce8d49acae'),
      ('purchase_order_items', 'purchase_order_items_delete', '764a5441b1261353a3293cca9326681b', 'cef97dd9dbac9a30a3cc107c5c0746cc'),
      ('purchase_order_items', 'purchase_order_items_insert', 'a1db72913643f8b1107ef4db02eef3a5', '5eb9168e5ef613b7713681940eb7bb82'),
      ('purchase_order_items', 'purchase_order_items_update', '0b372b0a26f977f4d95d6b6d624a7f04', 'a6754a7f22b4f71ea084ca3cb1e3476e'),
      ('purchase_orders', 'purchase_orders_insert', '8e307ba03f5cf301b057a4f914f5f8f7', 'd6b90a62534965899e41048047b72cb5'),
      ('purchase_orders', 'purchase_orders_update', 'ddc276b5520fc5e7f46e8f4cd8de5d0a', 'cfd4e08c9712fad21c95063491e4f8ac'),
      ('push_tokens', 'push_tokens_self', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
      ('putaway_moves', 'putaway_moves_select', '6767e8596308cccf31c9114fbdb03789', '0a839835e68daa325777c2c5d7960d1f'),
      ('receipt_line_lots', 'receipt_line_lots_delete', 'b1470282e707b600d1c2eee01709bf06', 'd035960d8bb97cb7da03ee1b0cd976d6'),
      ('receipt_line_lots', 'receipt_line_lots_insert', 'f568623afa602564e16babc27035ecc2', '81a1389b4167d8b42fa841bc247884f4'),
      ('receipt_line_lots', 'receipt_line_lots_update', '142167b815563dd9cc344a8a1e2f9b28', 'e59b26c2faa586d2b3641b9ac40daade'),
      ('receipt_lines', 'receipt_lines_delete', '1c3d38ff44fc86aa28766e7ec5369daa', 'e23f2b62806badf0de66e42cd1cf93c6'),
      ('receipt_lines', 'receipt_lines_insert', '637b65ae225841d36aacba8a4af6d785', 'b003bd0d60c994010e8e685d509dafac'),
      ('receipt_lines', 'receipt_lines_update', '508c714cc33e73986981a1d708c75d73', '014ab9559b846d1b82ccb17b1f419b02'),
      ('receipts', 'receipts_delete', 'b27e0b1cd7e74da844f9832a027ccc10', '0b2d4b39f9de6d8d4b192c08608f3427'),
      ('receipts', 'receipts_insert', '8bbf38271f4f6cf606d8fb1bfa21016b', 'c8073e47dc900900c0b0167499a1705b'),
      ('receipts', 'receipts_update', '41a8e522a1971da10e7fd0451e4ff2d7', '6c1b7b95aab1ab8e0c6ccbfe110b92bf'),
      ('recurring_po_templates', 'recurring_po_templates_delete', 'c3b6da5b0bf3d430b0e8771ebb6cc1c7', 'd1c67f390e9672bbf6b1a269ca4ff34c'),
      ('recurring_po_templates', 'recurring_po_templates_insert', 'e17029b94ee8e97360a2741aa0d197f7', '66207e6b83fbbe0f84b4e0869e378c9a'),
      ('recurring_po_templates', 'recurring_po_templates_update', '542d38f73e0ff5685f82bc84ad9dcf1d', '2d394159d5f7640f39a9fb32428daea1'),
      ('rental_lines', 'rental_lines_select', 'a2e67b0f3d7746baabf2e4415e91c48c', 'b87ca8c2ad81ceb1d1707283f88b2731'),
      ('rentals', 'rentals_select', 'c6ba3fdcd5a4f75483aec2b341e3e187', 'fa85ae75d9906a53169fbe0e26fac137'),
      ('saved_views', 'saved_views_owner_delete', '2d75c370f5734a428b83ef9e65e07f40', '0492345a91122e08710ff8a8c8311858'),
      ('saved_views', 'saved_views_owner_insert', 'd0ab9c194cb582851b0292fb28a3da6a', '86660279ebeaa6fbb5e55b7eaf3953e0'),
      ('saved_views', 'saved_views_owner_update', '8b0399378f4c3cba1cbddc8cf3e81ecc', 'ae02098f01b20c4780b406a266a4428b'),
      ('saved_views', 'saved_views_visible_to_org_or_owner', '8f9efb8de8586eec094806c619cc9ad6', 'c440a61d3c342ba670a3494278e60779'),
      ('schedule_events', 'schedule_events_delete', 'd83648079bc8884c26608e6ff98d6210', 'a0f357b6a5e8188c340901c6f8de10c0'),
      ('schedule_events', 'schedule_events_insert', '349f9ecce9f7943ad997e9b53a39efae', '4367cb7526a546f8e2691119fd210655'),
      ('schedule_events', 'schedule_events_select', '40c7f9c1d1e105ddb677a53f077d457f', 'bfd1ccff724a14cf50ab6dbbec6bccbe'),
      ('schedule_events', 'schedule_events_update', 'd588418ea8fe9fa6cee8e6804d2f1cb7', 'd5dbbac6ccfc04d2ba9f6aedd9c0b3a7'),
      ('serial_registry', 'serial_registry_delete', 'e8b69590d9c21e36dc8e1f56c38abac6', '15ded8486d0bcf965a33c7543709dfff'),
      ('serial_registry', 'serial_registry_insert', 'ade87da6240b077a3aab0dde5961b7e4', 'df852f25bb09028f894222ddbadb1b26'),
      ('serial_registry', 'serial_registry_update', 'f40f7355ac3300d1263271c585ee8a5c', '6a1529cefdd02d57579a11da9dee1fed'),
      ('stock_operations', 'stock_operations_insert', '35b90ed105f0ac666f514bebdea2236e', '38456c7ba4f32b29d9879556b8f82008'),
      ('tolerance_profiles', 'tolerance_profiles_select', 'baa9354e02d5b45cf6ecadd337e56f35', '75197aa5ba39f68e727c2062fae45038'),
      ('uom_conversions', 'uom_conversions_select', '797878e09d4c842811ecf46ac71bcd05', 'f02d28d4800ac5a2ae5c75ffbe761eff'),
      ('user_category_assignments', 'user_category_assignments_select', '7f26b2c8182660d0a7b77fe4dbbc112d', '51d4aef6102f8c4be61c79f40fa74dc0'),
      ('user_login_devices', 'user_login_devices_select_self', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
      ('user_onboarding', 'user_onboarding_insert', '49086f56da32ba72d32ee7f02acfaeed', '491786f374f3938293c7f860766cee0b'),
      ('user_onboarding', 'user_onboarding_select', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
      ('user_onboarding', 'user_onboarding_update', '0bb80c67d8fa59522413b89ad91cdbe8', 'bf7467104dc53721e8f998aae04faf3e'),
      ('user_profiles', 'user_profiles_select_orgmates', '5339c26d23391851db9591e07b2a4b11', 'dba41760fb98de19616755305ccb34d5'),
      ('user_profiles', 'user_profiles_select_self', 'e7d825d4ed4e887cc8afea2ddd92e976', 'f19a05b12b8001af174c257cd2e00913'),
      ('user_profiles', 'user_profiles_update_self', '1056ea31e422348a9c5f95cdab15c504', 'f8d6e384a695523434e7100a8b58153f'),
      ('user_warehouse_assignments', 'uwa_select_own', '8fb84569540df647b5ee2ea59316d0a2', '74ef26e477ff19da4ecf580a94ccfe1c'),
      ('vendor_item_mappings', 'vim_select', '4249fe95496b261c12f1d929962a017d', 'f4e11abd136f5a5724dd15ea7157f05d'),
      ('warehouse_charters', 'wc_select', '7b05fbe46541f356d8724db4fed3ca2c', '6d138b16f5cf51d67099355b522ff5bd'),
      ('warehouses', 'warehouses_select', '38a27ea82d7c067aab0ee2465c9bf34a', 'e34b13a0a39e899dc58cf7a605c21924')
        ) v(tbl, pname, fp_old, fp_new)
        left join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = v.tbl and c.relkind in ('r', 'p')
        left join pg_policy pol on pol.polrelid = c.oid and pol.polname = v.pname
    loop
      if not r.found then
        v_bad := v_bad || format(' %s.%s is missing;', r.tbl, r.pname);
      elsif r.fp is distinct from r.fp_old and r.fp is distinct from r.fp_new then
        v_bad := v_bad || format(' %s.%s is not as this file expects (%s);', r.tbl, r.pname, r.fp);
      end if;
    end loop;
    raise exception using errcode = 'XX639', message = v_bad;
  exception when sqlstate 'XX639' then
    get stacked diagnostics v_bad = message_text;
  end;
  if v_bad <> '' then
    raise exception 'policies_wrap_preflight:%', v_bad using errcode = '55000', hint = 'policies_wrap_preflight';
  end if;
end
$pre0639$;

-- ═══ 1. Lock prelude ════════════════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK TABLE refuses there, 0373); the
-- locks last until the batch commits.
do $lock0639$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.locations in access share mode nowait;
      lock table only public.procedures in access share mode nowait;
      lock table only public.ai_chat_messages in access exclusive mode nowait;
      lock table only public.ai_chat_sessions in access exclusive mode nowait;
      lock table only public.approvals in access exclusive mode nowait;
      lock table only public.bins in access exclusive mode nowait;
      lock table only public.delivery_locations in access exclusive mode nowait;
      lock table only public.inventory_items in access exclusive mode nowait;
      lock table only public.inventory_stock in access exclusive mode nowait;
      lock table only public.item_price_observations in access exclusive mode nowait;
      lock table only public.lot_pick_events in access exclusive mode nowait;
      lock table only public.mfa_recovery_codes in access exclusive mode nowait;
      lock table only public.notification_preferences in access exclusive mode nowait;
      lock table only public.notifications in access exclusive mode nowait;
      lock table only public.order_submissions in access exclusive mode nowait;
      lock table only public.organization_members in access exclusive mode nowait;
      lock table only public.po_import_lines in access exclusive mode nowait;
      lock table only public.po_imports in access exclusive mode nowait;
      lock table only public.procedure_comments in access exclusive mode nowait;
      lock table only public.purchase_order_items in access exclusive mode nowait;
      lock table only public.purchase_orders in access exclusive mode nowait;
      lock table only public.push_tokens in access exclusive mode nowait;
      lock table only public.putaway_moves in access exclusive mode nowait;
      lock table only public.receipt_line_lots in access exclusive mode nowait;
      lock table only public.receipt_lines in access exclusive mode nowait;
      lock table only public.receipts in access exclusive mode nowait;
      lock table only public.recurring_po_templates in access exclusive mode nowait;
      lock table only public.rental_lines in access exclusive mode nowait;
      lock table only public.rentals in access exclusive mode nowait;
      lock table only public.saved_views in access exclusive mode nowait;
      lock table only public.schedule_events in access exclusive mode nowait;
      lock table only public.serial_registry in access exclusive mode nowait;
      lock table only public.stock_operations in access exclusive mode nowait;
      lock table only public.tolerance_profiles in access exclusive mode nowait;
      lock table only public.uom_conversions in access exclusive mode nowait;
      lock table only public.user_category_assignments in access exclusive mode nowait;
      lock table only public.user_login_devices in access exclusive mode nowait;
      lock table only public.user_onboarding in access exclusive mode nowait;
      lock table only public.user_profiles in access exclusive mode nowait;
      lock table only public.user_warehouse_assignments in access exclusive mode nowait;
      lock table only public.vendor_item_mappings in access exclusive mode nowait;
      lock table only public.warehouse_charters in access exclusive mode nowait;
      lock table only public.warehouses in access exclusive mode nowait;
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
end $lock0639$;

-- ═══ 2. The 76 policies ═══════════════════════════════════════════════════════
-- ai_chat_messages.ai_chat_messages_delete (delete): 1 call wrapped
alter policy ai_chat_messages_delete on public.ai_chat_messages
  using ((EXISTS ( SELECT 1
   FROM public.ai_chat_sessions s
  WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member)))));

-- ai_chat_messages.ai_chat_messages_insert (insert): 1 call wrapped
alter policy ai_chat_messages_insert on public.ai_chat_messages
  with check ((EXISTS ( SELECT 1
   FROM public.ai_chat_sessions s
  WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member)))));

-- ai_chat_messages.ai_chat_messages_select (select): 1 call wrapped
alter policy ai_chat_messages_select on public.ai_chat_messages
  using ((EXISTS ( SELECT 1
   FROM public.ai_chat_sessions s
  WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member)))));

-- ai_chat_sessions.ai_chat_sessions_delete (delete): 1 call wrapped
alter policy ai_chat_sessions_delete on public.ai_chat_sessions
  using (((user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member)));

-- ai_chat_sessions.ai_chat_sessions_insert (insert): 1 call wrapped
alter policy ai_chat_sessions_insert on public.ai_chat_sessions
  with check (((user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member)));

-- ai_chat_sessions.ai_chat_sessions_select (select): 1 call wrapped
alter policy ai_chat_sessions_select on public.ai_chat_sessions
  using (((user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member)));

-- ai_chat_sessions.ai_chat_sessions_update (update): 2 calls wrapped
alter policy ai_chat_sessions_update on public.ai_chat_sessions
  using (((user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member)))
  with check (((user_id = (SELECT auth.uid())) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member)));

-- approvals.approvals_select (select): 1 call wrapped
alter policy approvals_select on public.approvals
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = approvals.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- bins.bins_delete (delete): 1 call wrapped
alter policy bins_delete on public.bins
  using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse((SELECT auth.uid()), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse)));

-- bins.bins_insert (insert): 1 call wrapped
alter policy bins_insert on public.bins
  with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse((SELECT auth.uid()), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse)));

-- bins.bins_select (select): 1 call wrapped
alter policy bins_select on public.bins
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- bins.bins_update (update): 2 calls wrapped
alter policy bins_update on public.bins
  using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse((SELECT auth.uid()), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse)))
  with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse((SELECT auth.uid()), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse)));

-- delivery_locations.delivery_locations_select (select): 1 call wrapped
alter policy delivery_locations_select on public.delivery_locations
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = delivery_locations.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- inventory_items.inventory_items_insert (insert): 2 calls wrapped
alter policy inventory_items_insert on public.inventory_items
  with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:create'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory((SELECT auth.uid()), warehouse_id, charter_id, 'write'::text))));

-- inventory_items.inventory_items_update (update): 3 calls wrapped
alter policy inventory_items_update on public.inventory_items
  using (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))))
  with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory((SELECT auth.uid()), warehouse_id, charter_id, 'write'::text))));

-- inventory_stock.inventory_stock_select (select): 1 call wrapped
alter policy inventory_stock_select on public.inventory_stock
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = inventory_stock.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- item_price_observations.item_price_observations_select (select): 1 call wrapped
alter policy item_price_observations_select on public.item_price_observations
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = item_price_observations.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- lot_pick_events.lot_pick_events_select (select): 1 call wrapped
alter policy lot_pick_events_select on public.lot_pick_events
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = lot_pick_events.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- mfa_recovery_codes.mfa_recovery_codes_own (select): 1 call wrapped
alter policy mfa_recovery_codes_own on public.mfa_recovery_codes
  using ((user_id = (SELECT auth.uid())));

-- notification_preferences.notification_preferences_self (all): 2 calls wrapped
alter policy notification_preferences_self on public.notification_preferences
  using ((user_id = (SELECT auth.uid())))
  with check ((user_id = (SELECT auth.uid())));

-- notifications.notifications_select_own (select): 1 call wrapped
alter policy notifications_select_own on public.notifications
  using ((user_id = (SELECT auth.uid())));

-- notifications.notifications_update_own (update): 2 calls wrapped
alter policy notifications_update_own on public.notifications
  using ((user_id = (SELECT auth.uid())))
  with check ((user_id = (SELECT auth.uid())));

-- order_submissions.order_submissions_insert (insert): 1 call wrapped
alter policy order_submissions_insert on public.order_submissions
  with check (((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_org_member(order_submissions.organization_id) AS is_org_member) AND (COALESCE((SELECT current_setting('stockpilot.order_submit'::text, true)), ''::text) = (pg_current_xact_id())::text)));

-- organization_members.organization_members_delete (delete): 1 call wrapped
alter policy organization_members_delete on public.organization_members
  using (((user_id = (SELECT auth.uid())) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission))));

-- po_import_lines.po_import_lines_select (select): 1 call wrapped
alter policy po_import_lines_select on public.po_import_lines
  using ((EXISTS ( SELECT 1
   FROM public.po_imports i
  WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1
           FROM public.organization_members m
          WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL))))))));

-- po_imports.po_imports_select (select): 1 call wrapped
alter policy po_imports_select on public.po_imports
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = po_imports.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- procedure_comments.procedure_comments_delete_own (delete): 1 call wrapped
alter policy procedure_comments_delete_own on public.procedure_comments
  using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = (SELECT auth.uid())) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role))));

-- procedure_comments.procedure_comments_insert (insert): 1 call wrapped
alter policy procedure_comments_insert on public.procedure_comments
  with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND (author_id = (SELECT auth.uid())) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM public.procedures p
  WHERE ((p.id = procedure_comments.procedure_id) AND (p.organization_id = procedure_comments.organization_id))))));

-- procedure_comments.procedure_comments_update_own (update): 2 calls wrapped
alter policy procedure_comments_update_own on public.procedure_comments
  using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = (SELECT auth.uid())) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role))))
  with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = (SELECT auth.uid())) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role))));

-- purchase_order_items.purchase_order_items_delete (delete): 1 call wrapped
alter policy purchase_order_items_delete on public.purchase_order_items
  using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM public.purchase_orders p
  WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.locations l
          WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text)))))))))));

-- purchase_order_items.purchase_order_items_insert (insert): 1 call wrapped
alter policy purchase_order_items_insert on public.purchase_order_items
  with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM public.purchase_orders p
  WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.locations l
          WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text)))))))))));

-- purchase_order_items.purchase_order_items_update (update): 2 calls wrapped
alter policy purchase_order_items_update on public.purchase_order_items
  using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM public.purchase_orders p
  WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.locations l
          WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text)))))))))))
  with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM public.purchase_orders p
  WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.locations l
          WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text)))))))))));

-- purchase_orders.purchase_orders_insert (insert): 1 call wrapped
alter policy purchase_orders_insert on public.purchase_orders
  with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))));

-- purchase_orders.purchase_orders_update (update): 2 calls wrapped
alter policy purchase_orders_update on public.purchase_orders
  using (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))))
  with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))));

-- push_tokens.push_tokens_self (all): 2 calls wrapped
alter policy push_tokens_self on public.push_tokens
  using ((user_id = (SELECT auth.uid())))
  with check ((user_id = (SELECT auth.uid())));

-- putaway_moves.putaway_moves_select (select): 1 call wrapped
alter policy putaway_moves_select on public.putaway_moves
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = putaway_moves.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- receipt_line_lots.receipt_line_lots_delete (delete): 1 call wrapped
alter policy receipt_line_lots_delete on public.receipt_line_lots
  using ((EXISTS ( SELECT 1
   FROM (public.receipt_lines rl
     JOIN public.receipts r ON ((r.id = rl.receipt_id)))
  WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipt_line_lots.receipt_line_lots_insert (insert): 1 call wrapped
alter policy receipt_line_lots_insert on public.receipt_line_lots
  with check ((EXISTS ( SELECT 1
   FROM (public.receipt_lines rl
     JOIN public.receipts r ON ((r.id = rl.receipt_id)))
  WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipt_line_lots.receipt_line_lots_update (update): 2 calls wrapped
alter policy receipt_line_lots_update on public.receipt_line_lots
  using ((EXISTS ( SELECT 1
   FROM (public.receipt_lines rl
     JOIN public.receipts r ON ((r.id = rl.receipt_id)))
  WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))))
  with check ((EXISTS ( SELECT 1
   FROM (public.receipt_lines rl
     JOIN public.receipts r ON ((r.id = rl.receipt_id)))
  WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipt_lines.receipt_lines_delete (delete): 1 call wrapped
alter policy receipt_lines_delete on public.receipt_lines
  using ((EXISTS ( SELECT 1
   FROM public.receipts r
  WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipt_lines.receipt_lines_insert (insert): 1 call wrapped
alter policy receipt_lines_insert on public.receipt_lines
  with check ((EXISTS ( SELECT 1
   FROM public.receipts r
  WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipt_lines.receipt_lines_update (update): 2 calls wrapped
alter policy receipt_lines_update on public.receipt_lines
  using ((EXISTS ( SELECT 1
   FROM public.receipts r
  WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))))
  with check ((EXISTS ( SELECT 1
   FROM public.receipts r
  WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'write'::text))))));

-- receipts.receipts_delete (delete): 1 call wrapped
alter policy receipts_delete on public.receipts
  using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))));

-- receipts.receipts_insert (insert): 1 call wrapped
alter policy receipts_insert on public.receipts
  with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))));

-- receipts.receipts_update (update): 2 calls wrapped
alter policy receipts_update on public.receipts
  using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))))
  with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))));

-- recurring_po_templates.recurring_po_templates_delete (delete): 1 call wrapped
alter policy recurring_po_templates_delete on public.recurring_po_templates
  using (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))));

-- recurring_po_templates.recurring_po_templates_insert (insert): 1 call wrapped
alter policy recurring_po_templates_insert on public.recurring_po_templates
  with check (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) AS location_in_org) AND ( SELECT public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))));

-- recurring_po_templates.recurring_po_templates_update (update): 2 calls wrapped
alter policy recurring_po_templates_update on public.recurring_po_templates
  using (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))))
  with check (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) AS location_in_org) AND ( SELECT public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1
   FROM public.locations l
  WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), l.warehouse_id, 'write'::text))))))));

-- rental_lines.rental_lines_select (select): 1 call wrapped
alter policy rental_lines_select on public.rental_lines
  using ((EXISTS ( SELECT 1
   FROM public.rentals r
  WHERE ((r.id = rental_lines.rental_id) AND public.user_can_access_warehouse((SELECT auth.uid()), r.warehouse_id, 'read'::text)))));

-- rentals.rentals_select (select): 1 call wrapped
alter policy rentals_select on public.rentals
  using (public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'read'::text));

-- saved_views.saved_views_owner_delete (delete): 1 call wrapped
alter policy saved_views_owner_delete on public.saved_views
  using (((user_id = (SELECT auth.uid())) AND public.is_org_member(organization_id)));

-- saved_views.saved_views_owner_insert (insert): 1 call wrapped
alter policy saved_views_owner_insert on public.saved_views
  with check (((user_id = (SELECT auth.uid())) AND public.is_org_member(organization_id)));

-- saved_views.saved_views_owner_update (update): 2 calls wrapped
alter policy saved_views_owner_update on public.saved_views
  using (((user_id = (SELECT auth.uid())) AND public.is_org_member(organization_id)))
  with check (((user_id = (SELECT auth.uid())) AND public.is_org_member(organization_id)));

-- saved_views.saved_views_visible_to_org_or_owner (select): 2 calls wrapped
alter policy saved_views_visible_to_org_or_owner on public.saved_views
  using (((user_id = (SELECT auth.uid())) OR ((is_shared = true) AND (organization_id IN ( SELECT organization_members.organization_id
   FROM public.organization_members
  WHERE ((organization_members.user_id = (SELECT auth.uid())) AND (organization_members.accepted_at IS NOT NULL)))))));

-- schedule_events.schedule_events_delete (delete): 1 call wrapped
alter policy schedule_events_delete on public.schedule_events
  using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))));

-- schedule_events.schedule_events_insert (insert): 2 calls wrapped
alter policy schedule_events_insert on public.schedule_events
  with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND (created_by = (SELECT auth.uid())) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled)));

-- schedule_events.schedule_events_select (select): 1 call wrapped
alter policy schedule_events_select on public.schedule_events
  using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'read'::text))));

-- schedule_events.schedule_events_update (update): 2 calls wrapped
alter policy schedule_events_update on public.schedule_events
  using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))))
  with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text))));

-- serial_registry.serial_registry_delete (delete): 2 calls wrapped
alter policy serial_registry_delete on public.serial_registry
  using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM public.inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), i.warehouse_id, 'write'::text)))))));

-- serial_registry.serial_registry_insert (insert): 2 calls wrapped
alter policy serial_registry_insert on public.serial_registry
  with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM public.inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), i.warehouse_id, 'write'::text)))))));

-- serial_registry.serial_registry_update (update): 4 calls wrapped
alter policy serial_registry_update on public.serial_registry
  using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM public.inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), i.warehouse_id, 'write'::text)))))))
  with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM public.inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse((SELECT auth.uid()), i.warehouse_id, 'write'::text)))))));

-- stock_operations.stock_operations_insert (insert): 1 call wrapped
alter policy stock_operations_insert on public.stock_operations
  with check (((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_org_member(stock_operations.organization_id) AS is_org_member) AND (COALESCE((SELECT current_setting('stockpilot.stock_operation'::text, true)), ''::text) = (pg_current_xact_id())::text)));

-- tolerance_profiles.tolerance_profiles_select (select): 1 call wrapped
alter policy tolerance_profiles_select on public.tolerance_profiles
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = tolerance_profiles.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- uom_conversions.uom_conversions_select (select): 1 call wrapped
alter policy uom_conversions_select on public.uom_conversions
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = uom_conversions.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- user_category_assignments.user_category_assignments_select (select): 1 call wrapped
alter policy user_category_assignments_select on public.user_category_assignments
  using (((user_id = (SELECT auth.uid())) OR ( SELECT public.has_org_role(user_category_assignments.organization_id, 'manager'::text) AS has_org_role)));

-- user_login_devices.user_login_devices_select_self (select): 1 call wrapped
alter policy user_login_devices_select_self on public.user_login_devices
  using ((user_id = (SELECT auth.uid())));

-- user_onboarding.user_onboarding_insert (insert): 1 call wrapped
alter policy user_onboarding_insert on public.user_onboarding
  with check ((user_id = (SELECT auth.uid())));

-- user_onboarding.user_onboarding_select (select): 1 call wrapped
alter policy user_onboarding_select on public.user_onboarding
  using ((user_id = (SELECT auth.uid())));

-- user_onboarding.user_onboarding_update (update): 2 calls wrapped
alter policy user_onboarding_update on public.user_onboarding
  using ((user_id = (SELECT auth.uid())))
  with check ((user_id = (SELECT auth.uid())));

-- user_profiles.user_profiles_select_orgmates (select): 1 call wrapped
alter policy user_profiles_select_orgmates on public.user_profiles
  using ((EXISTS ( SELECT 1
   FROM (public.organization_members me
     JOIN public.organization_members them ON ((them.organization_id = me.organization_id)))
  WHERE ((me.user_id = (SELECT auth.uid())) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id)))));

-- user_profiles.user_profiles_select_self (select): 1 call wrapped
alter policy user_profiles_select_self on public.user_profiles
  using ((id = (SELECT auth.uid())));

-- user_profiles.user_profiles_update_self (update): 2 calls wrapped
alter policy user_profiles_update_self on public.user_profiles
  using ((id = (SELECT auth.uid())))
  with check ((id = (SELECT auth.uid())));

-- user_warehouse_assignments.uwa_select_own (select): 1 call wrapped
alter policy uwa_select_own on public.user_warehouse_assignments
  using (((user_id = (SELECT auth.uid())) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role)));

-- vendor_item_mappings.vim_select (select): 1 call wrapped
alter policy vim_select on public.vendor_item_mappings
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- warehouse_charters.wc_select (select): 1 call wrapped
alter policy wc_select on public.warehouse_charters
  using ((EXISTS ( SELECT 1
   FROM public.organization_members m
  WHERE ((m.user_id = (SELECT auth.uid())) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL)))));

-- warehouses.warehouses_select (select): 1 call wrapped
alter policy warehouses_select on public.warehouses
  using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse((SELECT auth.uid()), id, 'read'::text))));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post0639$
declare
  v_bad text := '';
  v_sp  text := current_setting('search_path');
  r     record;
begin
  perform set_config('search_path', '', true);
  for r in
    select v.tbl, v.pname, v.fp_new, pol.oid is not null as found,
           md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                || coalesce((select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by x) from unnest(pol.polroles) x), '') || '|'
                || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')) as fp
      from (values
      ('ai_chat_messages', 'ai_chat_messages_delete', '108889b2ed67b49a3fa17cd87aaa24fa', 'dc52bfb17df7050d02de312571cf0fb7'),
      ('ai_chat_messages', 'ai_chat_messages_insert', '804801fa7b493fd0bf74627b5a74e8c6', '750e85e2e58de76494661c138369867b'),
      ('ai_chat_messages', 'ai_chat_messages_select', '1ce27f80d6c0e72cd242329fe4635489', 'a63e380ddc6074db4a271499f179924f'),
      ('ai_chat_sessions', 'ai_chat_sessions_delete', '9fa3e41673002c9ce21e8264f48618b4', '78324ff57af5f78dd1d484e4d5852310'),
      ('ai_chat_sessions', 'ai_chat_sessions_insert', '05a1da1b75c0c7e3add88ef63f1b2318', '893ebbf05ccae3d38e48c67637ca083f'),
      ('ai_chat_sessions', 'ai_chat_sessions_select', '4890e9623576a8f012075416d93d03fe', '17431d9a817926417c6ab809071d58b0'),
      ('ai_chat_sessions', 'ai_chat_sessions_update', '7ffb4611d42d520c8eacd09f18eb4d3d', '8efa5ed47ceb228672565ba09646f049'),
      ('approvals', 'approvals_select', '46e6885062ea40d32945934888845a24', '3928c20af28dc6c5acff3a5e4c8b564f'),
      ('bins', 'bins_delete', '2aa1fb9398c0490633482ad6f9f8d950', '2811e122c7edab2e90031ada3e24f79a'),
      ('bins', 'bins_insert', '25881d57f2537af873bbdfcad11130e0', 'd600a2587e7d250251702cd4057fbb17'),
      ('bins', 'bins_select', 'c7f5c1ad45f4297b9d1c30e4ce8cd986', '7ecc815ddca2eafed82c311cb067f474'),
      ('bins', 'bins_update', 'ae36351e3971be1f8d4c217bd99101ca', '46ecd87ac70d67a9fe2393817f53a584'),
      ('delivery_locations', 'delivery_locations_select', '77b2ae86b8d300275329d5c87ae261bb', 'e63d0293216d60592cbae32e4d575fea'),
      ('inventory_items', 'inventory_items_insert', 'ba780040e1e742e0fe106e702a2948b9', 'c802c8fab1c05dff94a12cafeb260ebe'),
      ('inventory_items', 'inventory_items_update', 'dffcdf952569812570090c30cdb9324f', '9f39ef39416265c6cda9974d4c372b0e'),
      ('inventory_stock', 'inventory_stock_select', '86f4b0b3bf93082a9fa0ab28c8a90138', '84526b737c1779a78b475274f7c5f030'),
      ('item_price_observations', 'item_price_observations_select', '7ddf30da9a8dd183c01c7c7c0e65890b', 'b6adf46a009944ce529e481585563f1c'),
      ('lot_pick_events', 'lot_pick_events_select', 'eaa7c98299bfaf71db4d116c5de0e4a4', '2a8166f02c9ad8cafe866d1d80ba3d44'),
      ('mfa_recovery_codes', 'mfa_recovery_codes_own', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
      ('notification_preferences', 'notification_preferences_self', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
      ('notifications', 'notifications_select_own', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
      ('notifications', 'notifications_update_own', '81f13f798a0fdf700191a7f6b523c14f', 'fad02a4411809e05448cbc407a72c66a'),
      ('order_submissions', 'order_submissions_insert', 'd7180dd04478ab0ba80c1c116c177c2c', 'c04709d3b3188e4630d3c09de4fc8e27'),
      ('organization_members', 'organization_members_delete', '7097c93b38ab6aa677efce9099817557', '06cc745197c3ac7ca0f4b316f163229f'),
      ('po_import_lines', 'po_import_lines_select', '9f7a8e530a84f2b13dc5d355a734b63d', '496a7b693c4c515bb8ed3e1b1cc37f8c'),
      ('po_imports', 'po_imports_select', 'f7e2ec0dbe11c195fefc9dd069fa7c74', '043a4984e48dc94c6bc602da68956782'),
      ('procedure_comments', 'procedure_comments_delete_own', '7a2c1047f91703a87b1068260ff136fd', 'd30013714c176de12e850a3e802ad8a9'),
      ('procedure_comments', 'procedure_comments_insert', '0491eb9354800123e50da77bd6f11112', '8d707e1e7952a0eb989935bc2e6e6c26'),
      ('procedure_comments', 'procedure_comments_update_own', '8041e016cbc0f6dab05692db7dfe5d75', 'e4405905b6e7cf4f87aae3ce8d49acae'),
      ('purchase_order_items', 'purchase_order_items_delete', '764a5441b1261353a3293cca9326681b', 'cef97dd9dbac9a30a3cc107c5c0746cc'),
      ('purchase_order_items', 'purchase_order_items_insert', 'a1db72913643f8b1107ef4db02eef3a5', '5eb9168e5ef613b7713681940eb7bb82'),
      ('purchase_order_items', 'purchase_order_items_update', '0b372b0a26f977f4d95d6b6d624a7f04', 'a6754a7f22b4f71ea084ca3cb1e3476e'),
      ('purchase_orders', 'purchase_orders_insert', '8e307ba03f5cf301b057a4f914f5f8f7', 'd6b90a62534965899e41048047b72cb5'),
      ('purchase_orders', 'purchase_orders_update', 'ddc276b5520fc5e7f46e8f4cd8de5d0a', 'cfd4e08c9712fad21c95063491e4f8ac'),
      ('push_tokens', 'push_tokens_self', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
      ('putaway_moves', 'putaway_moves_select', '6767e8596308cccf31c9114fbdb03789', '0a839835e68daa325777c2c5d7960d1f'),
      ('receipt_line_lots', 'receipt_line_lots_delete', 'b1470282e707b600d1c2eee01709bf06', 'd035960d8bb97cb7da03ee1b0cd976d6'),
      ('receipt_line_lots', 'receipt_line_lots_insert', 'f568623afa602564e16babc27035ecc2', '81a1389b4167d8b42fa841bc247884f4'),
      ('receipt_line_lots', 'receipt_line_lots_update', '142167b815563dd9cc344a8a1e2f9b28', 'e59b26c2faa586d2b3641b9ac40daade'),
      ('receipt_lines', 'receipt_lines_delete', '1c3d38ff44fc86aa28766e7ec5369daa', 'e23f2b62806badf0de66e42cd1cf93c6'),
      ('receipt_lines', 'receipt_lines_insert', '637b65ae225841d36aacba8a4af6d785', 'b003bd0d60c994010e8e685d509dafac'),
      ('receipt_lines', 'receipt_lines_update', '508c714cc33e73986981a1d708c75d73', '014ab9559b846d1b82ccb17b1f419b02'),
      ('receipts', 'receipts_delete', 'b27e0b1cd7e74da844f9832a027ccc10', '0b2d4b39f9de6d8d4b192c08608f3427'),
      ('receipts', 'receipts_insert', '8bbf38271f4f6cf606d8fb1bfa21016b', 'c8073e47dc900900c0b0167499a1705b'),
      ('receipts', 'receipts_update', '41a8e522a1971da10e7fd0451e4ff2d7', '6c1b7b95aab1ab8e0c6ccbfe110b92bf'),
      ('recurring_po_templates', 'recurring_po_templates_delete', 'c3b6da5b0bf3d430b0e8771ebb6cc1c7', 'd1c67f390e9672bbf6b1a269ca4ff34c'),
      ('recurring_po_templates', 'recurring_po_templates_insert', 'e17029b94ee8e97360a2741aa0d197f7', '66207e6b83fbbe0f84b4e0869e378c9a'),
      ('recurring_po_templates', 'recurring_po_templates_update', '542d38f73e0ff5685f82bc84ad9dcf1d', '2d394159d5f7640f39a9fb32428daea1'),
      ('rental_lines', 'rental_lines_select', 'a2e67b0f3d7746baabf2e4415e91c48c', 'b87ca8c2ad81ceb1d1707283f88b2731'),
      ('rentals', 'rentals_select', 'c6ba3fdcd5a4f75483aec2b341e3e187', 'fa85ae75d9906a53169fbe0e26fac137'),
      ('saved_views', 'saved_views_owner_delete', '2d75c370f5734a428b83ef9e65e07f40', '0492345a91122e08710ff8a8c8311858'),
      ('saved_views', 'saved_views_owner_insert', 'd0ab9c194cb582851b0292fb28a3da6a', '86660279ebeaa6fbb5e55b7eaf3953e0'),
      ('saved_views', 'saved_views_owner_update', '8b0399378f4c3cba1cbddc8cf3e81ecc', 'ae02098f01b20c4780b406a266a4428b'),
      ('saved_views', 'saved_views_visible_to_org_or_owner', '8f9efb8de8586eec094806c619cc9ad6', 'c440a61d3c342ba670a3494278e60779'),
      ('schedule_events', 'schedule_events_delete', 'd83648079bc8884c26608e6ff98d6210', 'a0f357b6a5e8188c340901c6f8de10c0'),
      ('schedule_events', 'schedule_events_insert', '349f9ecce9f7943ad997e9b53a39efae', '4367cb7526a546f8e2691119fd210655'),
      ('schedule_events', 'schedule_events_select', '40c7f9c1d1e105ddb677a53f077d457f', 'bfd1ccff724a14cf50ab6dbbec6bccbe'),
      ('schedule_events', 'schedule_events_update', 'd588418ea8fe9fa6cee8e6804d2f1cb7', 'd5dbbac6ccfc04d2ba9f6aedd9c0b3a7'),
      ('serial_registry', 'serial_registry_delete', 'e8b69590d9c21e36dc8e1f56c38abac6', '15ded8486d0bcf965a33c7543709dfff'),
      ('serial_registry', 'serial_registry_insert', 'ade87da6240b077a3aab0dde5961b7e4', 'df852f25bb09028f894222ddbadb1b26'),
      ('serial_registry', 'serial_registry_update', 'f40f7355ac3300d1263271c585ee8a5c', '6a1529cefdd02d57579a11da9dee1fed'),
      ('stock_operations', 'stock_operations_insert', '35b90ed105f0ac666f514bebdea2236e', '38456c7ba4f32b29d9879556b8f82008'),
      ('tolerance_profiles', 'tolerance_profiles_select', 'baa9354e02d5b45cf6ecadd337e56f35', '75197aa5ba39f68e727c2062fae45038'),
      ('uom_conversions', 'uom_conversions_select', '797878e09d4c842811ecf46ac71bcd05', 'f02d28d4800ac5a2ae5c75ffbe761eff'),
      ('user_category_assignments', 'user_category_assignments_select', '7f26b2c8182660d0a7b77fe4dbbc112d', '51d4aef6102f8c4be61c79f40fa74dc0'),
      ('user_login_devices', 'user_login_devices_select_self', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
      ('user_onboarding', 'user_onboarding_insert', '49086f56da32ba72d32ee7f02acfaeed', '491786f374f3938293c7f860766cee0b'),
      ('user_onboarding', 'user_onboarding_select', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
      ('user_onboarding', 'user_onboarding_update', '0bb80c67d8fa59522413b89ad91cdbe8', 'bf7467104dc53721e8f998aae04faf3e'),
      ('user_profiles', 'user_profiles_select_orgmates', '5339c26d23391851db9591e07b2a4b11', 'dba41760fb98de19616755305ccb34d5'),
      ('user_profiles', 'user_profiles_select_self', 'e7d825d4ed4e887cc8afea2ddd92e976', 'f19a05b12b8001af174c257cd2e00913'),
      ('user_profiles', 'user_profiles_update_self', '1056ea31e422348a9c5f95cdab15c504', 'f8d6e384a695523434e7100a8b58153f'),
      ('user_warehouse_assignments', 'uwa_select_own', '8fb84569540df647b5ee2ea59316d0a2', '74ef26e477ff19da4ecf580a94ccfe1c'),
      ('vendor_item_mappings', 'vim_select', '4249fe95496b261c12f1d929962a017d', 'f4e11abd136f5a5724dd15ea7157f05d'),
      ('warehouse_charters', 'wc_select', '7b05fbe46541f356d8724db4fed3ca2c', '6d138b16f5cf51d67099355b522ff5bd'),
      ('warehouses', 'warehouses_select', '38a27ea82d7c067aab0ee2465c9bf34a', 'e34b13a0a39e899dc58cf7a605c21924')
      ) v(tbl, pname, fp_old, fp_new)
      left join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = v.tbl and c.relkind in ('r', 'p')
      left join pg_policy pol on pol.polrelid = c.oid and pol.polname = v.pname
  loop
    if not r.found then
      v_bad := v_bad || format(' %s.%s is missing;', r.tbl, r.pname);
    elsif r.fp is distinct from r.fp_new then
      v_bad := v_bad || format(' %s.%s is not as intended (%s);', r.tbl, r.pname, r.fp);
    end if;
  end loop;
  perform set_config('search_path', v_sp, true);
  if v_bad <> '' then
    raise exception 'policies_wrap_postcheck:%', v_bad using errcode = '55000', hint = 'policies_wrap_postcheck';
  end if;
end
$post0639$;

reset lock_timeout;
