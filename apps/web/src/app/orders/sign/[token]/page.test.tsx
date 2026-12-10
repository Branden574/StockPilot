import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/token-hash';
import { signatureLookupLikeDatabase } from '@/test/signature-lookup-mock';
import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

/**
 * Migrations 0389 and 0392: the public sign page resolves a token exactly as
 * the POST route does (server/lib/order-secrets). A raw token (a QR or the
 * panel's link, including one printed before 0389, whose column 0392 hashed
 * in place) opens it with no session. The
 * DIGEST every member reads opens it only for a signed-in member of the
 * order's organization, verified locally WITHOUT refreshing the session (R1:
 * this page cannot persist a refresh; an expired token is no session). Who
 * may then hand the order over is the POST route's decision. Every refusal is
 * the page's one not-found, the same as an unknown token.
 */

class NotFound extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('NEXT_NOT_FOUND');
  },
}));

const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));

const verifiedSessionUserIdWithoutRefresh = vi.fn(async (): Promise<string | null> => null);
const isActiveOrgMember = vi.fn(async (_a: unknown, _org: string, _user: string) => false);
vi.mock('@/server/lib/sign-page-session', () => ({
  verifiedSessionUserIdWithoutRefresh: () => verifiedSessionUserIdWithoutRefresh(),
  isActiveOrgMember: (a: unknown, org: string, user: string) => isActiveOrgMember(a, org, user),
}));

vi.mock('@/components/orders/signature-collector', () => ({
  SignatureCollector: ({
    token,
    summary,
  }: {
    token: string;
    summary: {
      id: string;
      requesterName: string | null;
      requesterEmail: string | null;
      requesterNotified: boolean;
    };
  }) => (
    <p
      data-collector={token}
      data-order={summary.id}
      data-name={summary.requesterName ?? ''}
      data-email={summary.requesterEmail ?? ''}
      data-notified={String(summary.requesterNotified)}
    />
  ),
}));

const reportError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import OrderSignPage from './page';

const RAW = '9d'.repeat(32);
const DIGEST = sha256Hex(RAW);
const LEGACY = '4f'.repeat(32);
const ORDER_ID = '0a000000-0000-4000-8000-000000000390';
const ORG = 'org-ace';

function admin(
  column: string | null,
  side: string | null,
  requesterDeletedAt: string | null = null,
  orderNumber: number | null = null,
  rowOverrides: Record<string, unknown> = {},
) {
  return makeSupabaseStub({
    'rpc:order_for_signature_token': signatureLookupLikeDatabase([{ id: ORDER_ID, signature_token: column }]),
    'order_requests.select': servedLikePostgrest([
      {
        id: ORDER_ID,
        order_number: orderNumber,
        organization_id: ORG,
        status: 'staged_for_pickup',
        requester_name: 'Reggie',
        requester_email: 'reggie@example.com',
        requester_user_id: null,
        requester_deleted_at: requesterDeletedAt,
        fulfillment_type: 'pickup',
        warehouse_id: 'wh-1',
        delivery_charter_id: null,
        signature_token_expires_at: null,
        signed_at: null,
        signature_token: column,
        ...rowOverrides,
      },
    ]),
    'order_request_secrets.select': servedLikePostgrest(
      side === null ? [] : [{ order_request_id: ORDER_ID, signature_token: side }],
    ),
    'warehouses.select': { data: { name: 'Warehouse A' }, error: null },
    'order_request_lines.select': { data: [], error: null },
  });
}

async function open(token: string): Promise<string> {
  const el = await OrderSignPage({ params: Promise.resolve({ token }) });
  return renderToStaticMarkup(el);
}

beforeEach(() => {
  vi.clearAllMocks();
  verifiedSessionUserIdWithoutRefresh.mockResolvedValue(null);
  isActiveOrgMember.mockResolvedValue(false);
  adminHolder.client = admin(DIGEST, RAW).client;
});

