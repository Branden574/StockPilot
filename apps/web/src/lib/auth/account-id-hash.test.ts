import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { accountIdHash } from './account-id-hash';
import { accountIdHash as fromPasskeyBridge } from './passkey-bridge';

const USER = '00000000-0000-4000-8000-000000000001';

describe('accountIdHash', () => {
  it('is the house hash: sha-256 of the id, the first 16 hex characters', () => {
    expect(accountIdHash(USER)).toBe(createHash('sha256').update(USER).digest('hex').slice(0, 16));
    expect(accountIdHash(USER)).toMatch(/^[0-9a-f]{16}$/);
    expect(accountIdHash(USER)).not.toContain(USER);
  });

  it('is the same function passkey-bridge.ts exports, so its importers are unchanged', () => {
    expect(fromPasskeyBridge).toBe(accountIdHash);
  });
});
