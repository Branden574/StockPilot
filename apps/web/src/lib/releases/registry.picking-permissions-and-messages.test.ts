import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-2026-12-05 (2026-12-05): the picking, permissions and clearer
 * messages release is published at the top, directly below the Liquid Glass draft and
 * above the phone tour and sign-out release. It has ten entries for everyone who uses
 * the web app (no audience, no link). It says nothing about how anything could be
 * misused.
 */
const ID = 'picking-permissions-and-messages-2026-12';
const TOUR_ID = 'phone-tour-and-sign-out-2026-12';
const AT = '2026-12-05T22:00:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the picking, permissions and clearer messages release', () => {
  it('is published once, at revision 1, below the Liquid Glass draft and the two web releases of 2026-12-06, and above the phone tour and sign-out release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[10]?.id).toBe('web-list-limits-2026-12');
    expect(RELEASES[11]?.id).toBe('web-small-fixes-b158-2026-12');
    expect(RELEASES[12]?.id).toBe(ID);
    expect(RELEASES[13]?.id).toBe(TOUR_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-07T15:46:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === TOUR_ID)!.publishedAt),
    );
  });

  it('has ten entries for everyone who uses the web app, with no audience, no link and at most 600 characters changed', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['picking-same-item-two-lines', 'fixed', 'Picking'],
      ['category-access-messages-and-audit', 'improved', 'Category access'],
      ['organization-logo-upload', 'improved', 'Settings'],
      ['act-as-ends-on-time', 'fixed', 'Act-as access'],
      ['maintenance-request-who-can-change', 'improved', 'Maintenance'],
      ['code-already-used-message', 'improved', 'Settings'],
      ['no-warehouse-and-workspace-messages', 'improved', 'Items'],
      ['purchase-order-bill-to', 'improved', 'Purchase orders'],
      ['assistant-long-isbn-list', 'improved', 'AI Assistant'],
      ['no-answer-says-server-unreachable', 'improved', 'Messages'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
      expect(entry.whatChanged.length).toBeLessThanOrEqual(600);
    }
  });

  it('quotes each message exactly', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'Order not found.',
      'One of these categories is not part of this organization. Reload the page and try again.',
      'Category access changed',
      'The logo must be a file in this organization\'s own logo folder.',
      'Only the requester or a maintenance manager can change a request.',
      'Only the requester or a maintenance manager can add or remove a request\'s photos.',
      'That code is already used. Choose a different one.',
      'We couldn\'t load your workspace. Check your connection and try again.',
      'A manager needs to set where this order is received.',
      'Bulk ISBN import',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('says what changed in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'completing the pick no longer counts the same stock twice or takes stock held for other orders',
      'the logo shows in the sidebar, on printed orders and on shared order links',
      'Act-as access now ends the moment its time runs out',
      'shows the charter the order is billed to as \\"Bill to\\", like the PDF',
      'more than 50 ISBNs',
      'the server could not be reached',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, nothing about misuse', () => {
    const text = JSON.stringify(release()).toLowerCase();
    expect(text).not.toMatch(/\bbook\b(?!s tab)/);
    for (const word of ['!', 'secur', 'attack', 'bypass', 'vulnerab', 'exploit', 'leak', 'abuse', 'misuse']) {
      expect(text, word).not.toContain(word);
    }
  });
});
