import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { ReadFailedPanel } from './read-failed-panel';

beforeEach(() => refresh.mockClear());

describe('ReadFailedPanel', () => {
  it('says what did not load, in the page, as a failed state', () => {
    const { container } = render(<ReadFailedPanel what="items" />);
    expect(screen.getByRole('heading', { name: "We couldn't load items" })).toBeTruthy();
    expect(container.querySelector('[data-state-kind="failed"]')).not.toBeNull();
  });

  it('Try again asks the server for the page again', () => {
    render(<ReadFailedPanel what="books" />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
