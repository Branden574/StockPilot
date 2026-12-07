'use client';

import { AlertTriangle, Check, Loader2, Lock, RotateCcw } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import {
  applyAuditorPresetAction,
  setRolePermissionOverrideAction,
  setUserPermissionOverrideAction,
} from '@/server/actions/permissions';

import { SettingsPanel } from '@/components/settings/settings-nav';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { AUDITOR_PRESET_PERMISSIONS } from '@/lib/auditor-preset';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedReloadMessage } from '@/lib/request-failure';
import { cn } from '@/lib/utils';

import {
  FULLY_GRANTABLE_PERMISSIONS,
  ORDER_ITEMS_ROLES_LOCK_NOTE_COPY,
  PERMISSION_GROUP_ORDER,
  PERMISSION_META,
  PERMISSIONS,
  ROLE_DEFINITIONS,
  ROLES,
  effectivePermissions,
  hasPermission,
  isPlatformManagedPermission,
  orderCatalogAccessSourceCopy,
  type Permission,
  type Role,
} from '@stockpilot/core';

type EditableRole = Exclude<Role, 'owner'>;

export interface PermOverrideRow {
  role?: string;
  user_id?: string;
  permission: string;
  granted: boolean;
}

export interface MemberLite {
  userId: string;
  name: string;
  role: Role;
}

interface Props {
  /** Saved role-level overrides. */
  roleOverrides: PermOverrideRow[];
  /** Saved per-user overrides. */
  userOverrides: PermOverrideRow[];
  /** Org members (for the per-user exceptions picker). */
  members: MemberLite[];
}

interface GroupedRow {
  group: string;
  permissions: Array<{ id: Permission; label: string; description: string }>;
}

function groupedPermissions(): GroupedRow[] {
  const byGroup = new Map<string, GroupedRow>();
  for (const id of PERMISSIONS) {
    const meta = PERMISSION_META[id];
    const row = byGroup.get(meta.group) ?? { group: meta.group, permissions: [] };
    row.permissions.push({ id, label: meta.label, description: meta.description });
    byGroup.set(meta.group, row);
  }
  const known = PERMISSION_GROUP_ORDER.filter((g) => byGroup.has(g));
  const extras = [...byGroup.keys()].filter((g) => !PERMISSION_GROUP_ORDER.includes(g)).sort();
  return [...known, ...extras].map((g) => byGroup.get(g)!);
}

const EDITABLE_ROLES: EditableRole[] = ROLES.filter((r): r is EditableRole => r !== 'owner');

const rk = (role: string, perm: string) => `${role}::${perm}`;

/** Put one cell back as it was before its save: its old value, or no row at all. */
function revertKey(
  map: Map<string, boolean>,
  key: string,
  hadOverride: boolean,
  previous: boolean | undefined,
): Map<string, boolean> {
  const next = new Map(map);
  if (hadOverride && previous !== undefined) next.set(key, previous);
  else next.delete(key);
  return next;
}

/**
 * One cell after a save that got no answer. The save may have reached the
 * server, so the value it holds is not known, and the box is shown TICKED when
 * either the value it had or the value just chosen was ticked: the screen
 * never shows less access than the server may hold. A box only ever saves the
 * opposite of what it showed, so a chosen tick stays, and a chosen untick goes
 * back to the tick it had.
 */
function unconfirmedKey(
  map: Map<string, boolean>,
  key: string,
  hadOverride: boolean,
  previous: boolean | undefined,
  chosen: boolean,
): Map<string, boolean> {
  if (chosen) return new Map(map).set(key, true);
  return revertKey(map, key, hadOverride, previous);
}

/**
 * What the matrix says when a save got no answer (B40; the owner's sentence,
 * 2026-12-07). A page older than the server says that nothing was changed.
 */
function permissionUnconfirmedMessage(e: unknown): string {
  return requestUnconfirmedReloadMessage(e, 'the permission was saved', 'the permissions');
}

/** The viewer column with every box the Auditor preset grants ticked. */
function withAuditorPreset(map: Map<string, boolean>): Map<string, boolean> {
  const next = new Map(map);
  for (const perm of AUDITOR_PRESET_PERMISSIONS) next.set(rk('viewer', perm), true);
  return next;
}

