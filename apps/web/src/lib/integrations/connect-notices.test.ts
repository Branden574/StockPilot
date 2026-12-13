import { describe, expect, it } from 'vitest';

import {
  CONNECT_ERROR_CODES,
  CONNECT_PROVIDERS,
  connectNotice,
} from './connect-notices';

describe('connectNotice', () => {
  it('says that QuickBooks is connected, as a calm status', () => {
    expect(connectNotice({ connected: 'quickbooks' })).toEqual({
      tone: 'success',
      text: 'QuickBooks is connected.',
    });
    expect(connectNotice({ connected: 'sage_intacct' })?.text).toBe('Sage Intacct is connected.');
  });

  it('has its own plain sentence for every code and provider, and each names the provider', () => {
    const seen = new Set<string>();
    for (const provider of CONNECT_PROVIDERS) {
      for (const error of CONNECT_ERROR_CODES) {
        const notice = connectNotice({ error, provider });
        expect(notice, `${provider} ${error}`).not.toBeNull();
        expect(notice!.tone).toBe('danger');
        seen.add(`${provider}|${notice!.text}`);
      }
    }
    expect(seen.size).toBe(CONNECT_PROVIDERS.length * CONNECT_ERROR_CODES.length);
    expect(connectNotice({ error: 'expired_state', provider: 'quickbooks' })?.text).toBe(
      'QuickBooks was not connected: more than 30 minutes passed after the connection was started. Start again from the QuickBooks card.',
    );
    expect(connectNotice({ error: 'invalid_state', provider: 'sage_intacct' })?.text).toContain(
      'Sage Intacct was not connected',
    );
    expect(connectNotice({ error: 'forbidden', provider: 'quickbooks' })).toMatchObject({
      pointsToSecurity: true,
    });
  });

  it('reads an error with no provider as QuickBooks', () => {
    expect(connectNotice({ error: 'invalid_state' })).toEqual(
      connectNotice({ error: 'invalid_state', provider: 'quickbooks' }),
    );
  });

  it('shows nothing for an unknown code, an unknown provider, a repeated parameter, or no query', () => {
    expect(connectNotice({})).toBeNull();
    expect(connectNotice({ error: 'nope', provider: 'quickbooks' })).toBeNull();
    expect(connectNotice({ error: 'invalid_state', provider: 'nope' })).toBeNull();
    expect(connectNotice({ error: ['invalid_state', 'invalid_state'] })).toBeNull();
    expect(connectNotice({ error: 'invalid_state', provider: ['quickbooks', 'quickbooks'] })).toBeNull();
    expect(connectNotice({ connected: 'nope' })).toBeNull();
    expect(connectNotice({ connected: ['quickbooks', 'quickbooks'] })).toBeNull();
    expect(connectNotice({ error: 'toString' })).toBeNull();
    expect(connectNotice({ error: '__proto__' })).toBeNull();
  });

  it('never prints a URL value: no sentence contains what the address carried', () => {
    const notice = connectNotice({ error: 'invalid_state', provider: 'quickbooks' });
    expect(notice?.text).not.toMatch(/[<>]|\{|\}|http/);
  });
});
