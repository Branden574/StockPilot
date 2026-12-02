import { describe, expect, it } from 'vitest';

import {
  SECURITY_BOT_FAMILIES,
  SECURITY_EVENT_CATEGORIES,
  SECURITY_EVENT_CONSOLE_ONLY_REASONS,
  SECURITY_EVENT_OUTCOMES,
  SECURITY_EVENT_REASON_LABELS,
  SECURITY_EVENT_REASON_RE,
  SECURITY_EVENT_SOURCES,
  SECURITY_EVENT_UNKNOWN_REASON_LABEL,
  SECURITY_PROBE_KINDS,
  securityBotReason,
  securityConsoleCategoryLabel,
  securityEventCategoryLabel,
  securityMemberCategoryLabel,
  securityEventOutcomeLabel,
  securityEventPlaceLabel,
  securityEventReasonLabel,
  securityEventSourceLabel,
  isConsoleOnlySecurityEventReason,
} from './security-events';

/**
 * The words of the shared security-events record. The lists are written out
 * here, not imported: they are the database's own checks
 * (record_security_events and the table's constraints), and a change to
 * either side must be a visible change to this test.
 */
describe('security events: the lists the database checks', () => {
  it('categories, outcomes and sources are the database lists, in order', () => {
    expect(SECURITY_EVENT_CATEGORIES).toEqual([
      'password_guessing',
      'exploit',
      'bots',
      'phishing',
      'malware',
    ]);
    expect(SECURITY_EVENT_OUTCOMES).toEqual(['blocked', 'allowed', 'flagged']);
    expect(SECURITY_EVENT_SOURCES).toEqual(['web', 'phone', 'api', 'email', 'edge']);
  });

  it('the reason check is the database pattern', () => {
    expect(SECURITY_EVENT_REASON_RE.source).toBe('^[a-z][a-z0-9_]{0,47}$');
  });

  it('every reason this build writes passes the database check and has words', () => {
    const written = [
      'wrong_password',
      'repeated_wrong_password',
      'sign_in_paused',
      'auth_server_paused',
      'wrong_code',
      'repeated_wrong_code',
      'code_checks_paused',
      'wrong_recovery_code',
      'recovery_code_checks_paused',
      'wrong_current_password',
      'wrong_setup_code',
      'sign_in_refused_other',
      'passkey_refused',
      'passkey_wrong_site',
      'passkey_counter_went_back',
      'passkey_checks_paused',
      'passkey_unexplained_sign_in',
      'unknown_api_key',
      'sign_in_new_country',
      'sign_in_not_me',
      'sign_in_alerts_held',
      'sign_in_tor_exit',
      'auth_rate_limited',
      'auth_log_over_cap',
      'unclassified_sign_in_refusals',
      'unrecorded_server_form_password',
      'unrecorded_server_form_code',
      'too_many_forms_to_count',
      'over_minute_cap',
      'over_buffer_cap',
      'upload_wrong_type',
      'upload_active_content',
      'upload_hidden_file',
      'upload_could_not_check',
      'upload_refused_in_use',
      'upload_not_fully_checked',
      ...SECURITY_PROBE_KINDS,
      ...SECURITY_BOT_FAMILIES.map(securityBotReason),
    ];
    expect(Object.keys(SECURITY_EVENT_REASON_LABELS).sort()).toEqual([...written].sort());
    for (const reason of written) {
      expect(reason, reason).toMatch(SECURITY_EVENT_REASON_RE);
      const label = securityEventReasonLabel(reason);
      expect(label, reason).not.toBe(SECURITY_EVENT_UNKNOWN_REASON_LABEL);
      expect(label.length, reason).toBeGreaterThan(5);
    }
  });

  it('names the words of a refused file an earlier record still uses (review round 2, F1)', () => {
    expect(securityEventReasonLabel('upload_refused_in_use')).toBe(
      'A refused file that an earlier record still uses',
    );
  });

  it('names the plain words of the four upload refusals (part 6), each under malware', () => {
    expect(securityEventReasonLabel('upload_wrong_type')).toBe(
      'A file of the wrong kind was refused',
    );
    expect(securityEventReasonLabel('upload_active_content')).toBe(
      'A file that could run something when opened was refused',
    );
    expect(securityEventReasonLabel('upload_hidden_file')).toBe(
      'A file with another file hidden inside it was refused',
    );
    expect(securityEventReasonLabel('upload_could_not_check')).toBe(
      'A file that could not be checked was refused',
    );
    expect(securityEventCategoryLabel('malware')).toBe('Malware');
    expect(securityConsoleCategoryLabel('malware')).toBe('Malware');
  });

  it('names an accepted file the checks could not fully read, which only the console reads (stage 6d)', () => {
    expect(securityEventReasonLabel('upload_not_fully_checked')).toBe(
      'A file the checks could not fully read was accepted',
    );
    expect(SECURITY_EVENT_CONSOLE_ONLY_REASONS).toEqual(['upload_not_fully_checked', 'sign_in_tor_exit']);
    expect(isConsoleOnlySecurityEventReason('upload_not_fully_checked')).toBe(true);
    for (const reason of ['upload_could_not_check', 'wrong_password', '', null, 42]) {
      expect(isConsoleOnlySecurityEventReason(reason)).toBe(false);
    }
  });

  it('names a sign-in from an anonymizing network, which only the console reads, without naming the network', () => {
    expect(securityEventReasonLabel('sign_in_tor_exit')).toBe('Sign-in from an anonymizing network');
    expect(isConsoleOnlySecurityEventReason('sign_in_tor_exit')).toBe(true);
    expect(securityEventReasonLabel('sign_in_tor_exit')).not.toMatch(/\btor\b/i);
  });

  it('the two overflow rows read the same', () => {
    expect(securityEventReasonLabel('over_minute_cap')).toBe('More events than could be listed');
    expect(securityEventReasonLabel('over_buffer_cap')).toBe('More events than could be listed');
  });

  it('names the plain words of the two code-check pauses', () => {
    expect(securityEventReasonLabel('code_checks_paused')).toBe(
      'Authenticator code checks paused after too many attempts',
    );
    expect(securityEventReasonLabel('recovery_code_checks_paused')).toBe(
      'Recovery code checks paused after too many attempts',
    );
  });

  it('names the plain words of the sign-in reasons', () => {
    expect(securityEventReasonLabel('wrong_password')).toBe('Wrong password at sign-in');
    expect(securityEventReasonLabel('repeated_wrong_password')).toBe(
      'Repeated wrong passwords from one source',
    );
  });

  it('names the plain words of the two sign-in alert reasons (part 3)', () => {
    expect(securityEventReasonLabel('sign_in_new_country')).toBe('Sign-in from a new country');
    expect(securityEventReasonLabel('sign_in_not_me')).toBe('A member said a sign-in was not them');
  });

  it('names the plain words of sign-in alerts held past the daily ceiling', () => {
    expect(securityEventReasonLabel('sign_in_alerts_held')).toBe(
      'Sign-in alerts held after too many in one day',
    );
  });

  it('the sign-in alert link is an anonymous family of its own, with its own words', () => {
    expect(SECURITY_BOT_FAMILIES).toContain('sign_in_alert');
    expect(securityEventReasonLabel(securityBotReason('sign_in_alert'))).toBe(
      'Too many requests to a sign-in alert link',
    );
  });

  it("names the plain words of the refusals read from the sign-in service's own log", () => {
    expect(securityEventReasonLabel('auth_rate_limited')).toBe(
      'Too many sign-in attempts, paused by the sign-in service',
    );
    expect(securityEventReasonLabel('auth_log_over_cap')).toBe(
      'More refused sign-ins than could be listed',
    );
    expect(securityEventReasonLabel('unclassified_sign_in_refusals')).toBe(
      'Refused sign-in requests of an unusual form',
    );
  });

  it('the two reconciliation flags say what is always true: our server has no record of them', () => {
    // True when someone else sent them, and true when our own server did and
    // its record of them was lost: never "did not make".
    expect(securityEventReasonLabel('unrecorded_server_form_password')).toBe(
      "Refused sign-ins in our server's form that our server has no record of",
    );
    expect(securityEventReasonLabel('unrecorded_server_form_code')).toBe(
      "Refused authenticator codes in our server's form that our server has no record of",
    );
    for (const reason of ['unrecorded_server_form_password', 'unrecorded_server_form_code']) {
      expect(securityEventReasonLabel(reason)).not.toMatch(/did not make|looked like/);
    }
  });

  it('names the plain words of an hour whose refused requests could not all be counted', () => {
    // True of both ways it happens (the count read was full; a part of it
    // could not be read), and the number beside it reads as what it is: the
    // refused requests of that hour that were counted.
    expect(securityEventReasonLabel('too_many_forms_to_count')).toBe(
      'Refused sign-in requests in an hour that could not all be counted',
    );
    expect(securityEventReasonLabel('too_many_forms_to_count')).not.toMatch(/kinds/);
  });

  it("names the plain words of a signed-in member's refused password and set-up code, and of a sign-in refused for another reason", () => {
    expect(securityEventReasonLabel('wrong_current_password')).toBe(
      'Wrong current password entered by a signed-in member',
    );
    expect(securityEventReasonLabel('wrong_setup_code')).toBe(
      'Wrong code while setting up an authenticator',
    );
    expect(securityEventReasonLabel('sign_in_refused_other')).toBe(
      'Sign-in refused for another reason',
    );
  });
});