const uk = (userId: string, perm: string) => `${userId}::${perm}`;

// Single reused toast id so rapid toggles update ONE bottom-right toast
// (Saving… → Saved / error) instead of stacking — and it's visible no matter
// how far down the (long) matrix you've scrolled.
const SAVE_TOAST = 'perm-save';

// The "couldn't confirm" sentence has a toast of its own: on the shared one
// the next box's "Saving…" and "Saved" would replace it, and the box it was
// about would then look like any saved tick. It stays until it is dismissed or
// times out, whatever is saved after it.
const UNCONFIRMED_TOAST = 'perm-unconfirmed';

export function RolePermissionMatrix({ roleOverrides, userOverrides, members }: Props) {
  const groups = React.useMemo(() => groupedPermissions(), []);

  // Override maps keyed for O(1) lookup. Value = granted (true/false). Absent = no override.
  const [roleMap, setRoleMap] = React.useState<Map<string, boolean>>(
    () =>
      new Map(
        roleOverrides.filter((o) => o.role).map((o) => [rk(o.role!, o.permission), o.granted]),
      ),
  );
  const [userMap, setUserMap] = React.useState<Map<string, boolean>>(
    () =>
      new Map(
        userOverrides
          .filter((o) => o.user_id)
          .map((o) => [uk(o.user_id!, o.permission), o.granted]),
      ),
  );

  const [isSaving, startTransition] = React.useTransition();
  const [busy, setBusy] = React.useState<Set<string>>(new Set());

  // Save confirmation. Each toggle saves instantly; on success we flash a
  // transient "Saved" so the change is visibly confirmed (errors already toast
  // + revert). aria-live announces it for screen readers.
  const [justSaved, setJustSaved] = React.useState(false);
  const savedTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashSaved = React.useCallback(() => {
    setJustSaved(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setJustSaved(false), 2000);
  }, []);
  React.useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );

  const selectableMembers = members.filter((m) => m.role !== 'owner');
  const [selectedUserId, setSelectedUserId] = React.useState<string>(
    () => selectableMembers[0]?.userId ?? '',
  );
  const selectedMember = selectableMembers.find((m) => m.userId === selectedUserId) ?? null;

  function markBusy(key: string, on: boolean) {
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  // ── Role cell toggle ─────────────────────────────────────────────────────
  function toggleRole(role: EditableRole, perm: Permission) {
    // Platform-managed (0413): read-only here; the action and the database
    // refuse it too. The box is disabled, so this is the second line.
    if (isPlatformManagedPermission(perm)) return;
    const key = rk(role, perm);
    if (busy.has(key)) return; // one save per cell at a time
    const def = hasPermission(role, perm);
    const current = roleMap.has(key) ? roleMap.get(key)! : def;
    const next = !current;
    // ALWAYS persist the explicit choice (true/false) — never clear the row.
    // Clearing is a DELETE, and Supabase Realtime delivers DELETE events
    // unreliably (RLS can't authorize a row that's already gone), so a revoke
    // wouldn't push live. An explicit granted=false is an INSERT/UPDATE, which
    // pushes reliably. effectivePermissions treats granted=false === default as
    // a no-op, so persisting a "matches default" row is harmless.
    const granted = next;

    // Optimistic, and reverted for THIS cell only: a refused save must not
    // undo another cell that was toggled (and saved) while it was in flight.
    const hadOverride = roleMap.has(key);
    const previous = roleMap.get(key);
    setRoleMap((prev) => new Map(prev).set(key, granted));
    markBusy(key, true);
    toast.loading('Saving…', { id: SAVE_TOAST });

    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setRolePermissionOverrideAction>> | undefined;
      // True once it is known what the server holds for this box.
      let known = false;
      try {
        res = await setRolePermissionOverrideAction({ role, permission: perm, granted });
        known = true;
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // A page older than the server sent nothing: the box goes back. Any
        // other rejection is no answer at all, and the finally below shows the
        // box by the rule of unconfirmedKey.
        if (isActionOutOfDate(e)) {
          known = true;
          setRoleMap((prev) => revertKey(prev, key, hadOverride, previous));
        }
        toast.error(permissionUnconfirmedMessage(e), { id: UNCONFIRMED_TOAST });
        return;
      } finally {
        markBusy(key, false);
        if (!known) {
          setRoleMap((prev) => unconfirmedKey(prev, key, hadOverride, previous, granted));
        }
        // No answer replaced "Saving…" (the sentence has its own toast, and
        // the way to sign-in says nothing): take it down.
        if (res === undefined) toast.dismiss(SAVE_TOAST);
      }
      if (!res.ok) {
        setRoleMap((prev) => revertKey(prev, key, hadOverride, previous)); // revert
        toast.error(res.error.message, { id: SAVE_TOAST });
      } else {
        flashSaved();
        toast.success('Saved', { id: SAVE_TOAST, duration: 1500 });
      }
    });
  }

  // ── User cell toggle ─────────────────────────────────────────────────────
  function toggleUser(member: MemberLite, perm: Permission) {
    if (isPlatformManagedPermission(perm)) return;
    const key = uk(member.userId, perm);
    if (busy.has(key)) return; // one save per cell at a time
    // Baseline = the member's ROLE-effective permission (role defaults + role overrides).
    const roleEff = roleEffectiveSet(member.role, roleMap);
    const base = roleEff.has(perm);
    const current = userMap.has(key) ? userMap.get(key)! : base;
    const next = !current;
    // Always persist the explicit choice (see toggleRole — avoids DELETE so the
    // change pushes live over realtime).
    const granted = next;

    const hadOverride = userMap.has(key);
    const previous = userMap.get(key);
    setUserMap((prev) => new Map(prev).set(key, granted));
    markBusy(key, true);
    toast.loading('Saving…', { id: SAVE_TOAST });

    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setUserPermissionOverrideAction>> | undefined;
      // True once it is known what the server holds for this box.
      let known = false;
      try {
        res = await setUserPermissionOverrideAction({
          userId: member.userId,
          permission: perm,
          granted,
        });
        known = true;
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // As in toggleRole: a page older than the server sent nothing, so the
        // box goes back; no answer at all is shown by the rule of
        // unconfirmedKey in the finally below.
        if (isActionOutOfDate(e)) {
          known = true;
          setUserMap((prev) => revertKey(prev, key, hadOverride, previous));
        }
        toast.error(permissionUnconfirmedMessage(e), { id: UNCONFIRMED_TOAST });
        return;
      } finally {
        markBusy(key, false);
        if (!known) {
          setUserMap((prev) => unconfirmedKey(prev, key, hadOverride, previous, granted));
        }
        // No answer replaced "Saving…" (the sentence has its own toast, and
        // the way to sign-in says nothing): take it down.
        if (res === undefined) toast.dismiss(SAVE_TOAST);
      }
      if (!res.ok) {
        setUserMap((prev) => revertKey(prev, key, hadOverride, previous));
        toast.error(res.error.message, { id: SAVE_TOAST });
      } else {
        flashSaved();
        toast.success('Saved', { id: SAVE_TOAST, duration: 1500 });
      }
    });
  }

  // ── Auditor preset (bulk viewer grants) ──────────────────────────────────
  const [presetBusy, setPresetBusy] = React.useState(false);
  function applyAuditorPreset() {
    // Matches the repo's confirm pattern for one-click bulk/destructive
    // settings actions (webhooks/api-keys panels use window.confirm too).
    const confirmed = window.confirm(
      'Apply the Auditor preset? This grants the Read-Only Auditor (Viewer) role read access to every reporting and operations surface, plus item and report CSV exports. Individual toggles can still be changed afterward.',
    );
    if (!confirmed) return;
    setPresetBusy(true);
    toast.loading('Applying Auditor preset…', { id: SAVE_TOAST });
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof applyAuditorPresetAction>> | undefined;
      try {
        res = await applyAuditorPresetAction();
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back, so the preset may have been applied: the
        // boxes it grants are shown ticked, as after a preset that answered,
        // so the screen never shows less access than the server may hold,
        // and the sentence says to reload the page to see them. A page older
        // than the server sent nothing, so its boxes stay as they were.
        if (!isActionOutOfDate(e)) setRoleMap(withAuditorPreset);
        toast.error(permissionUnconfirmedMessage(e), { id: UNCONFIRMED_TOAST });
        return;
      } finally {
        setPresetBusy(false);
        // No answer replaced the "Applying…" toast: take it down.
        if (res === undefined) toast.dismiss(SAVE_TOAST);
      }
      if (!res.ok) {
        toast.error(res.error.message, { id: SAVE_TOAST });
      } else {
        // Reflect the persisted grants locally so the viewer column's boxes
        // check immediately — same optimistic-map shape the single toggles
        // maintain (granted=true rows now exist for each preset permission).
        setRoleMap(withAuditorPreset);
        flashSaved();
        toast.success('Auditor preset applied', { id: SAVE_TOAST, duration: 1500 });
      }
    });
  }

  // Compute a role's effective set from defaults + the current role override map.
  function roleEffectiveSet(role: Role, map: Map<string, boolean>): Set<Permission> {
    if (role === 'owner') return new Set<Permission>(PERMISSIONS);
    const overrides = PERMISSIONS.flatMap((perm) => {
      const key = rk(role, perm);
      return map.has(key) ? [{ permission: perm, granted: map.get(key)! }] : [];
    });
    return effectivePermissions(role, overrides);
  }

  return (
    <>
      {/* ── Role matrix ──────────────────────────────────────────────── */}
      {/* MatrixScroll below is the region named Permissions by role (a Tab
          stop that scrolls the wide matrix); the card around it stays
          unnamed, so the page lists that name once. */}
      <SettingsPanel
        title="Permissions by role"
        landmark={false}
        description={
          <>
            <p>
              Toggle a box to grant or revoke a permission for an entire role. Changes save
              instantly. A dot marks a permission you&apos;ve changed from its default. Owner always
              has every permission and can&apos;t be edited.
            </p>
            <p className="mt-1">
              Apply Auditor preset: grants the Read-Only Auditor role read access to every reporting
              and operations surface, plus item and report CSV exports. Individual toggles can still
              be changed afterward.
            </p>
          </>
        }
        aside={
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <SaveStatus isSaving={isSaving} justSaved={justSaved} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={applyAuditorPreset}
              disabled={presetBusy}
            >
              {presetBusy ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" /> Applying…
                </>
              ) : (
                'Apply Auditor preset'
              )}
            </Button>
          </div>
        }
        flush
      >
        <Legend />
        <MatrixScroll label="Permissions by role">
          <table className="w-full min-w-[680px] text-[12.5px]">
            <thead>
              <tr className="border-border border-b">
                <th scope="col" className={cn(HEAD_CELL, 'bg-card sticky left-0 z-10 text-left')}>
                  Permission
                </th>
                {ROLES.map((r) => (
                  <th key={r} scope="col" className={cn(HEAD_CELL, 'w-[88px] text-center')}>
                    {ROLE_DEFINITIONS[r].name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <React.Fragment key={g.group}>
                  <GroupRow label={g.group} span={1 + ROLES.length} />
                  {g.permissions.map((p) => {
                    // Platform-managed (0413): role rows never apply to it
                    // (core and has_permission ignore them, the database
                    // refuses them), so every box shows the role default,
                    // read-only, and the owner holds it only by default.
                    const locked = isPlatformManagedPermission(p.id);
                    return (
                      <tr key={p.id} className={ROW}>
                        <th
                          scope="row"
                          className={cn(ROW_HEAD, 'sticky left-0 z-10')}
                          title={`${p.description}\n(${p.id})`}
                        >
                          <div className="text-foreground">{p.label}</div>
                          <div className="text-muted-foreground mt-0.5 text-[11.5px]">
                            {p.description}
                          </div>
                          {locked ? <LockNote /> : null}
                        </th>
                        {/* Owner: always on, disabled. */}
                        <td className={CELL}>
                          <Check
                            className="text-ink-4 mx-auto h-4 w-4"
                            aria-label={
                              locked ? 'Owner has this by default' : 'Owner always has this'
                            }
                          />
                        </td>
                        {EDITABLE_ROLES.map((role) => {
                          const key = rk(role, p.id);
                          const def = hasPermission(role, p.id);
                          const eff = !locked && roleMap.has(key) ? roleMap.get(key)! : def;
                          // "Changed from default" — a persisted row that matches
                          // the default (after a toggle back) is NOT a change.
                          const overridden =
                            !locked && roleMap.has(key) && roleMap.get(key) !== def;
                          const isRollingOutGrant =
                            eff && !def && !FULLY_GRANTABLE_PERMISSIONS.has(p.id);
                          return (
                            <td key={role} className={CELL}>
                              <Cell
                                checked={eff}
                                overridden={overridden}
                                rollingOut={isRollingOutGrant}
                                busy={busy.has(key)}
                                locked={locked}
                                label={`${ROLE_DEFINITIONS[role].name} — ${p.label}`}
                                onToggle={() => toggleRole(role, p.id)}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </MatrixScroll>
      </SettingsPanel>

      {/* ── Per-user exceptions ──────────────────────────────────────── */}
      {selectableMembers.length > 0 && (
        <SettingsPanel
          title="Per-user exceptions"
          description="Override a single person's access on top of their role. A user exception always wins over the role setting."
          aside={<SaveStatus isSaving={isSaving} justSaved={justSaved} />}
          flush
        >
          <div className="border-border border-b px-[18px] py-3.5">
            <div className="max-w-sm">
              <Label htmlFor="perm-user">Member</Label>
              <select
                id="perm-user"
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="border-line-strong bg-card focus-visible:ring-ring focus-visible:ring-offset-background mt-1.5 h-8 w-full rounded-md border px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base"
              >
                {selectableMembers.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name} · {ROLE_DEFINITIONS[m.role].name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedMember && (
            <MatrixScroll label={`Permissions for ${selectedMember.name}`}>
              <table className="w-full min-w-[480px] text-[12.5px]">
                <thead>
                  <tr className="border-border border-b">
                    <th scope="col" className={cn(HEAD_CELL, 'text-left')}>
                      Permission
                    </th>
                    <th
                      scope="col"
                      className={cn(HEAD_CELL, 'w-[160px] text-center normal-case tracking-normal')}
                    >
                      {selectedMember.name}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => {
                    const roleEff = roleEffectiveSet(selectedMember.role, roleMap);
                    return (
                      <React.Fragment key={g.group}>
                        <GroupRow label={g.group} span={2} />
                        {g.permissions.map((p) => {
                          const key = uk(selectedMember.userId, p.id);
                          const base = roleEff.has(p.id);
                          const eff = userMap.has(key) ? userMap.get(key)! : base;
                          const overridden = userMap.has(key) && userMap.get(key) !== base;
                          const isRollingOutGrant =
                            eff && !base && !FULLY_GRANTABLE_PERMISSIONS.has(p.id);
                          // Platform-managed (0413): the member's own row is
                          // StockPilot's exception, shown here read-only.
                          const locked = isPlatformManagedPermission(p.id);
                          const exception = locked && userMap.has(key) ? userMap.get(key)! : null;
                          return (
                            <tr key={p.id} className={ROW}>
                              <th
                                scope="row"
                                className={cn(ROW_HEAD, 'align-middle')}
                                title={`${p.description}\n(${p.id})`}
                              >
                                <div className="text-foreground">{p.label}</div>
                                {exception !== null ? (
                                  <div className="text-ink-2 mt-0.5 text-[11.5px]">
                                    {orderCatalogAccessSourceCopy(
                                      exception ? 'allowed_by_stockpilot' : 'denied_by_stockpilot',
                                    )}
                                  </div>
                                ) : null}
                                {locked ? <LockNote /> : null}
                              </th>
                              <td className={CELL}>
                                <Cell
                                  checked={eff}
                                  overridden={overridden}
                                  rollingOut={isRollingOutGrant}
                                  busy={busy.has(key)}
                                  locked={locked}
                                  label={`${selectedMember.name} — ${p.label}`}
                                  onToggle={() => toggleUser(selectedMember, p.id)}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </MatrixScroll>
          )}
        </SettingsPanel>
      )}
    </>
  );
}

// The matrices keep the comfortable density on every screen (no shrinking
// boxes): 20 px checkboxes in 44 px rows, 11 px uppercase column heads.
const HEAD_CELL =
  'text-muted-foreground px-3 py-2.5 text-[11px] font-medium uppercase tracking-[0.06em] first:px-4';
const ROW = 'border-border hover:bg-muted group/row border-b last:border-b-0';
const ROW_HEAD =
  'bg-card group-hover/row:bg-muted px-4 py-2.5 text-left align-top font-normal transition-colors';
const CELL = 'px-3 py-2.5 text-center align-middle';

/** A wide table's contained sideways scroll: a named, keyboard-reachable region. */
function MatrixScroll({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto focus-visible:ring-inset focus-visible:ring-offset-0"
    >
      {children}
    </div>
  );
}

function GroupRow({ label, span }: { label: string; span: number }) {
  return (
    <tr className="border-border bg-sunk border-b">
      <td
        colSpan={span}
        className="text-muted-foreground px-4 py-2 text-[10.5px] font-medium uppercase tracking-[0.08em]"
      >
        {label}
      </td>
    </tr>
  );
}

/** The read-only note under a platform-managed permission (0413). */
function LockNote() {
  return (
    <div className="text-muted-foreground mt-0.5 flex items-start gap-1 text-[11.5px]">
      <Lock aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
      <span>{ORDER_ITEMS_ROLES_LOCK_NOTE_COPY}</span>
    </div>
  );
}

/**
 * One permission box. While its save is out the box stays where it is (so a
 * keyboard user keeps focus on it and Space cannot fire a second save) and a
 * spinner covers it; a refused save puts the old value back, and a save that
 * got no answer leaves the box ticked (unconfirmedKey). A `locked` box
 * (a platform-managed permission) is shown and never saves.
 */
function Cell({
  checked,
  overridden,
  rollingOut,
  busy,
  locked = false,
  label,
  onToggle,
}: {
  checked: boolean;
  overridden: boolean;
  rollingOut: boolean;
  busy: boolean;
  locked?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <span className="relative inline-grid place-items-center align-middle">
      <Checkbox
        checked={checked}
        label={label}
        disabled={locked}
        title={locked ? ORDER_ITEMS_ROLES_LOCK_NOTE_COPY : undefined}
        aria-busy={busy || undefined}
        onCheckedChange={() => {
          if (!busy && !locked) onToggle();
        }}
        className={cn(busy && 'cursor-progress [&>span]:opacity-0')}
      />
      {busy && (
        // Saving THIS box — show a spinner right where the click happened, so
        // the save is visible even when the header status is scrolled away.
        <Loader2
          className="text-accent pointer-events-none absolute h-4 w-4 animate-spin"
          aria-label={`Saving ${label}`}
        />
      )}
      {overridden && !busy && (
        <span
          className="bg-accent absolute -right-2 -top-1 h-1.5 w-1.5 rounded-full"
          aria-label="Changed from default"
          title="Changed from default"
        />
      )}
      {rollingOut && !busy && (
        <span
          className="absolute -right-4 top-0"
          title="Granted at the app level. Full data-write access for this permission is rolling out — purchase orders are already fully enabled."
        >
          <AlertTriangle
            className="text-warning h-3 w-3"
            aria-label="Grant takes full effect after the row-level enforcement rollout"
          />
        </span>
      )}
    </span>
  );
}

function SaveStatus({ isSaving, justSaved }: { isSaving: boolean; justSaved: boolean }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px]" aria-live="polite">
      {isSaving ? (
        <span className="text-muted-foreground inline-flex items-center gap-1.5">
          <Loader2 className="h-3 w-3 animate-spin" /> Saving…
        </span>
      ) : justSaved ? (
        <span className="text-accent inline-flex items-center gap-1.5">
          <Check className="h-3 w-3" /> Saved
        </span>
      ) : (
        <span className="text-muted-foreground">Changes save automatically</span>
      )}
    </span>
  );
}

function Legend() {
  return (
    <div className="text-muted-foreground border-border flex flex-wrap items-center gap-x-5 gap-y-1.5 border-b px-[18px] py-2.5 text-[12px]">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="bg-accent h-1.5 w-1.5 rounded-full" /> Changed from default
      </span>
      <span className="inline-flex items-center gap-1.5">
        <AlertTriangle aria-hidden className="text-warning h-3 w-3" /> Grant rolling out (app-level
        today)
      </span>
      <span className="inline-flex items-center gap-1.5">
        <RotateCcw aria-hidden className="h-3 w-3" /> Toggle back to default to clear an override
      </span>
    </div>
  );
}
