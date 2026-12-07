import { admin } from './admin';
import { billing } from './billing';
import { books } from './books';
import { bundles } from './bundles';
import { customers } from './customers';
import { cycleCounts } from './cycle-counts';
import { inventory } from './inventory';
import { orders } from './orders';
import { procedures } from './procedures';
import { purchaseOrders } from './purchase-orders';
import { reports } from './reports';
import { schedule } from './schedule';
import { settings } from './settings';
import type { AreaSites } from './sites';
import { team } from './team';

export type { AreaSites, ConvertedSite, OwnShapeSite, Site, UnconvertedSite } from './sites';

/**
 * Every area the busy-state guard reads. A slice edits its own area's file
 * (and adds a new area here once, if it has none yet).
 */
export const AREAS: readonly AreaSites[] = [
  inventory,
  books,
  orders,
  purchaseOrders,
  settings,
  admin,
  team,
  customers,
  billing,
  cycleCounts,
  bundles,
  schedule,
  procedures,
  reports,
];