describe('/orders/sign/[token]', () => {
  it('the raw token of a 0389 mint opens the collector with no session (a QR, the panel link)', async () => {
    const html = await open(RAW);
    expect(html).toContain(`data-collector="${RAW}"`);
    expect(verifiedSessionUserIdWithoutRefresh).not.toHaveBeenCalled();
  });

  it('a QR printed before 0389 (its column hashed in place by 0392, no side row) opens it with no session', async () => {
    adminHolder.client = admin(sha256Hex(LEGACY), null).client;
    expect(await open(LEGACY)).toContain(`data-collector="${LEGACY}"`);
    expect(verifiedSessionUserIdWithoutRefresh).not.toHaveBeenCalled();
  });

  it('0392: a value equal to the column is a DIGEST even with no side row: no session is the one not-found', async () => {
    adminHolder.client = admin(LEGACY, null).client;
    await expect(open(LEGACY)).rejects.toBeInstanceOf(NotFound);
    expect(verifiedSessionUserIdWithoutRefresh).toHaveBeenCalledTimes(1);
  });

  it('the DIGEST with no (or an expired) session: the one not-found', async () => {
    await expect(open(DIGEST)).rejects.toBeInstanceOf(NotFound);
    expect(verifiedSessionUserIdWithoutRefresh).toHaveBeenCalledTimes(1);
  });

  it("the DIGEST with a verified session of someone who is not an accepted member of the order's organization: the one not-found", async () => {
    verifiedSessionUserIdWithoutRefresh.mockResolvedValue('outsider');
    isActiveOrgMember.mockResolvedValue(false);
    await expect(open(DIGEST)).rejects.toBeInstanceOf(NotFound);
    expect(isActiveOrgMember).toHaveBeenCalledWith(expect.anything(), ORG, 'outsider');
  });

  it("the DIGEST with a verified member's session opens the collector (the POST route decides who may hand it over)", async () => {
    verifiedSessionUserIdWithoutRefresh.mockResolvedValue('member-1');
    isActiveOrgMember.mockResolvedValue(true);
    expect(await open(DIGEST)).toContain(`data-collector="${DIGEST}"`);
  });

  it('pre-fills the signer email with the address the order kept (the requester usually signs)', async () => {
    expect(await open(RAW)).toContain('data-email="reggie@example.com"');
  });

  it('A3: never pre-fills the address of a requester who deleted their account', async () => {
    // The signer receipt goes to whatever address is submitted, so a pre-filled
    // copy would email a deleted requester (A3: never emailed again) whenever
    // the person at the door accepts the default. The kept copy itself stays.
    adminHolder.client = admin(DIGEST, RAW, '2026-10-04T12:00:00.000Z').client;
    const html = await open(RAW);
    expect(html).toContain(`data-collector="${RAW}"`);
    expect(html).toContain('data-email=""');
    expect(html).not.toContain('reggie@example.com');
  });

  it('an unknown or malformed token: the same not-found', async () => {
    await expect(open('1'.repeat(64))).rejects.toBeInstanceOf(NotFound);
    await expect(open('not-a-token')).rejects.toBeInstanceOf(NotFound);
  });
});

// L91: the sign page named the order "Order #0A000000" while the app, its
// emails and the print view name it SO-000049.
describe('/orders/sign/[token]: the order is named by its number (L91)', () => {
  it('an order with a number is "Order SO-000049"', async () => {
    adminHolder.client = admin(DIGEST, RAW, null, 49).client;
    const html = await open(RAW);
    expect(html).toContain('Order SO-000049');
    expect(html).not.toContain('Order #');
  });

  it('an order without one keeps the short id', async () => {
    adminHolder.client = admin(DIGEST, RAW, null, null).client;
    const html = await open(RAW);
    expect(html).toContain('Order #0A000000');
  });
});

// L87, found again in the test-stage walk: opening a used link after a short
// hand-over said "looks like this order was already completed. Check your
// inbox for the confirmation email." The order was backordered, and a
// backordered hand-over sends no completion receipt. The used link's words now
// follow the status, as the thank-you panel's do.
describe('/orders/sign/[token]: a used link says what the hand-over left (L87)', () => {
  const SIGNED = '2026-10-05T14:30:00.000Z';

  it('backordered: what was handed over is recorded and the rest stays on backorder, with no email promised', async () => {
    adminHolder.client = admin(DIGEST, RAW, null, 5, {
      status: 'backordered',
      signed_at: SIGNED,
    }).client;
    const html = await open(RAW);
    expect(html).toContain('This order is already signed');
    expect(html).toContain('What was handed over is recorded. The rest stays on backorder.');
    expect(html).not.toContain('completed');
    expect(html).not.toContain('confirmation email');
  });

  it('completed keeps its words and its confirmation email', async () => {
    adminHolder.client = admin(DIGEST, RAW, null, 5, {
      status: 'completed',
      signed_at: SIGNED,
    }).client;
    const html = await open(RAW);
    expect(html).toContain('This order is already signed');
    expect(html).toContain(
      'looks like this order was already completed. Check your inbox for the confirmation email.',
    );
  });

  it('any other status claims nothing beyond the signature', async () => {
    adminHolder.client = admin(DIGEST, RAW, null, 5, {
      status: 'cancelled',
      signed_at: SIGNED,
    }).client;
    const html = await open(RAW);
    expect(html).toContain('This order is already signed');
    expect(html).toContain('Your signature is recorded.');
    expect(html).not.toContain('completed');
    expect(html).not.toContain('confirmation email');
  });
});

