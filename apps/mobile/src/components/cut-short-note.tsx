import * as React from 'react';

import { Body } from '@/components/ui/text';

/** The line under a list's title when the list shows only its first rows (lib/list-cut-short.ts). */
export function CutShortNote({ line }: { line: string }) {
  return (
    <Body size={12.5} muted>
      {line}
    </Body>
  );
}
