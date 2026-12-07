import type { Metadata } from 'next';
import Link from 'next/link';

import { PageHeader } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { PlatformPage } from '@/components/platform/platform-page';
import { PlatformTable } from '@/components/platform/platform-table';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { formatExactUtc } from '@/lib/platform/last-active';
import { passkeySwitchChangeOf } from '@/lib/platform/passkeys-console';
import {
  platformAuditActorLabel,
  platformAuditTargetLabel,
} from '@/lib/people/deleted-person-labels';
import {
  auditDetailReason,
  auditDetailSuperseded,
  listPlatformAudit,
  type PlatformAuditAction,
} from '@/server/services/platform/audit';

import {
  ORDER_ITEMS_ACCESS_AUDIT_LABEL,
  ORDER_ITEMS_ACCESS_STATE_LABELS,
  PERMISSION_EXCEPTION_STATES,
  type PermissionExceptionState,
} from '@stockpilot/core';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css), then the console's own frame (pages/platform.css): every
// rule is scoped to this area's [data-glass-page] root and to glass, so Classic
// never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';
import '@/styles/liquid-glass/pages/platform.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Audit · Platform' };

const ACTION_LABEL: Record<PlatformAuditAction, string> = {
  viewed_org: 'Viewed org',
  acted_as_start: 'Started acting as',
  acted_as_end: 'Stopped acting as',
  billing_changed: 'Changed billing',
  password_reset_sent: 'Sent password reset',
  org_provisioned: 'Provisioned org',
  ticket_updated: 'Updated ticket',
  deletion_passphrase_set: 'Set org-deletion passphrase',
  org_deleted: 'Deleted org',
  user_disabled: 'Disabled account',
  user_reenabled: 'Re-enabled account',
  permission_exception_changed: ORDER_ITEMS_ACCESS_AUDIT_LABEL,
  passkeys_switched: 'Switched passkeys',
  org_passkeys_switched: "Switched an organization's passkeys",
  // The console's next tools and presses (migration 0485): no code writes
  // these words yet.
  user_sessions_ended: 'Ended sessions',
  user_password_reset_forced: 'Forced a password reset',
  api_key_paused: 'Paused an API key',
  api_key_released: 'Released an API key',
  api_key_revoked_by_platform: 'Revoked an API key',
  org_mfa_required: 'Required the authenticator',
  org_mfa_requirement_restored: 'Restored the authenticator rule',
  org_form_closed: 'Closed a public form',
  org_form_reopened: 'Reopened a public form',
  user_sign_in_method_removed: 'Removed a sign-in method',
  org_webhooks_paused: 'Paused webhooks',
  org_webhooks_released: 'Released webhooks',
  org_signed_out: 'Signed out an organization',
  org_locked_down: 'Locked down an organization',
  org_lockdown_released: 'Released a lockdown',
  member_notified: 'Sent a note to a member',
  limiter_family_tightened: 'Tightened a request limit',
  limiter_family_restored: 'Restored a request limit',
  held_file_released: 'Released a held file',
  held_file_removed: 'Removed a held file',
  automatic_response_changed: 'Changed automatic response',
  automatic_response_undone: 'Undid an automatic response',
  item_thumbnails_made: 'Made missing thumbnails',
};

/** How many events the page shows: the newest 200. */
const AUDIT_LIMIT = 200;

const EXCEPTION_STATES: ReadonlySet<string> = new Set(PERMISSION_EXCEPTION_STATES);

function isExceptionState(v: unknown): v is PermissionExceptionState {
  return typeof v === 'string' && EXCEPTION_STATES.has(v);
}

/**
 * "Follow role default → Deny" for an Order items access change (migration
 * 0413 writes detail {permission, before, after, target_role}); null for any
 * other row, or a detail this build cannot read, so nothing is guessed.
 */
function exceptionChangeOf(action: string, detail: Record<string, unknown>): string | null {
  if (action !== 'permission_exception_changed') return null;
  const { before, after } = detail;
  if (!isExceptionState(before) || !isExceptionState(after)) return null;
  return `${ORDER_ITEMS_ACCESS_STATE_LABELS[before]} → ${ORDER_ITEMS_ACCESS_STATE_LABELS[after]}`;
}

