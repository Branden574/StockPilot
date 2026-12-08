-- 0528_missed_export_event_requeue.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- An export event that could not be recorded is remembered and recorded
-- later, once, for up to 24 hours (docket B85, the last part).
--
-- WHY
--   The web app records each connector export event (the queue the drain
--   sends to QuickBooks, Sage Intacct and Zendesk) through its service
--   client, right after the action that causes it. When that one write fails
--   (the service key is refused, the request is cut), the failure is
--   reported and the event is never written: the drain only reads events
--   that exist, so that export is lost.
--
-- WHAT IT ADDS (one new table, three new functions; no stored row of any
-- existing table is written, changed or deleted; nothing is backfilled; no
-- trigger is created on any table)
--   public.missed_export_events, one row per missed event:
--     organization_id, topic, aggregate_id   which event (never its payload);
--     missed_at     when the action it reports happened (the record's own
--                   time: ordered, received, created or closed);
--     noted_by      the member whose action it was;
--     status        pending, then exactly one of queued, already_recorded,
--                   not_publishable or expired; settled_at with it.
--     One row per (organization_id, topic, aggregate_id), kept after it is
--     settled, so an event is never noted twice.
--
--   public.note_missed_export_event(p_org_id, p_topic, p_aggregate_id)
--   returns text
--     Called by the web app with the MEMBER's own session, and only after
--     its write of that event failed. It takes no payload. p_org_id is the
--     organization the member's request runs in; it only narrows (the record
--     must be in it), it is never trusted for anything else. It answers
--     42501 forbidden unless all of these hold:
--       - the caller is signed in;
--       - the topic is one of purchase_order.ordered, receipt.posted,
--         return.created, return.closed;
--       - the record exists, in the organization named, and the caller is
--         the member whose action it was (the purchase order's updated_by, the receipt's received_by,
--         the return's requested_by or closed_by);
--       - the caller still holds, in the record's organization, what the
--         action needs: purchase_orders:manage with the purchase order's
--         destination rule (0491), stock:adjust with write access to the
--         receipt's warehouse, or membership and returns:manage.
--     Then 'not_accepted' (nothing written) unless the record is in the
--     state the app records an event for and its action is less than 24
--     hours old; else 'noted' (a pending row) or 'already_noted'.
--
--   public.queue_missed_export_event(p_id, p_payload) returns text
--     Service role only (42501 forbidden for everyone else, the rule of
--     publish_outbox). Called by the export drain's cron, with the payload
--     the server rebuilt from the stored record. Under a row lock on the
--     noted row, so two runs at once settle it once:
--       'not_found'        no such row;
--       'settled'          it is not pending any more (nothing done);
--       'expired'          missed_at is 24 hours old or more: marked
--                          expired, never recorded;
--       'not_publishable'  the record is gone, cancelled, reversed or no
--                          longer in the state an event is recorded for:
--                          marked, never recorded;
--       'payload_required' no payload object was given (nothing done);
--       'queued'           the event was recorded through publish_outbox
--                          (the queue's one writer), in the same
--                          transaction as the row's mark;
--       'already_recorded' the event's key was there already (the app's
--                          own write had succeeded after all): marked,
--                          nothing recorded twice.
--
--   public._missed_export_event_publishable(p_org, p_topic, p_aggregate_id)
--     The state rule both functions share. No API role executes it.
--       purchase_order.ordered  ordered_at set, status ordered,
--                               partially_received or received;
--       receipt.posted          status posted;
--       return.created          source internal, status not cancelled;
--       return.closed           status closed.
--
-- WHO CAN READ AND WRITE
--   The table: row security on, NO policy. PUBLIC, anon and authenticated
--   hold nothing; service_role holds SELECT alone (the cron reads the
--   pending rows). Every write is made by the two functions.
--   note_missed_export_event: authenticated only. The other two: see above.
--
-- BOTH ORDERS OF RELEASE
--   - This file first: nothing calls the functions; the table stays empty.
--   - The web first: its call of note_missed_export_event answers "no such
--     function" and its read of the table answers "no such table"; both are
--     treated as today (the failed write is reported, nothing is noted).
--
-- LOCKS
--   The foreign key takes SHARE ROW EXCLUSIVE on public.organizations until
--   commit: writes to organizations wait while it is held (milliseconds);
--   reads do not. The prelude takes that lock at once, NOWAIT, retrying up
--   to 40 times with a 50 to 150 ms pause that holds nothing (the 0400 /
--   0507 / 0511 pattern), so the file never queues behind an open
--   transaction on organizations while holding anything; after 40 busy
--   attempts it raises 55P03 and applies nothing. No policy is created, so
--   supautils' policy_grants tables are not locked. The functions open no
--   table when created. lock_timeout 900ms bounds anything unforeseen; it
--   is a session setting and the last statement resets it. The lock
--   footprint script is scripts/db-concurrency/0528_migration_lock_footprint.sh.
--
-- ERRORS. 55000 hint mee_preflight: a name is taken (a second run stops
-- here) or something this file needs is not there; nothing applied. 55P03:
-- organizations was busy for every attempt; nothing applied, run it again.
-- 55000 hint mee_post: the end state is not the one described here; nothing
-- applied. Never 40001.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $mee_preflight$
declare
  v_bad text := '';
  v_col text;
begin
  if to_regclass('public.missed_export_events') is not null then
    v_bad := v_bad || ' public.missed_export_events exists already;';
  end if;
  if exists (select 1 from pg_type t where t.typnamespace = 'public'::regnamespace
                                       and t.typname = 'missed_export_events') then
    v_bad := v_bad || ' a type named missed_export_events exists in public;';
  end if;
  if exists (select 1 from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('note_missed_export_event', 'queue_missed_export_event',
                                  '_missed_export_event_publishable')) then
    v_bad := v_bad || ' a function of this file exists already;';
  end if;
  -- What the functions call.
  if to_regprocedure('public.publish_outbox(uuid,text,text,uuid,jsonb,text)') is null then
    v_bad := v_bad || ' public.publish_outbox is missing;';
  end if;
  if to_regprocedure('public.has_permission(uuid,text)') is null
     or to_regprocedure('public.has_org_role(uuid,text)') is null
     or to_regprocedure('public.is_org_member(uuid)') is null
     or to_regprocedure('public.user_can_access_warehouse(uuid,uuid,text)') is null then
    v_bad := v_bad || ' a member check (has_permission, has_org_role, is_org_member, user_can_access_warehouse) is missing;';
  end if;
  -- The columns the functions read.
  foreach v_col in array array[
    'organizations.id',
    'purchase_orders.id', 'purchase_orders.organization_id', 'purchase_orders.status', 'purchase_orders.ordered_at',
    'purchase_orders.updated_by', 'purchase_orders.destination_location_id',
    'locations.id', 'locations.warehouse_id',
    'receipts.id', 'receipts.organization_id', 'receipts.status', 'receipts.warehouse_id', 'receipts.received_by',
    'receipts.created_at',
    'returns.id', 'returns.organization_id', 'returns.status', 'returns.source', 'returns.requested_by',
    'returns.closed_by', 'returns.closed_at', 'returns.created_at']
  loop
    if not exists (select 1 from pg_attribute a
                    where a.attrelid = to_regclass('public.' || split_part(v_col, '.', 1))
                      and a.attname = split_part(v_col, '.', 2) and a.attnum > 0 and not a.attisdropped) then
      v_bad := v_bad || format(' public.%s is missing;', v_col);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'mee_preflight:%', v_bad using errcode = '55000', hint = 'mee_preflight';
  end if;
end
$mee_preflight$;

-- ═══ Lock prelude (see LOCKS above) ═════════════════════════════════════════
do $mee_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end
$mee_lock$;

-- ═══ 1. The table ═══════════════════════════════════════════════════════════
create table public.missed_export_events (
  id              uuid        primary key default gen_random_uuid(),
  organization_id uuid        not null references public.organizations(id) on delete cascade,
  topic           text        not null,
  aggregate_id    uuid        not null,
  missed_at       timestamptz not null,
  noted_by        uuid,
  status          text        not null default 'pending',
  settled_at      timestamptz,
  created_at      timestamptz not null default now(),
  constraint missed_export_events_topic_known
    check (topic in ('purchase_order.ordered', 'receipt.posted', 'return.created', 'return.closed')),
  constraint missed_export_events_status_known
    check (status in ('pending', 'queued', 'already_recorded', 'not_publishable', 'expired')),
  constraint missed_export_events_settled_when_not_pending
    check ((status = 'pending') = (settled_at is null)),
  constraint missed_export_events_one_per_event
    unique (organization_id, topic, aggregate_id)
);

create index missed_export_events_pending_idx
  on public.missed_export_events (missed_at)
  where status = 'pending';

comment on table public.missed_export_events is
  'An export event the web app could not record when its action happened (0528, docket B85): which event, never its '
  'payload. Written only by note_missed_export_event (the member whose action it was, after the app''s own write '
  'failed) and settled only by queue_missed_export_event (service role, from the export drain''s cron), which records '
  'the event through publish_outbox once, or marks the row expired after 24 hours. Rows are kept once settled. '
  'Service role reads; nobody else holds anything.';

alter table public.missed_export_events enable row level security;

revoke all on table public.missed_export_events from public, anon, authenticated, service_role;
grant select on table public.missed_export_events to service_role;

-- ═══ 2. The state rule ══════════════════════════════════════════════════════
create function public._missed_export_event_publishable(
  p_org          uuid,
  p_topic        text,
  p_aggregate_id uuid
)
returns boolean
language plpgsql
stable
set search_path = public
as $$
begin
  -- plpgsql, not sql: creating it opens none of the tables it reads.
  return case p_topic
    when 'purchase_order.ordered' then exists (
      select 1 from public.purchase_orders po
       where po.id = p_aggregate_id and po.organization_id = p_org
         and po.ordered_at is not null
         and po.status in ('ordered', 'partially_received', 'received'))
    when 'receipt.posted' then exists (
      select 1 from public.receipts r
       where r.id = p_aggregate_id and r.organization_id = p_org
         and r.status = 'posted')
    when 'return.created' then exists (
      select 1 from public.returns rt
       where rt.id = p_aggregate_id and rt.organization_id = p_org
         and rt.source = 'internal' and rt.status <> 'cancelled')
    when 'return.closed' then exists (
      select 1 from public.returns rt
       where rt.id = p_aggregate_id and rt.organization_id = p_org
         and rt.status = 'closed')
    else false
  end;
end;
$$;

comment on function public._missed_export_event_publishable(uuid, text, uuid) is
  'Whether the record of a missed export event is, now, in the state the app records that event for (0528): a purchase '
  'order that was ordered and is not a draft or cancelled, a posted receipt, a staff return that is not cancelled, a '
  'closed return. Any other topic is false. Called by note_missed_export_event and queue_missed_export_event only; no '
  'API role executes it.';

revoke all on function public._missed_export_event_publishable(uuid, text, uuid)
  from public, anon, authenticated, service_role;

-- ═══ 3. Noting a missed event (the member whose action it was) ══════════════
create function public.note_missed_export_event(
  p_org_id       uuid,
  p_topic        text,
  p_aggregate_id uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user  uuid := auth.uid();
  v_org   uuid;
  v_at    timestamptz;
  v_actor uuid;
  v_may   boolean := false;
  v_id    uuid;
begin
  -- A signed-in member only, about a record of their own action, in an
  -- organization where they still hold what that action needs. One answer
  -- for every refusal, so it tells nothing about records elsewhere.
  if v_user is null or p_org_id is null or p_topic is null or p_aggregate_id is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_topic = 'purchase_order.ordered' then
    select po.organization_id, po.ordered_at, po.updated_by,
           public.has_permission(po.organization_id, 'purchase_orders:manage')
           and (public.has_org_role(po.organization_id, 'manager')
                or po.destination_location_id is null
                or exists (select 1 from public.locations l
                            where l.id = po.destination_location_id
                              and (l.warehouse_id is null
                                   or public.user_can_access_warehouse(v_user, l.warehouse_id, 'write'))))
      into v_org, v_at, v_actor, v_may
      from public.purchase_orders po
     where po.id = p_aggregate_id;
  elsif p_topic = 'receipt.posted' then
    select r.organization_id, r.created_at, r.received_by,
           public.has_permission(r.organization_id, 'stock:adjust')
           and public.user_can_access_warehouse(v_user, r.warehouse_id, 'write')
      into v_org, v_at, v_actor, v_may
      from public.receipts r
     where r.id = p_aggregate_id;
  elsif p_topic = 'return.created' then
    select rt.organization_id, rt.created_at, rt.requested_by,
           public.is_org_member(rt.organization_id)
           and public.has_permission(rt.organization_id, 'returns:manage')
      into v_org, v_at, v_actor, v_may
      from public.returns rt
     where rt.id = p_aggregate_id;
  elsif p_topic = 'return.closed' then
    select rt.organization_id, rt.closed_at, rt.closed_by,
           public.is_org_member(rt.organization_id)
           and public.has_permission(rt.organization_id, 'returns:manage')
      into v_org, v_at, v_actor, v_may
      from public.returns rt
     where rt.id = p_aggregate_id;
  end if;

  -- The record's own organization decides; the one named only narrows: a
  -- record of another organization the caller also belongs to is refused.
  if v_org is null or v_org <> p_org_id or not coalesce(v_may, false) or v_actor is distinct from v_user then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Only an event the app would have recorded, and only while it may still
  -- be sent: the action is less than 24 hours old.
  if v_at is null or v_at <= now() - interval '24 hours'
     or not public._missed_export_event_publishable(v_org, p_topic, p_aggregate_id) then
    return 'not_accepted';
  end if;

  insert into public.missed_export_events (organization_id, topic, aggregate_id, missed_at, noted_by)
  values (v_org, p_topic, p_aggregate_id, v_at, v_user)
  on conflict (organization_id, topic, aggregate_id) do nothing
  returning id into v_id;

  return case when v_id is null then 'already_noted' else 'noted' end;
end;
$$;

comment on function public.note_missed_export_event(uuid, text, uuid) is
  'Remembers that the web app could not record one export event (0528, docket B85). Called with the member''s own '
  'session after the app''s write failed; takes no payload, and the organization it is given only narrows. 42501 '
  'forbidden unless the caller is signed in, the topic is one of the four it knows, the record exists in the '
  'organization named, the caller is the member whose action it was, and the caller still holds what that action needs '
  'in the record''s organization. Then not_accepted (the record is '
  'not in the state an event is recorded for, or its action is 24 hours old or more), noted, or already_noted. It '
  'records no export itself: queue_missed_export_event does, for the service role.';

revoke all on function public.note_missed_export_event(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.note_missed_export_event(uuid, text, uuid) to authenticated;

-- ═══ 4. Recording a noted event, once (the service role) ════════════════════
create function public.queue_missed_export_event(
  p_id      uuid,
  p_payload jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org    uuid;
  v_topic  text;
  v_agg    uuid;
  v_at     timestamptz;
  v_status text;
  v_event  uuid;
  v_out    text;
begin
  -- The service role only, as publish_outbox: no signed-in subject, the anon
  -- key or a session without the service role's claim.
  if auth.uid() is not null or coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- The row lock makes two runs at once take turns: the second one reads the
  -- row after the first has settled it.
  select m.organization_id, m.topic, m.aggregate_id, m.missed_at, m.status
    into v_org, v_topic, v_agg, v_at, v_status
    from public.missed_export_events m
   where m.id = p_id
     for update;
  if not found then
    return 'not_found';
  end if;
  if v_status <> 'pending' then
    return 'settled';
  end if;

  if v_at <= now() - interval '24 hours' then
    v_out := 'expired';
  elsif not public._missed_export_event_publishable(v_org, v_topic, v_agg) then
    v_out := 'not_publishable';
  elsif p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return 'payload_required';
  else
    -- The queue's one writer, with the key the app uses (topic, a colon, the
    -- id in lower case). It answers no id when the key is there already.
    v_event := public.publish_outbox(
      v_org,
      v_topic,
      case v_topic
        when 'purchase_order.ordered' then 'purchase_order'
        when 'receipt.posted' then 'receipt'
        else 'return'
      end,
      v_agg,
      p_payload,
      v_topic || ':' || lower(v_agg::text)
    );
    v_out := case when v_event is null then 'already_recorded' else 'queued' end;
  end if;

  update public.missed_export_events m
     set status = v_out, settled_at = now()
   where m.id = p_id;
  return v_out;
end;
$$;

comment on function public.queue_missed_export_event(uuid, jsonb) is
  'Settles one noted export event, once (0528, docket B85). Service role only (42501 forbidden otherwise). Under a row '
  'lock on the noted row: not_found; settled (not pending any more, nothing done); expired (24 hours old or more: '
  'marked, never recorded); not_publishable (the record is gone, cancelled, reversed or not in the state an event is '
  'recorded for: marked, never recorded); payload_required (no payload object, nothing done); else the event is '
  'recorded through publish_outbox in the same transaction as the mark: queued, or already_recorded when its key was '
  'there already.';

revoke all on function public.queue_missed_export_event(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.queue_missed_export_event(uuid, jsonb) to service_role;

-- ═══ 5. Post-check ══════════════════════════════════════════════════════════
do $mee_post$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text,
                    ',' order by a.attnum)
    into v_txt
    from pg_attribute a
   where a.attrelid = 'public.missed_export_events'::regclass and a.attnum > 0 and not a.attisdropped;
  if v_txt is distinct from
       'id:uuid:true,organization_id:uuid:true,topic:text:true,aggregate_id:uuid:true,'
       'missed_at:timestamp with time zone:true,noted_by:uuid:false,status:text:true,'
       'settled_at:timestamp with time zone:false,created_at:timestamp with time zone:true' then
    v_bad := v_bad || format(' the columns are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.missed_export_events'::regclass) then
    v_bad := v_bad || ' row security is off;';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = 'public.missed_export_events'::regclass) then
    v_bad := v_bad || ' a policy exists;';
  end if;
  if exists (select 1 from pg_trigger t
              where t.tgrelid = 'public.missed_export_events'::regclass and not t.tgisinternal) then
    v_bad := v_bad || ' a trigger exists on the table;';
  end if;

  select string_agg(g.entry, ',' order by g.entry)
    into v_txt
    from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                 || '=' || a.privilege_type as entry
            from pg_class c, aclexplode(c.relacl) a
           where c.oid = 'public.missed_export_events'::regclass
             and a.grantee <> c.relowner) g;
  if v_txt is distinct from 'service_role=SELECT' then
    v_bad := v_bad || format(' the privileges are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  if (select confdeltype::text from pg_constraint
       where conrelid = 'public.missed_export_events'::regclass and contype = 'f'
         and confrelid = 'public.organizations'::regclass) is distinct from 'c' then
    v_bad := v_bad || ' organization_id does not cascade from organizations;';
  end if;

  for r in
    select x.sig, x.want_md5, x.want_def, x.want_vol, x.want_acl,
           md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol, pg_get_userbyid(p.proowner) as owner,
           p.proconfig, (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as acl
      from (values
        ('public._missed_export_event_publishable(uuid,text,uuid)', 'b7ac4b1a142eba1e290b7352c3874f39', false, 's',
         '{postgres=X/postgres}'),
        ('public.note_missed_export_event(uuid,text,uuid)', 'c9c7eeb35e75f3f71341ecf34a6fe6c2', true, 'v',
         '{authenticated=X/postgres,postgres=X/postgres}'),
        ('public.queue_missed_export_event(uuid,jsonb)', 'e5f4e6c85a114bc62ec4122deb4ad15a', true, 'v',
         '{postgres=X/postgres,service_role=X/postgres}')
      ) as x(sig, want_md5, want_def, want_vol, want_acl)
      left join pg_proc p on p.oid = to_regprocedure(x.sig)
  loop
    if r.got is distinct from r.want_md5 or r.prosecdef is distinct from r.want_def or r.vol is distinct from r.want_vol
       or r.owner is distinct from 'postgres' or r.proconfig is distinct from array['search_path=public']
       or r.acl is distinct from r.want_acl then
      v_bad := v_bad || format(' %s is not this file''s (md5 %s, definer %s, volatility %s, owner %s, config %s, grants %s);',
                               r.sig, r.got, r.prosecdef, r.vol, r.owner, r.proconfig, r.acl);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'mee_post:%', v_bad using errcode = '55000', hint = 'mee_post';
  end if;
end
$mee_post$;

-- The session's lock_timeout back to the default, so it does not carry into a
-- later file of the same push.
reset lock_timeout;
