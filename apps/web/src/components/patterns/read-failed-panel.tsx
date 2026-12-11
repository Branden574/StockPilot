'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

import { StatePanel } from '@/components/patterns/state-panel';
import { Button } from '@/components/ui/button';

/**
 * A page's own failed-read state: the list (or hub) did not load, the page's
 * title, tabs and navigation stay, and "Try again" asks the server for the
 * page again (router.refresh keeps the address, the search and the filters).
 * The same panel Orders and Purchase orders draw (StatePanel kind="failed"),
 * so a failed read is one look on every list page.
 */
export function ReadFailedPanel({ what }: { what: string }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  return (
    <StatePanel
      kind="failed"
      title={`We couldn't load ${what}`}
      description="Something went wrong loading this page. This is usually temporary: try again in a moment."
      aria-busy={pending}
      action={
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => startTransition(() => router.refresh())}
        >
          Try again
        </Button>
      }
    />
  );
}
