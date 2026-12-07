import type { AreaSites } from './sites';

/** Billing (components/billing): converted as a whole area in slice 6. */
export const billing: AreaSites = {
  area: 'Billing',
  folders: ['components/billing'],
  whole: true,
  converted: [
    // Slice 6: Billing.
    { file: 'components/billing/billing-actions.tsx', action: 'createCheckoutSessionAction' },
    { file: 'components/billing/billing-actions.tsx', action: 'createPortalSessionAction' },
  ],
  unconverted: [],
  ownShape: [],
};
