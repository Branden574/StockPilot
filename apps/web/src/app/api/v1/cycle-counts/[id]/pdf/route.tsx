// The count sheet (and the closed count's variance report) under /api/v1, for
// the phone's Print count sheet (F14). A native client is bot-challenged by
// Vercel's firewall on the bare /api path; the organization's firewall lets
// /api/v1* through. Same handler as /api/cycle-counts/[id]/pdf: the same
// session or Bearer read, permission, export rate limit, line read and audit
// row. Parts (?part=N) come with that handler.
//
// NOTE: route-segment config (`runtime`/`dynamic`) must be declared INLINE
// here: Next.js reads these statically and does not follow a re-export. Only
// the GET handler is re-exported (as /api/v1/orders/[id]/signature does).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export { GET } from '../../../../cycle-counts/[id]/pdf/route';
