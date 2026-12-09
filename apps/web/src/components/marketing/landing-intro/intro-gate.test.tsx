import { render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IntroGate, INTRO_GATE } from './intro-gate';

/**
 * Dev-only console noise (N25): React 19 logs "Encountered a script tag while
 * rendering React component" when the landing's first-paint gate script is
 * created in the browser after a soft navigation (for example after signing
 * out). The gate only matters on a full page load, where the server writes it
 * into the page; a client render must not create it.
 */
afterEach(() => vi.restoreAllMocks());

describe('IntroGate', () => {
  it('is written into the server HTML, with the gate text unchanged', () => {
    const html = renderToString(<IntroGate />);
    expect(html).toContain('<script>');
    expect(html).toContain("sessionStorage.getItem('stockpilot:intro-seen:v1')==='1'");
    expect(html).toContain("setAttribute('data-li','skip')");
  });

  it('creates no script element and logs nothing when rendered in the browser', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<IntroGate />);
    expect(container.querySelector('script')).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });

  it('keeps the gate text exported for the first-paint tests', () => {
    expect(INTRO_GATE).toContain('stockpilot:intro-seen:v1');
  });
});
