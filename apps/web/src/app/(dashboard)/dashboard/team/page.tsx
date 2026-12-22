import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { TeamManager } from '@/components/team/team-manager';

export const metadata: Metadata = { title: 'Team' };
import { requireOrgContext } from '@/lib/auth/session';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { ChartersService } from '@/server/services/charters';
import { TeamService } from '@/server/services/team';
import { WarehousesService } from '@/server/services/warehouses';
import { WarehouseChartersService } from '@/server/services/warehouse-charters';
import { createClient } from '@/lib/supabase/server';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from '@/server/services/lib/lookup-ceiling';
import { fetchAllRows } from '@/server/services/lib/paginate';
import { readCharterLabels } from '@/server/services/lib/unoffered-choices';
import { env } from '@/lib/env';

import { can, resolveOrgTimezone, resolveTerminology, type Role } from '@stockpilot/core';

// The Liquid Glass insights composition (stage 4: pages/insights.css, the
// lane's shared frame): every rule is scoped to this page's
// [data-glass-page] root and to glass, so Classic never matches it
// (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/insights.css';

export default async function TeamPage() {
  const ctx = await requireOrgContext();

  // The team page renders pending invites, which TeamService gates on
  // members:invite. Viewers without that permission used to hit a
  // server-component error mid-render (the assertPermission throws
  // during loadPendingInvites and React surfaces a generic
  // "something broke" panel). Redirect early so viewers go back to
  // the dashboard instead of seeing a crash.
  if (!can(ctx, 'members:invite')) {
    redirect('/dashboard');
  }

  const supabase = await createClient();

  const [team, charterSvc, warehouseSvc, whCharterSvc, orgRow, title] = await Promise.all([
    TeamService.forCurrentUser(),
    ChartersService.forCurrentUser(),
    WarehousesService.forCurrentUser(),
    WarehouseChartersService.forCurrentUser(),
    // The zone rides along with the terminology: the Disabled badge's time is
    // the organization's, the same on the server and in the browser.
    supabase
      .from('organizations')
      .select('terminology, timezone')
      .eq('id', ctx.organizationId)
      .maybeSingle(),
    // The heading follows a Settings > Navigation rename of Team (PLAN rule
    // 10). It reads the request-cached org row the layout already holds, so
    // it adds no request; an unreadable row keeps the page's own heading.
    effectiveNavLabel('/dashboard/team', 'Team').catch(() => 'Team'),
  ]);

  const [members, invites, authenticatorSetUp, chartersList, warehousesList, warehouseCharters] =
    await Promise.all([
    team.listMembers(),
    team.listPendingInvites(),
    // The Authenticator set-up list (0628), read beside the members and the
    // pending invitations, in the same wave: it is gated on the same
    // members:invite permission, and a failed read is a state of its own
    // section, never a page error.
    team.listMembersWithoutAuthenticator(),
    charterSvc.list(),
    warehouseSvc.listNames(),
    whCharterSvc.listPairs(),
    ]);

  // Load categories + grants in a second wave so the grants query can
  // scope to ACTUAL viewer user_ids (avoiding orphan rows for users
  // who were once viewers, since RLS only deletes assignments when
  // the user is removed from the org).
  const viewerUserIds = members.filter((m) => m.role === 'viewer').map((m) => m.user_id);

  // Charters members hold that the active list lacks: an archived or inactive
  // charter keeps its warehouse links and members' assignments, so the member
  // Charters dialog lists it, named '(archived)' or '(inactive)', and its Save
  // keeps it unless it is unticked (S44). Their names are read by id, only when
  // a member holds one. A LABEL read: the dialog keeps every held id whatever
  // it answers, and a failed read names them neutrally (reported, no error page).
  const activeCharterIds = new Set(chartersList.map((c) => c.id));
  const unlistedCharterIds = [...new Set(members.flatMap((m) => m.charter_ids))].filter(
    (id) => !activeCharterIds.has(id),
  );

  type GrantRow = { user_id: string; category_id: string };
  const [categoryRows, grants, unlistedCharters] = await Promise.all([
    // All active categories in this org — populates the viewer
    // category-access dialog. Sorted alphabetically for predictable UI.
    //
    // Every page, by name and then id: one read was cut at 1000 rows with no
    // error, so past 1000 categories a later one could not be granted, or
    // unticked on its own (B47). The same dialog lists the categories to
    // grant, so a failed page fails the page (an ignored error here was an
    // empty list), with the PostgREST cause in the log.
    //
    // Up to LOOKUP_ROW_CEILING (the first by name, then id), reported once.
    // A list cut there is for display only: the dialog's save sends the
    // member's whole grant set, seeded from the grants read below, so a grant
    // it could not show is kept. A web save sends at most LOOKUP_ROW_CEILING
    // grants (the action's cap, 500 before B90); the phone's per-category
    // grants have no cap yet (B86), so a viewer can hold more, and the save's
    // prior read then marks its audit incomplete. Past the ceiling of
    // categories, Select all ticks only the listed ones (a known edge, B90
    // notes: disabling it needs approved wording).
    fetchAllRows<{ id: string; name: string }>(
      (from, to) =>
        supabase
          .from('categories')
          .select('id, name')
          .eq('organization_id', ctx.organizationId)
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    ).then(
      (rows) => {
        if (rows.length >= LOOKUP_ROW_CEILING) {
          reportLookupCeiling('team.categories', { organizationId: ctx.organizationId });
        }
        return rows;
      },
      (err: unknown) => {
        throw new Error(`[team] categories read failed: ${rawErrorText(err)}`);
      },
    ),
    // Grants ONLY for current viewers. Filtering by user_id keeps the
    // payload small on orgs with many ex-viewers; the org_id filter
    // is defense in depth (RLS also enforces).
    //
    // Batched and paged: one `.in()` of every viewer fails past ~215 ids
    // locally and ~395 in production, and a viewer can hold up to 10,000
    // grants, so one unpaged read was cut at 1000 rows. Either way the
    // dialog showed a viewer with fewer grants than they have, and saving
    // it would have written that back. A failed batch THROWS (error
    // boundary) rather than show wrong access.
    fetchAllRowsByIds<GrantRow>(
      viewerUserIds,
      (batch) => (from, to) =>
        supabase
          .from('user_category_assignments')
          .select('user_id, category_id')
          .eq('organization_id', ctx.organizationId)
          .in('user_id', batch)
          .order('id', { ascending: true })
          .range(from, to),
    ),
    readCharterLabels(
      (ids) => charterSvc.namesByIds(ids),
      unlistedCharterIds,
      'team.member_charters.labels',
    ),
  ]);

  const allCategories = categoryRows.map((c) => ({ id: c.id, name: c.name }));

  const grantsByUser: Record<string, string[]> = {};
  for (const row of grants) {
    const list = grantsByUser[row.user_id] ?? [];
    list.push(row.category_id);
    grantsByUser[row.user_id] = list;
  }

  const terminology = resolveTerminology(
    (orgRow.data?.terminology as Partial<{
      charter_singular: string;
      warehouse_singular: string;
    }> | null) ?? null,
  );

  return (
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="insights"
      data-glass-view="team"
      data-glass-width="wide"
    >
      <TeamManager
        title={title}
        subline="Invite, assign roles, and manage organization access."
        currentUserRole={ctx.role}
        currentUserId={ctx.userId}
        members={members.map((m) => ({
          id: m.id,
          userId: m.user_id,
          role: m.role as Role,
          invitedAt: m.invited_at,
          acceptedAt: m.accepted_at,
          email: m.user?.email ?? '—',
          fullName: m.user?.full_name ?? null,
          avatarUrl: m.user?.avatar_url ?? null,
          // Status only — never disabled_reason/disabled_by (0311 keeps
          // those service-role-only). Membership survives a disable, so the
          // member stays in this list; the Team page just marks them.
          disabledAt: m.user?.disabled_at ?? null,
          warehouseId: m.warehouse_id,
          charterIds: m.charter_ids,
          allWarehouses: m.all_warehouses,
          isDriver: m.is_delivery_driver,
        }))}
        authenticatorSetUp={authenticatorSetUp}
        pendingInvites={invites.map((i) => ({
          id: i.id as string,
          email: i.email as string,
          role: i.role as Role,
          expiresAt: i.expires_at as string,
          // Short /i/<token> alias — keeps the URL on one line in chat
          // clients (Teams/Slack) so the whole link stays clickable.
          // The /i route 308-redirects to /invite/<token>.
          acceptUrl: `${env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/i/${i.token as string}`,
        }))}
        charters={chartersList.map((c) => ({ id: c.id, name: c.name }))}
        unlistedCharters={unlistedCharters}
        warehouses={warehousesList.map((w) => ({ id: w.id, name: w.name }))}
        warehouseCharters={warehouseCharters}
        allCategories={allCategories}
        grantsByUser={grantsByUser}
        charterSingular={terminology.charter_singular}
        warehouseSingular={terminology.warehouse_singular}
        // A row that did not arrive is the documented default zone, as the
        // terminology above falls back to its defaults.
        timeZone={resolveOrgTimezone(orgRow.data?.timezone as string | null | undefined)}
      />
    </div>
  );
}
