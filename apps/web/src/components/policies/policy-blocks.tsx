import * as React from 'react';

import { parsePolicyText, type PolicyBlock } from '@stockpilot/core';

import { cn } from '@/lib/utils';

/**
 * A policy's words, drawn ONLY from core's parsed blocks as text nodes
 * (CONTRACT.md, Rendering): a heading is a heading element, a paragraph one
 * block whose lines are joined by line breaks, a bullet list a list. Never
 * HTML from the text (no raw-HTML prop, no markdown renderer), never
 * a link made from the text (no autolinking), never an image. "##", "*",
 * "1.", "[x](y)", "<b>", "javascript:" are characters and show as typed.
 *
 * Used by the member's page, the admin's page and the editor's live preview,
 * so all three show the same words the same way. Works on the server and in
 * the browser (no hooks). parsePolicyText runs in time linear in the text on
 * any input, so a hostile stored body cannot hold the page.
 */
export function PolicyBlocks({
  body,
  headingLevel = 2,
  className,
}: {
  body: string;
  /** The level of the policy's own headings: 2 under the page's h1, 3 under an h2. */
  headingLevel?: 2 | 3;
  className?: string;
}) {
  const blocks = parsePolicyText(body);
  return (
    <div className={cn('space-y-3 text-[14px] leading-relaxed', className)} data-policy-text>
      {blocks.map((block, i) => (
        <PolicyBlockView key={i} block={block} headingLevel={headingLevel} />
      ))}
    </div>
  );
}

function PolicyBlockView({ block, headingLevel }: { block: PolicyBlock; headingLevel: 2 | 3 }) {
  if (block.kind === 'heading') {
    const Heading = headingLevel === 2 ? 'h2' : 'h3';
    return <Heading className="text-foreground pt-2 text-[15.5px] font-semibold [overflow-wrap:anywhere]">{block.text}</Heading>;
  }
  if (block.kind === 'bullets') {
    return (
      <ul className="list-disc space-y-1 pl-5">
        {block.items.map((item, i) => (
          <li key={i} className="[overflow-wrap:anywhere]">
            {item}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <p className="overflow-hidden leading-[1.9] [overflow-wrap:anywhere]">
      {block.lines.map((line, i) => (
        <React.Fragment key={i}>
          {i > 0 && <br />}
          {line}
        </React.Fragment>
      ))}
    </p>
  );
}
