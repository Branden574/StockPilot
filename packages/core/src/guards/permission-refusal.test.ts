import { describe, expect, it } from 'vitest';

import * as core from '../index';

describe('the sentence a refused action shows', () => {
  it('is one plain sentence with no permission name, exported from the package entry point', () => {
    expect(core.PERMISSION_REFUSED_COPY).toBe('You do not have access to do that.');
    expect(core.PERMISSION_REFUSED_COPY).not.toMatch(/permission|:/i);
  });

  it('answers an action result with that sentence and no details', () => {
    expect(core.permissionRefusedResult()).toEqual({
      ok: false,
      error: {
        code: 'forbidden',
        message: 'You do not have access to do that.',
      },
    });
  });
});
