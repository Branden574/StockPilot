import { describe, expect, it } from 'vitest';

import { assertEmailWeight } from '@/lib/email/es/components';

import { renderReturnLinkEmail } from './fulfillment';

const URLS = {
  preferencesUrl: 'https://app.example.com/preferences',
  unsubscribeUrl: 'https://app.example.com/unsubscribe?x=1',
} as never;

describe('renderReturnLinkEmail (docket S24)', () => {
  const base = {
    orderNumber: 'SO-000103',
    recipientFirstName: 'Dana',
    recipientEmail: 'dana@example.com',
    linkUrl: 'https://app.example.com/returns/request/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    urls: URLS,
  };

  it('says what it is, carries the one link as a button and as text, and names no return, item or person', () => {
    const m = renderReturnLinkEmail(base);
    expect(m.subject).toBe('Your new return link for order SO-000103');
    expect(m.html).toContain(base.linkUrl);
    expect(m.text).toContain(`Start a return: ${base.linkUrl}`);
    expect(m.html).toContain('Here is your new return link.');
    expect(m.html).toContain('If you did not ask for it, you can ignore this email.');
    expect(() => assertEmailWeight(m.html)).not.toThrow();
  });

  it('without an order number it still reads: the subject has no order', () => {
    const m = renderReturnLinkEmail({ ...base, orderNumber: null });
    expect(m.subject).toBe('Your new return link');
    expect(m.text).not.toContain('for order');
  });

  it('escapes what it prints', () => {
    const m = renderReturnLinkEmail({ ...base, recipientFirstName: '<b>x</b>', orderNumber: 'SO-<i>1' });
    expect(m.html).not.toContain('<b>x</b>');
    expect(m.html).not.toContain('SO-<i>1');
  });
});
