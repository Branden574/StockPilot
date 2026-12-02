import { describe, expect, it } from 'vitest';

import { AUTO_RESPONSE_KIND_FACTS } from './auto-response';
import { AIMED_REASONS, FLOOD_REASONS, SERIOUS_REASONS } from './security-alerts';
import {
  isConsoleOnlySecurityEventReason,
  securityEventReasonLabel,
  SECURITY_EVENT_REASON_LABELS,
  SECURITY_EVENT_REASON_RE,
} from './security-events';
import {
  SECURITY_MAP_FLOOD_REASONS,
  SECURITY_MAP_FOLDED_REASONS,
  SECURITY_MAP_TALLY_REASONS,
} from './security-map';
import { securityResponseLevelFor } from './security-response';
import { securityResponseCard } from './security-response-cards';

/**
 * The sign-in network record is RECORD ONLY: its reason has words, a card and
 * a level, is read on the platform console alone, and is on no list that acts
 * (an automatic response, a serious flag, a guessing count). The one list it
 * joins (migration 0489) is the map's counting rule for a reason written once
 * in each organization of an account, so one sign-in counts once.
 */
const REASON = 'sign_in_tor_exit';

describe('the sign-in network reason is known where it must be', () => {
  it('passes the database check, has its words, and is console-only', () => {
    expect(REASON).toMatch(SECURITY_EVENT_REASON_RE);
    expect(Object.keys(SECURITY_EVENT_REASON_LABELS)).toContain(REASON);
    expect(securityEventReasonLabel(REASON)).toBe('Sign-in from an anonymizing network');
    expect(isConsoleOnlySecurityEventReason(REASON)).toBe(true);
  });

  it('has a card, at the level for something allowed that is worth a look', () => {
    expect(securityResponseLevelFor(REASON)).toBe('look_today');
    const card = securityResponseCard('sign-in-anonymizing-network');
    expect(card.reasons).toEqual([REASON]);
    expect(card.alreadyDid.join(' ')).toMatch(/Recorded only/);
    // Console only: the check covers IPv4 addresses only (said without a digit: the cards give no number,
    // review rule 1), and at most one a member an hour is recorded.
    expect(card.cannotTell).toMatch(/The check covers only the older, four-part form of network address/);
    expect(card.alreadyDid.join(' ')).toMatch(/At most one is recorded per account an hour/);
  });
});

describe('the sign-in network reason is on no list that acts', () => {
  it('no automatic response kind takes it as a signal', () => {
    for (const [kind, facts] of Object.entries(AUTO_RESPONSE_KIND_FACTS)) {
      expect([...(facts.reasons as readonly string[])], kind).not.toContain(REASON);
    }
  });

  it('the platform alerts never count it as a serious flag, a guessing reason or a flood', () => {
    expect([...SERIOUS_REASONS] as string[]).not.toContain(REASON);
    expect([...AIMED_REASONS] as string[]).not.toContain(REASON);
    expect([...FLOOD_REASONS] as string[]).not.toContain(REASON);
  });

  it('the map counts one such sign-in once across organizations (0489), and has no other rule for it', () => {
    expect([...SECURITY_MAP_FOLDED_REASONS] as string[]).toContain(REASON);
    expect([...SECURITY_MAP_TALLY_REASONS] as string[]).not.toContain(REASON);
    expect([...SECURITY_MAP_FLOOD_REASONS] as string[]).not.toContain(REASON);
  });
});
