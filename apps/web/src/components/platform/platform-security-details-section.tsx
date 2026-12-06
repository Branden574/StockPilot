import * as React from 'react';

import {
  DetailSection,
  DetailSectionLink,
  DetailSectionMeta,
} from '@/components/patterns/detail-section';
import {
  EndSessionButton,
  MemberSessionTools,
  type SessionsKnown,
} from '@/components/platform/member-session-tools';
import { ApiKeyTools, AuthenticatorRuleTools } from '@/components/platform/organization-tools';
import { ConsoleMoment, consoleZoneNote } from '@/components/platform/zoned-time';
import { Badge } from '@/components/ui/badge';
import { formatAuditEvent, formatEntityType } from '@/lib/audit/format';
import { isPlatformAdmin } from '@/lib/auth/platform-admin';
import {
  signInAlertAnswerWords,
  signInAlertKindWords,
  signInAlertPlaceWords,
} from '@/lib/auth/sign-in-alert-words';
import { getServerSession } from '@/lib/auth/session';
import { readPlatformViewerTimeZone } from '@/lib/platform/viewer-time-zone';
import { recordPlatformAudit } from '@/server/services/platform/audit';
import {
  findSecurityDetailsMember,
  MEMBER_SESSION_LIMIT,
  MEMBER_SIGN_IN_ALERT_DAYS,
  MEMBER_SIGN_IN_ALERT_LIMIT,
  readMemberSecurityBlocks,
  type MemberFactor,
  type MemberSecurityDetails,
  type MemberSecurityRead,
  type MemberSession,
} from '@/server/services/platform/member-security';
import {
  findSecurityDetailsOrganization,
  ORG_ALERT_MEMBER_CAP,
  ORG_AUDIT_LIMIT,
  ORG_SIGN_IN_ALERT_DAYS,
  ORG_SIGN_IN_ALERT_LIMIT,
  readOrganizationSecurityBlocks,
  type AuthenticatorRule,
  type OrgApiKey,
  type OrganizationSecurityDetails,
  type OrganizationSecurityRead,
} from '@/server/services/platform/org-security';
import type {
  SecurityDetailsBlock,
  SecurityDetailsStop,
} from '@/server/services/platform/security-details';

import { briefingPolicyLabel, DELETED_USER_LABEL } from '@stockpilot/core';

/**
 * SECURITY DETAILS on an organization's console page (?tab=security), part 5,
 * stage 5, release S5-R2a (tool T1): one organization's, or, with
 * &member=<id>, one member's, read without acting as anyone. Rendered only by
 * the gated page (requirePlatformAdmin() first), in a <Suspense> of its own.
 *
 * ONE VIEW, IN THIS ORDER (readMemberSecurityView, readOrganizationSecurityView
 * below), each step only after the one before it, as the security briefing
 * reads one organization:
 *   1. the lookup, which asks the console's rule itself first
 *      (server/services/platform/member-security.ts and org-security.ts);
 *   2. the viewed_org row in the platform audit trail, written here, as the
 *      organization page and the briefing write theirs. A view that could not
 *      be written is not shown;
 *   3. the blocks, whose read asks the console's rule itself again.
 * Each opened view writes one row: the page renders it once per request and
 * its links are never prefetched.
 *
 * Both views are READ ONLY but for the platform's tools (release S5-R2b).
 * On a member's view, its Active sessions block: "End this session" on each
 * row, and "End all sessions" and "Sign out everywhere and require a new
 * password" under the list (components/platform/member-session-tools.tsx;
 * server/services/platform/session-tools.ts). On the organization's view
 * (part 2): "Pause key", "Release key" and "Revoke key" on each API key
 * row, and "Require authenticator for everyone" or "Restore previous rule"
 * under the authenticator rule (components/platform/organization-tools.tsx;
 * server/services/platform/organization-tools.ts). Each is pressed by hand,
 * confirmed in a dialog, and checked again on the server with a fresh code.
 * A session's full id is never part of this page (a row carries the id's
 * first 8 characters only), nor a key's hash. The links go to other console
 * views and are never prefetched (opening one writes a viewed_org row).
 *
 * Every block answers on its own: one that could not be read says "Could not
 * load" and the others still show. The rows stack and wrap, and long values
 * break, so nothing here makes a 390 px screen scroll sideways. Times are in
 * the viewer's zone on the 12-hour clock (ConsoleMoment), as on the console's
 * security pages.
 */

