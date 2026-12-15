'use client';

import { Copy, Loader2, Mail, MoreHorizontal, Send, Trash2, Truck, UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { DetailSection } from '@/components/patterns/detail-section';
import { PageHeader } from '@/components/patterns/page-header';
import { AuthenticatorSetUpSection } from '@/components/team/authenticator-set-up-section';
import { avatarHue } from '@/components/team/avatar-hue';
import { CategoryAccessCard } from '@/components/team/category-access-card';
import { removeDialogText } from '@/components/team/remove-member-copy';
import { RoleBadge } from '@/components/team/role-badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox, CheckboxGlyph } from '@/components/ui/checkbox';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isControlFlow } from '@/lib/control-flow';
import {
  isActionOutOfDate,
  requestFailedMessage,
  requestUnconfirmedMessage,
  requestUnconfirmedReloadMessage,
} from '@/lib/request-failure';
import {
  getMemberOpenWorkAction,
  inviteMemberAction,
  removeMemberAction,
  resendInviteAction,
  revokeInviteAction,
  sendMemberPasswordResetAction,
  setMemberChartersAction,
  setMemberDriverAction,
  setMemberWarehouseAccessAction,
  transferOwnershipAction,
  updateMemberRoleAction,
} from '@/server/actions/team';
import { formatRelative } from '@/lib/utils';
import type { MemberOpenWorkResult } from '@/server/services/team';

import {
  formatOrgDateTime,
  ROLES,
  ROLE_LABELS,
  type AuthenticatorSetUpState,
  type InviteableRole,
  type Role,
} from '@stockpilot/core';

interface Member {
  id: string;
  /** user_profile.id — distinct from organization_members.id. Needed for
   *  per-user grants like category access (which live on the user, not the
   *  membership row). */
  userId: string;
  role: Role;
  invitedAt: string | null;
  acceptedAt: string | null;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  /** The member's primary warehouse assignment (charters are warehouse-scoped).
   *  null when the member has no warehouse assignment (e.g. owner/admin) — the
   *  Charters edit affordance is hidden in that case. */
  warehouseId: string | null;
  /** charter_ids the member currently oversees at `warehouseId`. Empty = "all
   *  charters" at that warehouse. */
  charterIds: string[];
  /** Member may access every warehouse in the org, including future ones
   *  (organization_members.all_warehouses, 0280). When true, `warehouseId`
   *  is just the primary of the materialized per-warehouse rows. */
  allWarehouses: boolean;
  /** Marked delivery driver — only these members populate the
   *  Assign-delivery picker on orders. */
  isDriver: boolean;
  /** Set when a platform god-admin disabled this account (mig 0308).
   *  STATUS ONLY — disabled_reason/disabled_by are never sent to this page
   *  (0311 keeps them service-role-only). Disable doesn't remove
   *  membership, so a disabled member still appears in this list. */
  disabledAt: string | null;
}

/** A charter a member holds that the active charter list lacks (S44). */
interface UnlistedCharter {
  id: string;
  name: string;
  status: 'active' | 'inactive' | 'archived';
}

interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  acceptUrl: string;
}

interface TeamManagerProps {
  currentUserRole: Role;
  /** The signed-in member's user id: their own row offers neither Change role
   *  nor Remove, which the service refuses for one's own membership. */
  currentUserId: string;
  members: Member[];
  pendingInvites: PendingInvite[];
  /** The read-only Authenticator set-up list (0628): the rows or a failed read. Not passed, not drawn: the page passes it only to an owner or admin who holds Invite members. */
  authenticatorSetUp?: AuthenticatorSetUpState;
  charters: Array<{ id: string; name: string }>;
  /** Charters that members hold and `charters` (the active list) lacks, by id,
   *  with name and status: an archived or inactive charter keeps its links and
   *  assignments, so the member Charters dialog names it and keeps it (S44).
   *  Labels only; empty when none is held or the read failed. */
  unlistedCharters?: UnlistedCharter[];
  warehouses: Array<{ id: string; name: string }>;
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  /** All active categories in the org. Drives the viewer category-access
   *  picker on the member-row dropdown. */
  allCategories: Array<{ id: string; name: string }>;
  /** Map of user_id → granted category_ids for all viewers in the org.
   *  Empty list (or missing) = unrestricted. */
  grantsByUser: Record<string, string[]>;
  charterSingular: string;
  warehouseSingular: string;
  /**
   * The organization's time zone (resolveOrgTimezone of its stored zone). The
   * page renders this component on the server first, so a time printed with
   * the runtime's zone was the server's (UTC on Vercel), and React keeps a
   * server attribute that differs while it hydrates (B9 review).
   */
  timeZone: string;
  /** The page heading (the organization's name for Team in the sidebar,
   *  through effectiveNavLabel on the server page). Defaults to "Team". */
  title?: React.ReactNode;
  /** The line under the heading. */
  subline?: React.ReactNode;
}

const ASSIGNABLE_ROLES: Role[] = ROLES.filter((r) => r !== 'owner');

/**
 * What Send password reset says when it got no answer (B40; the owner's
 * sentence for this one place, 2026-12-07): the email may have been sent, and
 * only the member can say whether it arrived.
 */
export const RESET_LINK_UNCONFIRMED_COPY =
  "We couldn't confirm that the reset link was sent. Check with the member before trying again.";

