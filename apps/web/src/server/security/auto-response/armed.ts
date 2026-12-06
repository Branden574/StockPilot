import 'server-only';

/**
 * THE HOST SETTING, the third of automatic response's three switches
 * (design 2.4, switch C). Automation can act only when this deployment's
 * variable equals exactly `armed`: compared as written, never trimmed or
 * lower-cased, so a typo, an empty value, a deleted variable or a new
 * environment all read as not armed.
 *
 * Read at every call, never once at module load and never cached here, and
 * never through lib/env.ts's parsed object (frozen at load, and it would need
 * a default). On the host a deployment's variables are fixed when it is
 * deployed, so "at every call" means this deployment's value.
 *
 * Only this module names the variable (auto-response.guard.test.ts, G5). It
 * is set nowhere by the code: the platform owner sets it for Production by
 * hand at the first switch-on, never for a preview or a lab.
 */
export function isArmed(): boolean {
  return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed';
}