const COULD_NOT_LOAD = 'Could not load. Reload this page to try again.';
const ORG_READ_ONLY =
  "Read only, except the key tools on each API key and the authenticator rule's tools, which ask for your authenticator code and a confirmation, and are recorded in the platform audit trail. Opening this view is recorded there too.";
const MEMBER_READ_ONLY =
  'Read only, except the session tools under Active sessions, which ask for your authenticator code and a confirmation, and are recorded in the platform audit trail. Opening this view is recorded there too.';

const ROW =
  'flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-[18px] py-2.5 text-[13px] [overflow-wrap:anywhere]';
const QUIET = 'text-muted-foreground text-[12.5px]';

export async function PlatformSecurityDetailsSection({
  organizationId,
  memberId,
}: {
  organizationId: string;
  /** A member's id (already checked to be a uuid by the page), or null for the organization. */
  memberId: string | null;
}) {
  return (
    <section
      aria-label="Security details"
      data-slot="platform-security-details"
      className="flex min-w-0 max-w-full flex-col gap-4 overflow-x-clip"
    >
      {memberId === null
        ? await OrganizationDetails({ organizationId })
        : await MemberDetails({ organizationId, memberId })}
    </section>
  );
}

// ── One view: the lookup, the record, the blocks ───────────────────────────

/** Who is looking: the session the console's rule just passed, or null. */
async function viewer(): Promise<{ userId: string; email: string } | null> {
  const session = await getServerSession().catch(() => null);
  return session ? { userId: session.userId, email: session.email } : null;
}

/**
 * One member's view: the member found in the organization, the view written
 * as viewed_org against that organization with the member as its target user,
 * then the account's blocks. Never throws. `now` is for tests.
 */
export async function readMemberSecurityView(
  input: { organizationId: string; userId: string },
  now: number = Date.now(),
): Promise<MemberSecurityRead> {
  const target = await findSecurityDetailsMember(input);
  if (target.state !== 'found') return target;
  const actor = await viewer();
  if (!actor) return { state: 'refused' };
  const recorded = await recordPlatformAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: 'viewed_org',
    targetOrganizationId: target.organization.id,
    targetUserId: target.member.userId,
    detail: { name: target.organization.name, tab: 'security', view: 'member' },
  });
  if (!recorded) return { state: 'not_recorded', name: target.organization.name };
  const blocks = await readMemberSecurityBlocks({ userId: target.member.userId }, now);
  if (blocks.state === 'refused') return blocks;
  const { state: _blocks, ...rest } = blocks;
  return {
    state: 'read',
    organization: target.organization,
    member: target.member,
    ...rest,
    readAt: new Date(now).toISOString(),
  };
}

/**
 * One organization's view: the organization found, the view written as
 * viewed_org against it, then its blocks. Never throws. `now` is for tests.
 */
export async function readOrganizationSecurityView(
  input: { organizationId: string },
  now: number = Date.now(),
): Promise<OrganizationSecurityRead> {
  const target = await findSecurityDetailsOrganization(input);
  if (target.state !== 'found') return target;
  const actor = await viewer();
  if (!actor) return { state: 'refused' };
  const recorded = await recordPlatformAudit({
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: 'viewed_org',
    targetOrganizationId: target.organization.id,
    detail: { name: target.organization.name, tab: 'security', view: 'organization' },
  });
  if (!recorded) return { state: 'not_recorded', name: target.organization.name };
  const blocks = await readOrganizationSecurityBlocks(
    { organizationId: target.organization.id },
    now,
  );
  if (blocks.state === 'refused') return blocks;
  const { state: _blocks, ...rest } = blocks;
  return {
    state: 'read',
    organization: target.organization,
    ...rest,
    readAt: new Date(now).toISOString(),
  };
}

