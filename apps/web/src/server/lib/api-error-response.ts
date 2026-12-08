import 'server-only';

import { NextResponse } from 'next/server';

import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY } from '@stockpilot/core';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { MembershipUnavailableError } from '@/lib/auth/membership-unavailable';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { rethrowControlFlow } from '@/lib/control-flow';
import { reportError, type ErrorContext } from '@/lib/error-reporter';
import { asReportableError } from '@/lib/error-text';
import {
  SERVER_BUSY_CODE,
  SERVER_BUSY_RETRY_AFTER_SECONDS,
  ServerBusyError,
} from '@/server/lib/server-busy';

/**
 * The sentence an API route answers for a failure it did not expect: the one
 * exceptions/error-response.ts, the rentals route, email-change-api.ts and the
 * server actions already answer.
 */
export const UNEXPECTED_ERROR_MESSAGE = 'Something went wrong. Please try again.';

/** A request body the route could not read (cut short, not JSON, not a form). */
export const UNREADABLE_REQUEST_MESSAGE = 'The request could not be read.';

/** A photo the vision model did not read, whatever its vendor said. */
export const VISION_FAILED_MESSAGE = 'The photo could not be read. Try again.';

export interface InternalErrorResponseOptions {
  /** The organization the request acted in, for the report. */
  organizationId?: string | null;
  /** The caller, for the report, where the route reported it before. */
  userIdHash?: string | null;
  /** Default 500. 502 for a vendor or Storage failure; 200 where the route answers a soft failure. */
  status?: number;
  /** The `error` code. Default 'internal_error'. */
  code?: string;
  /** The sentence: a constant the app wrote, never text taken from the error. */
  message?: string;
  headers?: HeadersInit;
  /** Other fields the route already answers. They never replace `error` or `message`. */
  body?: Record<string, unknown>;
  /**
   * The sentence for a failed read of the caller's own warehouse access, on a
   * route that only reads. Default: core's write sentence ("... so nothing was
   * changed"). The status, Retry-After and code are the same either way.
   */
  accessUnreadableMessage?: string;
  level?: ErrorContext['level'];
  extra?: ErrorContext['extra'];
}

/**
 * The answer to a failure an API route did not expect (S16).
 *
 * Routes used to answer `e instanceof Error ? e.message : ...` here, so the
 * caller read whatever the error said: a TypeError naming the server's
 * property paths, Postgres text naming tables, columns and row-level security
 * policies, a Storage error naming the bucket, an AI vendor's quota or billing
 * text, a failed request's URL with its token (error-reporter-core.ts redacts
 * tokens in what it logs, but an answer was never redacted). Several of those
 * branches reported nothing, so the answer was the only copy of the error.
 *
 * Now the error goes to reportError with the route's tag, and the caller gets
 * a fixed sentence with the route's status and code. No web or phone caller
 * parses `message`: they show it (the phone's api.ts shows `message`, else
 * `error`), and the phone's outbox decides by status alone.
 *
 * Next.js control flow (redirect(), notFound()) is thrown again first, for
 * Next to answer (lib/control-flow.ts), never answered or reported here.
 *
 * A permission or account-status check that could not run
 * (PermissionsUnavailableError, AccountStatusUnavailableError: withApiContext
 * throws them when its fallback read fails) answers its own fixed sentence,
 * with the route's status and code, and is reported as a warning: the
 * routes answered those sentences before S16, and the failed read is not the
 * route's fault (S31). So is a membership read that did not answer
 * (MembershipUnavailableError, S90: withApiContext throws it instead of
 * answering "no membership"). A module state that could not be read
 * (ModulesUnavailableError, thrown when a route asks about a module whose
 * state withApiContext could not read, S81) is answered the same way: a 5xx
 * the phone retries, never the 403 a module that is off gets. So is the
 * cookie session's organization row read that did not answer
 * (OrganizationRowUnavailableError, lib/dashboard/request-cache.ts); the API
 * context reads the row its own way and holds a failed read to the strictest
 * policy and the module state as unknown, so a route meets this class only
 * through a cookie-session helper.
 *
 * The guard app/api/no-raw-error-text.guard.test.ts fails an API route that
 * answers an error's own text again.
 */
export function internalErrorResponse(
  e: unknown,
  tag: string,
  opts: InternalErrorResponseOptions = {},
): NextResponse {
  rethrowControlFlow(e);
  if (e instanceof ServerBusyError) return serverBusyResponse(e, tag, opts);
  if (
    e instanceof PermissionsUnavailableError ||
    e instanceof AccountStatusUnavailableError ||
    e instanceof MembershipUnavailableError ||
    e instanceof ModulesUnavailableError ||
    e instanceof OrganizationRowUnavailableError
  ) {
    void reportError(e, reportContext(tag, { ...opts, level: 'warning' }));
    return NextResponse.json(
      { ...opts.body, error: opts.code ?? 'internal_error', message: e.message },
      { status: opts.status ?? 500, ...(opts.headers ? { headers: opts.headers } : {}) },
    );
  }
  void reportError(asError(e), reportContext(tag, opts));
  return NextResponse.json(
    {
      ...opts.body,
      error: opts.code ?? 'internal_error',
      message: opts.message ?? UNEXPECTED_ERROR_MESSAGE,
    },
    { status: opts.status ?? 500, ...(opts.headers ? { headers: opts.headers } : {}) },
  );
}

