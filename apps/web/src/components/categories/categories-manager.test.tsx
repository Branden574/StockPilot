import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/categories',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/categories', () => ({
  archiveCategoryAction: vi.fn(),
  createCategoryAction: vi.fn(),
  restoreCategoryAction: vi.fn(),
  setupSportsCategoriesAction: vi.fn(),
  updateCategoryAction: vi.fn(),
}));
vi.mock('@/server/actions/item-visibility', () => ({
  setCategoryPublicVisibilityAction: vi.fn(),
}));

import { createCategoryAction, updateCategoryAction } from '@/server/actions/categories';

import { CategoriesManager } from './categories-manager';

/**
 * Task 12's acceptance line is "a Sports root with eight subcategories, each
 * showing its resolved mode and counting unit". The live verification found the
 * MODE rendered and the UNIT missing everywhere on the screen: a Shoes row read
 * `Shoes | Tracking: Quantity by variant | Public` with no "pairs" anywhere, and
 * the editor dialog exposes no counting-unit control either. The unit was
 * resolving correctly elsewhere (the item form's grouping preview reads
 * "Counting unit pairs"), so this is purely the categories screen not saying it.
 *
 * The unit resolves through the SAME fallback chain the server's
 * `resolveTrackingProfile` uses — own column, then the parent's, then the
 * subcategory profile's default — so the screen can never claim a unit the
 * server would not stamp.
 */
function row(over: Partial<Parameters<typeof CategoriesManager>[0]['initial'][number]> = {}) {
  return {
    id: 'cat-1',
    name: 'Shoes',
    description: null,
    color: null,
    supports_sizes: true,
    public_visibility: 'public' as const,
    parent_id: 'cat-sports-root',
    tracking_mode: null,
    sports_subcategory_key: 'shoes',
    tracking_profile: null,
    default_unit_of_measure: null,
    ...over,
  };
}

const SPORTS_ROOT = row({
  id: 'cat-sports-root',
  name: 'Sports',
  parent_id: null,
  sports_subcategory_key: null,
  supports_sizes: false,
});

function renderManager(rows: ReturnType<typeof row>[], sportsEnabled = true) {
  render(
    <CategoriesManager
      initial={rows}
      canManage={false}
      canManagePublicVisibility={false}
      sportsEnabled={sportsEnabled}
      canManageSports={false}
    />,
  );
}

/** The manager as a sports ADMIN sees it — the only configuration in which the
 *  dialog's sports section renders and its payload builder runs. */
function renderEditable(rows: ReturnType<typeof row>[]) {
  render(
    <CategoriesManager
      initial={rows}
      canManage
      canManagePublicVisibility={false}
      sportsEnabled
      canManageSports
    />,
  );
}

describe('CategoriesManager — the resolved counting unit is rendered', () => {
  it('shows the subcategory profile default beside the tracking mode (pairs for Shoes)', () => {
    renderManager([SPORTS_ROOT, row()]);
    expect(screen.getByText(/Quantity by variant/)).toBeTruthy();
    expect(screen.getByText(/pairs/)).toBeTruthy();
  });

  it("prefers the category's own counting unit over the profile default", () => {
    renderManager([SPORTS_ROOT, row({ default_unit_of_measure: 'set' })]);
    expect(screen.getByText(/sets/)).toBeTruthy();
    expect(screen.queryByText(/pairs/)).toBeNull();
  });

  it("inherits the parent's counting unit when the child has none", () => {
    renderManager([
      row({
        id: 'cat-sports-root',
        name: 'Sports',
        parent_id: null,
        sports_subcategory_key: null,
        default_unit_of_measure: 'case',
      }),
      row({
        sports_subcategory_key: null,
        tracking_mode: 'QUANTITY',
        default_unit_of_measure: null,
      }),
    ]);
    expect(screen.getByText(/cases/)).toBeTruthy();
  });

  it("renders 'each' without pluralising it", () => {
    renderManager([SPORTS_ROOT, row({ sports_subcategory_key: 'jerseys' })]);
    expect(screen.getByText(/Numbered variant/)).toBeTruthy();
    expect(screen.getByText(/each/)).toBeTruthy();
  });

  it('a plain category still renders with no sports affordances at all (regression)', () => {
    renderManager(
      [
        row({
          id: 'cat-plain',
          name: 'Electronics',
          parent_id: null,
          sports_subcategory_key: null,
        }),
      ],
      true,
    );
    expect(screen.queryByText(/Tracking:/)).toBeNull();
    expect(screen.queryByText(/Counting unit/)).toBeNull();
  });

  it('renders nothing sports-related with the module off (regression)', () => {
    renderManager([SPORTS_ROOT, row()], false);
    expect(screen.queryByText(/Tracking:/)).toBeNull();
    expect(screen.queryByText(/Counting unit/)).toBeNull();
  });
});

