import type { AreaSites } from './sites';

/**
 * Sign-in, invite and create-organization screens (components/auth,
 * app/invite, components/onboarding). These are security paths. Slice 7
 * converted Accept invite; part B converted the sign-in, reset-link,
 * authenticator-code and Cancel and sign out calls, then the invite sign-up
 * and create-organization calls, and changed only how a request that gets no
 * answer is shown. Not a whole area: the recovery code and the calls in the
 * other auth files (the step-up modal, the new-password form, the passkey
 * button) are not listed. The create-organization form keeps no busy flag of
 * its own (react-hook-form clears isSubmitting when the handler ends), so it
 * is listed with busy: 'none'.
 */
export const accountEntry: AreaSites = {
  area: 'Sign-in and invites',
  folders: ['components/auth', 'app/invite', 'components/onboarding'],
  whole: false,
  converted: [
    // Slice 7.
    { file: 'app/invite/[token]/accept-button.tsx', action: 'acceptInviteAction' },
    // Part B: only how a request that gets no answer is shown.
    { file: 'components/auth/sign-in-form.tsx', action: 'signInAction', busy: 'none' },
    { file: 'components/auth/reset-form.tsx', action: 'requestPasswordResetAction', busy: 'none' },
    { file: 'components/auth/mfa-challenge-form.tsx', action: 'challengeFactorAction' },
    { file: 'components/auth/mfa-challenge-form.tsx', action: 'signOutAction', busy: 'none' },
    { file: 'app/invite/[token]/signup-form.tsx', action: 'acceptInviteWithSignupAction' },
    {
      file: 'components/onboarding/create-organization-form.tsx',
      action: 'createOrganizationAction',
      busy: 'none',
    },
  ],
  unconverted: [
    {
      file: 'components/auth/mfa-challenge-form.tsx',
      action: 'consumeMfaRecoveryCodeAction',
      waitsFor:
        'a security path (a recovery code, which is used up when it is accepted): left to its ' +
        'own item',
    },
  ],
  ownShape: [],
};
