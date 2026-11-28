import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PolicyBlocks } from './policy-blocks';

/**
 * A policy's words are drawn from core's parsed blocks as text nodes only
 * (CONTRACT.md, Rendering): never HTML, never a link made from the text,
 * never an image.
 */

const HOSTILE = [
  '<script>alert(1)</script>',
  '[click](https://example.com)',
  'javascript:alert(1)',
  '<img src=x onerror=alert(1)>',
  'https://example.com/plain-address',
].join('\n');

describe('PolicyBlocks: long words and marks', () => {
  it('breaks a long heading and paragraph anywhere and keeps a paragraph from painting over its neighbours', () => {
    const { container } = render(<PolicyBlocks body={`# ${'H'.repeat(300)}\n\n${'p'.repeat(300)}`} />);
    expect(container.querySelector('h2')?.className).toContain('overflow-wrap:anywhere');
    const p = container.querySelector('p');
    expect(p?.className).toContain('overflow-wrap:anywhere');
    expect(p?.className).toContain('overflow-hidden');
  });
});

describe('PolicyBlocks: text only', () => {
  it('shows hostile characters literally and draws no a, script or img', () => {
    const { container } = render(<PolicyBlocks body={HOSTILE} />);
    const text = container.textContent ?? '';
    expect(text).toContain('<script>alert(1)</script>');
    expect(text).toContain('[click](https://example.com)');
    expect(text).toContain('javascript:alert(1)');
    expect(text).toContain('<img src=x onerror=alert(1)>');
    expect(text).toContain('https://example.com/plain-address');
    expect(container.querySelector('a, script, img, iframe, style, [onerror]')).toBeNull();
  });

  it('keeps hostile text out of headings and bullets too', () => {
    const { container } = render(
      <PolicyBlocks body={'# <b>Bold</b> [x](y)\n\n- <img src=x onerror=alert(1)>\n- javascript:alert(1)'} />,
    );
    expect(container.querySelector('h2')?.textContent).toBe('<b>Bold</b> [x](y)');
    const items = Array.from(container.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual(['<img src=x onerror=alert(1)>', 'javascript:alert(1)']);
    expect(container.querySelector('a, script, img, b')).toBeNull();
  });
});

describe('PolicyBlocks: structure', () => {
  const BODY = '# Rules\nFirst line\nSecond line\n\n- one\n- two\n\nLast paragraph';

  it('draws headings, list items and paragraphs with line breaks', () => {
    const { container } = render(<PolicyBlocks body={BODY} />);
    const wrapper = container.querySelector('[data-policy-text]');
    expect(wrapper).not.toBeNull();
    expect(container.querySelectorAll('h2')).toHaveLength(1);
    expect(container.querySelector('h2')?.textContent).toBe('Rules');
    const lists = container.querySelectorAll('ul');
    expect(lists).toHaveLength(1);
    expect(Array.from(lists[0]!.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['one', 'two']);
    const paragraphs = container.querySelectorAll('p');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]!.textContent).toBe('First lineSecond line');
    expect(paragraphs[0]!.querySelectorAll('br')).toHaveLength(1);
    expect(paragraphs[1]!.textContent).toBe('Last paragraph');
    expect(paragraphs[1]!.querySelectorAll('br')).toHaveLength(0);
  });

  it('uses h3 for headings when asked', () => {
    const { container } = render(<PolicyBlocks body="# Part" headingLevel={3} />);
    expect(container.querySelector('h3')?.textContent).toBe('Part');
    expect(container.querySelector('h2')).toBeNull();
  });

  it('treats other marks as plain characters', () => {
    const { container } = render(<PolicyBlocks body={'## Not a heading\n* not a bullet\n1. not a list\n**bold**'} />);
    expect(container.querySelector('h2, h3, ul, ol, strong')).toBeNull();
    expect(container.textContent).toContain('## Not a heading');
    expect(container.textContent).toContain('**bold**');
  });

  it('adds a class name to the wrapper', () => {
    const { container } = render(<PolicyBlocks body="x" className="extra-class" />);
    expect(container.querySelector('[data-policy-text]')?.classList.contains('extra-class')).toBe(true);
  });
});
