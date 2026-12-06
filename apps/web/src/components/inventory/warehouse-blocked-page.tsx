import type { ReactNode } from 'react';

import { PageHeader } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';

/**
 * What an add, import or edit page shows instead of its form when
 * forcedWarehouseForPage refuses: a staff member with no warehouse, or one
 * whose warehouse access could not be read. The page keeps its heading and
 * its way back; the sentence is the helper's own.
 */
export function WarehouseBlockedPage({
  className,
  title,
  back,
  reason,
  message,
}: {
  className: string;
  title: string;
  back: ReactNode;
  reason: 'none' | 'unreadable';
  message: string;
}) {
  return (
    <div className={className}>
      <PageHeader back={back} title={title} />
      <StatePanel
        kind={reason === 'unreadable' ? 'failed' : 'forbidden'}
        title={message}
        headingLevel={null}
        live="polite"
        data-testid="warehouse-blocked"
      />
    </div>
  );
}