describe('security events: a value this build does not know still renders', () => {
  it.each([
    ['a later reason', 'impossible_travel'],
    ['an empty string', ''],
    ['a prototype key', 'constructor'],
    ['a prototype key', '__proto__'],
    ['not a string', 42],
    ['null', null],
    ['undefined', undefined],
  ])('reason: %s', (_what, value) => {
    expect(securityEventReasonLabel(value)).toBe(SECURITY_EVENT_UNKNOWN_REASON_LABEL);
  });

  it('category, outcome and source fall back to Other', () => {
    for (const value of ['ransomware', 'toString', '', null, 7]) {
      expect(securityEventCategoryLabel(value)).toBe('Other');
      expect(securityEventOutcomeLabel(value)).toBe('Other');
      expect(securityEventSourceLabel(value)).toBe('Other');
    }
    expect(securityEventCategoryLabel('bots')).toBe('Automated traffic');
    expect(securityEventOutcomeLabel('blocked')).toBe('Blocked');
    expect(securityEventSourceLabel('api')).toBe('API');
  });

  it('the console names the category whose code is phishing "Sign-in alert"; the shared label, which members read, stays "Phishing" (lab walk 3, F1)', () => {
    expect(SECURITY_EVENT_CATEGORIES).toContain('phishing');
    // An organization's own pages and the phone app: unchanged.
    expect(securityEventCategoryLabel('phishing')).toBe('Phishing');
    // The platform console: one entry's kind, and the kind as a whole.
    expect(securityConsoleCategoryLabel('phishing')).toBe('Sign-in alert');
    expect(securityConsoleCategoryLabel('phishing', 'kind')).toBe('Sign-in alerts');
    for (const form of ['one', 'kind'] as const) {
      const words = SECURITY_EVENT_CATEGORIES.map((c) => securityConsoleCategoryLabel(c, form));
      expect(words, form).not.toContain('Phishing');
    }
    // Every other category, and an unknown one, as the shared label says it.
    for (const c of [...SECURITY_EVENT_CATEGORIES.filter((c) => c !== 'phishing'), 'ransomware']) {
      expect(securityConsoleCategoryLabel(c), c).toBe(securityEventCategoryLabel(c));
      expect(securityConsoleCategoryLabel(c, 'kind'), c).toBe(securityEventCategoryLabel(c));
    }
  });
});

