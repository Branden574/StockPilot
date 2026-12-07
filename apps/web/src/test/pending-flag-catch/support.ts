import type { AreaSites } from './sites';

/**
 * Support: the signed-in Support page's form (components/support), the public
 * support form (components/marketing) and the Zendesk page (components/zendesk).
 * Every awaited Server Action in them is accounted for since slice 7, and
 * converted since slice 9.
 */
export const support: AreaSites = {
  area: 'Support',
  folders: ['components/support', 'components/marketing', 'components/zendesk'],
  whole: true,
  converted: [
    // Slice 7. The form's submit clears its busy state in one finally around
    // the screenshot upload and the send.
    {
      file: 'components/support/support-ticket-form.tsx',
      action: 'submitDashboardTicketAction',
      busy: 'none',
    },
    { file: 'components/zendesk/zendesk-quick-access.tsx', action: 'setZendeskSubdomainAction' },
    // Connect and Disconnect run in transitions, which clear their own
    // pending flags.
    {
      file: 'components/zendesk/zendesk-connect-card.tsx',
      action: 'connectZendeskAction',
      busy: 'none',
    },
    {
      file: 'components/zendesk/zendesk-connect-card.tsx',
      action: 'disconnectZendeskAction',
      busy: 'none',
    },
    // Slice 9: the public form (Send ticket), used signed out. The ticket
    // may have been sent and a visitor has nowhere to look, so it says the
    // owner's sentence for it (2026-12-07) and keeps what was typed.
    { file: 'components/marketing/support-form.tsx', action: 'createSupportTicketAction' },
  ],
  unconverted: [],
  ownShape: [],
};
