import { StatePanel } from '@/components/patterns/state-panel';

/**
 * What a member without "Manage purchase orders" sees in place of a PO imports
 * page: the imports layout and each imports page draw this one panel (P2.6's
 * StatePanel, kind forbidden, page size, its title the page's only h1), inside
 * the page's gutters, as PoAccessDenied draws it.
 */
export function PoImportsAccessDenied() {
  return (
    <div className="w-full px-4 py-16 sm:px-8 sm:py-24">
      <StatePanel
        kind="forbidden"
        size="page"
        headingLevel={1}
        title="PO imports are manager-only"
        description={
          <>
            Uploading and processing purchase-order imports needs the &ldquo;Manage purchase
            orders&rdquo; permission. Your role has view-only access.
          </>
        }
        action={
          <p className="text-muted-foreground text-[13.5px]">
            Ask an owner, admin, or manager to run the import.
          </p>
        }
      />
    </div>
  );
}
