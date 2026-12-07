/**
 * The shared security-events record (public.security_events, written only by
 * record_security_events(jsonb)): the words of every category, outcome,
 * source and reason code, for the pages that show the rows.
 *
 * The database checks a category, outcome and source against its own lists
 * (the same lists as below) and a reason against REASON_CODE_RE; it never
 * checks a reason against this list. So a page reads every value through the
 * label helpers below, which answer a neutral label for a value this build
 * does not know (a later detector, an overflow row) instead of failing.
 *
 * Never an address, an email, an account, a path or a user agent: a row has
 * no column for one, and nothing here names one.
 */

export const SECURITY_EVENT_CATEGORIES = [
  'password_guessing',
  'exploit',
  'bots',
  'phishing',
  'malware',
] as const;
export type SecurityEventCategory = (typeof SECURITY_EVENT_CATEGORIES)[number];

export const SECURITY_EVENT_OUTCOMES = ['blocked', 'allowed', 'flagged'] as const;
export type SecurityEventOutcome = (typeof SECURITY_EVENT_OUTCOMES)[number];

/** Where the event was seen. email and edge are for the later outside feeds. */
export const SECURITY_EVENT_SOURCES = ['web', 'phone', 'api', 'email', 'edge'] as const;
export type SecurityEventSource = (typeof SECURITY_EVENT_SOURCES)[number];

/** A reason code, as the database's own check spells it. */
export const SECURITY_EVENT_REASON_RE = /^[a-z][a-z0-9_]{0,47}$/;

/**
 * What a scanner asked for, by the kind of path (the probe answers under
 * /api/security/probe/<kind>). Each kind is also the event's reason.
 */
export const SECURITY_PROBE_KINDS = [
  'env_file',
  'git_dir',
  'wordpress',
  'php_file',
  'admin_tool',
  'path_traversal',
] as const;
export type SecurityProbeKind = (typeof SECURITY_PROBE_KINDS)[number];

/**
 * The anonymous endpoint families whose limiter refusals are recorded as
 * automated traffic. Each family's reason is `<family>_paused`.
 */
export const SECURITY_BOT_FAMILIES = [
  'public_order',
  'public_return',
  'public_catalog',
  'share_link',
  'unsubscribe',
  'support',
  'password_reset',
  'public_api',
  'webhook',
  'isbn_lookup',
  'sign_in_alert',
] as const;
export type SecurityBotFamily = (typeof SECURITY_BOT_FAMILIES)[number];

export function securityBotReason(family: SecurityBotFamily): `${SecurityBotFamily}_paused` {
  return `${family}_paused`;
}

const CATEGORY_LABELS: Readonly<Record<SecurityEventCategory, string>> = {
  password_guessing: 'Password guessing',
  exploit: 'Exploit attempts',
  bots: 'Automated traffic',
  phishing: 'Phishing',
  malware: 'Malware',
};

const OUTCOME_LABELS: Readonly<Record<SecurityEventOutcome, string>> = {
  blocked: 'Blocked',
  allowed: 'Allowed',
  flagged: 'Flagged',
};

const SOURCE_LABELS: Readonly<Record<SecurityEventSource, string>> = {
  web: 'Website',
  phone: 'Mobile app',
  api: 'API',
  email: 'Email',
  edge: 'Network edge',
};

const BOT_FAMILY_WORDS: Readonly<Record<SecurityBotFamily, string>> = {
  public_order: 'the public order form',
  public_return: 'the public return form',
  public_catalog: 'the public catalog',
  share_link: 'a shared link',
  unsubscribe: 'an unsubscribe link',
  support: 'the support form',
  password_reset: 'password reset',
  public_api: 'the public API',
  webhook: 'a webhook',
  isbn_lookup: 'the ISBN lookup',
  sign_in_alert: 'a sign-in alert link',
};

/**
 * The passkey refusals the web records (apps/web server/security/passkeys.ts):
 * an answer refused, an answer from another site (category phishing), a
 * counter that went back (outcome flagged), and the checks paused by the
 * passkey limiter. The hourly check (server/security/passkey-detector.ts)
 * records a session whose passkey step passed with no passkey answer of ours
 * (outcome flagged).
 */
export const PASSKEY_SECURITY_EVENT_REASON_LABELS: Readonly<Record<string, string>> = {
  passkey_refused: 'Passkey answer refused',
  passkey_wrong_site: 'Passkey answer from another site',
  passkey_counter_went_back: 'Passkey counter went back (a copied key?)',
  passkey_checks_paused: 'Passkey checks paused after too many attempts',
  passkey_unexplained_sign_in: 'Passkey step passed without a passkey (found by the hourly check)',
};

/**
 * The upload refusals the web records (part 6 of the security tools, apps/web
 * server/security/upload-checks.ts): category malware, outcome blocked, one
 * reason for each kind of verdict of the app's own file checks; and, outcome
 * flagged, a refused file kept because a record the organization already had
 * still points at it (review round 2). And, outcome allowed (stage 6d), a
 * file that was accepted although the checks could not read all of it (a
 * PDF rule that records and does not refuse yet). Never a file
 * name, a path or any of the file's bytes: a row has no column for one. These
 * words are read on the platform console and by an organization's owners and
 * admins on its Blocked activity page (but for the console-only reasons
 * below), so they say what happened in plain words and never which check a
 * file met.
 */
