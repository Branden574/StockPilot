import type { AreaSites } from './sites';

/**
 * Sign-in and invite screens (components/auth, app/invite). These are
 * security paths: slice 7 listed their calls and left them, except Accept
 * invite, which has no credentials in it. Not a whole area: the sign-in,
 * sign-up, password, authenticator and session calls are for their own item.
 */
export const accountEntry: AreaSites = {
  area: 'Sign-in and invites',
  folders: ['components/auth', 'app/invite'],
  whole: false,
  converted: [
    // Slice 7.
    { file: 'app/invite/[token]/accept-button.tsx', action: 'acceptInviteAction' },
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
      action: 'challengeFactorAction',
      waitsFor: 'a security path (the authenticator code): left to its own item',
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
