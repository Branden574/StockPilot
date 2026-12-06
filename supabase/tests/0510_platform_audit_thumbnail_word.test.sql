-- supabase/tests/0510_platform_audit_thumbnail_word.test.sql
-- pgTAP proof for migration 0510: platform_admin_audit's action check accepts
-- the console's "Make missing thumbnails" word (item_thumbnails_made) and
-- every word it accepted before, and nothing else, and it is validated; the
-- table's posture (row security on, no policy) is unchanged.
-- Clock-independent; made-up ids.
--
-- The inserts name a real fixture actor (an auth.users row), as 0476's test
-- does: since 0393 a null actor that is not stamped deleted is refused by
-- another check with the same SQLSTATE (23514), so the refusals below match
-- the action check's own message.
begin;
select plan(8);

insert into auth.users (id, email, raw_user_meta_data) values
  ('b0510000-0000-4000-8000-0000000000d1', 'actor@ad510.test', '{}'::jsonb) on conflict (id) do nothing;

select is(
  (select string_agg(m[1], ',' order by m[1])
     from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') as m
    where c.conrelid = 'public.platform_admin_audit'::regclass and c.conname = 'platform_admin_audit_action_check'),
  'acted_as_end,acted_as_start,api_key_paused,api_key_released,api_key_revoked_by_platform,'
  'automatic_response_changed,automatic_response_undone,billing_changed,deletion_passphrase_set,'
  'held_file_released,held_file_removed,item_thumbnails_made,limiter_family_restored,limiter_family_tightened,member_notified,'
  'org_deleted,org_form_closed,org_form_reopened,'
  'org_lockdown_released,org_locked_down,org_mfa_required,org_mfa_requirement_restored,org_passkeys_switched,'
  'org_provisioned,org_signed_out,org_webhooks_paused,org_webhooks_released,passkeys_switched,'
  'password_reset_sent,permission_exception_changed,ticket_updated,user_disabled,user_password_reset_forced,'
  'user_reenabled,user_sessions_ended,user_sign_in_method_removed,viewed_org',
  '0510/1: the check accepts the thirty-six words 0485 left plus item_thumbnails_made, and nothing else');

select lives_ok(
  $$insert into public.platform_admin_audit (actor_user_id, actor_email, action, target_organization_id, detail)
    values ('b0510000-0000-4000-8000-0000000000d1', 'actor@ad510.test', 'item_thumbnails_made', null,
            '{"dryRun":true,"organizationId":null,"limit":40,"afterId":null,"rowCount":0,"rowIds":[]}'::jsonb)$$,
  '0510/2: a thumbnail run can be recorded');

select lives_ok(
  $$insert into public.platform_admin_audit (actor_user_id, actor_email, action, detail)
    values ('b0510000-0000-4000-8000-0000000000d1', 'actor@ad510.test', 'held_file_removed', '{}'::jsonb)$$,
  '0510/3: a word 0485 added can still be recorded');

select throws_ok(
  $$insert into public.platform_admin_audit (actor_user_id, actor_email, action, detail)
    values ('b0510000-0000-4000-8000-0000000000d1', 'actor@ad510.test', 'item_thumbnail_made', '{}'::jsonb)$$,
  '23514',
  'new row for relation "platform_admin_audit" violates check constraint "platform_admin_audit_action_check"',
  '0510/4: a near miss of the new word is refused, by the action check');

select throws_ok(
  $$insert into public.platform_admin_audit (actor_user_id, actor_email, action, detail)
    values ('b0510000-0000-4000-8000-0000000000d1', 'actor@ad510.test', 'Item_thumbnails_made', '{}'::jsonb)$$,
  '23514',
  'new row for relation "platform_admin_audit" violates check constraint "platform_admin_audit_action_check"',
  '0510/5: the word in another case is refused, by the action check');

-- The posture of the table is unchanged: row security on, no policy.
select ok(
  (select relrowsecurity from pg_class where oid = 'public.platform_admin_audit'::regclass),
  '0510/6: row security stays on');
select is(
  (select count(*)::int from pg_policy where polrelid = 'public.platform_admin_audit'::regclass),
  0,
  '0510/7: no policy on platform_admin_audit (service role only)');
select ok(
  (select c.convalidated from pg_constraint c
    where c.conrelid = 'public.platform_admin_audit'::regclass and c.conname = 'platform_admin_audit_action_check'),
  '0510/8: the check is validated (every existing row was read against it)');

select * from finish();
rollback;