/**
 * B98: an order a member placed for themselves records no address; the page
 * names them from their profile. After they left (or were removed, disabled,
 * or their membership could not be checked), the page used to fill in their
 * name and email as the signer's and say they would be notified. The sign
 * route sends that address nothing (docket S36), so the fields start blank
 * and the page promises nothing.
 */
describe('/orders/sign/[token]: a requester who is no longer a member (B98)', () => {
  const MEMBER = 'user-0000-requester';
  const PROFILE = {
    id: MEMBER,
    email: 'former.requester@example.com',
    full_name: 'Former Requester',
    disabled_at: null,
  };

  function memberOrderAdmin(opts: {
    members: Array<Record<string, unknown>>;
    membershipFails?: boolean;
  }) {
    return makeSupabaseStub({
      'rpc:order_for_signature_token': signatureLookupLikeDatabase([{ id: ORDER_ID, signature_token: DIGEST }]),
      'order_requests.select': servedLikePostgrest([
        {
          id: ORDER_ID,
          order_number: null,
          organization_id: ORG,
          status: 'staged_for_pickup',
          requester_name: null,
          requester_email: null,
          requester_user_id: MEMBER,
          requester_deleted_at: null,
          fulfillment_type: 'pickup',
          warehouse_id: 'wh-1',
          delivery_charter_id: null,
          signature_token_expires_at: null,
          signed_at: null,
          signature_token: DIGEST,
        },
      ]),
      'order_request_secrets.select': servedLikePostgrest([
        { order_request_id: ORDER_ID, signature_token: RAW },
      ]),
      'organization_members.select': opts.membershipFails
        ? { data: null, error: { message: 'connection reset' } }
        : servedLikePostgrest(opts.members),
      'user_profiles.select': servedLikePostgrest([PROFILE]),
      'warehouses.select': { data: { name: 'Warehouse A' }, error: null },
      'order_request_lines.select': { data: [], error: null },
    }).client;
  }

  const CURRENT = [{ organization_id: ORG, user_id: MEMBER, accepted_at: '2026-01-01T00:00:00Z' }];

  it('a current member is still named and offered as the signer, and is notified', async () => {
    adminHolder.client = memberOrderAdmin({ members: CURRENT });
    const html = await open(RAW);
    expect(html).toContain('data-name="Former Requester"');
    expect(html).toContain('data-email="former.requester@example.com"');
    expect(html).toContain('data-notified="true"');
  });

  it('a former member: name and email start blank, and nobody is promised a notice', async () => {
    adminHolder.client = memberOrderAdmin({ members: [] });
    const html = await open(RAW);
    expect(html).toContain(`data-collector="${RAW}"`);
    expect(html).toContain('data-name=""');
    expect(html).toContain('data-email=""');
    expect(html).toContain('data-notified="false"');
    expect(html).not.toContain('former.requester@example.com');
    expect(html).not.toContain('Former Requester');
  });

  it('a membership that cannot be checked is treated the same way, and the failed read is reported', async () => {
    adminHolder.client = memberOrderAdmin({ members: CURRENT, membershipFails: true });
    const html = await open(RAW);
    expect(html).toContain('data-email=""');
    expect(html).toContain('data-notified="false"');
    expect(html).not.toContain('former.requester@example.com');
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'orders.sign_page.requester_member_check' }),
    );
  });

  it('an address the order recorded (an outside requester) is offered as before, and they are notified', async () => {
    const html = await open(RAW);
    expect(html).toContain('data-email="reggie@example.com"');
    expect(html).toContain('data-notified="true"');
  });

  it('a requester who deleted their account is not promised a notice (A3)', async () => {
    adminHolder.client = admin(DIGEST, RAW, '2026-10-04T12:00:00.000Z').client;
    expect(await open(RAW)).toContain('data-notified="false"');
  });
});
