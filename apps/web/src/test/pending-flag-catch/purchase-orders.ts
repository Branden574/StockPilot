import type { AreaSites } from './sites';

/** Purchase orders, PO imports and receiving: not converted yet. Its slice fills these lists in. */
export const purchaseOrders: AreaSites = {
  area: 'Purchase orders, PO imports and receiving',
  folders: ['components/po', 'components/po-imports', 'components/suppliers'],
  whole: false,
  converted: [],
  unconverted: [],
  ownShape: [],
};
