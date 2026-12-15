import * as React from 'react';

import { useItemsLoadingLine } from '@/lib/items-loading-line';

import { Body } from './ui/text';

/**
 * "Loading items: N so far" under a spinner that waits for the first sync,
 * while a paged full pull is out; nothing otherwise. Body has no font-size
 * ceiling (components/ui/text.tsx: content grows with Dynamic Type), the line
 * wraps rather than truncates, and it is a polite live region so a screen
 * reader hears the count move without being interrupted.
 */
export function ItemsLoadingLine() {
  const text = useItemsLoadingLine();
  if (text === null) return null;
  return (
    <Body
      size={14}
      muted
      accessibilityLiveRegion="polite"
      style={{ textAlign: 'center', marginTop: 12, paddingHorizontal: 24 }}
    >
      {text}
    </Body>
  );
}