/**
 * RE-VERIFY FAIL: renaming a profile-less child of the Sports root is refused.
 *
 * The server has distinguished ABSENT from NULL since the Task 12 fix —
 * `touchesSportsPolicy` is `patch[k] !== undefined`, and `update()`'s merge reads
 * `patch.X !== undefined ? (patch.X ?? null) : current.X`. So "untouched" is
 * expressible; this dialog just never expressed it. Its payload builder spread
 * `sportsSubcategoryKey / trackingMode / trackingProfile` unconditionally
 * whenever the sports section was on screen — including three explicit `null`s
 * on the "not a sports subcategory" branch — so EVERY save of EVERY subcategory
 * posted a sports-policy write. `assertSportsWriteAllowed` then demanded
 * `sports:manage`, and `assertSportsRootChildValid` re-ran on a row that had not
 * changed, refusing a plain rename with SPORTS_SUBCATEGORY_REQUIRED.
 *
 * The parallel gate for `parentId` was already fixed this way (the dialog always
 * resends the current parent, so `update()` compares it against the row and only
 * treats a genuine MOVE as a move). These tests hold the sports half to the same
 * rule: send a sports field only when the human actually changed it.
 *
 * The server stays strict. An explicit `null` still means "clear it" and must
 * still be sent — and still gated — when that is what was asked for.
 */
describe('CategoriesManager — the edit dialog sends only what changed', () => {
  const PLAIN_CHILD = row({
    id: 'cat-plain-child',
    name: 'Footwear',
    parent_id: 'cat-sports-root',
    sports_subcategory_key: null,
    tracking_mode: null,
    tracking_profile: null,
  });

  /** Open the edit dialog on a row, retype the name, save. */
  async function rename(user: ReturnType<typeof userEvent.setup>, from: string, to: string) {
    await user.click(screen.getByRole('button', { name: from }));
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, to);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
  }

  /** The payload the dialog posted, as the action received it. */
  function sentPayload() {
    const call = vi.mocked(updateCategoryAction).mock.calls.at(-1);
    if (!call) throw new Error('updateCategoryAction was never called');
    return call[1] as Record<string, unknown>;
  }

  beforeEach(() => {
    vi.mocked(updateCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
    vi.mocked(createCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
  });

  it('PROBE: a plain rename of a profile-less Sports-root child touches no sports field', async () => {
    const user = userEvent.setup();
    renderEditable([SPORTS_ROOT, PLAIN_CHILD]);
    await rename(user, 'Footwear', 'Footwear & Cleats');

    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalled());
    const payload = sentPayload();
    expect(payload.name).toBe('Footwear & Cleats');
    // ABSENT, not null. `touchesSportsPolicy` is presence-based, so a null here
    // is a sports-policy write and the rename is refused all over again.
    expect('sportsSubcategoryKey' in payload).toBe(false);
    expect('trackingMode' in payload).toBe(false);
    expect('trackingProfile' in payload).toBe(false);
  });

  it('round-trips an UNCHANGED profile as absent rather than resending it', async () => {
    const user = userEvent.setup();
    renderEditable([
      SPORTS_ROOT,
      row({ id: 'cat-shoes', name: 'Shoes', sports_subcategory_key: 'shoes' }),
    ]);
    await rename(user, 'Shoes', 'Shoes and Boots');

    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalled());
    const payload = sentPayload();
    expect(payload.name).toBe('Shoes and Boots');
    expect('sportsSubcategoryKey' in payload).toBe(false);
    expect('trackingProfile' in payload).toBe(false);
  });

  it('still sends an EXPLICIT null when the human really clears the profile', async () => {
    const user = userEvent.setup();
    renderEditable([
      SPORTS_ROOT,
      row({ id: 'cat-shoes', name: 'Shoes', sports_subcategory_key: 'shoes' }),
    ]);

    await user.click(screen.getByRole('button', { name: 'Shoes' }));
    // Untick "This is a Sports subcategory" — the one gesture that means "clear".
    await user.click(
      await screen.findByRole('checkbox', { name: /this is a sports subcategory/i }),
    );
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalled());
    const payload = sentPayload();
    // Present AND null: the server reads that as "clear it", still behind
    // sports:manage, and still refuses the incomplete states it always refused.
    expect('sportsSubcategoryKey' in payload).toBe(true);
    expect(payload.sportsSubcategoryKey).toBeNull();
  });

  it('sends the key the human picked when the subcategory actually changes', async () => {
    const user = userEvent.setup();
    renderEditable([SPORTS_ROOT, PLAIN_CHILD]);

    await user.click(screen.getByRole('button', { name: 'Footwear' }));
    await user.click(
      await screen.findByRole('checkbox', { name: /this is a sports subcategory/i }),
    );
    await user.click(await screen.findByRole('combobox', { name: /subcategory type/i }));
    await user.click(await screen.findByRole('option', { name: /shoes/i }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalled());
    expect(sentPayload().sportsSubcategoryKey).toBe('shoes');
  });

  it('leaves CREATE alone — a new category states its whole sports intent', async () => {
    const user = userEvent.setup();
    renderEditable([SPORTS_ROOT, PLAIN_CHILD]);
    await user.click(screen.getByRole('button', { name: /add subcategory/i }));
    await user.type(await screen.findByLabelText('Name'), 'Helmets');
    await user.click(screen.getByRole('button', { name: /create category/i }));

    await waitFor(() => expect(createCategoryAction).toHaveBeenCalled());
    const payload = vi.mocked(createCategoryAction).mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    // There is no "current" to compare against, so the explicit nulls stand.
    expect('sportsSubcategoryKey' in payload).toBe(true);
    expect(payload.sportsSubcategoryKey).toBeNull();
  });
});

