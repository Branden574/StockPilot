-- supabase/tests/0639_policies_evaluate_the_caller_once.test.sql
-- pgTAP proof for migration 0639 (a performance change: 76 row level security policies on 41 tables look the
-- caller up once per statement). Every line states what the database holds with the migration applied. Made-up
-- data only: nothing here reads or writes a row; begin/rollback.
--
-- P. For each of the 76 policies: it exists, has the command, kind and roles it had, no USING or WITH CHECK
--    expression calls auth.uid(), auth.jwt(), auth.role(), auth.email() or current_setting() outside a scalar
--    sub-select, its stored text with every wrapped call put back as a direct call is, byte for byte, the text it
--    had before with its calls put back the same way (so nothing but the wrapping changed), and its fingerprint is
--    the pinned after value.
-- C. The set: 76 policies, 41 tables, no duplicate name, all present, all as pinned; the migration is
--    recorded under its own name.
begin;

select plan(82);

-- The pinned list: table, policy, command, kind, roles, fingerprint of the text with the wrapped calls put back (the text before
-- the migration, calls made direct), fingerprint after.
create temp table exp_policy (tbl text, pol text, cmd text, permissive text, roles text, fp_norm text, fp_new text) on commit drop;
insert into exp_policy values
  ('ai_chat_messages', 'ai_chat_messages_delete', 'd', 'true', 'authenticated', '108889b2ed67b49a3fa17cd87aaa24fa', 'dc52bfb17df7050d02de312571cf0fb7'),
  ('ai_chat_messages', 'ai_chat_messages_insert', 'a', 'true', 'authenticated', '804801fa7b493fd0bf74627b5a74e8c6', '750e85e2e58de76494661c138369867b'),
  ('ai_chat_messages', 'ai_chat_messages_select', 'r', 'true', 'authenticated', '1ce27f80d6c0e72cd242329fe4635489', 'a63e380ddc6074db4a271499f179924f'),
  ('ai_chat_sessions', 'ai_chat_sessions_delete', 'd', 'true', 'authenticated', '9fa3e41673002c9ce21e8264f48618b4', '78324ff57af5f78dd1d484e4d5852310'),
  ('ai_chat_sessions', 'ai_chat_sessions_insert', 'a', 'true', 'authenticated', '05a1da1b75c0c7e3add88ef63f1b2318', '893ebbf05ccae3d38e48c67637ca083f'),
  ('ai_chat_sessions', 'ai_chat_sessions_select', 'r', 'true', 'authenticated', '4890e9623576a8f012075416d93d03fe', '17431d9a817926417c6ab809071d58b0'),
  ('ai_chat_sessions', 'ai_chat_sessions_update', 'w', 'true', 'authenticated', '7ffb4611d42d520c8eacd09f18eb4d3d', '8efa5ed47ceb228672565ba09646f049'),
  ('approvals', 'approvals_select', 'r', 'true', 'public', '46e6885062ea40d32945934888845a24', '3928c20af28dc6c5acff3a5e4c8b564f'),
  ('bins', 'bins_delete', 'd', 'true', 'authenticated', '2aa1fb9398c0490633482ad6f9f8d950', '2811e122c7edab2e90031ada3e24f79a'),
  ('bins', 'bins_insert', 'a', 'true', 'authenticated', '25881d57f2537af873bbdfcad11130e0', 'd600a2587e7d250251702cd4057fbb17'),
  ('bins', 'bins_select', 'r', 'true', 'public', 'c7f5c1ad45f4297b9d1c30e4ce8cd986', '7ecc815ddca2eafed82c311cb067f474'),
  ('bins', 'bins_update', 'w', 'true', 'authenticated', 'ae36351e3971be1f8d4c217bd99101ca', '46ecd87ac70d67a9fe2393817f53a584'),
  ('delivery_locations', 'delivery_locations_select', 'r', 'true', 'public', '77b2ae86b8d300275329d5c87ae261bb', 'e63d0293216d60592cbae32e4d575fea'),
  ('inventory_items', 'inventory_items_insert', 'a', 'true', 'authenticated', 'ba780040e1e742e0fe106e702a2948b9', 'c802c8fab1c05dff94a12cafeb260ebe'),
  ('inventory_items', 'inventory_items_update', 'w', 'true', 'authenticated', 'dffcdf952569812570090c30cdb9324f', '9f39ef39416265c6cda9974d4c372b0e'),
  ('inventory_stock', 'inventory_stock_select', 'r', 'true', 'public', '86f4b0b3bf93082a9fa0ab28c8a90138', '84526b737c1779a78b475274f7c5f030'),
  ('item_price_observations', 'item_price_observations_select', 'r', 'true', 'public', '7ddf30da9a8dd183c01c7c7c0e65890b', 'b6adf46a009944ce529e481585563f1c'),
  ('lot_pick_events', 'lot_pick_events_select', 'r', 'true', 'public', 'eaa7c98299bfaf71db4d116c5de0e4a4', '2a8166f02c9ad8cafe866d1d80ba3d44'),
  ('mfa_recovery_codes', 'mfa_recovery_codes_own', 'r', 'true', 'public', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
  ('notification_preferences', 'notification_preferences_self', '*', 'true', 'authenticated', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
  ('notifications', 'notifications_select_own', 'r', 'true', 'authenticated', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
  ('notifications', 'notifications_update_own', 'w', 'true', 'authenticated', '81f13f798a0fdf700191a7f6b523c14f', 'fad02a4411809e05448cbc407a72c66a'),
  ('order_submissions', 'order_submissions_insert', 'a', 'true', 'authenticated', 'dbe42d79b1ec74c741e4bdcd99b81de1', 'c04709d3b3188e4630d3c09de4fc8e27'),
  ('organization_members', 'organization_members_delete', 'd', 'true', 'authenticated', '7097c93b38ab6aa677efce9099817557', '06cc745197c3ac7ca0f4b316f163229f'),
  ('po_import_lines', 'po_import_lines_select', 'r', 'true', 'public', '9f7a8e530a84f2b13dc5d355a734b63d', '496a7b693c4c515bb8ed3e1b1cc37f8c'),
  ('po_imports', 'po_imports_select', 'r', 'true', 'public', 'f7e2ec0dbe11c195fefc9dd069fa7c74', '043a4984e48dc94c6bc602da68956782'),
  ('procedure_comments', 'procedure_comments_delete_own', 'd', 'true', 'authenticated', '7a2c1047f91703a87b1068260ff136fd', 'd30013714c176de12e850a3e802ad8a9'),
  ('procedure_comments', 'procedure_comments_insert', 'a', 'true', 'authenticated', '0491eb9354800123e50da77bd6f11112', '8d707e1e7952a0eb989935bc2e6e6c26'),
  ('procedure_comments', 'procedure_comments_update_own', 'w', 'true', 'authenticated', '8041e016cbc0f6dab05692db7dfe5d75', 'e4405905b6e7cf4f87aae3ce8d49acae'),
  ('purchase_order_items', 'purchase_order_items_delete', 'd', 'true', 'authenticated', '764a5441b1261353a3293cca9326681b', 'cef97dd9dbac9a30a3cc107c5c0746cc'),
  ('purchase_order_items', 'purchase_order_items_insert', 'a', 'true', 'authenticated', 'a1db72913643f8b1107ef4db02eef3a5', '5eb9168e5ef613b7713681940eb7bb82'),
  ('purchase_order_items', 'purchase_order_items_update', 'w', 'true', 'authenticated', '0b372b0a26f977f4d95d6b6d624a7f04', 'a6754a7f22b4f71ea084ca3cb1e3476e'),
  ('purchase_orders', 'purchase_orders_insert', 'a', 'true', 'authenticated', '8e307ba03f5cf301b057a4f914f5f8f7', 'd6b90a62534965899e41048047b72cb5'),
  ('purchase_orders', 'purchase_orders_update', 'w', 'true', 'authenticated', 'ddc276b5520fc5e7f46e8f4cd8de5d0a', 'cfd4e08c9712fad21c95063491e4f8ac'),
  ('push_tokens', 'push_tokens_self', '*', 'true', 'authenticated', '73d6409d2a2229a24921d80ab574e959', 'ca7ac8b67b2a7dc970fd45d067794e42'),
  ('putaway_moves', 'putaway_moves_select', 'r', 'true', 'public', '6767e8596308cccf31c9114fbdb03789', '0a839835e68daa325777c2c5d7960d1f'),
  ('receipt_line_lots', 'receipt_line_lots_delete', 'd', 'true', 'authenticated', 'b1470282e707b600d1c2eee01709bf06', 'd035960d8bb97cb7da03ee1b0cd976d6'),
  ('receipt_line_lots', 'receipt_line_lots_insert', 'a', 'true', 'authenticated', 'f568623afa602564e16babc27035ecc2', '81a1389b4167d8b42fa841bc247884f4'),
  ('receipt_line_lots', 'receipt_line_lots_update', 'w', 'true', 'authenticated', '142167b815563dd9cc344a8a1e2f9b28', 'e59b26c2faa586d2b3641b9ac40daade'),
  ('receipt_lines', 'receipt_lines_delete', 'd', 'true', 'authenticated', '1c3d38ff44fc86aa28766e7ec5369daa', 'e23f2b62806badf0de66e42cd1cf93c6'),
  ('receipt_lines', 'receipt_lines_insert', 'a', 'true', 'authenticated', '637b65ae225841d36aacba8a4af6d785', 'b003bd0d60c994010e8e685d509dafac'),
  ('receipt_lines', 'receipt_lines_update', 'w', 'true', 'authenticated', '508c714cc33e73986981a1d708c75d73', '014ab9559b846d1b82ccb17b1f419b02'),
  ('receipts', 'receipts_delete', 'd', 'true', 'authenticated', 'b27e0b1cd7e74da844f9832a027ccc10', '0b2d4b39f9de6d8d4b192c08608f3427'),
  ('receipts', 'receipts_insert', 'a', 'true', 'authenticated', '8bbf38271f4f6cf606d8fb1bfa21016b', 'c8073e47dc900900c0b0167499a1705b'),
  ('receipts', 'receipts_update', 'w', 'true', 'authenticated', '41a8e522a1971da10e7fd0451e4ff2d7', '6c1b7b95aab1ab8e0c6ccbfe110b92bf'),
  ('recurring_po_templates', 'recurring_po_templates_delete', 'd', 'true', 'authenticated', 'c3b6da5b0bf3d430b0e8771ebb6cc1c7', 'd1c67f390e9672bbf6b1a269ca4ff34c'),
  ('recurring_po_templates', 'recurring_po_templates_insert', 'a', 'true', 'authenticated', 'e17029b94ee8e97360a2741aa0d197f7', '66207e6b83fbbe0f84b4e0869e378c9a'),
  ('recurring_po_templates', 'recurring_po_templates_update', 'w', 'true', 'authenticated', '542d38f73e0ff5685f82bc84ad9dcf1d', '2d394159d5f7640f39a9fb32428daea1'),
  ('rental_lines', 'rental_lines_select', 'r', 'true', 'authenticated', 'a2e67b0f3d7746baabf2e4415e91c48c', 'b87ca8c2ad81ceb1d1707283f88b2731'),
  ('rentals', 'rentals_select', 'r', 'true', 'authenticated', 'c6ba3fdcd5a4f75483aec2b341e3e187', 'fa85ae75d9906a53169fbe0e26fac137'),
  ('saved_views', 'saved_views_owner_delete', 'd', 'true', 'public', '2d75c370f5734a428b83ef9e65e07f40', '0492345a91122e08710ff8a8c8311858'),
  ('saved_views', 'saved_views_owner_insert', 'a', 'true', 'public', 'd0ab9c194cb582851b0292fb28a3da6a', '86660279ebeaa6fbb5e55b7eaf3953e0'),
  ('saved_views', 'saved_views_owner_update', 'w', 'true', 'public', '8b0399378f4c3cba1cbddc8cf3e81ecc', 'ae02098f01b20c4780b406a266a4428b'),
  ('saved_views', 'saved_views_visible_to_org_or_owner', 'r', 'true', 'public', '8f9efb8de8586eec094806c619cc9ad6', 'c440a61d3c342ba670a3494278e60779'),
  ('schedule_events', 'schedule_events_delete', 'd', 'true', 'authenticated', 'd83648079bc8884c26608e6ff98d6210', 'a0f357b6a5e8188c340901c6f8de10c0'),
  ('schedule_events', 'schedule_events_insert', 'a', 'true', 'authenticated', '349f9ecce9f7943ad997e9b53a39efae', '4367cb7526a546f8e2691119fd210655'),
  ('schedule_events', 'schedule_events_select', 'r', 'true', 'authenticated', '40c7f9c1d1e105ddb677a53f077d457f', 'bfd1ccff724a14cf50ab6dbbec6bccbe'),
  ('schedule_events', 'schedule_events_update', 'w', 'true', 'authenticated', 'd588418ea8fe9fa6cee8e6804d2f1cb7', 'd5dbbac6ccfc04d2ba9f6aedd9c0b3a7'),
  ('serial_registry', 'serial_registry_delete', 'd', 'true', 'authenticated', 'e8b69590d9c21e36dc8e1f56c38abac6', '15ded8486d0bcf965a33c7543709dfff'),
  ('serial_registry', 'serial_registry_insert', 'a', 'true', 'authenticated', 'ade87da6240b077a3aab0dde5961b7e4', 'df852f25bb09028f894222ddbadb1b26'),
  ('serial_registry', 'serial_registry_update', 'w', 'true', 'authenticated', 'f40f7355ac3300d1263271c585ee8a5c', '6a1529cefdd02d57579a11da9dee1fed'),
  ('stock_operations', 'stock_operations_insert', 'a', 'true', 'authenticated', '595b1e4a2f504da7ed3610f319a2fd3d', '38456c7ba4f32b29d9879556b8f82008'),
  ('tolerance_profiles', 'tolerance_profiles_select', 'r', 'true', 'public', 'baa9354e02d5b45cf6ecadd337e56f35', '75197aa5ba39f68e727c2062fae45038'),
  ('uom_conversions', 'uom_conversions_select', 'r', 'true', 'public', '797878e09d4c842811ecf46ac71bcd05', 'f02d28d4800ac5a2ae5c75ffbe761eff'),
  ('user_category_assignments', 'user_category_assignments_select', 'r', 'true', 'authenticated', '7f26b2c8182660d0a7b77fe4dbbc112d', '51d4aef6102f8c4be61c79f40fa74dc0'),
  ('user_login_devices', 'user_login_devices_select_self', 'r', 'true', 'authenticated', '023d7f08370476e8c88d8d176a1b28f3', 'd1285684561011e41b6941ce0de6b83f'),
  ('user_onboarding', 'user_onboarding_insert', 'a', 'true', 'public', '49086f56da32ba72d32ee7f02acfaeed', '491786f374f3938293c7f860766cee0b'),
  ('user_onboarding', 'user_onboarding_select', 'r', 'true', 'public', '9c57e4ed0a3b9d304ab1590463753581', '3e0f28e27b4f8409332ac14b60de8040'),
  ('user_onboarding', 'user_onboarding_update', 'w', 'true', 'public', '0bb80c67d8fa59522413b89ad91cdbe8', 'bf7467104dc53721e8f998aae04faf3e'),
  ('user_profiles', 'user_profiles_select_orgmates', 'r', 'true', 'authenticated', '5339c26d23391851db9591e07b2a4b11', 'dba41760fb98de19616755305ccb34d5'),
  ('user_profiles', 'user_profiles_select_self', 'r', 'true', 'authenticated', 'e7d825d4ed4e887cc8afea2ddd92e976', 'f19a05b12b8001af174c257cd2e00913'),
  ('user_profiles', 'user_profiles_update_self', 'w', 'true', 'authenticated', '1056ea31e422348a9c5f95cdab15c504', 'f8d6e384a695523434e7100a8b58153f'),
  ('user_warehouse_assignments', 'uwa_select_own', 'r', 'true', 'authenticated', '8fb84569540df647b5ee2ea59316d0a2', '74ef26e477ff19da4ecf580a94ccfe1c'),
  ('vendor_item_mappings', 'vim_select', 'r', 'true', 'public', '4249fe95496b261c12f1d929962a017d', 'f4e11abd136f5a5724dd15ea7157f05d'),
  ('warehouse_charters', 'wc_select', 'r', 'true', 'public', '7b05fbe46541f356d8724db4fed3ca2c', '6d138b16f5cf51d67099355b522ff5bd'),
  ('warehouses', 'warehouses_select', 'r', 'true', 'authenticated', '38a27ea82d7c067aab0ee2465c9bf34a', 'e34b13a0a39e899dc58cf7a605c21924');

-- The stored policies as the catalog deparses them with an empty search_path.
create function pg_temp.stored(p_tbl text, p_pol text) returns table (cmd text, permissive text, roles text, using_expr text, check_expr text)
language plpgsql as $$
declare v_sp text := current_setting('search_path');
begin
  perform set_config('search_path', '', true);
  return query
    select pol.polcmd::text, pol.polpermissive::text,
           coalesce((select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by x) from unnest(pol.polroles) x), ''),
           pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid)
      from pg_policy pol join pg_class c on c.oid = pol.polrelid
     where c.relnamespace = 'public'::regnamespace and c.relname = p_tbl and pol.polname = p_pol;
  perform set_config('search_path', v_sp, true);
end $$;

-- The text with every wrapped call turned back into the direct call (the form before the migration).
create function pg_temp.unwrapped(p text) returns text language sql immutable as $$
  select regexp_replace(regexp_replace(p,
    '\( SELECT (auth\.(?:uid|jwt|role|email)\(\)) AS \w+\)', '\1', 'g'),
    '\( SELECT (current_setting\(''[^'']*''::text(?:, (?:true|false))?\)) AS current_setting\)', '\1', 'g')
$$;
-- A text with the wrapped calls taken out, for the "no bare call left" test.
create function pg_temp.bare_left(p text) returns boolean language sql immutable as $$
  select coalesce(regexp_replace(regexp_replace(p,
    '\( SELECT auth\.(?:uid|jwt|role|email)\(\) AS \w+\)', '', 'g'),
    '\( SELECT current_setting\(''[^'']*''::text(?:, (?:true|false))?\) AS \w+\)', '', 'g')
    ~* '(auth\.(uid|jwt|role|email)\(\)|current_setting\()', false)
$$;

-- One policy: present once, command, kind and roles as pinned, no bare call, and the unwrapped text has the pinned
-- normalised fingerprint (so the only change is the wrapping), and the stored text has the pinned after fingerprint.
create function pg_temp.policy_ok(p_tbl text, p_pol text) returns boolean language plpgsql as $$
declare
  e record; s record; v_n int; v_old text; v_new text;
begin
  select * into e from exp_policy where tbl = p_tbl and pol = p_pol;
  select count(*) into v_n from pg_temp.stored(p_tbl, p_pol);
  if v_n <> 1 then return false; end if;
  select * into s from pg_temp.stored(p_tbl, p_pol);
  if s.cmd <> e.cmd or s.permissive <> e.permissive or s.roles <> e.roles then return false; end if;
  if pg_temp.bare_left(s.using_expr) or pg_temp.bare_left(s.check_expr) then return false; end if;
  v_new := md5(s.cmd || '|' || s.permissive || '|' || s.roles || '|' || coalesce(s.using_expr, '-') || '|' || coalesce(s.check_expr, '-'));
  v_old := md5(s.cmd || '|' || s.permissive || '|' || s.roles || '|' || coalesce(pg_temp.unwrapped(s.using_expr), '-') || '|' || coalesce(pg_temp.unwrapped(s.check_expr), '-'));
  return v_new = e.fp_new and v_old = e.fp_norm;
end $$;

-- ══ P. Each policy ═══════════════════════════════════════════════════════
select ok(pg_temp.policy_ok('ai_chat_messages', 'ai_chat_messages_delete'), 'ai_chat_messages.ai_chat_messages_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_messages', 'ai_chat_messages_insert'), 'ai_chat_messages.ai_chat_messages_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_messages', 'ai_chat_messages_select'), 'ai_chat_messages.ai_chat_messages_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_sessions', 'ai_chat_sessions_delete'), 'ai_chat_sessions.ai_chat_sessions_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_sessions', 'ai_chat_sessions_insert'), 'ai_chat_sessions.ai_chat_sessions_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_sessions', 'ai_chat_sessions_select'), 'ai_chat_sessions.ai_chat_sessions_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('ai_chat_sessions', 'ai_chat_sessions_update'), 'ai_chat_sessions.ai_chat_sessions_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('approvals', 'approvals_select'), 'approvals.approvals_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('bins', 'bins_delete'), 'bins.bins_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('bins', 'bins_insert'), 'bins.bins_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('bins', 'bins_select'), 'bins.bins_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('bins', 'bins_update'), 'bins.bins_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('delivery_locations', 'delivery_locations_select'), 'delivery_locations.delivery_locations_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('inventory_items', 'inventory_items_insert'), 'inventory_items.inventory_items_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('inventory_items', 'inventory_items_update'), 'inventory_items.inventory_items_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('inventory_stock', 'inventory_stock_select'), 'inventory_stock.inventory_stock_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('item_price_observations', 'item_price_observations_select'), 'item_price_observations.item_price_observations_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('lot_pick_events', 'lot_pick_events_select'), 'lot_pick_events.lot_pick_events_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('mfa_recovery_codes', 'mfa_recovery_codes_own'), 'mfa_recovery_codes.mfa_recovery_codes_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('notification_preferences', 'notification_preferences_self'), 'notification_preferences.notification_preferences_self: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('notifications', 'notifications_select_own'), 'notifications.notifications_select_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('notifications', 'notifications_update_own'), 'notifications.notifications_update_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('order_submissions', 'order_submissions_insert'), 'order_submissions.order_submissions_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('organization_members', 'organization_members_delete'), 'organization_members.organization_members_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('po_import_lines', 'po_import_lines_select'), 'po_import_lines.po_import_lines_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('po_imports', 'po_imports_select'), 'po_imports.po_imports_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('procedure_comments', 'procedure_comments_delete_own'), 'procedure_comments.procedure_comments_delete_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('procedure_comments', 'procedure_comments_insert'), 'procedure_comments.procedure_comments_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('procedure_comments', 'procedure_comments_update_own'), 'procedure_comments.procedure_comments_update_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('purchase_order_items', 'purchase_order_items_delete'), 'purchase_order_items.purchase_order_items_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('purchase_order_items', 'purchase_order_items_insert'), 'purchase_order_items.purchase_order_items_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('purchase_order_items', 'purchase_order_items_update'), 'purchase_order_items.purchase_order_items_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('purchase_orders', 'purchase_orders_insert'), 'purchase_orders.purchase_orders_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('purchase_orders', 'purchase_orders_update'), 'purchase_orders.purchase_orders_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('push_tokens', 'push_tokens_self'), 'push_tokens.push_tokens_self: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('putaway_moves', 'putaway_moves_select'), 'putaway_moves.putaway_moves_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_line_lots', 'receipt_line_lots_delete'), 'receipt_line_lots.receipt_line_lots_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_line_lots', 'receipt_line_lots_insert'), 'receipt_line_lots.receipt_line_lots_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_line_lots', 'receipt_line_lots_update'), 'receipt_line_lots.receipt_line_lots_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_lines', 'receipt_lines_delete'), 'receipt_lines.receipt_lines_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_lines', 'receipt_lines_insert'), 'receipt_lines.receipt_lines_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipt_lines', 'receipt_lines_update'), 'receipt_lines.receipt_lines_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipts', 'receipts_delete'), 'receipts.receipts_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipts', 'receipts_insert'), 'receipts.receipts_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('receipts', 'receipts_update'), 'receipts.receipts_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('recurring_po_templates', 'recurring_po_templates_delete'), 'recurring_po_templates.recurring_po_templates_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('recurring_po_templates', 'recurring_po_templates_insert'), 'recurring_po_templates.recurring_po_templates_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('recurring_po_templates', 'recurring_po_templates_update'), 'recurring_po_templates.recurring_po_templates_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('rental_lines', 'rental_lines_select'), 'rental_lines.rental_lines_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('rentals', 'rentals_select'), 'rentals.rentals_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('saved_views', 'saved_views_owner_delete'), 'saved_views.saved_views_owner_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('saved_views', 'saved_views_owner_insert'), 'saved_views.saved_views_owner_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('saved_views', 'saved_views_owner_update'), 'saved_views.saved_views_owner_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('saved_views', 'saved_views_visible_to_org_or_owner'), 'saved_views.saved_views_visible_to_org_or_owner: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('schedule_events', 'schedule_events_delete'), 'schedule_events.schedule_events_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('schedule_events', 'schedule_events_insert'), 'schedule_events.schedule_events_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('schedule_events', 'schedule_events_select'), 'schedule_events.schedule_events_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('schedule_events', 'schedule_events_update'), 'schedule_events.schedule_events_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('serial_registry', 'serial_registry_delete'), 'serial_registry.serial_registry_delete: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('serial_registry', 'serial_registry_insert'), 'serial_registry.serial_registry_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('serial_registry', 'serial_registry_update'), 'serial_registry.serial_registry_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('stock_operations', 'stock_operations_insert'), 'stock_operations.stock_operations_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('tolerance_profiles', 'tolerance_profiles_select'), 'tolerance_profiles.tolerance_profiles_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('uom_conversions', 'uom_conversions_select'), 'uom_conversions.uom_conversions_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_category_assignments', 'user_category_assignments_select'), 'user_category_assignments.user_category_assignments_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_login_devices', 'user_login_devices_select_self'), 'user_login_devices.user_login_devices_select_self: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_onboarding', 'user_onboarding_insert'), 'user_onboarding.user_onboarding_insert: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_onboarding', 'user_onboarding_select'), 'user_onboarding.user_onboarding_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_onboarding', 'user_onboarding_update'), 'user_onboarding.user_onboarding_update: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_profiles', 'user_profiles_select_orgmates'), 'user_profiles.user_profiles_select_orgmates: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_profiles', 'user_profiles_select_self'), 'user_profiles.user_profiles_select_self: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_profiles', 'user_profiles_update_self'), 'user_profiles.user_profiles_update_self: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('user_warehouse_assignments', 'uwa_select_own'), 'user_warehouse_assignments.uwa_select_own: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('vendor_item_mappings', 'vim_select'), 'vendor_item_mappings.vim_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('warehouse_charters', 'wc_select'), 'warehouse_charters.wc_select: no bare call, same command, kind and roles, and nothing else changed');
select ok(pg_temp.policy_ok('warehouses', 'warehouses_select'), 'warehouses.warehouses_select: no bare call, same command, kind and roles, and nothing else changed');

-- ══ C. The set ═══════════════════════════════════════════════════════════
select is((select count(*)::int from exp_policy), 76, 'C1 the list holds 76 policies');
select is((select count(distinct tbl)::int from exp_policy), 41, 'C2 on 41 tables');
select is((select count(*)::int from (select tbl, pol from exp_policy group by 1, 2 having count(*) > 1) d), 0, 'C3 no policy is listed twice');
select is((select count(*)::int from exp_policy e join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = e.tbl
             join pg_policy pol on pol.polrelid = c.oid and pol.polname = e.pol), 76, 'C4 every listed policy exists');
select is((select count(*)::int from exp_policy e where pg_temp.policy_ok(e.tbl, e.pol)), 76, 'C5 every listed policy is as pinned');

select ok(exists (select 1 from supabase_migrations.schema_migrations where name = 'policies_evaluate_the_caller_once'),
  'C6 the migration is recorded under its own name');

select * from finish();
rollback;
