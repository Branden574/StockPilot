import type { AreaSites } from './sites';

/** Customers (components/customers): converted as a whole area in slice 6. */
export const customers: AreaSites = {
  area: 'Customers',
  folders: ['components/customers'],
  whole: true,
  converted: [
    // Slice 6: Customers.
    { file: 'components/customers/customers-panel.tsx', action: 'createCustomerAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'updateCustomerAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'inviteCustomerUserAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'removeCustomerUserAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'addCatalogItemAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'removeCatalogItemAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'createPriceListAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'setPriceAction' },
    { file: 'components/customers/customers-panel.tsx', action: 'removePriceAction' },
    {
      file: 'components/customers/portal-pricing-mode-panel.tsx',
      action: 'setPortalPricingModeAction',
    },
  ],
  unconverted: [],
  ownShape: [],
};