describe("security events: an organization's own pages name the malware kind \"Refused file\" (part 6)", () => {
  it('a member reads "Refused file" and "Refused files"; the console and the shared label keep "Malware"', () => {
    expect(securityMemberCategoryLabel('malware')).toBe('Refused file');
    expect(securityMemberCategoryLabel('malware', 'kind')).toBe('Refused files');
    expect(securityConsoleCategoryLabel('malware')).toBe('Malware');
    expect(securityConsoleCategoryLabel('malware', 'kind')).toBe('Malware');
    expect(securityEventCategoryLabel('malware')).toBe('Malware');
    for (const form of ['one', 'kind'] as const) {
      const member = SECURITY_EVENT_CATEGORIES.map((c) => securityMemberCategoryLabel(c, form));
      expect(member, form).not.toContain('Malware');
      const console = SECURITY_EVENT_CATEGORIES.map((c) => securityConsoleCategoryLabel(c, form));
      expect(console.join(' '), form).not.toMatch(/Refused file/);
    }
    // Every other category, and an unknown one, as the shared label says it (Phishing stays).
    for (const c of [...SECURITY_EVENT_CATEGORIES.filter((c) => c !== 'malware'), 'ransomware']) {
      expect(securityMemberCategoryLabel(c), c).toBe(securityEventCategoryLabel(c));
      expect(securityMemberCategoryLabel(c, 'kind'), c).toBe(securityEventCategoryLabel(c));
    }
  });
});

describe('security events: the place', () => {
  it.each([
    ['NL', 'Utrecht', 'Utrecht, NL'],
    ['NL', null, 'NL'],
    ['NL', '   ', 'NL'],
    [null, null, 'Unknown place'],
    [null, 'Utrecht', 'Utrecht'],
    ['nl', null, 'Unknown place'],
    ['NLD', 'Utrecht', 'Utrecht'],
  ])('%s / %s -> %s', (country, city, expected) => {
    expect(securityEventPlaceLabel(country, city)).toBe(expected);
  });
});
