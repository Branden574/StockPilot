import { expect, test, type Page, type TestInfo } from '@playwright/test';

import { chooseLook, glassBuild, settleIntroNotice, waitForLook, type Look } from './look';

/**
 * THE ITEM PAGE'S "MORE ACTIONS" BEFORE HYDRATION (N108). The control is a
 * native <details>/<summary>, so a press made while the page's scripts have
 * not run yet (slow network, busy machine) opens it and shows the held-back
 * actions; it used to be a React-state button with no handler until
 * hydration, so that first press was lost and the next one was needed.
 *
 * Run it against a production build (`next build` + `next start`): the page's
 * script chunks are held back with a route until the press is made, then
 * released. Needs a signed-in lab user who may adjust and transfer, in an
 * organisation with an item (the integrator's lab run; CI does not run
 * Playwright). In a build without Liquid Glass each test skips.
 */

const signedIn = (info: TestInfo) => typeof info.project.use.storageState === 'string';
const role = process.env.STAGE5_ROLE ?? 'manager';

/** Only an organisation member's session reaches the item list: skip, with the reason, where there is none. */
function skipWithoutMemberSession(): void {
  test.skip(!signedIn(test.info()), 'This project has no session.');
  test.skip(role === 'portal', 'The customer portal has no inventory list.');
  test.skip(role === 'platform', "Items are an organisation member's.");
}

/** A viewer has no held-back action, so the item page draws no More actions control. */
const noMoreControl = role === 'viewer';

const GLASS: Look = { design: 'liquid-glass', theme: 'light' };

/** The first item's URL. Waits for the list to draw and FAILS when there is no item (seed one): a skip here would read as a pass. */
async function openFirstItemUrl(page: Page): Promise<string> {
  await page.goto('/dashboard/inventory');
  const link = page.getByRole('table').locator('tbody tr a[href^="/dashboard/inventory/"]').first();
  await expect(link, 'the organisation needs at least one item').toBeVisible({ timeout: 30_000 });
  const href = await link.getAttribute('href');
  expect(href).toBeTruthy();
  return href!;
}

async function glass(page: Page): Promise<void> {
  if (!(await glassBuild(page))) test.skip(true, 'This build does not offer Liquid Glass.');
  await settleIntroNotice(page);
  await chooseLook(page, GLASS);
  await waitForLook(page, GLASS);
}

const duplicate = (page: Page) =>
  page.locator('[data-tour="item-actions"]').getByRole('button', { name: 'Duplicate' });
const more = (page: Page) => page.getByRole('button', { name: 'More actions' });

test.describe('More actions with JavaScript delayed', () => {
  test.beforeEach(skipWithoutMemberSession);
  test.beforeEach(() => test.skip(noMoreControl, 'A viewer has no More actions control.'));
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a press before hydration opens it and the page stays open once hydrated', async ({
    page,
  }) => {
    const url = await openFirstItemUrl(page);
    await glass(page);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/_next/static/**/*.js', async (route) => {
      await gate;
      await route.continue();
    });
    void page.goto(url, { waitUntil: 'commit' }).catch(() => undefined);
    await page.waitForSelector('[data-glass="item-more"] [aria-expanded]', { timeout: 20_000 });

    // Scripts are held: nothing has hydrated. The first press opens it.
    await more(page).click();
    await expect(page.locator('[data-glass="item-more"] details')).toHaveAttribute('open', '');
    await expect(duplicate(page)).toBeVisible();

    release();
    await page.waitForLoadState('load');
    // Hydrated: aria-expanded agrees with what the press did, with no second press.
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(duplicate(page)).toBeVisible();
    // The next press closes it.
    await more(page).click();
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(duplicate(page)).toBeHidden();
  });

  test('keyboard: Enter and Space on the focused control open and close it, focus stays; a reload starts closed', async ({
    page,
  }) => {
    const url = await openFirstItemUrl(page);
    await glass(page);
    await page.goto(url);
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await more(page).focus();
    await page.keyboard.press('Enter');
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(more(page)).toBeFocused();
    await expect(duplicate(page)).toBeVisible();
    await page.keyboard.press('Space');
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(more(page)).toBeFocused();
    await expect(duplicate(page)).toBeHidden();
    await page.keyboard.press('Enter');
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
    await page.reload();
    await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(duplicate(page)).toBeHidden();
  });
});

test.describe('the item head from 320 to 768 px (N107)', () => {
  test.beforeEach(skipWithoutMemberSession);
  for (const width of [320, 360, 390, 430, 640, 768]) {
    for (const open of [false, true]) {
      test(`Liquid Glass at ${width}: title readable, no control over another, ${open ? 'open' : 'closed'}`, async ({
        page,
      }) => {
        test.skip(open && noMoreControl, 'A viewer has no More actions control.');
        // The look menu is drawn only from 680 px up (topbar.tsx): choose the look first, then narrow the window.
        await page.setViewportSize({ width: 1280, height: 900 });
        const url = await openFirstItemUrl(page);
        await glass(page);
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);
        await expect(page.locator('[data-glass-page="item-detail"]')).toBeVisible();
        if (open) {
          await more(page).click();
          await expect(more(page)).toHaveAttribute('aria-expanded', 'true');
        }
        const m = await page.evaluate(() => {
          const visible = (e: Element) => {
            const r = e.getBoundingClientRect();
            return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0;
          };
          const row = document.querySelector('[data-tour="item-actions"]')!;
          const ctrls = [
            ...row.querySelectorAll('a,button'),
            ...document.querySelectorAll('[data-glass="item-more"] [aria-expanded]'),
          ].filter(visible);
          const rects = ctrls.map((e) => e.getBoundingClientRect());
          let overlaps = 0;
          for (let i = 0; i < rects.length; i++)
            for (let j = i + 1; j < rects.length; j++) {
              const a = rects[i]!;
              const c = rects[j]!;
              if (
                Math.min(a.right, c.right) - Math.max(a.left, c.left) > 1 &&
                Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 1
              )
                overlaps += 1;
            }
          // The title COLUMN, not the h1 (the h1 is as wide as its text).
          const head = document.querySelector('[data-item-detail-header]')!;
          const hs = getComputedStyle(head);
          const headInner =
            head.getBoundingClientRect().width -
            parseFloat(hs.paddingLeft) -
            parseFloat(hs.paddingRight);
          const column = document
            .querySelector('[data-item-detail-header] [data-glass="page-header"]')!
            .getBoundingClientRect();
          return {
            overlaps,
            column: column.width,
            headInner,
            outside: rects.filter((r) => r.right > innerWidth + 1 || r.left < -1).length,
            sideways: document.documentElement.scrollWidth > innerWidth + 1,
          };
        });
        expect(m.overlaps).toBe(0);
        expect(m.outside).toBe(0);
        expect(m.sideways).toBe(false);
        if (width > 760 && !open) {
          // Closed above 760 px the title sits beside the actions (about 210 px).
          expect(m.column).toBeGreaterThanOrEqual(190);
        } else {
          // Stacked: the title column is the head's whole width.
          // Above 760 px the column keeps its 16 px end margin.
          expect(m.column).toBeGreaterThanOrEqual(m.headInner - (width > 760 ? 17 : 1));
        }
      });
    }
  }
});
