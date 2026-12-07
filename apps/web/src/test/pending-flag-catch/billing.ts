import type { AreaSites } from './sites';

/** Billing: not converted yet. Its slice fills these lists in. */
export const billing: AreaSites = {
  area: 'Billing',
  folders: ['components/billing'],
  whole: false,
  converted: [],
  unconverted: [],
  ownShape: [],
};
