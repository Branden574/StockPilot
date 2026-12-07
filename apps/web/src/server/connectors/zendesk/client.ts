import 'server-only';

/**
 * How long one Zendesk call may take before it is stopped (docket B85), as
 * QuickBooks and Sage Intacct calls are (QBO_REQUEST_TIMEOUT_MS,
 * INTACCT_REQUEST_TIMEOUT_MS). A call that got no answer used to hold the
 * drain-outbox cron until the platform ended it. A stopped ticket create is
 * no Zendesk answer: the connector reports it retryable, and the drain tries
 * it again with backoff. Zendesk may have created the ticket before the call
 * was stopped; the create carries an idempotency key (createTicket), so the
 * retry gets that ticket back instead of making a second one.
 */
export const ZENDESK_REQUEST_TIMEOUT_MS = 15_000;

/**
 * The `error` Zendesk answers (400) to a ticket create whose idempotency key
 * it already holds for a request with a different body (Ticketing API
 * introduction, "Idempotency").
 */
export const ZENDESK_IDEMPOTENCY_MISMATCH = 'IdempotentRequestError';

export class ZendeskApiError extends Error {
  constructor(
    public status: number,
    message = `Zendesk API error ${status}`,
    /** The `error` field of Zendesk's answer, when it was read. */
    public zendeskError?: string,
  ) {
    super(message);
    this.name = 'ZendeskApiError';
  }
}

export interface ZendeskConfig { subdomain: string; email: string; apiToken: string; }

export interface CreateTicketInput {
  subject: string;
  body: string;
  tags?: string[];
  requesterName?: string;
  requesterEmail?: string;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
}

/**
 * Thin Zendesk REST v2 client. Auth = Basic base64(`${email}/token:${apiToken}`).
 * The token lives ONLY in the Authorization header — never logged or thrown.
 */
export class ZendeskClient {
  private readonly base: string;
  private readonly authHeader: string;
  constructor(cfg: ZendeskConfig, private readonly fetchImpl: typeof fetch = fetch) {
    // Defense-in-depth against host injection / SSRF: the subdomain is
    // interpolated straight into the request host, so a value containing
    // `.`, `/`, `:`, `@`, `#`, `?` or whitespace could retarget the host
    // (e.g. `169.254.169.254#`). Allow only a DNS label.
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(cfg.subdomain)) {
      throw new ZendeskApiError(400, 'Invalid Zendesk subdomain');
    }
    this.base = `https://${cfg.subdomain}.zendesk.com/api/v2`;
    const token = Buffer.from(`${cfg.email}/token:${cfg.apiToken}`).toString('base64');
    this.authHeader = `Basic ${token}`;
  }

  /** Cheap authenticated GET to validate credentials at connect time. */
  async validateToken(): Promise<void> {
    const res = await this.fetchImpl(`${this.base}/users/me.json`, {
      headers: { Authorization: this.authHeader, Accept: 'application/json' },
      signal: AbortSignal.timeout(ZENDESK_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new ZendeskApiError(res.status);
  }

  /**
   * Create a ticket; returns the new ticket id.
   *
   * `idempotencyKey` is sent as Zendesk's `Idempotency-Key` header (Ticketing
   * API introduction, "Idempotency"). A repeat of the same request with the
   * same key creates no second ticket: Zendesk answers the first answer again
   * (201, `x-idempotency-lookup: hit`), so the same ticket id comes back. The
   * same key with a different body answers 400 `IdempotentRequestError`,
   * thrown here with `zendeskError` set. Zendesk keeps a key for two hours; a
   * repeat after that creates a new ticket.
   */
  async createTicket(input: CreateTicketInput, idempotencyKey?: string): Promise<number> {
    const ticket: Record<string, unknown> = {
      subject: input.subject,
      comment: { body: input.body },
    };
    if (input.tags?.length) ticket.tags = input.tags;
    if (input.priority) ticket.priority = input.priority;
    if (input.requesterEmail) {
      ticket.requester = { name: input.requesterName ?? input.requesterEmail, email: input.requesterEmail };
    }
    const res = await this.fetchImpl(`${this.base}/tickets.json`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({ ticket }),
      signal: AbortSignal.timeout(ZENDESK_REQUEST_TIMEOUT_MS),
    });
    if (res.status === 400) {
      const answer = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const zendeskError = typeof answer?.error === 'string' ? answer.error : undefined;
      throw new ZendeskApiError(res.status, undefined, zendeskError);
    }
    if (!res.ok) throw new ZendeskApiError(res.status);
    const json = (await res.json()) as { ticket?: { id?: number } };
    const id = json.ticket?.id;
    if (typeof id !== 'number') throw new ZendeskApiError(res.status, 'Zendesk returned no ticket id');
    return id;
  }
}
