import { RoleBadge } from '@/components/team/role-badge';
import { DetailSection } from '@/components/patterns/detail-section';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AUTHENTICATOR_SET_UP_ASKED,
  AUTHENTICATOR_SET_UP_EMPTY,
  AUTHENTICATOR_SET_UP_FAILED_WEB,
  AUTHENTICATOR_SET_UP_HEADING,
  AUTHENTICATOR_SET_UP_LEAD,
  AUTHENTICATOR_SET_UP_NOT_ASKED,
  type AuthenticatorSetUpState,
  type Role,
} from '@stockpilot/core';

/** A member as the Team page already shows them (the member list it loaded). */
interface Person {
  id: string;
  fullName: string | null;
  email: string;
  role: Role;
}

/**
 * The Team page's read-only Authenticator set-up section (0628). The person
 * of each row is found in the member list the page already loaded, by member
 * id: no email or name comes from anywhere else. Not drawn at all when the
 * page passed no state (the page passes one only to a person who holds Invite
 * members, as it does for the pending invitations).
 */
export function AuthenticatorSetUpSection({
  state,
  people,
}: {
  state: AuthenticatorSetUpState | undefined;
  people: Person[];
}) {
  if (!state) return null;

  if (state.kind === 'failed') {
    return (
      <DetailSection headingId="team-authenticator-heading" title={AUTHENTICATOR_SET_UP_HEADING}>
        <p role="status" className="text-muted-foreground text-[12.5px]">
          {AUTHENTICATOR_SET_UP_FAILED_WEB}
        </p>
      </DetailSection>
    );
  }

  if (state.rows.length === 0) {
    return (
      <DetailSection headingId="team-authenticator-heading" title={AUTHENTICATOR_SET_UP_HEADING}>
        <p className="text-muted-foreground text-[12.5px]">{AUTHENTICATOR_SET_UP_EMPTY}</p>
      </DetailSection>
    );
  }

  const byId = new Map(people.map((p) => [p.id, p]));
  return (
    <DetailSection headingId="team-authenticator-heading" title={AUTHENTICATOR_SET_UP_HEADING} flush>
      <p className="text-muted-foreground border-border border-b px-[18px] py-3 text-[12.5px]">
        {AUTHENTICATOR_SET_UP_LEAD}
      </p>
      <Table scrollLabelledBy="team-authenticator-heading" className="sm:min-w-[560px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Person</TableHead>
            <TableHead>Role</TableHead>
            <TableHead className="hidden sm:table-cell">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {state.rows.map((row) => {
            const person = byId.get(row.memberId);
            return (
              <TableRow key={row.memberId}>
                <TableCell>
                  {person ? (
                    <div className="min-w-0">
                      <p className="text-foreground truncate font-medium">
                        {person.fullName ?? person.email}
                      </p>
                      <p className="text-muted-foreground truncate text-[12px]">{person.email}</p>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                  {/* Below sm the Status column is hidden: the status is the second line. */}
                  <p className="text-muted-foreground truncate text-[12px] sm:hidden">
                    {row.asked ? AUTHENTICATOR_SET_UP_ASKED : AUTHENTICATOR_SET_UP_NOT_ASKED}
                  </p>
                </TableCell>
                <TableCell>
                  <RoleBadge role={row.role} />
                </TableCell>
                <TableCell className="text-muted-foreground hidden text-[12.5px] sm:table-cell">
                  {row.asked ? AUTHENTICATOR_SET_UP_ASKED : AUTHENTICATOR_SET_UP_NOT_ASKED}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </DetailSection>
  );
}