// ── What every view shares ─────────────────────────────────────────────────

/** When the server read this view: a cached page shows its old time. */
function ReadAt({ at, timeZone }: { at: string; timeZone: string | null }) {
  return (
    <p className={QUIET}>
      Read at <ConsoleMoment at={at} timeZone={timeZone} />
    </p>
  );
}

/** A view that stopped before its blocks: one sentence; nothing for a refusal. */
function Stopped({ stop, what }: { stop: SecurityDetailsStop; what: string }) {
  if (stop.state === 'refused') return null;
  if (stop.state === 'not_found') {
    return <p className="text-muted-foreground text-[13px]">{what} was not found.</p>;
  }
  if (stop.state === 'failed') {
    return (
      <p className="text-destructive text-[13px]">
        Could not check {what.toLowerCase()}. Reload this page to try again.
      </p>
    );
  }
  return (
    <p className="text-destructive text-[13px]">
      This view could not be recorded in the platform audit trail, so it is not shown. Reload this
      page to try again.
    </p>
  );
}

/** One block: "Could not load", its empty words, or its rows, with the cap said when it cut. */
function Block<T>({
  title,
  meta,
  block,
  empty,
  cappedWords,
  note,
  children,
}: {
  title: string;
  meta?: string;
  block: SecurityDetailsBlock<T>;
  empty: string;
  cappedWords?: string;
  /** A sentence under the rows, when there are rows. */
  note?: string | null;
  children: (rows: T[]) => React.ReactNode;
}) {
  return (
    <DetailSection
      title={title}
      headingLevel={3}
      aside={meta ? <DetailSectionMeta>{meta}</DetailSectionMeta> : undefined}
      flush
    >
      {block.state === 'failed' ? (
        <p className="text-destructive px-[18px] py-3 text-[13px]">{COULD_NOT_LOAD}</p>
      ) : block.rows.length === 0 ? (
        <p className="text-muted-foreground px-[18px] py-3 text-[13px]">{empty}</p>
      ) : (
        <>
          <ul className="divide-border divide-y">{children(block.rows)}</ul>
          {block.capped && cappedWords ? (
            <p className={`${QUIET} border-border border-t px-[18px] py-2.5`}>{cappedWords}</p>
          ) : null}
          {note ? (
            <p className={`${QUIET} border-border border-t px-[18px] py-2.5`}>{note}</p>
          ) : null}
        </>
      )}
    </DetailSection>
  );
}

function When({
  label,
  at,
  timeZone,
}: {
  label: string;
  at: string | null;
  timeZone: string | null;
}) {
  return (
    <span className={QUIET}>
      {label} {at ? <ConsoleMoment at={at} timeZone={timeZone} /> : 'never'}
    </span>
  );
}

function AnswerBadge({ status }: { status: 'open' | 'was_me' | 'not_me' }) {
  return (
    <Badge
      variant={status === 'not_me' ? 'destructive' : status === 'open' ? 'warning' : 'secondary'}
    >
      {signInAlertAnswerWords(status)}
    </Badge>
  );
}

function clientWords(client: 'web' | 'phone'): string {
  return client === 'phone' ? 'Phone app' : 'Web';
}

// ── One member ─────────────────────────────────────────────────────────────

const FACTOR_TYPE_WORDS: Record<MemberFactor['type'], string> = {
  totp: 'Authenticator app',
  phone: 'Phone',
  webauthn: 'Security key',
  other: 'Other',
};