export const UPLOAD_SECURITY_EVENT_REASON_LABELS: Readonly<Record<string, string>> = {
  upload_wrong_type: 'A file of the wrong kind was refused',
  upload_active_content: 'A file that could run something when opened was refused',
  upload_hidden_file: 'A file with another file hidden inside it was refused',
  upload_could_not_check: 'A file that could not be checked was refused',
  upload_refused_in_use: 'A refused file that an earlier record still uses',
  upload_not_fully_checked: 'A file the checks could not fully read was accepted',
};

/**
 * Reasons only the platform console reads (stage 6d, and the sign-in network
 * record): an organization's
 * Blocked activity page leaves them out of its rows and its totals (apps/web
 * server/services/security-events.ts). A file accepted although the checks
 * could not read all of it is a signal for the people who tune the checks,
 * not a refusal to show an organization.
 */
export const SECURITY_EVENT_CONSOLE_ONLY_REASONS: readonly string[] = [
  'upload_not_fully_checked',
  // A sign-in from an address on a published list of anonymizing-network
  // exits (record only, stage 1): a signal for the platform's own people,
  // never shown to an organization.
  'sign_in_tor_exit',
];

export function isConsoleOnlySecurityEventReason(reason: unknown): boolean {
  return typeof reason === 'string' && SECURITY_EVENT_CONSOLE_ONLY_REASONS.includes(reason);
}

/** The reason codes this build writes, with the words admins read. */
export const SECURITY_EVENT_REASON_LABELS: Readonly<Record<string, string>> = {
  // Password guessing.
  wrong_password: 'Wrong password at sign-in',
  repeated_wrong_password: 'Repeated wrong passwords from one source',
  sign_in_paused: 'Sign-in paused after too many attempts',
  auth_server_paused: 'Sign-in paused by the sign-in service',
  wrong_code: 'Wrong authenticator code',
  repeated_wrong_code: 'Repeated wrong authenticator codes from one source',
  code_checks_paused: 'Authenticator code checks paused after too many attempts',
  wrong_recovery_code: 'Wrong recovery code',
  recovery_code_checks_paused: 'Recovery code checks paused after too many attempts',
  // A signed-in member, asked for the current password or for the first code
  // of a new authenticator, got it wrong; and a sign-in the sign-in service
  // refused for a reason that is not a wrong password (recorded with no
  // organization).
  wrong_current_password: 'Wrong current password entered by a signed-in member',
  wrong_setup_code: 'Wrong code while setting up an authenticator',
  sign_in_refused_other: 'Sign-in refused for another reason',
  // Passkeys (the web's second step).
  ...PASSKEY_SECURITY_EVENT_REASON_LABELS,
  unknown_api_key: 'Unknown API key',
  // One account met its daily ceiling on sign-in alerts: so many sign-ins from
  // new devices or countries in a day that further ones are turned away
  // unrecorded (flagged, not blocked: the sign-in itself still happened).
  sign_in_alerts_held: 'Sign-in alerts held after too many in one day',
  // Category `phishing`: what a sign-in alert flags (part 3). Not refusals:
  // the sign-in happened, and the alert asks the member whether it was them.
  // The record's code is phishing, but what it holds today is a sign-in alert,
  // one a person answered or one we flagged, so the platform console names the
  // category "Sign-in alert" (securityConsoleCategoryLabel), never "Phishing"
  // (lab walk 3, F1, 2026-11-24). An organization's own pages and the phone
  // app keep the shared label: their wording is a separate decision.
  sign_in_new_country: 'Sign-in from a new country',
  sign_in_not_me: 'A member said a sign-in was not them',
  // Record only, read on the platform console alone (console-only above):
  // the sign-in came from an address on a published list of exits of an
  // anonymizing network. Allowed: the sign-in went ahead and nothing acts on it.
  sign_in_tor_exit: 'Sign-in from an anonymizing network',
  // Read from the sign-in service's own log (the phone app and direct
  // callers): its own limit refused the attempt, or more refusals came in one
  // hour than could be listed one by one. Stored as flagged, never as blocked
  // attacks: refused requests of a form the job does not classify, and
  // refusals that carried our server's marks and that our server has no
  // record of. Those last words are chosen to be true whoever sent them:
  // someone presenting our server's marks, or our own server when its record
  // of a refusal was lost. And an hour whose refused requests could not all
  // be counted (the count read was full, or a part of it could not be read):
  // its number is the requests that were counted, and its other counts may
  // be short.
  auth_rate_limited: 'Too many sign-in attempts, paused by the sign-in service',
  auth_log_over_cap: 'More refused sign-ins than could be listed',
  unclassified_sign_in_refusals: 'Refused sign-in requests of an unusual form',
  unrecorded_server_form_password:
    "Refused sign-ins in our server's form that our server has no record of",
  unrecorded_server_form_code:
    "Refused authenticator codes in our server's form that our server has no record of",
  too_many_forms_to_count: 'Refused sign-in requests in an hour that could not all be counted',
  // Exploit attempts: a scanner asked for a path this site never serves.
  env_file: 'Request for a settings file',
  git_dir: 'Request for source control files',
  wordpress: 'Request for WordPress pages',
  php_file: 'Request for a PHP script',
  admin_tool: 'Request for a database admin tool',
  path_traversal: 'Request for files outside the site',
  // Automated traffic: an anonymous endpoint's limiter refused.
  ...Object.fromEntries(
    SECURITY_BOT_FAMILIES.map((family) => [
      securityBotReason(family),
      `Too many requests to ${BOT_FAMILY_WORDS[family]}`,
    ]),
  ),
  // More events than one minute's rows (the database) or one instance's
  // buffer (the web server) could list one by one: counted, not itemised.
  over_minute_cap: 'More events than could be listed',
  over_buffer_cap: 'More events than could be listed',
  // Malware: a file the app's own checks refused at upload (part 6).
  ...UPLOAD_SECURITY_EVENT_REASON_LABELS,
};

