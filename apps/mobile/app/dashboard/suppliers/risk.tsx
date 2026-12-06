import { type Href, Redirect } from 'expo-router';

/**
 * Deep-link redirect shim for the web's supplier risk page (vendor risk,
 * security tools part 7): a later web release reminds organization admins
 * with `/dashboard/suppliers/risk`. The phone has no risk page; the rewrite
 * row in web-path-rewrite.ts opens the Suppliers screen for a push tap or an
 * OS link, and this route is the belt for a raw web path that reaches the
 * router (see app/dashboard/policies/[id].tsx).
 */
export default function SupplierRiskDeepLinkRedirect() {
  return <Redirect href={'/suppliers' as Href} />;
}