async function MemberDetails({
  organizationId,
  memberId,
}: {
  organizationId: string;
  memberId: string;
}) {
  const read = await readMemberSecurityView({ organizationId, userId: memberId });
  if (read.state !== 'read') {
    return <Stopped stop={read} what="That member of this organization" />;
  }
  const timeZone = await readPlatformViewerTimeZone();
  // A courtesy, as the Users tab's menu: the tools are not offered for an
  // allowlisted address. The server refuses on Auth's own address regardless.
  return (
    <MemberView
      read={read}
      timeZone={timeZone}
      protectedAdmin={isPlatformAdmin(
        read.signInEmail !== undefined ? read.signInEmail : read.member.email,
      )}
    />
  );
}

/**
 * The member's addresses: one line when the profile email is the sign-in
 * email (or Auth was not read), both, labeled, when they differ. The tools
 * ask for the SIGN-IN email.
 */
function MemberEmails({
  profile,
  signIn,
}: {
  profile: string | null;
  signIn: string | null | undefined;
}) {
  const single = <span className="text-foreground">{profile ?? 'No email on file'}</span>;
  if (signIn === undefined) return single;
  if (signIn === null && profile === null) return single;
  if (
    signIn !== null &&
    profile !== null &&
    signIn.trim().toLowerCase() === profile.trim().toLowerCase()
  ) {
    return single;
  }
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-foreground">
        <span className="text-ink-2">Sign-in email: </span>
        {signIn ?? 'none'}
      </span>
      <span className="text-foreground">
        <span className="text-ink-2">Profile email: </span>
        {profile ?? 'none'}
      </span>
    </span>
  );
}

/** The member's view, from its read: exported for its tests. */
export function MemberView({
  read,
  timeZone,
  protectedAdmin = false,
}: {
  read: MemberSecurityDetails;
  timeZone: string | null;
  /** The member's email is on the platform allowlist: the session tools are not offered. */
  protectedAdmin?: boolean;
}) {
  const { member, organization } = read;
  const who = member.name ?? member.email ?? 'This member';
  return (
    <>
      <DetailSection
        title={`Security details: ${who}`}
        aside={
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            <DetailSectionLink
              href={`/platform/orgs/${organization.id}?tab=users`}
              prefetch={false}
            >
              Back to Users
            </DetailSectionLink>
            <DetailSectionLink
              href={`/platform/orgs/${organization.id}?tab=security`}
              prefetch={false}
            >
              Organization&apos;s security details
            </DetailSectionLink>
          </span>
        }
      >
        <div className="flex min-w-0 flex-col gap-2 text-[13px] [overflow-wrap:anywhere]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <MemberEmails profile={member.email} signIn={read.signInEmail} />
            {member.role ? <span className="text-ink-2">{member.role}</span> : null}
            {member.disabled ? <Badge variant="destructive">Disabled</Badge> : null}
          </div>
          <p className={QUIET}>
            The account&apos;s details, the same in every organization it belongs to.{' '}
            {MEMBER_READ_ONLY} {consoleZoneNote(timeZone)}
          </p>
          <ReadAt at={read.readAt} timeZone={timeZone} />
        </div>
      </DetailSection>

      <SessionsBlock read={read} who={who} timeZone={timeZone} protectedAdmin={protectedAdmin} />

      <Block
        title="Authenticators"
        meta="Newest first"
        block={read.factors}
        empty="No authenticator."
        cappedWords="Showing the newest 20."
      >
        {(rows) =>
          rows.map((f, i) => (
            <li key={i} className={ROW}>
              <span className="text-foreground font-medium">
                {/* The reserved name says what the factor claims to be, not that it is one. */}
                {f.bridge ? "Under the passkey second step's reserved name" : (f.name ?? 'No name')}
              </span>
              <span className="text-ink-2">{FACTOR_TYPE_WORDS[f.type]}</span>
              <Badge variant={f.verified ? 'success' : 'secondary'}>
                {f.verified ? 'Verified' : 'Not finished'}
              </Badge>
              <When label="Added" at={f.createdAt} timeZone={timeZone} />
            </li>
          ))
        }
      </Block>

      <Block
        title="Passkeys"
        meta="Newest first"
        block={read.passkeys}
        empty="No passkey."
        cappedWords="Showing the newest 20."
      >
        {(rows) =>
          rows.map((p, i) => (
            <li key={i} className={ROW}>
              <span className="text-foreground font-medium">{p.name}</span>
              {p.backedUp ? <Badge variant="secondary">Backed up</Badge> : null}
              <When label="Added" at={p.createdAt} timeZone={timeZone} />
              <When label="Last used" at={p.lastUsedAt} timeZone={timeZone} />
            </li>
          ))
        }
      </Block>

      <DetailSection title="Recovery codes" headingLevel={3}>
        {read.recoveryCodes.state === 'failed' ? (
          <p className="text-destructive text-[13px]">{COULD_NOT_LOAD}</p>
        ) : read.recoveryCodes.total === 0 ? (
          <p className="text-muted-foreground text-[13px]">None made.</p>
        ) : (
          <p className="text-foreground text-[13px]">
            {read.recoveryCodes.unused} of {read.recoveryCodes.total} unused.
          </p>
        )}
      </DetailSection>

      <Block
        title="Sign-in alerts"
        meta={`Last ${MEMBER_SIGN_IN_ALERT_DAYS} days, newest first`}
        block={read.signInAlerts}
        empty={`No sign-in alert in the last ${MEMBER_SIGN_IN_ALERT_DAYS} days.`}
        cappedWords={`Showing the newest ${MEMBER_SIGN_IN_ALERT_LIMIT}.`}
      >
        {(rows) =>
          rows.map((a, i) => (
            <li key={i} className={ROW}>
              <span className="text-foreground font-medium">{signInAlertKindWords(a)}</span>
              <span className="text-ink-2">{a.deviceLabel}</span>
              <span className="text-ink-2">{clientWords(a.client)}</span>
              <span className="text-ink-2">
                {signInAlertPlaceWords(a.country, a.city) ?? 'Place not known'}
              </span>
              <AnswerBadge status={a.status} />
              <span className={QUIET}>
                <ConsoleMoment at={a.createdAt} timeZone={timeZone} />
              </span>
            </li>
          ))
        }
      </Block>
    </>
  );
}

