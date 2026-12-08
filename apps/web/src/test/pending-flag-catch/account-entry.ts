import type { AreaSites } from './sites';

/**
 * Sign-in and invite screens (components/auth, app/invite). These are
 * security paths. Slice 7 converted Accept invite; part B converted the
 * sign-in, reset-link, authenticator-code and Cancel and sign out calls, and
 * changed only how a request that gets no answer is shown. Not a whole area:
 * sign-up, the recovery code and the calls in the other auth files (the
 * step-up modal, the new-password form, the passkey button) are not listed.
 */
export const accountEntry: AreaSites = {
  area: 'Sign-in and invites',
  folders: ['components/auth', 'app/invite'],
  whole: false,
  converted: [
    // Slice 7.
    { file: 'app/invite/[token]/accept-button.tsx', action: 'acceptInviteAction' },
    // Part B: only how a request that gets no answer is shown.
    { file: 'components/auth/sign-in-form.tsx', action: 'signInAction', busy: 'none' },
    { file: 'components/auth/reset-form.tsx', action: 'requestPasswordResetAction', busy: 'none' },
    { file: 'components/auth/mfa-challenge-form.tsx', action: 'challengeFactorAction' },
    { file: 'components/auth/mfa-challenge-form.tsx', action: 'signOutAction', busy: 'none' },
  ],
  unconverted: [
    {
      file: 'app/invite/[token]/signup-form.tsx',
      action: 'acceptInviteWithSignupAction',
      waitsFor:
        'a security path (sign-up): left to its own item. The account may have been created, ' +
        'so the sentence would be shape (b)',
    },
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
