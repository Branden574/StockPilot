import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEYSET_PLAIN_NOTE, KEYSET_START_AGAIN_TEXT, type PagedReadInfo } from '@/lib/inventory/keyset-read';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { PagedReadFooter, usePagedRead } from './use-paged-read';

const info = (over: Partial<PagedReadInfo> = {}): PagedReadInfo => ({
  view: 'items',
  sort: 'name_asc',
  viewKey: 'k1',
  mode: 'units',
  ceiling: 10000,
  total: 5,
  next: 'c1',
  filters: {},
  ...over,
});

const base = [{ id: 'a' }, { id: 'b' }];

function Probe({ source, rows = base }: { source: PagedReadInfo | null; rows?: Array<{ id: string }> }) {
  const paged = usePagedRead(source, rows, undefined);
  return (
    <div>
      <p data-testid="ids">{paged.rows.map((r) => r.id).join(',')}</p>
      {paged.active ? <PagedReadFooter paged={paged} /> : <p>no pager</p>}
    </div>
  );
}

const answer = (rows: string[], next: string | null, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ mode: 'units', total: 5, next, rows: rows.map((id) => ({ id })), trends: {}, ...extra }), {
    status: 200,
  });

beforeEach(() => {
  refresh.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the pager of a list past the cap', () => {
  it('a list at or under the cap has no pager', () => {
    render(<Probe source={null} />);
    expect(screen.getByText('no pager')).toBeTruthy();
    expect(screen.getByTestId('ids').textContent).toBe('a,b');
  });

  it('shows "Showing N of M" and no numbered jumps', () => {
    render(<Probe source={info()} />);
    expect(screen.getByText('Showing 2 of 5')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
  });

  it('counts items, not rack lines: an item on two racks is one of the total', () => {
    render(<Probe source={info({ total: 3 })} rows={[{ id: 'a' }, { id: 'a' }, { id: 'b' }]} />);
    expect(screen.getByText('Showing 2 of 3')).toBeTruthy();
  });

  it('load more appends the next page, drops an item already shown, and ends when next is null', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(['b', 'c', 'd'], 'c2')).mockResolvedValueOnce(answer(['e'], null));
    vi.stubGlobal('fetch', fetchMock);
    render(<Probe source={info()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('a,b,c,d'));
    expect(screen.getByText('Showing 4 of 5')).toBeTruthy();
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(body).toMatchObject({ view: 'items', sort: 'name_asc', cursor: 'c1' });
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('a,b,c,d,e'));
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(JSON.parse((fetchMock.mock.calls[1]![1] as { body: string }).body).cursor).toBe('c2');
  });

  it('plain mode says what it does not do and shows no unit count', () => {
    render(<Probe source={info({ mode: 'plain' })} />);
    expect(screen.getByTestId('paged-read-plain-note').textContent).toBe(KEYSET_PLAIN_NOTE);
  });

  it('units mode shows no plain note', () => {
    render(<Probe source={info()} />);
    expect(screen.queryByTestId('paged-read-plain-note')).toBeNull();
  });

  it.each([400, 503])('a %s answer becomes "start again from the top", not an error screen', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status })));
    render(<Probe source={info()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByTestId('paged-read-start-again')).toBeTruthy());
    expect(screen.getByTestId('paged-read-start-again').textContent).toContain(KEYSET_START_AGAIN_TEXT);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start again from the top' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('another failure keeps the button so the same page can be tried again', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
    render(<Probe source={info()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByText('That did not load. Try again.')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
  });

  it('a new list (another sort, filter or search) starts again from the top', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(['c'], 'c2')));
    const first = info();
    const { rerender } = render(<Probe source={first} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toBe('a,b,c'));
    await act(async () => {
      rerender(<Probe source={info({ viewKey: 'k2', sort: 'sku_asc' })} rows={[{ id: 'z' }]} />);
    });
    expect(screen.getByTestId('ids').textContent).toBe('z');
    expect(screen.getByText('Showing 1 of 5')).toBeTruthy();
  });
});