/**
 * Active sessions (release S5-R2b): what the member's own Active sessions list
 * shows, plus the session id's first 8 characters, newest activity first,
 * with "End this session" on each row and the account-wide tools under the
 * list. The tools stay in the footer whatever the list answered (a list that
 * could not be read does not stop "End all sessions", which does not need it).
 */
function SessionsBlock({
  read,
  who,
  timeZone,
  protectedAdmin,
}: {
  read: MemberSecurityDetails;
  who: string;
  timeZone: string | null;
  protectedAdmin: boolean;
}) {
  const { member, organization, sessions } = read;
  const known: SessionsKnown =
    sessions.state === 'failed' ? 'unknown' : sessions.rows.length === 0 ? 'none' : 'some';
  return (
    <DetailSection
      title="Active sessions"
      headingLevel={3}
      aside={<DetailSectionMeta>Newest activity first</DetailSectionMeta>}
      flush
      footer={
        <MemberSessionTools
          organizationId={organization.id}
          userId={member.userId}
          signInEmail={read.signInEmail}
          who={who}
          sessions={known}
          protectedAdmin={protectedAdmin}
        />
      }
    >
      {sessions.state === 'failed' ? (
        <p className="text-destructive px-[18px] py-3 text-[13px]">{COULD_NOT_LOAD}</p>
      ) : sessions.rows.length === 0 ? (
        <p className="text-muted-foreground px-[18px] py-3 text-[13px]">No active sessions.</p>
      ) : (
        <>
          <ul className="divide-border divide-y">
            {sessions.rows.map((s, i) => (
              <SessionRow
                key={i}
                session={s}
                organizationId={organization.id}
                userId={member.userId}
                who={who}
                timeZone={timeZone}
                protectedAdmin={protectedAdmin}
              />
            ))}
          </ul>
          {sessions.capped ? (
            <p className={`${QUIET} border-border border-t px-[18px] py-2.5`}>
              Showing the {MEMBER_SESSION_LIMIT} most recent sessions.
            </p>
          ) : null}
        </>
      )}
    </DetailSection>
  );
}

