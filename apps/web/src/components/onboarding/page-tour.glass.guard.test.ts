// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

import { cssRules, GLASS_DIR, normaliseQuotes } from '@/styles/liquid-glass/glass-css';

/**
 * THE PAGE TOUR'S CARD IN LIQUID GLASS IS A SOLID SURFACE.
 *
 * The step card and the first-visit offer (page-tour.tsx) float over the page
 * they point at. Their classic fill is bg-card, which glass draws as the 46%
 * content fill with no blur (--color-card in tokens.generated.css), so the
 * page's words crossed the card's own (measured on 2026-12-08:
 * rgba(255,255,255,0.46) by day, rgba(30,35,33,0.46) by night, backdrop-filter
 * none). Under Liquid Glass the card takes the opaque surface token.
 *
 * Classic is untouched: the rule starts at the glass root, on screen, in
 * @layer lg, and the component still carries bg-card and names no glass hook.
 */

const ROOT = ":root[data-appearance='liquid-glass']";
const STEP_CARD = "[data-tour-open] [role='dialog']";
const OFFER_CARD = "[data-tour-open][role='dialog']";

const tourRules = () =>
  cssRules('materials.css').filter((r) =>
    r.selectors.some((s) => normaliseQuotes(s).includes('data-tour-open')),
  );

describe('the page tour card is a solid surface in Liquid Glass', () => {
  it('names the step card and the offer card with an opaque fill and no blur', () => {
    const rules = tourRules();
    expect(rules).toHaveLength(1);
    const rule = rules[0]!;
    expect(rule.media).toEqual([]);
    const selectors = rule.selectors.map((s) => normaliseQuotes(s).replace(/\s+/g, ' '));
    expect(selectors).toEqual([`${ROOT} :is(${OFFER_CARD}, ${STEP_CARD})`]);
    expect(rule.decls['background-color']).toBe('var(--lg-surface)');
    expect(rule.decls['backdrop-filter']).toBeUndefined();
  });

  it('--lg-surface is a fully opaque colour in every token set', () => {
    const css = readFileSync(join(GLASS_DIR, 'tokens.generated.css'), 'utf8');
    const values = [...css.matchAll(/--lg-surface:\s*([^;]+);/gu)].map((m) => m[1]!.trim());
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(v, v).toMatch(/^#[0-9a-f]{6}$/iu);
  });

  it('every glass rule naming the card starts at the glass root, in @layer lg, on screen', () => {
    let seen = 0;
    postcss.parse(readFileSync(join(GLASS_DIR, 'materials.css'), 'utf8')).walkRules((rule) => {
      if (!rule.selector.includes('data-tour-open')) return;
      seen += 1;
      for (const sel of rule.selectors) {
        expect(normaliseQuotes(sel).trimStart().startsWith(ROOT), sel).toBe(true);
      }
      const around: string[] = [];
      for (let p = rule.parent; p && p.type !== 'root'; p = p.parent) {
        if (p.type === 'atrule') {
          const at = p as postcss.AtRule;
          around.push(`@${at.name} ${at.params}`);
        }
      }
      expect(around).toContain('@layer lg');
      expect(around).toContain('@media screen');
    });
    expect(seen).toBe(1);
  });

  it('Classic keeps its own surface: both cards still draw bg-card and the component names no glass hook', () => {
    const source = readFileSync(join(__dirname, 'page-tour.tsx'), 'utf8');
    expect(source.match(/className="bg-card border-line-strong /gu)).toHaveLength(2);
    expect(source).not.toMatch(/data-glass=|data-appearance/u);
  });
});
