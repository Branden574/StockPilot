import { type Href, Redirect } from 'expo-router';

/**
 * Deep-link redirect shim for the policy list (policy sign-off, security
 * tools part 8): the web's banner and Security page link
 * `/dashboard/policies`. The rewrite row in web-path-rewrite.ts opens the
 * native list for a push tap or an OS link; this route is the belt for a raw
 * web path that reaches the router (see app/dashboard/policies/[id].tsx).
 */
export default function PoliciesDeepLinkRedirect() {
  return <Redirect href={'/policies' as Href} />;
}