function SessionRow({
  session: s,
  organizationId,
  userId,
  who,
  timeZone,
  protectedAdmin,
}: {
  session: MemberSession;
  organizationId: string;
  userId: string;
  who: string;
  timeZone: string | null;
  protectedAdmin: boolean;
}) {
  const shown = s.customName ?? s.device;
  return (
    <li className={ROW}>
      <span className="text-foreground font-medium">{shown}</span>
      {s.customName ? <span className="text-ink-2">{s.device}</span> : null}
      {s.secondStep ? <Badge variant="success">Second step</Badge> : null}
      <span className="text-muted-foreground font-mono text-[12px]">{s.ip ?? 'unknown IP'}</span>
      <When label="Signed in" at={s.signedInAt} timeZone={timeZone} />
      <When label="Last active" at={s.lastActiveAt} timeZone={timeZone} />
      {s.endsAt ? <When label="Ends" at={s.endsAt} timeZone={timeZone} /> : null}
      <span className="text-muted-foreground font-mono text-[12px]">Session {s.ref}</span>
      {protectedAdmin ? null : (
        <EndSessionButton
          organizationId={organizationId}
          userId={userId}
          session={{ ref: s.ref, signedInAt: s.signedInAt }}
          device={shown}
          who={who}
        />
      )}
    </li>
  );
}

// ── One organization ───────────────────────────────────────────────────────

const KEY_STATUS: Record<
  OrgApiKey['status'],
  { words: string; variant: 'success' | 'destructive' | 'secondary' | 'warning' }
> = {
  active: { words: 'Active', variant: 'success' },
  revoked: { words: 'Revoked', variant: 'destructive' },
  expired: { words: 'Expired', variant: 'secondary' },
  paused: { words: 'Paused', variant: 'warning' },
};

/** The sentence under the keys about the platform's pause records, when there is one. */
function pauseRecordsNote(state: 'read' | 'capped' | 'failed' | undefined): string | null {
  if (state === 'failed') {
    return 'Whether a key was paused by the platform could not be read, so Release key is not offered. Reload this page to try again.';
  }
  if (state === 'capped') {
    return "The platform's pause records were not read in full for some keys. Those keys say so below and show no Release key. Reload this page to try again.";
  }
  return null;
}

/** What each rule asks, in plain words. */
const RULE_MEANS: Record<AuthenticatorRule['policy'], string> = {
  optional: 'Members choose whether to use an authenticator.',
  admins_required: 'Owners and admins must use an authenticator; other members choose.',
  all_required: 'Every member must use an authenticator.',
};

function ruleWords(policy: AuthenticatorRule['policy']): string {
  return briefingPolicyLabel(policy) ?? policy;
}

/**
 * The organization's authenticator rule (T6): the rule now, in plain words;
 * the platform's raise, if there is one; and the tools.
 */
