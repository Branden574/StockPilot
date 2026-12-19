// @vitest-environment happy-dom
/**
 * The shared item picker (docket F11 piece 1): type 2+ characters and the
 * server answers; fewer and the loaded first rows answer; a failed request
 * falls back to the loaded rows and says so; the empty-box list says when it
 * is the first N of more.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServerItemPicker, type PickerItem } from './server-item-picker';

/** 1,200 made-up items; the page loaded the first 500 of them. */
const ALL: PickerItem[] = Array.from({ length: 1200 }, (_, i) => {
  const n = String(i).padStart(4, '0');
  return { id: `item-${n}`, sku: `SKU-${n}`, name: `Sample item ${n}`, unit_cost: 2 };
});
const LOADED = ALL.slice(0, 500);
const PAST_THE_CUT = ALL[1100]!;

let requests: string[];
let failNext = false;

function installFetch() {
  requests = [];
  failNext = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      requests.push(input);
      if (failNext) return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
      const q = new URL(input, 'https://x.test').searchParams.get('q') ?? '';
      const hits = ALL.filter((i) => (i.sku ?? '').toLowerCase().includes(q.toLowerCase())).slice(0, 25);
      return {
        ok: true,
        json: async () => ({
          items: hits.map((h) => ({
            id: h.id,
            sku: h.sku,
            name: h.name,
            barcode: null,
            item_type: 'product',
            unit_cost: h.unit_cost,
            group_id: null,
            variant_size: null,
          })),
          total: hits.length,
        }),
      } as unknown as Response;
    }),
  );
}

function Harness(props: Partial<React.ComponentProps<typeof ServerItemPicker>> & { onPicked?: (i: PickerItem) => void }) {
  const [picked, setPicked] = React.useState<PickerItem | null>(null);
  const { onPicked, ...rest } = props;
  return (
    <ServerItemPicker
      set="uom-conversions"
      id="the-picker"
      items={LOADED}
      itemsTotal={1200}
      value={picked?.id ?? null}
      valueLabel={picked ? `${picked.sku} — ${picked.name}` : null}
      onPick={(i) => {
        setPicked(i);
        onPicked?.(i);
      }}
      placeholder="Pick item"
      {...rest}
    />
  );
}

beforeEach(installFetch);
afterEach(() => vi.unstubAllGlobals());

describe('ServerItemPicker', () => {
  it('finds and chooses an item past the 500 the page loaded', async () => {
    const user = userEvent.setup();
    const onPicked = vi.fn();
    render(<Harness onPicked={onPicked} />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-1100');
    const row = await screen.findByRole('option', { name: /SKU-1100/ });
    await user.click(row);
    expect(onPicked).toHaveBeenCalledWith(expect.objectContaining({ id: PAST_THE_CUT.id }));
    expect(screen.getByRole('button', { name: /SKU-1100 — Sample item 1100/ })).toBeInTheDocument();
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.startsWith('/api/items/search?'))).toBe(true);
  });

  it('asks the server only from 2 characters; one character filters the loaded rows', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), '1');
    await new Promise((r) => setTimeout(r, 350));
    expect(requests).toEqual([]);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
  });

  it('asks the server at exactly 2 characters', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SK');
    await waitFor(() => expect(requests.length).toBe(1));
  });

  it('says in one sentence that the empty-box list is the first 500 of 1,200', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    expect(
      screen.getByText('Showing the first 500 of 1,200 items. Type 2 or more characters to search all of them.'),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bbook/i);
  });

  it('says nothing when the loaded rows are every row, and nothing once the server is answering', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness items={ALL.slice(0, 40)} itemsTotal={40} />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    unmount();

    render(<Harness />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-11');
    await screen.findAllByRole('option');
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it('a failed request falls back to the loaded rows and says so', async () => {
    const user = userEvent.setup();
    failNext = true;
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-0007');
    expect(await screen.findByText(/Search is unavailable/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option', { name: /SKU-0007/ })).toBeInTheDocument();
  });

  it('leaves out the ids it is told to leave out, from both the loaded rows and the server answer', async () => {
    const user = userEvent.setup();
    render(<Harness excludeIds={new Set([PAST_THE_CUT.id, 'item-0000'])} />);
    await user.click(screen.getByRole('button', { name: /pick item/i }));
    expect(screen.queryByRole('option', { name: /SKU-0000/ })).toBeNull();
    await user.type(screen.getByRole('combobox', { name: /search items/i }), 'SKU-1100');
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole('option', { name: /SKU-1100/ })).toBeNull();
  });

  it('shows the label it is given for a value no list holds', () => {
    render(<Harness value="item-9999" valueLabel="SKU-9999 — Past every list" />);
    expect(screen.getByRole('button', { name: /SKU-9999 — Past every list/ })).toBeInTheDocument();
  });

  it('draws at 390 px: a full-width trigger of one 44 px row and a popover no wider than the screen', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: /pick item/i });
    expect(trigger.className).toMatch(/w-full/);
    expect(trigger.className).toMatch(/max-sm:h-11/);
    await user.click(trigger);
    const input = screen.getByRole('combobox', { name: /search items/i });
    expect(input.className).toMatch(/max-sm:text-base/);
    expect(document.querySelector('[data-glass="popover"]')!.className).toMatch(/w-\[min\(480px,calc\(100vw-1rem\)\)\]/);
  });
});