export default async function PlatformAuditPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string }>;
}) {
  // In-page gate — the layout renders in parallel and can't stop this body's
  // service-role read of the cross-org platform-admin audit trail.
  await requirePlatformAdmin();

  const { org } = await searchParams;
  const orgFilter = org && /^[0-9a-f-]{36}$/i.test(org) ? org : undefined;
  // One row past the limit is read, so a trail that was cut can be told from
  // one that holds exactly the limit. Only the first AUDIT_LIMIT are shown.
  const read = await listPlatformAudit({ limit: AUDIT_LIMIT + 1, organizationId: orgFilter });
  const reachedLimit = read.length > AUDIT_LIMIT;
  const rows = reachedLimit ? read.slice(0, AUDIT_LIMIT) : read;

  return (
    <PlatformPage>
      <PageHeader
        title="Platform audit"
        subline="Every god-mode action — who, what, against whom, which org, why, when. Append-only, newest first."
      >
        {orgFilter ? (
          <p className="mt-2 text-[12.5px]">
            <span className="text-muted-foreground">Filtered to one organization.</span>{' '}
            <Link
              href="/platform/audit"
              className="text-accent hover:text-foreground font-medium transition-colors"
            >
              Show all
            </Link>
          </p>
        ) : null}
      </PageHeader>

      <PlatformTable label="Platform audit" minWidth={980}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {/* The trail spans organizations, so it is printed in UTC and says
                so: this page renders on the server, and a bare toLocaleString()
                printed the server's clock with no zone named (B9). */}
            <TableHead title="In UTC.">When</TableHead>
            <TableHead>Actor</TableHead>
            <TableHead>Action</TableHead>
            {/* A disable is only auditable if you can see WHO it hit and WHY.
                Both were already on the row; only the read and this table
                were dropping them. */}
            <TableHead>Target user</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead>Target org</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="p-0">
                <StatePanel
                  kind="empty"
                  surface="plain"
                  headingLevel={null}
                  icon={null}
                  title="No platform-admin actions recorded yet."
                />
              </TableCell>
            </TableRow>
          ) : (
            rows.map((r) => {
              const reason = auditDetailReason(r.detail);
              // `action` alone reads identically for a real disable and a
              // press that lost the race to a peer admin's concurrent
              // transition (account-status.ts CONVERGENCE) — both write
              // `user_disabled`/`user_reenabled`. Surfacing it here means
              // an operator scanning this table doesn't have to open the
              // row's raw detail to tell them apart.
              const superseded = auditDetailSuperseded(r.detail);
              const exceptionChange =
                exceptionChangeOf(r.action, r.detail) ?? passkeySwitchChangeOf(r.action, r.detail);
              return (
                <TableRow key={r.id}>
                  <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                    {formatExactUtc(r.createdAt) ?? '—'}
                  </TableCell>
                  {/* An admin who deleted their account (0393) keeps the
                      email the row recorded: "Deleted user · email". */}
                  <TableCell className="text-ink-2">{platformAuditActorLabel(r)}</TableCell>
                  <TableCell className="text-foreground whitespace-nowrap font-medium">
                    {ACTION_LABEL[r.action] ?? r.action}
                    {superseded ? (
                      <span className="text-muted-foreground ml-1.5 text-[12px] font-normal">
                        (superseded)
                      </span>
                    ) : null}
                    {exceptionChange ? (
                      <div className="text-muted-foreground text-[12px] font-normal">
                        {exceptionChange}
                      </div>
                    ) : null}
                  </TableCell>
                  {/* Email when it resolves, uuid when it does not — never a
                      blank cell for a row that names a user. */}
                  <TableCell
                    className={
                      r.targetUserEmail
                        ? 'text-ink-2'
                        : 'text-muted-foreground font-mono text-[12px]'
                    }
                    title={r.targetUserId ?? undefined}
                  >
                    {platformAuditTargetLabel(r)}
                  </TableCell>
                  {/* `title` carries the full text: a reason can run to 500
                      characters and must not stretch the row. */}
                  <TableCell
                    className="text-ink-2 max-w-[280px] truncate"
                    title={reason ?? undefined}
                  >
                    {reason ?? '—'}
                  </TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap font-mono text-[12px]">
                    {r.targetOrganizationId ?? '—'}
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </PlatformTable>

      {reachedLimit ? (
        <p className="text-muted-foreground text-[12.5px]">
          Showing the first {AUDIT_LIMIT} audit events.
        </p>
      ) : null}
    </PlatformPage>
  );
}