function AuthenticatorRuleBlock({
  read,
  timeZone,
}: {
  read: OrganizationSecurityDetails;
  timeZone: string | null;
}) {
  const { organization, authenticatorRule: block } = read;
  if (block.state === 'failed') {
    return (
      <DetailSection title="Authenticator rule" headingLevel={3}>
        <p className="text-destructive text-[13px]">{COULD_NOT_LOAD}</p>
      </DetailSection>
    );
  }
  const { policy, raise } = block.rule;
  return (
    <DetailSection
      title="Authenticator rule"
      headingLevel={3}
      footer={
        <AuthenticatorRuleTools
          organizationId={organization.id}
          organizationName={organization.name}
          policy={policy}
          raise={raise}
          timeZone={timeZone}
        />
      }
    >
      <div className="flex min-w-0 flex-col gap-1 text-[13px] [overflow-wrap:anywhere]">
        <p className="text-foreground">
          <span className="font-medium">Now: {ruleWords(policy)}.</span> {RULE_MEANS[policy]}
        </p>
        {raise.state === 'open' ? (
          <p className={QUIET}>
            Raised to {ruleWords('all_required')} by the platform on{' '}
            <ConsoleMoment at={raise.since} timeZone={timeZone} />; before that it was{' '}
            {ruleWords(raise.previousPolicy)}.
          </p>
        ) : raise.state === 'changed_by_org' ? (
          <p className={QUIET}>
            The platform raised this rule on <ConsoleMoment at={raise.since} timeZone={timeZone} />,
            and it has been changed in the organization since (see the audit log below), so Restore
            is not offered.
          </p>
        ) : null}
      </div>
    </DetailSection>
  );
}

async function OrganizationDetails({ organizationId }: { organizationId: string }) {
  const read = await readOrganizationSecurityView({ organizationId });
  if (read.state !== 'read') return <Stopped stop={read} what="This organization" />;
  const timeZone = await readPlatformViewerTimeZone();
  return <OrganizationView read={read} timeZone={timeZone} />;
}

