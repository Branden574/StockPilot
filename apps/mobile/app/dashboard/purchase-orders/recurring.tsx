import { type Href, Redirect } from 'expo-router';

/**
 * Cold-start shim for a web /dashboard/purchase-orders/recurring link (the
 * What's New "Open recurring purchase orders" link). On a COLD start
 * expo-router hands the router the raw web path without +native-intent, and
 * the path reached the [id] shim beside this file with id "recurring". Static
 * beats dynamic, so this file wins and redirects to the native Recurring POs
 * screen. Warm links go through web-path-rewrite.ts.
 */
export default function RecurringPurchaseOrdersDeepLinkRedirect() {
  return <Redirect href={'/recurring-pos' as Href} />;
}