/**
 * The answer to a request the server could not take on now, with nothing
 * written (ServerBusyError, server/lib/server-busy.ts): 503 `server_busy`
 * with Retry-After and the try-again sentence, reported as a warning. The
 * phone sends a 503 again (its outbox and photo uploads read 5xx as "not
 * done, try again"); the request may be sent again as it was.
 */
export function serverBusyResponse(
  e: ServerBusyError,
  tag: string,
  opts: InternalErrorResponseOptions = {},
): NextResponse {
  void reportError(e, reportContext(tag, { ...opts, level: 'warning' }));
  const headers = new Headers(opts.headers);
  headers.set('Retry-After', String(SERVER_BUSY_RETRY_AFTER_SECONDS));
  return NextResponse.json(
    { ...opts.body, error: SERVER_BUSY_CODE, message: UNEXPECTED_ERROR_MESSAGE },
    { status: 503, headers },
  );
}

/**
 * A module state the API context could not read (ModulesUnavailableError,
 * docket S81), answered as internalErrorResponse answers it: the route's 5xx
 * with the class's fixed try-again sentence, reported once as a warning under
 * the route's tag. Anything else is thrown again unchanged, so a catch that
 * calls this changes nothing but this one answer:
 *
 *   } catch (e) {
 *     return answerModuleState(e, 'api.v1.example', { headers: NO_STORE });
 *   }
 *
 * Route handlers have no shared wrapper around their bodies, so each path that
 * can ask about a module ends in a catch like this or in internalErrorResponse
 * (app/api/module-state-reach.guard.test.ts holds every route to it).
 */
export function answerModuleState(
  e: unknown,
  tag: string,
  opts: InternalErrorResponseOptions = {},
): NextResponse {
  if (e instanceof ModulesUnavailableError) return internalErrorResponse(e, tag, opts);
  throw e;
}

/**
 * internalErrorResponse, except for assertWarehouseAccess's refusal
 * (ForbiddenError, lib/auth/warehouse.ts), which is not a ServiceError. The
 * phone's count routes meet it through CycleCountsService.assertSessionAccess:
 *
 *   - outside the caller's warehouses: 403 with its own words (app text), as
 *     v1/cycle-counts/route.ts and v1/items/route.ts answer it. The phone's
 *     outbox parks a 403 once it has made sure the refusal is not the
 *     authenticator answer, keeping the row until then (drain-failure.ts),
 *     where the 500 this used to be was sent again for ever;
 *   - the caller's own access could not be read (accessUnreadable): 503 with
 *     Retry-After and core's sentence, which claims no scope. Another try may
 *     work, and the outbox sends it again. Reported as a warning: the failed
 *     read itself is only logged (getWarehouseAccess).
 */
export function forbiddenOrInternalResponse(
  e: unknown,
  tag: string,
  opts: InternalErrorResponseOptions = {},
): NextResponse {
  if (e instanceof ForbiddenError) {
    if (e.accessUnreadable) {
      void reportError(e, reportContext(tag, { ...opts, level: 'warning' }));
      return NextResponse.json(
        { error: 'check_failed', message: opts.accessUnreadableMessage ?? ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY },
        { status: 503, headers: { 'Retry-After': '5' } },
      );
    }
    return NextResponse.json({ error: 'forbidden', message: e.message }, { status: 403 });
  }
  return internalErrorResponse(e, tag, opts);
}

/**
 * A request body the route could not read: 400, the route's code and a fixed
 * sentence, never the parser's text (a SyntaxError quotes what it parsed).
 * Not reported: the body is the caller's, and anyone can send a broken one.
 */
export function unreadableRequestResponse(code = 'invalid_body'): NextResponse {
  return NextResponse.json({ error: code, message: UNREADABLE_REQUEST_MESSAGE }, { status: 400 });
}

/**
 * The thrown value as an Error for the report, with its text. A supabase-js
 * read returns its `error` as a plain object, and code that throws that
 * object as it is (`if (advErr) throw advErr;`) throws something whose
 * String() is "[object Object]". The reporter's own rule (lib/error-text.ts,
 * docket C21): its message and code, never its details.
 */
function asError(e: unknown): Error {
  return asReportableError(e);
}

/** The report's context from a helper's options (shared with action-error-result.ts). */
export function reportContext(
  tag: string,
  opts: Pick<InternalErrorResponseOptions, 'organizationId' | 'userIdHash' | 'level' | 'extra'>,
): ErrorContext {
  return {
    tag,
    ...(opts.organizationId !== undefined ? { organizationId: opts.organizationId } : {}),
    ...(opts.userIdHash !== undefined ? { userIdHash: opts.userIdHash } : {}),
    ...(opts.level ? { level: opts.level } : {}),
    ...(opts.extra ? { extra: opts.extra } : {}),
  };
}
