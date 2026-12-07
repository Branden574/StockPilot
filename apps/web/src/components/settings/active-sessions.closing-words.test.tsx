/**
 * Settings > Security: the sign-out question keeps its own words while it
 * closes. The dialog stays on screen for its closing animation, so the words
 * must not fall back to the one-device question once the answer is in.
 * The dialog is replaced here by a stand-in that shows what it was handed
 * whether open or not (the test DOM runs no animations).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/sessions', () => ({
  renameSessionAction: vi.fn(),
  revokeOtherSessionsAction: vi.fn(),
  revokeSessionAction: vi.fn(),
}));
vi.mock('@/components/ui/destructive-confirm', () => ({
  DestructiveConfirm: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: string;
  }) => (
    <div data-testid="question" data-open={String(props.open)}>
      <span data-testid="question-title">{props.title}</span>
      <span data-testid="question-line">{props.description}</span>
      <button type="button" onClick={() => props.onOpenChange(false)}>
        close the question
      </button>
    </div>
  ),
}));

import { ActiveSessions } from './active-sessions';

const NOW = '2026-10-05T21:00:00.000Z';
const SESSIONS = [
  {
    id: 's1',
    label: 'Chrome on macOS',
    customName: null,
    ip: '203.0.113.7',
    lastActiveAt: NOW,
    createdAt: NOW,
    isMfa: true,
    isCurrent: true,
  },
  {
    id: 's2',
    label: 'Safari on iPhone',
    customName: null,
    ip: '203.0.113.8',
    lastActiveAt: NOW,
    createdAt: NOW,
    isMfa: false,
    isCurrent: false,
  },
];

describe('the sign-out question keeps its words while it closes', () => {
  it('all other devices: closed, it still reads as the all-other-devices question', () => {
    render(<ActiveSessions sessions={SESSIONS as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out all other devices' }));
    expect(screen.getByTestId('question')).toHaveAttribute('data-open', 'true');
    expect(screen.getByTestId('question-title')).toHaveTextContent('Sign out all other devices?');

    fireEvent.click(screen.getByRole('button', { name: 'close the question' }));
    expect(screen.getByTestId('question')).toHaveAttribute('data-open', 'false');
    expect(screen.getByTestId('question-title')).toHaveTextContent('Sign out all other devices?');
    expect(screen.getByTestId('question-line')).toHaveTextContent(
      'Every device except this one will need to sign in again.',
    );
  });

  it('one device: closed, it still reads as the one-device question', () => {
    render(<ActiveSessions sessions={SESSIONS as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    fireEvent.click(screen.getByRole('button', { name: 'close the question' }));
    expect(screen.getByTestId('question')).toHaveAttribute('data-open', 'false');
    expect(screen.getByTestId('question-title')).toHaveTextContent('Sign out this device?');
    expect(screen.getByTestId('question-line')).toHaveTextContent('It will need to sign in again.');
  });
});
