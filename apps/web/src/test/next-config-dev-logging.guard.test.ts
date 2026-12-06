import { describe, expect, it } from 'vitest';

import nextConfig from '../../next.config';

// Next 16 logs every Server Function call in `next dev`, arguments included,
// unless logging.serverFunctions is false. Here the arguments can be a password
// or a one-time code typed into a form, so the dev server must not write them
// to its terminal. The effect is development only: production does not log them.
describe('next.config.ts dev logging', () => {
  it('switches off the dev log of server action arguments', () => {
    expect(nextConfig.logging).toMatchObject({ serverFunctions: false });
  });
});
