import type { AreaSites } from './sites';

/** Admin: not converted yet. Its slice fills these lists in. */
export const admin: AreaSites = {
  area: 'Admin',
  folders: ['components/admin', 'components/categories', 'components/locations', 'components/tags'],
  whole: false,
  converted: [],
  unconverted: [],
  ownShape: [],
};
