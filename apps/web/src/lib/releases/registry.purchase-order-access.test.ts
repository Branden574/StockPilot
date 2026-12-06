import { describe, expect, it } from 'vitest';
import { RELEASES } from './registry';

/**
 * Added by docs/whats-new-po-access (2026-12-04): the purchase orders following
 * warehouse access release is published at the top, directly below the Liquid
 * Glass draft and above the phone sync label release. It has three improved
 * entries for every member (no audience, no link): purchase orders and who sees
 * and changes them, their files and notices, and PO import approval. It says in
 * plain words what changed and what to do, and nothing about how anything could
 * be misused.
 */
const ID = 'purchase-order-access-2026-12';
const SYNC_ID = 'phone-sync-label-2026-12';
const AT = '2026-12-04T02:00:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;

describe('the purchase orders following warehouse access release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the phone sync label release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[13]?.id).toBe(ID);
    expect(RELEASES[14]?.id).toBe(SYNC_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
  });

  it('is dated the whole minute the Liquid Glass placeholder takes, in the past, after the release below it', () => {
    expect(release().publishedAt).toBe(AT);
    expect(RELEASES[0]!.publishedAt).toBe('2026-12-06T16:23:00Z');
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(
      Date.parse(RELEASES.find((r) => r.id === SYNC_ID)!.publishedAt),
    );
  });

  it('has three improved entries for every member, with no audience and no link', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['purchase-order-access', 'improved', 'Purchase orders'],
      ['purchase-order-files-and-notices', 'improved', 'Purchase orders'],
      ['purchase-order-import-approval', 'improved', 'Purchase orders'],
    ]);
    for (const entry of release().entries) {
      expect(entry.audience).toBeUndefined();
      expect(entry.link).toBeUndefined();
    }
  });

  it('says what changed in plain words', () => {
    const text = JSON.stringify(release());
    for (const words of [
      'now see and change the purchase orders of those warehouses, and orders with no warehouse',
      'Managers, admins and owners see every warehouse, as before',
      'needs both \\"Manage purchase orders\\" and \\"View purchase orders\\"',
      'the app says their access is view only',
      'Files attached to a purchase order are shown only to people who can see that order',
      '\\"PO status changed\\" and \\"Items received\\"',
      'go to the order\'s creator and to owners, admins and managers who can manage and view purchase orders',
      'Approving a PO import now follows the same rule as drafting a purchase order',
      'Approving into a warehouse you are not assigned to is refused with a plain sentence',
      'With the default permissions, owners, admins and managers will notice no change',
    ]) {
      expect(text, words).toContain(words);
    }
  });

  it('keeps to plain words: no recorded-quantity word, no exclamation marks, nothing about misuse', () => {
    const text = JSON.stringify(release()).toLowerCase();
    for (const word of [
      'book',
      '!',
      'secur',
      'attack',
      'bypass',
      'vulnerab',
      'exploit',
      'leak',
      'abuse',
      'misuse',
    ]) {
      expect(text, word).not.toContain(word);
    }
  });
});
