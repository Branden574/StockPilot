import { Redirect, useLocalSearchParams } from 'expo-router';

/**
 * Deep-link redirect shim for one policy (policy sign-off, security tools
 * part 8). The notices (published, reminder, corrected) carry the WEB path
 * `/dashboard/policies/<id>`. A push tap is rewritten by
 * use-push-notifications.ts before it is opened, and an initial URL passes
 * through `+native-intent` (web-path-rewrite.ts), so this route is the belt:
 * should the raw web path ever reach the router (a cold start that skipped
 * `+native-intent`, or an in-app link), it opens the native screen,
 * `/policies/<id>`. A query (?version=) is dropped: a notice opens the
 * current text, as the rewrite row does.
 */
export default function PolicyDeepLinkRedirect() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={{ pathname: '/policies/[id]', params: { id } }} />;
}
