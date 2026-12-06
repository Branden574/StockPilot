import { describe, expect, it } from 'vitest';

import { POLICY_PHONE_COPY } from './policy-phone-copy';

describe('the phone words', () => {
  const words = Object.values(POLICY_PHONE_COPY);

  it('have no exclamation mark, no emoji, and never "book"', () => {
    for (const w of words) {
      expect(w, w).not.toMatch(/!/);
      expect(w, w).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(w, w).not.toMatch(/\bbooks?\b/i);
      expect(w.trim().length, w).toBeGreaterThan(0);
    }
  });

  // Review 8-web S2's rule, on the phone: an answer that never arrived may
  // have been saved. Mutation caught: answerLost says "Nothing was saved".
  it('the lost answer never says nothing was saved; the refusals that saved nothing say so', () => {
    expect(POLICY_PHONE_COPY.answerLost).not.toMatch(/nothing was saved/i);
    expect(POLICY_PHONE_COPY.answerLost).toMatch(/cannot tell/);
    expect(POLICY_PHONE_COPY.offlineAgree).toMatch(/nothing was sent/i);
    expect(POLICY_PHONE_COPY.rateLimited).toMatch(/Nothing was saved/);
  });

  it('claim nothing about reading or understanding', () => {
    for (const w of words) {
      expect(w, w).not.toMatch(/\b(understood|proves?|legal)\b/i);
    }
  });
});
