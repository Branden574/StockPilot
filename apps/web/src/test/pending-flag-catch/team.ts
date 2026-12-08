import type { AreaSites } from './sites';

/** Team (components/team): converted as a whole area in slice 6. */
export const team: AreaSites = {
  area: 'Team',
  folders: ['components/team'],
  whole: true,
  converted: [
    // Slice 6: Team.
    { file: 'components/team/team-manager.tsx', action: 'removeMemberAction' },
    { file: 'components/team/team-manager.tsx', action: 'transferOwnershipAction' },
    { file: 'components/team/team-manager.tsx', action: 'resendInviteAction' },
    { file: 'components/team/team-manager.tsx', action: 'revokeInviteAction' },
    { file: 'components/team/team-manager.tsx', action: 'setMemberChartersAction' },
    { file: 'components/team/team-manager.tsx', action: 'setMemberWarehouseAccessAction' },
    // Menu items with no busy state of their own.
    { file: 'components/team/team-manager.tsx', action: 'updateMemberRoleAction', busy: 'none' },
    { file: 'components/team/team-manager.tsx', action: 'setMemberDriverAction', busy: 'none' },
    // The Invite form's submit (react-hook-form): isSubmitting clears itself.
    { file: 'components/team/team-manager.tsx', action: 'inviteMemberAction', busy: 'none' },
    // A transition: its pending flag clears itself.
    {
      file: 'components/team/category-access-card.tsx',
      action: 'setUserCategoryAccessAction',
      busy: 'none',
    },
    // Slice 9: Send password reset, with the owner's sentence for it
    // (2026-12-07). What is sent did not change.
    { file: 'components/team/team-manager.tsx', action: 'sendMemberPasswordResetAction' },
    // Already in this shape from B94: a read, and a rejected call shows the
    // Remove dialog's own "could not be checked" words.
    { file: 'components/team/team-manager.tsx', action: 'getMemberOpenWorkAction', busy: 'none' },
  ],
  unconverted: [],
  ownShape: [],
};
