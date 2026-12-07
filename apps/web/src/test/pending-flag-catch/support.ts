import type { AreaSites } from './sites';

/**
 * Support: the signed-in Support page's form (components/support), the public
 * support form (components/marketing) and the Zendesk page (components/zendesk).
 * Every awaited Server Action in them is accounted for since slice 7.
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
  ],
  unconverted: [
    {
      file: 'components/marketing/support-form.tsx',
      action: 'createSupportTicketAction',
      waitsFor:
        'NEEDS WORDS. The public form (Send ticket) is used signed out, the ticket may have been ' +
        'sent, and a second send makes a second ticket, so shape (a) is not true; a visitor has ' +
        'nowhere to look, so shape (b) has no "where to look". A sentence it could say: ' +
        "\"We couldn't confirm that your ticket was sent. If you don't hear from us in 2 " +
        'business days, send it again."',
    },
  ],
  ownShape: [],
};