export function TeamManager({
  currentUserRole,
  currentUserId,
  members,
  pendingInvites,
  authenticatorSetUp,
  charters,
  unlistedCharters = [],
  warehouses,
  warehouseCharters,
  allCategories,
  grantsByUser,
  charterSingular,
  warehouseSingular,
  timeZone,
  title = 'Team',
  subline,
}: TeamManagerProps) {
  const [inviteOpen, setInviteOpen] = React.useState(false);

  return (
    <div className="flex flex-col gap-4">
      {/* The header lives here, not on the server page, because its one
          accent action opens this component's invite dialog. The gate is
          unchanged: the button is for owners and admins only (the page
          itself is gated on members:invite). */}
      <PageHeader
        title={title}
        subline={subline}
        primaryAction={
          currentUserRole === 'owner' || currentUserRole === 'admin' ? (
            <Button variant="gradient" onClick={() => setInviteOpen(true)}>
              <UserPlus className="h-4 w-4" /> Invite member
            </Button>
          ) : undefined
        }
      />

      <DetailSection headingId="team-members-heading" title={`Members (${members.length})`} flush>
        <Table scrollLabelledBy="team-members-heading" className="min-w-[760px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Person</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>{warehouseSingular} access</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Joined</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <MemberRow
                key={m.id}
                member={m}
                currentUserRole={currentUserRole}
                currentUserId={currentUserId}
                allCategories={allCategories}
                initiallyGranted={grantsByUser[m.userId] ?? []}
                charters={charters}
                unlistedCharters={unlistedCharters}
                warehouses={warehouses}
                warehouseCharters={warehouseCharters}
                charterSingular={charterSingular}
                warehouseSingular={warehouseSingular}
                timeZone={timeZone}
              />
            ))}
          </TableBody>
        </Table>
      </DetailSection>

      {pendingInvites.length > 0 && (
        <DetailSection
          headingId="team-invites-heading"
          title={`Pending invites (${pendingInvites.length})`}
          flush
        >
          <Table scrollLabelledBy="team-invites-heading" className="min-w-[640px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pendingInvites.map((inv) => (
                <InviteRow key={inv.id} invite={inv} />
              ))}
            </TableBody>
          </Table>
        </DetailSection>
      )}

      <AuthenticatorSetUpSection
        state={authenticatorSetUp}
        people={members.map((m) => ({
          id: m.id,
          fullName: m.fullName,
          email: m.email,
          role: m.role,
        }))}
      />

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        charters={charters}
        warehouses={warehouses}
        warehouseCharters={warehouseCharters}
        charterSingular={charterSingular}
        warehouseSingular={warehouseSingular}
      />
    </div>
  );
}

