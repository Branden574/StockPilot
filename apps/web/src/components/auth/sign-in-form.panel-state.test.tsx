import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The side panel beside the sign-in form (#915 review, S3). The panel lives in
 * the layout and survives a move between sign-in pages, so it could still say
 * "Verifying" when the form opened (for example if an answer to the code page
 * ever sent the person back here). The form now puts it to idle on arrival.
 * Display only: nothing the form sends or decides reads the panel.
 */

vi.mock('@/server/actions/auth', () => ({ signInAction: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { AUTH_STATE_EVENT } from './auth-state';
import { SignInForm } from './sign-in-form';

const phases: string[] = [];
const listen = (e: Event) => phases.push((e as CustomEvent).detail);

beforeEach(() => {
  phases.length = 0;
  window.addEventListener(AUTH_STATE_EVENT, listen);
});
afterEach(() => window.removeEventListener(AUTH_STATE_EVENT, listen));

describe('SignInForm side panel on arrival', () => {
  it('is put to idle when the form opens, and nothing else is published', () => {
    render(<SignInForm />);
    expect(phases).toEqual(['idle']);
  });
});
