-- 0508_platform_audit_thumbnail_word.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The platform console's word for "Make missing thumbnails" (docket B31). The
-- console (apps/web server/services/platform/item-thumbnails-backfill.ts)
-- records every press in public.platform_admin_audit BEFORE it reads a photo:
--   item_thumbnails_made  one batch of item photos without a thumbnail:
--                         target the organization chosen (null for every
--                         organization), detail {dryRun, organizationId,
--                         limit, afterId, rowCount, rowIds}
-- Until this file is live the console's audit insert is refused by the check,
-- so every press stops with "nothing was done". Nothing else changes.
--
-- WHAT IT CHANGES: platform_admin_audit_action_check is dropped and added
-- again with every value it accepted (the thirty-six 0485 left, read back and
-- pinned by the preflight) plus the one above. No row, grant, policy, table,
-- function or trigger changes. Every existing row passes the new check (it is
-- a superset).
--
-- LOCKS: one NOWAIT prelude takes public.platform_admin_audit ACCESS
-- EXCLUSIVE before any change (40 attempts, 50 to 150 ms apart, holding
-- nothing between; 55P03 after about 4 to 5 s behind an open reader or
-- writer, nothing applied, then run again). The add validates every row
-- under that lock: one sequential scan of platform_admin_audit (a small
-- table: one row per console action). Beyond it only the preflight's ACCESS
-- SHARE on pg_constraint and its indexes, and the new constraint's own
-- object lock; no other table, nothing in auth.
--
-- ROLLBACK (run in a quiet minute; only while no row carries the word, or
-- after deleting those rows, which the append-only trail should not lose):
--   begin;
--   lock table only public.platform_admin_audit in access exclusive mode nowait;
--   alter table public.platform_admin_audit drop constraint platform_admin_audit_action_check;
--   alter table public.platform_admin_audit add constraint platform_admin_audit_action_check
--     check (action in ('viewed_org', 'acted_as_start', 'acted_as_end', 'billing_changed',
--       'password_reset_sent', 'org_provisioned', 'ticket_updated', 'deletion_passphrase_set',
--       'org_deleted', 'user_disabled', 'user_reenabled', 'permission_exception_changed',
--       'passkeys_switched', 'org_passkeys_switched', 'user_sessions_ended',
--       'user_password_reset_forced', 'api_key_paused', 'api_key_released',
--       'api_key_revoked_by_platform', 'org_mfa_required', 'org_mfa_requirement_restored',
--       'org_form_closed', 'org_form_reopened', 'user_sign_in_method_removed',
--       'org_webhooks_paused', 'org_webhooks_released', 'org_signed_out', 'org_locked_down',
--       'org_lockdown_released', 'member_notified', 'limiter_family_tightened',
--       'limiter_family_restored', 'held_file_released', 'held_file_removed',
--       'automatic_response_changed', 'automatic_response_undone'));
--   delete from supabase_migrations.schema_migrations where version = '0508';
--   commit;
-- An older web build never writes the word, so a rollback needs no app
-- rollback; the console's press then stops with "nothing was done" again.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $preflight$
declare
  v_bad text := '';
begin
  if pg_catalog.to_regclass('public.platform_admin_audit') is null then
    v_bad := v_bad || ' public.platform_admin_audit is missing;';
  -- The check as 0485 left it, by its definition's md5 (0475's test pinned
  -- the same value until this file).
  elsif (select pg_catalog.md5(pg_catalog.pg_get_constraintdef(c.oid)) from pg_catalog.pg_constraint c
          where c.conrelid = 'public.platform_admin_audit'::regclass
            and c.conname = 'platform_admin_audit_action_check')
        is distinct from '874599037d7d19ef6accd69ab77196c6' then
    v_bad := v_bad || ' platform_admin_audit_action_check drifted (or this file already ran);';
  end if;
  if v_bad <> '' then
    raise exception 'platform_audit_thumbnail_word_preflight: %', v_bad
      using errcode = '55000', hint = 'platform_audit_thumbnail_word_preflight';
  end if;
end
$preflight$;

-- ═══ 1. The lock prelude ═══════════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, as 0373 found); the lock lasts until the batch
-- commits.
do $lock_words$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.platform_admin_audit in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_catalog.pg_sleep(0.05 + pg_catalog.random() * 0.1);
  end loop;
end $lock_words$;

-- ═══ 2. The vocabulary ═════════════════════════════════════════════════════
-- The re-add MUST restate every accepted value (0308's warning).
alter table public.platform_admin_audit
  drop constraint platform_admin_audit_action_check;
alter table public.platform_admin_audit
  add constraint platform_admin_audit_action_check
  check (action in (
    'viewed_org', 'acted_as_start', 'acted_as_end',
    'billing_changed', 'password_reset_sent',
    'org_provisioned', 'ticket_updated',
    'deletion_passphrase_set', 'org_deleted',
    'user_disabled', 'user_reenabled',
    'permission_exception_changed',
    'passkeys_switched', 'org_passkeys_switched',
    -- S5-R2b
    'user_sessions_ended', 'user_password_reset_forced',
    'api_key_paused', 'api_key_released', 'api_key_revoked_by_platform',
    'org_mfa_required', 'org_mfa_requirement_restored',
    -- S5-R2c
    'org_form_closed', 'org_form_reopened',
    'user_sign_in_method_removed',
    'org_webhooks_paused', 'org_webhooks_released',
    'org_signed_out',
    'org_locked_down', 'org_lockdown_released',
    'member_notified',
    -- T13, after S5-R3b
    'limiter_family_tightened', 'limiter_family_restored',
    -- the held files' presses (0483)
    'held_file_released', 'held_file_removed',
    -- automatic response's presses (0484)
    'automatic_response_changed', 'automatic_response_undone',
    -- Make missing thumbnails (B31)
    'item_thumbnails_made'
  ));
