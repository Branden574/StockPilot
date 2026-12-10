'use client';

import { ChevronDown, Download } from 'lucide-react';

import {
  COUNT_SHEET_PRINT_TOGETHER_COPY,
  countSheetPartCount,
  countSheetPartLabel,
  countSheetPartLinesLabel,
  countSheetPartRange,
} from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * The count sheet's print control (F14-5), for the count's page and the panel
 * shown after a filtered count starts.
 *
 * A sheet that fits in one part is one link, as it always was. A longer count
 * prints as numbered parts of the SAME count (`?part=N`, core
 * COUNT_SHEET_PART_SIZE lines each, F14-4): a menu lists every part once, with
 * its lines, under the sentence that says to print them together.
 *
 * `lineCount` must be the reader's own line total (the detail page's summary,
 * or the starting manager's own start answer), never a figure stored on the
 * count: a reader who sees fewer lines gets fewer parts, matching the sheet.
 */
export function CountSheetPrintButton({
  countId,
  lineCount,
  kind,
  primary = false,
}: {
  countId: string;
  lineCount: number;
  kind: 'count_sheet' | 'variance_report';
  /** The panel after a start makes printing its main action. */
  primary?: boolean;
}) {
  const variant = primary ? 'default' : 'outline';
  const href = `/api/cycle-counts/${countId}/pdf`;
  const label = kind === 'count_sheet' ? 'Print count sheet' : 'Variance report PDF';
  const parts = countSheetPartCount(lineCount);

  if (parts <= 1) {
    return (
      <Button asChild variant={variant}>
        <a href={href} target="_blank" rel="noopener noreferrer">
          <Download aria-hidden className="h-4 w-4" /> {label}
        </a>
      </Button>
    );
  }

  const ranges = Array.from({ length: parts }, (_, i) => countSheetPartRange(i + 1, lineCount)!);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant}>
          <Download aria-hidden className="h-4 w-4" /> {label}
          <ChevronDown aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[60vh] w-72 overflow-y-auto">
        <DropdownMenuLabel className="text-muted-foreground text-[12px] font-normal leading-[17px]">
          {COUNT_SHEET_PRINT_TOGETHER_COPY}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {ranges.map((r) => (
          <DropdownMenuItem key={r.part} asChild>
            <a
              href={`${href}?part=${r.part}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-start gap-0"
            >
              <span>Print {countSheetPartLabel(r.part, r.parts).toLowerCase()}</span>
              <span className="text-muted-foreground text-[12px] tabular-nums">
                {countSheetPartLinesLabel(r)}
              </span>
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