/** The organization's view, from its read: exported for its tests. */
export function OrganizationView({
  read,
  timeZone,
}: {
  read: OrganizationSecurityDetails;
  timeZone: string | null;
}) {
  const { organization, signInAlerts } = read;
  return (
    <>
      <DetailSection
        title={`Security details: ${organization.name}`}
        aside={
          <DetailSectionLink href={`/platform/orgs/${organization.id}`} prefetch={false}>
            Back to Overview
          </DetailSectionLink>
        }
      >
        <p className={`${QUIET} [overflow-wrap:anywhere]`}>
          {ORG_READ_ONLY} A member&apos;s own details open from their row on the Users tab.{' '}
          {consoleZoneNote(timeZone)}
        </p>
        <ReadAt at={read.readAt} timeZone={timeZone} />
      </DetailSection>

      <Block
        title="API keys"
        meta="Newest first"
        block={read.apiKeys}
        empty="No API keys."
        cappedWords="Showing the newest 100."
        note={read.apiKeys.state === 'ok' ? pauseRecordsNote(read.apiKeys.pauseRecords) : null}
      >
        {(rows) =>
          rows.map((k, i) => (
            <li key={k.id ?? `row-${i}`} className={ROW}>
              <span className="text-foreground font-medium">{k.name}</span>
              <Badge variant={KEY_STATUS[k.status].variant}>{KEY_STATUS[k.status].words}</Badge>
              <span className="text-muted-foreground font-mono text-[12px]">
                {k.keyPrefix}…··· · {k.scopes.length > 0 ? k.scopes.join(', ') : 'no scopes'}
              </span>
              <When label="Made" at={k.createdAt} timeZone={timeZone} />
              <When label="Last used" at={k.lastUsedAt} timeZone={timeZone} />
              {k.pauseUnread ? (
                <span className="text-muted-foreground text-[12.5px]">
                  Whether the platform paused this key could not be read in full, so Release key is
                  not offered.
                </span>
              ) : null}
              {k.platformHold ? (
                <span className="text-foreground text-[12.5px]">
                  Paused by the platform since{' '}
                  <ConsoleMoment at={k.platformHold.since} timeZone={timeZone} />
                  {k.platformHold.until ? (
                    <>
                      , until <ConsoleMoment at={k.platformHold.until} timeZone={timeZone} />
                    </>
                  ) : (
                    ', until released'
                  )}
                </span>
              ) : k.platformPause ? (
                <span className="text-foreground text-[12.5px]">
                  Paused by the platform the earlier way (by its expiry) since{' '}
                  <ConsoleMoment at={k.platformPause.since} timeZone={timeZone} />
                </span>
              ) : k.status !== 'revoked' && k.expiresAt ? (
                <When
                  label={k.status === 'expired' ? 'Expired' : 'Expires'}
                  at={k.expiresAt}
                  timeZone={timeZone}
                />
              ) : null}
              {k.platformHold?.releaseOverdue ? (
                <Badge variant="warning">Release overdue</Badge>
              ) : null}
              {k.id ? (
                <ApiKeyTools
                  organizationId={organization.id}
                  organizationName={organization.name}
                  apiKey={{
                    id: k.id,
                    name: k.name,
                    prefix: k.keyPrefix,
                    status: k.status,
                    expiresAt: k.expiresAt,
                    platformHold: k.platformHold,
                    platformPause: k.platformPause
                      ? {
                          ...k.platformPause,
                          previousPassed:
                            k.platformPause.previousExpiresAt !== null &&
                            Date.parse(k.platformPause.previousExpiresAt) <=
                              Date.parse(read.readAt),
                        }
                      : null,
                  }}
                  timeZone={timeZone}
                />
              ) : null}
            </li>
          ))
        }
      </Block>

      <AuthenticatorRuleBlock read={read} timeZone={timeZone} />

      <Block
        title="Sign-in alerts"
        meta={`Last ${ORG_SIGN_IN_ALERT_DAYS} days, newest first`}
        block={signInAlerts}
        empty={`No sign-in alert for a member in the last ${ORG_SIGN_IN_ALERT_DAYS} days.`}
        cappedWords={`Showing the newest ${ORG_SIGN_IN_ALERT_LIMIT}.`}
      >
        {(rows) =>
          rows.map((a, i) => (
            <li key={i} className={ROW}>
              <span className="text-foreground font-medium">
                {a.memberName ?? a.memberEmail ?? 'A member'}
              </span>
              {a.memberName && a.memberEmail ? (
                <span className={QUIET}>{a.memberEmail}</span>
              ) : null}
              <span className="text-ink-2">{signInAlertKindWords(a)}</span>
              <span className="text-ink-2">{a.deviceFamily}</span>
              <span className="text-ink-2">{clientWords(a.client)}</span>
              <span className="text-ink-2">
                {signInAlertPlaceWords(a.country, a.city) ?? 'Place not known'}
              </span>
              <AnswerBadge status={a.status} />
              <span className={QUIET}>
                <ConsoleMoment at={a.createdAt} timeZone={timeZone} />
              </span>
            </li>
          ))
        }
      </Block>
      {signInAlerts.state === 'ok' && signInAlerts.membersCapped ? (
        <p className={QUIET}>
          Showing alerts for the {ORG_ALERT_MEMBER_CAP.toLocaleString('en-US')} most recently added
          members.
        </p>
      ) : null}

      <Block
        title="Audit log"
        meta={`The newest ${ORG_AUDIT_LIMIT}`}
        block={read.audit}
        empty="No audit entries."
        cappedWords={`Showing the newest ${ORG_AUDIT_LIMIT} only.`}
      >
        {(rows) =>
          rows.map((e, i) => (
            <li key={i} className={ROW}>
              <span className={QUIET}>
                <ConsoleMoment at={e.createdAt} timeZone={timeZone} />
              </span>
              <span className="text-foreground font-medium">{formatAuditEvent(e.event)}</span>
              <span className="text-ink-2">
                {e.actorName ?? e.actorEmail ?? (e.actorDeleted ? DELETED_USER_LABEL : 'System')}
              </span>
              {e.actorName && e.actorEmail ? <span className={QUIET}>{e.actorEmail}</span> : null}
              {e.entityType ? (
                <span className="text-ink-2">{formatEntityType(e.entityType)}</span>
              ) : null}
              {e.ip ? (
                <span className="text-muted-foreground font-mono text-[12px]">{e.ip}</span>
              ) : null}
            </li>
          ))
        }
      </Block>
    </>
  );
}