/**
 * The redesign (W-BK-10): the shared page header carries the Active /
 * Archived toggle, "Set up Sports" and "New category"; the cards keep every
 * control and gate. D18: a card's Archive button was invisible until hovered,
 * so touch and keyboard users never saw it.
 */
describe('CategoriesManager — header, cards and gates (redesign)', () => {
  const PLAIN = [
    row({ id: 'cat-a', name: 'Apparel', parent_id: null, sports_subcategory_key: null }),
    row({
      id: 'cat-b',
      name: 'Books',
      description: 'Novels and readers',
      parent_id: null,
      sports_subcategory_key: null,
    }),
  ];

  it('one h1, the Active / Archived toggle, Set up Sports and New category for a sports admin', () => {
    renderEditable(PLAIN);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Categories');
    expect(screen.getByText('Group items so filters and reports stay tidy.')).toBeTruthy();
    const toggle = screen.getByRole('tablist', { name: 'View filter' });
    expect(toggle).toBeTruthy();
    expect(screen.getByRole('button', { name: /Set up Sports/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /New category/ })).toBeTruthy();
  });

  it('a reader without categories:manage gets no New, Archive or edit buttons', () => {
    renderManager(PLAIN, false);
    expect(screen.queryByRole('button', { name: /New category/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Archive Apparel/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apparel' })).toBeNull();
    expect(screen.getByText('Apparel')).toBeTruthy();
    expect(screen.getByText('Novels and readers')).toBeTruthy();
  });

  it('the archived view says so and offers Restore, not New category', () => {
    render(
      <CategoriesManager
        initial={PLAIN}
        view="archived"
        canManage
        canManagePublicVisibility={false}
        sportsEnabled
        canManageSports
      />,
    );
    expect(
      screen.getByText(
        'Categories you archived. Restore one to bring it back into filters and item forms.',
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Restore/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /New category/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Set up Sports/ })).toBeNull();
  });

  it('D18: the Archive button hides only for a fine pointer, never on touch or for the keyboard', () => {
    renderEditable(PLAIN);
    const archive = screen.getByRole('button', { name: 'Archive Apparel' });
    const classes = archive.className.split(/\s+/);
    expect(classes).not.toContain('opacity-0');
    expect(classes).not.toContain('group-hover:opacity-100');
    expect(classes).toContain('pointer-fine:opacity-0');
    expect(classes).toContain('pointer-fine:group-hover:opacity-100');
    // Focus anywhere in its card shows it: the descendant selector
    // `.group:focus-within &`, whose group is the card.
    expect(classes).toContain('pointer-fine:[.group:focus-within_&]:opacity-100');
    expect(archive.closest('.group')).toBe(screen.getAllByTestId('category-card')[0]);
    expect(screen.getAllByTestId('category-card')[0]).toHaveTextContent('Apparel');
  });

  it('Archive asks first, with the words about filters and item forms', async () => {
    const user = userEvent.setup();
    renderEditable(PLAIN);
    await user.click(screen.getByRole('button', { name: 'Archive Apparel' }));
    expect(await screen.findByText(/hidden from filters and item forms/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
  });

  it('the per-category Public / Internal only select shows only with public_links:manage', () => {
    render(
      <CategoriesManager
        initial={PLAIN}
        canManage
        canManagePublicVisibility
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Public visibility for Apparel' })).toBeTruthy();
    expect(screen.getByText('Public visibility:')).toBeTruthy();
  });

  it('"Has size variants" is the shared checkbox and its tick reaches the create payload', async () => {
    const user = userEvent.setup();
    vi.mocked(createCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
    renderEditable(PLAIN);
    await user.click(screen.getByRole('button', { name: /New category/ }));
    await user.type(await screen.findByLabelText('Name'), 'Hoodies');
    const sizes = screen.getByRole('checkbox', { name: /Has size variants/ });
    expect(sizes).toHaveAttribute('aria-checked', 'false');
    // A click on the words toggles it too, as the native label did.
    await user.click(screen.getByText(/Has size variants/));
    expect(sizes).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: /create category/i }));
    await waitFor(() => expect(createCategoryAction).toHaveBeenCalled());
    const call = vi.mocked(createCategoryAction).mock.calls.at(-1);
    const payload = call?.[0] as Record<string, unknown>;
    expect(payload.supportsSizes).toBe(true);
    expect(payload.name).toBe('Hoodies');
  });

  it('with subcategories, each root is a card with its children and Add subcategory', () => {
    renderEditable([
      SPORTS_ROOT,
      row({ id: 'c1', name: 'Shoes' }),
      row({ id: 'c2', name: 'Jerseys', sports_subcategory_key: 'jerseys' }),
    ]);
    const roots = screen.getAllByTestId('category-root');
    expect(roots).toHaveLength(1);
    expect(roots[0]).toHaveTextContent('Sports');
    expect(roots[0]).toHaveTextContent('Shoes');
    expect(roots[0]).toHaveTextContent('Jerseys');
    expect(screen.getByRole('button', { name: /Add subcategory/ })).toBeTruthy();
  });
});

/**
 * A category's stored colour is plain text a manager (or anyone granted
 * categories:manage) can write through the Data API, and a style value
 * reaches the server HTML as given, so an unchecked `;` added CSS
 * declarations to the page (docket T14). A value that is not `#rrggbb` draws
 * the default grey dot, and the editor opens on the default colour.
 */
describe('CategoriesManager: a stored colour that is not #rrggbb (docket T14)', () => {
  const INJECTED = '#000;position:fixed;inset:0;z-index:2147483647';
  const plain = (over: Parameters<typeof row>[0]) =>
    row({ parent_id: null, sports_subcategory_key: null, supports_sizes: false, ...over });

  beforeEach(() => {
    vi.mocked(updateCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
  });

  it('the dot draws the default grey in the server HTML, never the stored text', () => {
    const html = renderToString(
      <CategoriesManager
        initial={[
          plain({ id: 'cat-a', name: 'Apparel', color: '#10b981' }),
          plain({ id: 'cat-x', name: 'Injected', color: INJECTED }),
        ]}
        canManage
        canManagePublicVisibility={false}
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
    expect(html).not.toContain('position:');
    expect(html).not.toContain('z-index');
    const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
    expect(styles).toContain('background-color:#10b981');
    expect(styles).toContain('background-color:#94a3b8');
  });

  it('Edit opens on the default colour, so a rename saves a colour the server accepts', async () => {
    const user = userEvent.setup();
    render(
      <CategoriesManager
        initial={[plain({ id: 'cat-x', name: 'Injected', color: INJECTED })]}
        canManage
        canManagePublicVisibility={false}
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Injected' }));
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalled());
    const [, payload] = vi.mocked(updateCategoryAction).mock.calls.at(-1)!;
    expect(payload.name).toBe('Renamed');
    expect(payload.color).toBe('#6366f1');
  });
});

/**
 * B158 (g): a category with no colour keeps none when it is edited. The
 * editor opened on the default colour (#6366f1) and sent it, so saving an
 * unchanged category gave it a colour.
 */
describe('CategoriesManager: a category with no colour (B158 g)', () => {
  const plain = (over: Parameters<typeof row>[0]) =>
    row({ parent_id: null, sports_subcategory_key: null, supports_sizes: false, ...over });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
    vi.mocked(createCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
  });

  function renderOne(color: string | null) {
    render(
      <CategoriesManager
        initial={[plain({ id: 'cat-n', name: 'Notebooks', color })]}
        canManage
        canManagePublicVisibility={false}
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
  }

  it('saving it unchanged sends no colour', async () => {
    const user = userEvent.setup();
    renderOne(null);
    await user.click(screen.getByRole('button', { name: 'Notebooks' }));
    await user.click(await screen.findByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateCategoryAction).mock.calls[0]![1].color).toBeUndefined();
  });

  it('a colour picked in the editor is still sent', async () => {
    const user = userEvent.setup();
    renderOne(null);
    await user.click(screen.getByRole('button', { name: 'Notebooks' }));
    await user.click(await screen.findByRole('button', { name: '#10b981' }));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateCategoryAction).mock.calls[0]![1].color).toBe('#10b981');
  });

  it('a stored colour is kept as it is', async () => {
    const user = userEvent.setup();
    renderOne('#f97316');
    await user.click(screen.getByRole('button', { name: 'Notebooks' }));
    await user.click(await screen.findByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateCategoryAction).mock.calls[0]![1].color).toBe('#f97316');
  });

  it('a new category still opens on the default colour', async () => {
    const user = userEvent.setup();
    render(
      <CategoriesManager
        initial={[]}
        canManage
        canManagePublicVisibility={false}
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
    await user.click(screen.getByRole('button', { name: /New category/ }));
    await user.type(await screen.findByLabelText('Name'), 'Paper');
    await user.click(screen.getByRole('button', { name: 'Create category' }));
    await waitFor(() => expect(createCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createCategoryAction).mock.calls[0]![0].color).toBe('#6366f1');
  });
});

describe('CategoriesManager — the description on edit and create', () => {
  const plainRow = (over: Parameters<typeof row>[0]) =>
    row({ parent_id: null, sports_subcategory_key: null, supports_sizes: false, ...over });

  function renderPlain(rows: ReturnType<typeof row>[]) {
    render(
      <CategoriesManager
        initial={rows}
        canManage
        canManagePublicVisibility={false}
        sportsEnabled={false}
        canManageSports={false}
      />,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
    vi.mocked(createCategoryAction).mockResolvedValue({ ok: true, data: { id: 'x' } } as never);
  });

  it('Edit sends an emptied description as cleared', async () => {
    const user = userEvent.setup();
    renderPlain([plainRow({ id: 'cat-p', name: 'Paper', description: 'Reams and pads' })]);
    await user.click(screen.getByRole('button', { name: 'Paper' }));
    await user.clear(await screen.findByLabelText(/Description/));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(1));
    const [id, payload] = vi.mocked(updateCategoryAction).mock.calls[0]!;
    expect(id).toBe('cat-p');
    expect(payload.description).toBe('');
  });

  it('Edit keeps a description left as it was, and leaves out one that was empty', async () => {
    const user = userEvent.setup();
    renderPlain([
      plainRow({ id: 'cat-p', name: 'Paper', description: 'Reams and pads' }),
      plainRow({ id: 'cat-t', name: 'Toner', description: null }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Paper' }));
    await user.click(await screen.findByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateCategoryAction).mock.calls[0]![1].description).toBe('Reams and pads');

    await user.click(screen.getByRole('button', { name: 'Toner' }));
    await user.click(await screen.findByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(updateCategoryAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateCategoryAction).mock.calls[1]![1].description).toBeUndefined();
  });

  it('New category sends an empty description as left out', async () => {
    const user = userEvent.setup();
    renderPlain([]);
    await user.click(screen.getByRole('button', { name: /New category/ }));
    await user.type(await screen.findByLabelText('Name'), 'Paper');
    await user.click(screen.getByRole('button', { name: 'Create category' }));
    await waitFor(() => expect(createCategoryAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createCategoryAction).mock.calls[0]![0].description).toBeUndefined();
  });
});