function MemberRow({
  member,
  currentUserRole,
  currentUserId,
  allCategories,
  initiallyGranted,
  charters,
  unlistedCharters,
  warehouses,
  warehouseCharters,
  charterSingular,
  warehouseSingular,
  timeZone,
}: {
  member: Member;
  currentUserRole: Role;
  currentUserId: string;
  allCategories: Array<{ id: string; name: string }>;
  initiallyGranted: string[];
  charters: Array<{ id: string; name: string }>;
  unlistedCharters: UnlistedCharter[];
  warehouses: Array<{ id: string; name: string }>;
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  charterSingular: string;
  warehouseSingular: string;
  timeZone: string;
}) {
  const router = useRouter();
  const [removeOpen, setRemoveOpen] = React.useState(false);
  const [removeBusy, setRemoveBusy] = React.useState(false);
  // B94: Remove releases the person's open work here (migration 0515), so the
  // dialog reads how much when it opens. The ref drops an answer from an
  // earlier opening that lands after a newer one was asked.
  const [openWork, setOpenWork] = React.useState<{ kind: 'loading' } | MemberOpenWorkResult>({
    kind: 'loading',
  });
  const openWorkAsk = React.useRef(0);
  // Why the last Remove was refused, shown inside the dialog: a toast alone
  // sits behind it (pattern #20). Cleared on open and on each try.
  const [removeError, setRemoveError] = React.useState<string | null>(null);
  const [transferOpen, setTransferOpen] = React.useState(false);
  const [transferPassword, setTransferPassword] = React.useState('');
  const [transferAck, setTransferAck] = React.useState(false);
  const [transferBusy, setTransferBusy] = React.useState(false);
  const [categoryAccessOpen, setCategoryAccessOpen] = React.useState(false);
  const [chartersOpen, setChartersOpen] = React.useState(false);
  const [warehouseAccessOpen, setWarehouseAccessOpen] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const [resetBusy, setResetBusy] = React.useState(false);
  const initials = (member.fullName || member.email)
    .split(/\s+/)
    .map((s) => s[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('');

  const canManage =
    (currentUserRole === 'owner' || currentUserRole === 'admin') && member.role !== 'owner';
  // Same admin-only predicate that gates the row's action menu and the
  // "Invite member" button — status-only visibility (never the reason or
  // who disabled them; those columns aren't sent to this page at all, see
  // TeamService.listMembers). Deliberately WITHOUT canManage's
  // `member.role !== 'owner'` exclusion: that exclusion exists so admins
  // can't act on an owner's row, not to hide an owner's disabled status
  // from them — an org owner can be disabled by a platform god-admin same
  // as anyone else.
  const canSeeDisabledStatus = currentUserRole === 'owner' || currentUserRole === 'admin';
  // Only the owner can hand off the role, and only to an accepted (non-owner) member.
  const canTransferOwnership =
    currentUserRole === 'owner' && member.role !== 'owner' && member.acceptedAt !== null;
  // Charters are warehouse-scoped, so the per-member editor only applies to a
  // member who actually has a warehouse assignment (staff/viewer/manager). Hide
  // for owners/admins with no warehouse.
  const canManageCharters = canManage && member.warehouseId !== null;
  // Warehouse access editing only means something for warehouse-locked roles
  // (staff/viewer). Manager/admin/owner bypass warehouse scoping entirely.
  const isWarehouseScopedRole = member.role === 'staff' || member.role === 'viewer';
  const canManageWarehouseAccess = canManage && isWarehouseScopedRole;
  // The signed-in member's own row. The service refuses a change of one's own
  // role and one's own removal (server/services/team.ts updateMemberRole and
  // removeMember), so the menu offers neither here; the rest of it stays.
  const isOwnRow = member.userId === currentUserId;
  const canChangeRoleOrRemove = canManage && !isOwnRow;
  // Without those two, a row whose other entries are all absent would open an
  // empty menu, so it gets no menu button.
  const hasRowMenu =
    canManage &&
    (canChangeRoleOrRemove ||
      member.acceptedAt !== null ||
      canManageWarehouseAccess ||
      canManageCharters ||
      member.role === 'viewer' ||
      canTransferOwnership);
  const displayName = member.fullName ?? member.email;
  const removeText = removeDialogText(openWork, displayName, warehouseSingular);
  // "Warehouse access" cell: All warehouses > assigned warehouse name > em
  // dash (no assignment — e.g. admins, who aren't scoped anyway).
  const assignedWarehouseName = member.warehouseId
    ? (warehouses.find((w) => w.id === member.warehouseId)?.name ?? null)
    : null;
  const accessLabel = member.allWarehouses
    ? `All ${warehouseSingular.toLowerCase()}s`
    : (assignedWarehouseName ?? '—');

  async function changeRole(role: Role) {
    let res: Awaited<ReturnType<typeof updateMemberRoleAction>>;
    try {
      res = await updateMemberRoleAction({ memberId: member.id, role });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the role may have been changed: the row
      // still shows the old one, so the person is told to reload and look.
      // Choosing the same role again is safe: when the member already has it,
      // the server changes and records nothing (server/services/team.ts
      // updateMemberRole).
      toast.error(requestUnconfirmedReloadMessage(e, 'the role was changed', "the member's role"));
      return;
    }
    if (!res.ok) toast.error(res.error.message);
    else {
      toast.success('Role updated.');
      router.refresh();
    }
  }

  async function toggleDriver() {
    const next = !member.isDriver;
    let res: Awaited<ReturnType<typeof setMemberDriverAction>>;
    try {
      res = await setMemberDriverAction({ memberId: member.id, isDriver: next });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The same press sends the same value again
      // (server/services/team.ts setDeliveryDriver sets it), so it is safe to
      // repeat.
      toast.error(
        requestFailedMessage(
          e,
          next
            ? `mark ${displayName} as a delivery driver`
            : `remove ${displayName} as a delivery driver`,
        ),
      );
      return;
    }
    if (!res.ok) toast.error(res.error.message);
    else {
      toast.success(
        next
          ? `${displayName} marked as a delivery driver.`
          : `${displayName} is no longer a delivery driver.`,
      );
      router.refresh();
    }
  }

  async function openRemove() {
    setRemoveError(null);
    setOpenWork({ kind: 'loading' });
    setRemoveOpen(true);
    const ask = ++openWorkAsk.current;
    let next: MemberOpenWorkResult;
    try {
      const res = await getMemberOpenWorkAction(member.id);
      next = res.ok ? res.data : { kind: 'failed' };
    } catch (e) {
      // A signed-out session redirects: the router is already navigating.
      if (isControlFlow(e)) return;
      next = { kind: 'failed' };
    }
    if (ask === openWorkAsk.current) setOpenWork(next);
  }

  async function confirmRemove() {
    setRemoveError(null);
    setRemoveBusy(true);
    let res: Awaited<ReturnType<typeof removeMemberAction>>;
    try {
      res = await removeMemberAction(member.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the member may have been removed and their
      // open work released. A second Remove would only answer that they were
      // already removed (server/services/team.ts removeMember), but the
      // person is told to look first: this changes who has access.
      const message = requestUnconfirmedMessage(e, 'the member was removed', 'the Team page');
      setRemoveError(message);
      toast.error(message);
      return;
    } finally {
      setRemoveBusy(false);
    }
    if (!res.ok) {
      setRemoveError(res.error.message);
      toast.error(res.error.message);
      return;
    }
    setRemoveOpen(false);
    toast.success(`"${displayName}" removed from the organization.`);
    router.refresh();
  }

  async function confirmSendReset() {
    setResetBusy(true);
    let res: Awaited<ReturnType<typeof sendMemberPasswordResetAction>>;
    try {
      res = await sendMemberPasswordResetAction(member.userId);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the email may have been sent. The dialog
      // stays open; nothing is sent again unless the button is pressed. A
      // page older than the server sent nothing at all.
      toast.error(
        isActionOutOfDate(e)
          ? requestUnconfirmedMessage(e, 'the reset link was sent', 'with the member')
          : RESET_LINK_UNCONFIRMED_COPY,
      );
      return;
    } finally {
      setResetBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setResetOpen(false);
    toast.success(`Reset link sent to ${member.email}.`);
  }

  async function confirmTransfer() {
    if (!transferPassword) {
      toast.error('Enter your password to confirm.');
      return;
    }
    if (!transferAck) {
      toast.error('Acknowledge the consequences before transferring.');
      return;
    }
    setTransferBusy(true);
    let res: Awaited<ReturnType<typeof transferOwnershipAction>>;
    try {
      res = await transferOwnershipAction({
        targetMemberId: member.id,
        password: transferPassword,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and ownership may have moved. A second try
      // from the former owner would be refused (the action asks for the owner
      // role), so the person is told to look first.
      toast.error(requestUnconfirmedMessage(e, 'ownership was transferred', 'the Team page'));
      return;
    } finally {
      setTransferBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setTransferOpen(false);
    setTransferPassword('');
    setTransferAck(false);
    toast.success(
      `Ownership transferred to ${displayName}. You are now an admin in this organization.`,
    );
    router.refresh();
  }

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-3">
          <Avatar className="h-8 w-8" data-glass-role="member-avatar">
            {member.avatarUrl && (
              <AvatarImage src={member.avatarUrl} alt={member.fullName ?? member.email} />
            )}
            <AvatarFallback data-glass-role="member-initials" data-glass-hue={avatarHue(member.id)}>
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="text-foreground truncate font-medium">
              {member.fullName ?? member.email}
            </p>
            <p className="text-muted-foreground truncate text-[12px]">{member.email}</p>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-1.5">
          <RoleBadge role={member.role} />
          {member.isDriver && (
            <Badge
              variant="success"
              title="Delivery driver — appears in the Assign-delivery picker"
              className="gap-1"
            >
              <Truck aria-hidden className="size-3" /> Driver
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground text-[12.5px]">{accessLabel}</TableCell>
      <TableCell className="text-muted-foreground text-[12.5px]">
        <div className="flex items-center gap-1.5">
          <span>{member.acceptedAt ? 'Active' : 'Invited'}</span>
          {canSeeDisabledStatus && member.disabledAt && (
            <Badge
              variant="destructive"
              // The organization's time, the same on the server and in the
              // browser (a bare toLocaleString() kept the server's UTC time).
              title={`Disabled ${formatOrgDateTime(
                member.disabledAt,
                { dateStyle: 'medium', timeStyle: 'short' },
                timeZone,
              )}`}
            >
              Disabled
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell
        className="text-muted-foreground text-right text-[12.5px] tabular-nums"
        suppressHydrationWarning
      >
        {member.acceptedAt ? formatRelative(member.acceptedAt) : '—'}
      </TableCell>
      <TableCell>
        {hasRowMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={`Actions for ${displayName}`}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canChangeRoleOrRemove && (
                <>
                  <DropdownMenuLabel>Change role</DropdownMenuLabel>
                  {ASSIGNABLE_ROLES.map((r) => (
                    <DropdownMenuItem
                      key={r}
                      disabled={member.role === r}
                      onClick={() => changeRole(r)}
                    >
                      {r.charAt(0).toUpperCase() + r.slice(1)}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                </>
              )}
              {/* Only accepted members can be handed deliveries. */}
              {member.acceptedAt !== null && (
                <DropdownMenuItem onClick={() => void toggleDriver()}>
                  <Truck className="mr-2 h-4 w-4" />
                  {member.isDriver ? 'Remove delivery driver' : 'Mark as delivery driver'}
                </DropdownMenuItem>
              )}
              {canManageWarehouseAccess && (
                <DropdownMenuItem onClick={() => setWarehouseAccessOpen(true)}>
                  {warehouseSingular} access…
                </DropdownMenuItem>
              )}
              {canManageCharters && (
                <DropdownMenuItem onClick={() => setChartersOpen(true)}>
                  {charterSingular}s…
                </DropdownMenuItem>
              )}
              {member.role === 'viewer' && (
                <DropdownMenuItem onClick={() => setCategoryAccessOpen(true)}>
                  Category access…
                </DropdownMenuItem>
              )}
              {/* Only accepted members have an account to recover — pending
                  invitees get "Resend invite" in the invites table instead. */}
              {member.acceptedAt !== null && (
                <DropdownMenuItem onClick={() => setResetOpen(true)}>
                  Send password reset…
                </DropdownMenuItem>
              )}
              {canTransferOwnership && (
                <DropdownMenuItem onClick={() => setTransferOpen(true)}>
                  Transfer ownership…
                </DropdownMenuItem>
              )}
              {canChangeRoleOrRemove && (
                <DropdownMenuItem onClick={() => void openRemove()} className="text-destructive">
                  <Trash2 className="mr-2 h-4 w-4" /> Remove
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <DestructiveConfirm
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          title="Remove member?"
          description={
            <div className="space-y-2">
              <p>{removeText.description}</p>
              {removeText.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          }
          confirmLabel="Remove"
          pending={removeBusy}
          error={removeError}
          onConfirm={confirmRemove}
        />
        <DestructiveConfirm
          open={resetOpen}
          onOpenChange={setResetOpen}
          tone="primary"
          title="Send password reset?"
          description={`Email ${displayName} (${member.email}) a password-reset link? The link works once and expires in 1 hour.`}
          confirmLabel="Send reset link"
          pending={resetBusy}
          onConfirm={confirmSendReset}
        />
        {warehouseAccessOpen && (
          // Mounted only while open + freshly keyed so its state initializer
          // re-reads the member's current access each time (incl. after a
          // save + router.refresh()).
          <MemberWarehouseAccessDialog
            key={`${member.id}-warehouse-access`}
            open={warehouseAccessOpen}
            onOpenChange={setWarehouseAccessOpen}
            userId={member.userId}
            displayName={displayName}
            currentAllWarehouses={member.allWarehouses}
            currentWarehouseId={member.warehouseId}
            warehouses={warehouses}
            warehouseSingular={warehouseSingular}
            charterSingular={charterSingular}
          />
        )}
        {member.warehouseId && chartersOpen && (
          // Mounted only while open + freshly keyed so its state initializer
          // re-reads the member's current charters each time (incl. after a
          // save + router.refresh()).
          <MemberChartersDialog
            key={`${member.id}-charters`}
            open={chartersOpen}
            onOpenChange={setChartersOpen}
            userId={member.userId}
            warehouseId={member.warehouseId}
            displayName={displayName}
            currentCharterIds={member.charterIds}
            charters={charters}
            unlistedCharters={unlistedCharters}
            warehouseCharters={warehouseCharters}
            charterSingular={charterSingular}
            warehouseSingular={warehouseSingular}
          />
        )}
        <Dialog open={categoryAccessOpen} onOpenChange={setCategoryAccessOpen}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Category access — {displayName}</DialogTitle>
              <DialogDescription>
                Restrict which inventory categories this viewer can see. New categories appear here
                automatically — re-open this dialog later to grant access to them.
              </DialogDescription>
            </DialogHeader>
            <CategoryAccessCard
              targetUserId={member.userId}
              targetUserName={displayName}
              allCategories={allCategories}
              initiallyGranted={initiallyGranted}
            />
          </DialogContent>
        </Dialog>
        <Dialog
          open={transferOpen}
          onOpenChange={(v) => {
            if (transferBusy) return;
            setTransferOpen(v);
            if (!v) {
              setTransferPassword('');
              setTransferAck(false);
            }
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Transfer ownership to {displayName}?</DialogTitle>
              <DialogDescription>
                {displayName} will become the new owner of this organization. You'll be demoted to{' '}
                <strong>admin</strong> and lose owner-only permissions (billing, ownership transfer,
                deleting the organization). This action is reversible only if the new owner
                transfers it back.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="transfer-password">Confirm your password</Label>
                <Input
                  id="transfer-password"
                  type="password"
                  autoComplete="current-password"
                  value={transferPassword}
                  onChange={(e) => setTransferPassword(e.target.value)}
                  placeholder="Your account password"
                />
              </div>
              <Checkbox
                checked={transferAck}
                onCheckedChange={setTransferAck}
                className="text-muted-foreground items-start text-[12.5px] leading-5"
              >
                <span>
                  I understand I will be demoted to admin and {displayName} will control billing,
                  role policy, and ownership of this organization going forward.
                </span>
              </Checkbox>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setTransferOpen(false)}
                disabled={transferBusy}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={confirmTransfer}
                disabled={transferBusy || !transferPassword || !transferAck}
              >
                {transferBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Transfer ownership'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

function InviteRow({ invite }: { invite: PendingInvite }) {
  const router = useRouter();

  const [resending, setResending] = React.useState(false);
  const [revokeOpen, setRevokeOpen] = React.useState(false);
  const [revokeBusy, setRevokeBusy] = React.useState(false);

  async function copyLink() {
    await navigator.clipboard.writeText(invite.acceptUrl);
    toast.success('Invite link copied to clipboard.');
  }

  async function resend() {
    setResending(true);
    let res: Awaited<ReturnType<typeof resendInviteAction>>;
    try {
      res = await resendInviteAction(invite.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the email may have gone out: a second
      // Resend would send the person the reminder again and renew the expiry
      // again (server/services/team.ts resendInvite).
      toast.error(requestUnconfirmedMessage(e, 'the invite was resent', 'Pending invites'));
      return;
    } finally {
      setResending(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`Invite resent to "${invite.email}".`, {
      description: 'Same link as before. Expiry refreshed to 7 days.',
    });
    router.refresh();
  }

  async function confirmRevoke() {
    setRevokeBusy(true);
    let res: Awaited<ReturnType<typeof revokeInviteAction>>;
    try {
      res = await revokeInviteAction(invite.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the invite may have been revoked. A second
      // try would only answer that it is not there (server/services/team.ts
      // revokeInvite), but the person is told to look first: this changes who
      // can join.
      toast.error(requestUnconfirmedMessage(e, 'the invite was revoked', 'Pending invites'));
      return;
    } finally {
      setRevokeBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    setRevokeOpen(false);
    toast.success('Invite revoked.');
    router.refresh();
  }

  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <Mail aria-hidden className="text-muted-foreground h-4 w-4 shrink-0" />
          <span className="text-foreground truncate font-medium">{invite.email}</span>
        </div>
      </TableCell>
      <TableCell>
        <RoleBadge role={invite.role} />
      </TableCell>
      <TableCell className="text-muted-foreground text-[12.5px]" suppressHydrationWarning>
        {formatRelative(invite.expiresAt)}
      </TableCell>
      <TableCell>
        {/* 8 px between the 28 px buttons, so each keeps its own 44 px
            touch target on a phone (the Button's hit-area rule). */}
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" onClick={resend} disabled={resending}>
            {resending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Resend
          </Button>
          <Button variant="outline" size="sm" onClick={copyLink}>
            <Copy className="h-3.5 w-3.5" /> Copy link
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            onClick={() => setRevokeOpen(true)}
            aria-label={`Revoke invite for ${invite.email}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
        <DestructiveConfirm
          open={revokeOpen}
          onOpenChange={setRevokeOpen}
          title="Revoke invite?"
          description={`The pending invite for ${invite.email} will be cancelled. The accept link will stop working immediately. You can send a fresh invite anytime.`}
          confirmLabel="Revoke invite"
          pending={revokeBusy}
          onConfirm={confirmRevoke}
        />
      </TableCell>
    </TableRow>
  );
}

/**
 * A bordered, scrollable checkbox list of charters. Toggling a row adds/removes
 * its id from `selected`. Used both in the invite dialog and the per-member
 * "Charters" editor. Empty selection means "all charters at this warehouse" —
 * the caller renders that hint below.
 *
 * Each row is itself the control, an accessible `<button role="checkbox"
 * aria-checked>`, and draws the shared CheckboxGlyph inside (the shared
 * Checkbox must not sit inside another button), so the box looks like every
 * other checkbox in the app while what a click toggles stays the same.
 */
function CharterChecklist({
  charters,
  selected,
  onToggle,
  disabled,
  emptyHint,
}: {
  charters: Array<{ id: string; name: string }>;
  selected: string[];
  onToggle: (id: string) => void;
  disabled?: boolean;
  /** Rendered (muted, dashed) when there are no charters to pick. */
  emptyHint?: React.ReactNode;
}) {
  if (charters.length === 0) {
    return (
      <div className="border-line-strong bg-sunk text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-[12px]">
        {emptyHint}
      </div>
    );
  }
  return (
    <div
      className={
        disabled
          ? 'border-border bg-sunk divide-border max-h-[180px] divide-y overflow-y-auto rounded-lg border opacity-60'
          : 'border-border divide-border max-h-[180px] divide-y overflow-y-auto rounded-lg border'
      }
      aria-disabled={disabled}
    >
      {charters.map((c) => {
        const on = selected.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onToggle(c.id)}
            className="hover:bg-muted focus-visible:ring-ring group flex min-h-10 w-full items-center gap-2.5 px-3 py-2 text-left text-[13.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:hover:bg-transparent"
          >
            <CheckboxGlyph checked={on} />
            <span className="truncate">{c.name}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Per-member charter editor. Reconciles which charters an existing member
 * oversees at their (primary) warehouse via setMemberChartersAction. Empty
 * selection = "all charters" at that warehouse.
 *
 * The save REPLACES the member's set with what is ticked, so the dialog lists
 * every charter the member holds: the active ones the warehouse links, then
 * any held charter the active list lacks (an archived or inactive charter
 * keeps its links and assignments), ticked and named '(archived)' or
 * '(inactive)' (S44). A save keeps each one unless it is unticked.
 */
function MemberChartersDialog({
  open,
  onOpenChange,
  userId,
  warehouseId,
  displayName,
  currentCharterIds,
  charters,
  unlistedCharters,
  warehouseCharters,
  charterSingular,
  warehouseSingular,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  userId: string;
  warehouseId: string;
  displayName: string;
  currentCharterIds: string[];
  charters: Array<{ id: string; name: string }>;
  unlistedCharters: UnlistedCharter[];
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  charterSingular: string;
  warehouseSingular: string;
}) {
  const router = useRouter();

  // Every charter this member's warehouse links, at any status.
  const linkedIds = React.useMemo(
    () =>
      new Set(
        warehouseCharters
          .filter((wc) => wc.warehouse_id === warehouseId)
          .map((wc) => wc.charter_id),
      ),
    [warehouseCharters, warehouseId],
  );

  // The active charters it links: the ones offered to pick.
  const chartersForWarehouse = React.useMemo(
    () => charters.filter((c) => linkedIds.has(c.id)),
    [charters, linkedIds],
  );

  // Then every charter the member holds that those rows lack, named from the
  // active list or the page's read: '{name} (archived)', '{name} (inactive)',
  // or a neutral label when the read failed (never the id). Shown so a save
  // never drops a charter the admin could not see.
  const heldRows = React.useMemo(() => {
    const offered = new Set(chartersForWarehouse.map((c) => c.id));
    const activeName = new Map(charters.map((c) => [c.id, c.name]));
    const unlisted = new Map(unlistedCharters.map((c) => [c.id.toLowerCase(), c]));
    return [...new Set(currentCharterIds)]
      .filter((id) => !offered.has(id))
      .map((id) => {
        const listed = activeName.get(id);
        if (listed !== undefined) return { id, name: listed };
        const row = unlisted.get(id.toLowerCase());
        const name = row?.name.trim();
        if (!row || !name) {
          return { id, name: `${charterSingular} (name could not be loaded)` };
        }
        if (row.status === 'archived') return { id, name: `${name} (archived)` };
        if (row.status === 'inactive') return { id, name: `${name} (inactive)` };
        return { id, name };
      });
  }, [chartersForWarehouse, charters, unlistedCharters, currentCharterIds, charterSingular]);

  // Seed selection from EVERY charter the member holds, never pruned: an
  // assignment cannot outlive its warehouse link (the foreign key cascades),
  // and one the active list lacks is listed above, so what is ticked is what
  // they hold. The parent remounts this component with a fresh `key` each time
  // the dialog opens, so this initializer re-reads props after a save +
  // router.refresh() — no re-seed effect needed.
  const [selected, setSelected] = React.useState<string[]>(() => [...new Set(currentCharterIds)]);
  const [busy, setBusy] = React.useState(false);

  const toggleCharter = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id]));
  };

  async function save() {
    setBusy(true);
    let res: Awaited<ReturnType<typeof setMemberChartersAction>>;
    try {
      res = await setMemberChartersAction({ userId, warehouseId, charterIds: selected });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the access may have been saved: the dialog
      // stays open with the ticks, and the person is told to reload and look.
      // Saving the same ticks again leaves the member with exactly those
      // (server/services/team.ts setMemberCharterAssignments removes and adds
      // only the difference), so it is safe to repeat.
      toast.error(
        requestUnconfirmedReloadMessage(
          e,
          `the ${charterSingular.toLowerCase()} access was saved`,
          "the member's access",
        ),
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`${charterSingular} access updated for ${displayName}.`);
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (busy ? null : onOpenChange(v))}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {charterSingular} access — {displayName}
          </DialogTitle>
          <DialogDescription>
            {`Choose which ${charterSingular.toLowerCase()}s this member oversees at their ${warehouseSingular.toLowerCase()}. Leave all unchecked to give them every ${charterSingular.toLowerCase()} this ${warehouseSingular.toLowerCase()} services.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <CharterChecklist
            charters={[...chartersForWarehouse, ...heldRows]}
            selected={selected}
            onToggle={toggleCharter}
            disabled={busy}
            emptyHint={
              // Shown only with no row at all, so the member holds no charter
              // here and sees all of this warehouse's stock.
              linkedIds.size > 0
                ? `This ${warehouseSingular.toLowerCase()} has no active ${charterSingular.toLowerCase()}s linked. Restore one in Admin → ${charterSingular}s or link one in Admin → ${warehouseSingular}s — this member already sees all stock at this ${warehouseSingular.toLowerCase()}.`
                : `This ${warehouseSingular.toLowerCase()} has no ${charterSingular.toLowerCase()}s linked yet. Link some in Admin → ${warehouseSingular}s — this member already sees all stock at this ${warehouseSingular.toLowerCase()}.`
            }
          />
          <p className="text-muted-foreground text-[12px]">
            {selected.length > 0
              ? `Scoped to the selected ${charterSingular.toLowerCase()}${selected.length === 1 ? '' : 's'} at this ${warehouseSingular.toLowerCase()}.`
              : `No ${charterSingular.toLowerCase()} picked — they'll see every ${charterSingular.toLowerCase()} this ${warehouseSingular.toLowerCase()} services.`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="gradient" onClick={save} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const NONE_VALUE = '__none';
// Invite-dialog sentinel for "All warehouses" (0280). Submitted as
// allWarehouses: true with warehouseId null.
const ALL_VALUE = '__all';

/**
 * Per-member warehouse-access editor (staff/viewer only — other roles bypass
 * warehouse scoping). Radio between "All warehouses" and "One warehouse"
 * (+ a warehouse Select). Saves via setMemberWarehouseAccessAction:
 * All = flag on + a row per current warehouse (future ones covered by
 * trigger); One = flag off + assignments reconciled to exactly that
 * warehouse (removing assignments — and charter scoping — elsewhere).
 *
 * The two options are the shared RadioGroup (native radios under one name,
 * so the arrow keys move between them), with each option's hint as its
 * description.
 */
function MemberWarehouseAccessDialog({
  open,
  onOpenChange,
  userId,
  displayName,
  currentAllWarehouses,
  currentWarehouseId,
  warehouses,
  warehouseSingular,
  charterSingular,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  userId: string;
  displayName: string;
  currentAllWarehouses: boolean;
  currentWarehouseId: string | null;
  warehouses: Array<{ id: string; name: string }>;
  warehouseSingular: string;
  charterSingular: string;
}) {
  const router = useRouter();
  const whLower = warehouseSingular.toLowerCase();
  const [mode, setMode] = React.useState<'all' | 'one'>(currentAllWarehouses ? 'all' : 'one');
  const [warehouseId, setWarehouseId] = React.useState<string>(currentWarehouseId ?? '');
  const [busy, setBusy] = React.useState(false);

  async function save() {
    if (mode === 'one' && !warehouseId) {
      toast.error(`Pick a ${whLower}.`);
      return;
    }
    setBusy(true);
    let res: Awaited<ReturnType<typeof setMemberWarehouseAccessAction>>;
    try {
      res = await setMemberWarehouseAccessAction({
        userId,
        allWarehouses: mode === 'all',
        warehouseId: mode === 'one' ? warehouseId : null,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the access may have been saved: the dialog
      // stays open with the choice, and the person is told to reload and
      // look. Saving the same choice again leaves the member with the same
      // access (server/services/team.ts setMemberWarehouseAccess adds only
      // what is missing), so it is safe to repeat.
      toast.error(
        requestUnconfirmedReloadMessage(
          e,
          `the ${whLower} access was saved`,
          "the member's access",
        ),
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`${warehouseSingular} access updated for ${displayName}.`);
    onOpenChange(false);
    router.refresh();
  }

  const options: Array<{ value: 'all' | 'one'; label: string; hint: string }> = [
    {
      value: 'all',
      label: `All ${whLower}s`,
      hint: `They can work in every ${whLower}, including ones created later.`,
    },
    {
      value: 'one',
      label: `One ${whLower}`,
      hint: `Access is limited to the selected ${whLower}.`,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={(v) => (busy ? null : onOpenChange(v))}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {warehouseSingular} access — {displayName}
          </DialogTitle>
          <DialogDescription>
            {`Choose which ${whLower}s this member can work in.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <RadioGroup
            aria-label={`${warehouseSingular} access`}
            variant="card"
            value={mode}
            onValueChange={(v) => setMode(v as 'all' | 'one')}
            disabled={busy}
          >
            {options.map((opt) => (
              <RadioGroupItem
                key={opt.value}
                value={opt.value}
                label={opt.label}
                description={opt.hint}
              />
            ))}
          </RadioGroup>
          {mode === 'one' && (
            <div className="space-y-1.5">
              <Label htmlFor="member-warehouse">{warehouseSingular}</Label>
              <Select
                value={warehouseId || NONE_VALUE}
                onValueChange={(v: string) => setWarehouseId(v === NONE_VALUE ? '' : v)}
              >
                <SelectTrigger id="member-warehouse">
                  <SelectValue placeholder={`Pick a ${whLower}`} />
                </SelectTrigger>
                <SelectContent>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <p className="text-muted-foreground text-[12px]">
            {mode === 'all'
              ? `${charterSingular} scoping does not apply with all-${whLower} access.`
              : `Switching to one ${whLower} removes their assignments at every other ${whLower}, including ${charterSingular.toLowerCase()} scoping there.`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="gradient" onClick={save} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface InviteFormValues {
  email: string;
  // Owner is never invitable — it can only be transferred from the
  // current owner via the dedicated ownership-transfer flow. Schema
  // mirrors `inviteMemberSchema.role` in @stockpilot/core.
  role: InviteableRole;
  charterIds: string[];
  warehouseId: string;
  message: string;
}

function InviteDialog({
  open,
  onOpenChange,
  charters,
  warehouses,
  warehouseCharters,
  charterSingular,
  warehouseSingular,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  charters: Array<{ id: string; name: string }>;
  warehouses: Array<{ id: string; name: string }>;
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  charterSingular: string;
  warehouseSingular: string;
}) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { isSubmitting, errors },
  } = useForm<InviteFormValues>({
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { email: '', role: 'staff', charterIds: [], warehouseId: '', message: '' },
  });

  const role = watch('role');
  const charterIds = watch('charterIds');
  const warehouseId = watch('warehouseId');
  const warehouseRequired = role === 'staff' || role === 'viewer';
  // "All warehouses" is a staff/viewer choice (0280): the sentinel lives in
  // the same select as the concrete warehouses and submits allWarehouses
  // instead of a warehouseId.
  const allSelected = warehouseId === ALL_VALUE;

  // ALL warehouses are always pickable — the (warehouse, charter) pair just
  // has to be valid (or charter must be empty = "all charters at this warehouse").
  // Filtering warehouses by charter previously hid warehouses that simply
  // hadn't been linked to a charter yet, which led to "where did my warehouse
  // go?" confusion.

  // Charters that the *currently selected* warehouse services. Drives the
  // charter dropdown below. If no warehouse picked yet, show all charters
  // (with a hint).
  const chartersForWarehouse = React.useMemo(() => {
    if (!warehouseId) return charters;
    const allowedCharterIds = new Set(
      warehouseCharters.filter((wc) => wc.warehouse_id === warehouseId).map((wc) => wc.charter_id),
    );
    return charters.filter((c) => allowedCharterIds.has(c.id));
  }, [charters, warehouseCharters, warehouseId]);

  React.useEffect(() => {
    if (!open) reset({ email: '', role: 'staff', charterIds: [], warehouseId: '', message: '' });
  }, [open, reset]);

  // If the user changes warehouse, prune any selected charters that the new
  // warehouse doesn't service so an invalid pair never gets submitted. The
  // ALL sentinel matches no warehouse_id, so chartersForWarehouse is empty
  // and this same effect clears the charter selection when All is chosen.
  React.useEffect(() => {
    if (!warehouseId || charterIds.length === 0) return;
    const allowed = new Set(chartersForWarehouse.map((c) => c.id));
    const next = charterIds.filter((id) => allowed.has(id));
    if (next.length !== charterIds.length) setValue('charterIds', next);
  }, [warehouseId, charterIds, chartersForWarehouse, setValue]);

  // The ALL sentinel is only offered to warehouse-scoped roles. If the role
  // flips to manager/admin while All is selected, drop back to "no specific
  // warehouse" so a stale sentinel never submits.
  React.useEffect(() => {
    if (!warehouseRequired && allSelected) setValue('warehouseId', '');
  }, [warehouseRequired, allSelected, setValue]);

  const toggleCharter = (id: string) => {
    const next = charterIds.includes(id) ? charterIds.filter((c) => c !== id) : [...charterIds, id];
    setValue('charterIds', next);
  };

  const onSubmit = handleSubmit(async (values) => {
    const submitAll = values.warehouseId === ALL_VALUE;
    if (warehouseRequired && !values.warehouseId) {
      toast.error(
        `Pick a ${warehouseSingular.toLowerCase()} for this role (or choose all ${warehouseSingular.toLowerCase()}s).`,
      );
      return;
    }
    let res: Awaited<ReturnType<typeof inviteMemberAction>>;
    try {
      res = await inviteMemberAction({
        email: values.email,
        role: values.role,
        // All-warehouse invites carry no charter scoping (charters are
        // warehouse-scoped) — the checklist is already cleared in the UI.
        charterIds: submitAll ? [] : values.charterIds,
        warehouseId: submitAll ? null : values.warehouseId || null,
        allWarehouses: submitAll,
        message: values.message || undefined,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the invite may have been made and sent. A
      // second Send invite would be refused while that one is open
      // (server/services/team.ts invite), so the person is told where it
      // would show.
      toast.error(requestUnconfirmedMessage(e, 'the invite was sent', 'Pending invites'));
      return;
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`Invite sent to "${values.email}".`, {
      description: "Copy the link from the pending invites table if email isn't configured.",
    });
    onOpenChange(false);
    router.refresh();
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Invite a member</DialogTitle>
          <DialogDescription>
            They&apos;ll get an email with a link to accept and join your organization.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              type="email"
              placeholder="teammate@company.com"
              {...register('email', { required: true })}
            />
            {/* An alert, so the note is read aloud when it appears (B8). */}
            {errors.email && (
              <p role="alert" className="text-destructive text-[12px]">
                Email is required.
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <Select
                value={role}
                onValueChange={(v: string) => setValue('role', v as InviteableRole)}
              >
                <SelectTrigger id="invite-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ASSIGNABLE_ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_LABELS[r].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-[12px]">{ROLE_LABELS[role].description}</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="invite-warehouse">
                {warehouseSingular}
                {!warehouseRequired && (
                  <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
                )}
              </Label>
              <Select
                value={warehouseId || NONE_VALUE}
                onValueChange={(v: string) => setValue('warehouseId', v === NONE_VALUE ? '' : v)}
              >
                <SelectTrigger id="invite-warehouse">
                  <SelectValue
                    placeholder={
                      warehouseRequired
                        ? `Pick a ${warehouseSingular.toLowerCase()}`
                        : `No ${warehouseSingular.toLowerCase()}`
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {!warehouseRequired && (
                    <SelectItem value={NONE_VALUE}>
                      No specific {warehouseSingular.toLowerCase()}
                    </SelectItem>
                  )}
                  {warehouseRequired && (
                    <SelectItem value={ALL_VALUE}>
                      All {warehouseSingular.toLowerCase()}s
                    </SelectItem>
                  )}
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>
              {charterSingular}s
              <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
            </Label>
            {allSelected ? (
              <div className="border-line-strong bg-sunk text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-[12px]">
                {`All-${warehouseSingular.toLowerCase()} access includes every ${charterSingular.toLowerCase()}. To scope by ${charterSingular.toLowerCase()}, pick a single ${warehouseSingular.toLowerCase()} instead.`}
              </div>
            ) : !warehouseId ? (
              <div className="border-line-strong bg-sunk text-muted-foreground rounded-lg border border-dashed px-3 py-3 text-[12px]">
                {`Pick a ${warehouseSingular.toLowerCase()} above to see its ${charterSingular.toLowerCase()}s.`}
              </div>
            ) : (
              <CharterChecklist
                charters={chartersForWarehouse}
                selected={charterIds}
                onToggle={toggleCharter}
                emptyHint={`This ${warehouseSingular.toLowerCase()} has no ${charterSingular.toLowerCase()}s linked yet. Link some in Admin → ${warehouseSingular}s, or invite without a ${charterSingular.toLowerCase()} (they'll see all stock at this ${warehouseSingular.toLowerCase()}).`}
              />
            )}
            <p className="text-muted-foreground text-[12px]">
              {allSelected
                ? `They'll see every ${warehouseSingular.toLowerCase()}, including ones created later.`
                : !warehouseId
                  ? `Pick a ${warehouseSingular.toLowerCase()} above to see its ${charterSingular.toLowerCase()}s.`
                  : chartersForWarehouse.length === 0
                    ? `Or invite without a ${charterSingular.toLowerCase()} (they'll see all stock at this ${warehouseSingular.toLowerCase()}).`
                    : charterIds.length > 0
                      ? `Scoped to the selected ${charterSingular.toLowerCase()}${charterIds.length === 1 ? '' : 's'} at this ${warehouseSingular.toLowerCase()}.`
                      : `No ${charterSingular.toLowerCase()} picked — they'll see every ${charterSingular.toLowerCase()} this ${warehouseSingular.toLowerCase()} services.`}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="invite-message">
              Message
              <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
            </Label>
            <Input
              id="invite-message"
              placeholder="Welcome to the team — see you Monday"
              {...register('message', { maxLength: 2000 })}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" variant="gradient" disabled={isSubmitting}>
              {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send invite'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