/** The words for a reason this build does not know. */
export const SECURITY_EVENT_UNKNOWN_REASON_LABEL = 'Other blocked activity';

function own(map: Readonly<Record<string, string>>, key: unknown): string | null {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key)
    ? (map[key] ?? null)
    : null;
}

export function securityEventReasonLabel(reason: unknown): string {
  return own(SECURITY_EVENT_REASON_LABELS, reason) ?? SECURITY_EVENT_UNKNOWN_REASON_LABEL;
}

export function securityEventCategoryLabel(category: unknown): string {
  return own(CATEGORY_LABELS, category) ?? 'Other';
}

/**
 * THE PLATFORM CONSOLE'S name for a category (lab walk 3, F1): the console
 * never says "Phishing". The category whose code is phishing holds sign-in
 * alerts today, so the console says "Sign-in alert" for one entry's kind and
 * "Sign-in alerts" for the kind as a whole (a row or heading of kinds, beside
 * "Exploit attempts"); every other category is securityEventCategoryLabel's.
 * Console only: the platform pages and core's console modules (the attack
 * map's words, the security briefing). An organization's own pages and the
 * phone app keep securityEventCategoryLabel (console-category-label.guard.test.ts
 * in the web pins who may call this).
 */
export function securityConsoleCategoryLabel(
  category: unknown,
  form: 'one' | 'kind' = 'one',
): string {
  if (category === 'phishing') return form === 'kind' ? 'Sign-in alerts' : 'Sign-in alert';
  return securityEventCategoryLabel(category);
}

/**
 * AN ORGANIZATION'S OWN PAGES' name for a category (part 6; the coordinator,
 * 2026-11-24), the console's rule the other way round. The category whose code
 * is malware holds files the app's own upload checks refused or could not
 * check. Those checks are not an antivirus and a renamed file is not malware,
 * so a member reads "Refused file" for one entry's kind and "Refused files"
 * for the kind as a whole; every other category is securityEventCategoryLabel's.
 * The platform console keeps "Malware" (securityConsoleCategoryLabel).
 * console-category-label.guard.test.ts in the web pins who may call which.
 */
export function securityMemberCategoryLabel(
  category: unknown,
  form: 'one' | 'kind' = 'one',
): string {
  if (category === 'malware') return form === 'kind' ? 'Refused files' : 'Refused file';
  return securityEventCategoryLabel(category);
}

export function securityEventOutcomeLabel(outcome: unknown): string {
  return own(OUTCOME_LABELS, outcome) ?? 'Other';
}

export function securityEventSourceLabel(source: unknown): string {
  return own(SOURCE_LABELS, source) ?? 'Other';
}

export function isSecurityEventCategory(value: unknown): value is SecurityEventCategory {
  return (SECURITY_EVENT_CATEGORIES as readonly unknown[]).includes(value);
}

export function isSecurityEventOutcome(value: unknown): value is SecurityEventOutcome {
  return (SECURITY_EVENT_OUTCOMES as readonly unknown[]).includes(value);
}

export function isSecurityEventSource(value: unknown): value is SecurityEventSource {
  return (SECURITY_EVENT_SOURCES as readonly unknown[]).includes(value);
}

export function isSecurityProbeKind(value: unknown): value is SecurityProbeKind {
  return (SECURITY_PROBE_KINDS as readonly unknown[]).includes(value);
}

/**
 * Where a row's events came from, in words: "City, CC", the country alone,
 * or "Unknown place". A country that is not two capital letters, or a city
 * with no country, is shown as it can be, never guessed.
 */
export function securityEventPlaceLabel(country: unknown, city: unknown): string {
  const cc = typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : null;
  const town = typeof city === 'string' && city.trim().length > 0 ? city.trim() : null;
  if (town && cc) return `${town}, ${cc}`;
  if (cc) return cc;
  if (town) return town;
  return 'Unknown place';
}
