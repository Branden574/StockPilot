import 'server-only';
import { env } from '@/lib/env';

/**
 * THE GATE CANARY: what the Data API's pre-request function says about itself
 * on a signed-out request, and what the web app expects it to say.
 *
 * The pre-request function (gate.aal2_pre_request) sets one response header,
 * X-SP-Gate, on every answered Data API request: its stage word (report,
 * writes or all), with ";catalog", ";blind" or ";error" after it when its own
 * premise check fails. Only a 2xx answer carries it.
 *
 * The cron route /api/cron/gate-canary sends the signed-out request the health
 * route sends (publishable key, organizations, head, limit 0) and compares the
 * header with MIN_GATE_STAGE.
 */

/** The stage words, from the weakest to the strongest. */
export const GATE_STAGES = ['report', 'writes', 'all'] as const;
export type GateStage = (typeof GATE_STAGES)[number];

/**
 * THE STAGE THE WEB APP EXPECTS THE DATABASE TO BE AT, OR LATER.
 *
 * This is the one place to change it. The deployer raises it by a one-line
 * change after each database stage is pushed and its signed-out header check
 * has read the new word: 'report' (the first stage), then 'writes' (after the
 * writes migration), then 'all' (after the all-verbs migration). Raising it
 * before the push makes every run alarm; leaving it behind only means a
 * rollback to an earlier stage goes unnoticed.
 */
export const MIN_GATE_STAGE: GateStage = 'writes';

/** The flags the pre-request puts after the stage word when something is wrong. */
const FLAGS = ['catalog', 'blind', 'error'] as const;

export type GateState =
  | { kind: 'ok'; stage: GateStage }
  /** A 2xx answer from the Data API with no X-SP-Gate header. */
  | { kind: 'absent' }
  /** An answer below 500 that is not 2xx and carries no header: the probe itself was not answered. */
  | { kind: 'refused'; status: number }
  /** The word is a stage below the one expected, or `off`. */
  | { kind: 'below'; stage: string }
  /** The stage word with a flag: the factor table cannot be read, or the premise check failed. */
  | { kind: 'flagged'; stage: GateStage; flag: (typeof FLAGS)[number] }
  /** A value this code does not know. */
  | { kind: 'unknown'; value: string }
  /** No answer, or a 5xx: the Data API is down or busy; nothing is known about the header. */
  | { kind: 'unreachable'; detail: string };

/**
 * Reads one header answer. `header` is the raw X-SP-Gate value or null,
 * `status` the HTTP status (0 for no answer at all).
 */
export function classifyGateHeader(
  header: string | null,
  status: number,
  min: GateStage = MIN_GATE_STAGE,
): GateState {
  if (status === 0) return { kind: 'unreachable', detail: 'no_answer' };
  if (status >= 500) return { kind: 'unreachable', detail: `status_${status}` };
  const value = (header ?? '').trim();
  if (value === '') return status >= 200 && status < 300 ? { kind: 'absent' } : { kind: 'refused', status };
  const [word, flag, ...rest] = value.split(';');
  if (word === 'off') return { kind: 'below', stage: 'off' };
  const idx = (GATE_STAGES as readonly string[]).indexOf(word ?? '');
  if (idx < 0 || rest.length > 0) return { kind: 'unknown', value: value.slice(0, 40) };
  const stage = GATE_STAGES[idx] as GateStage;
  if (flag !== undefined) {
    if ((FLAGS as readonly string[]).includes(flag)) {
      return { kind: 'flagged', stage, flag: flag as (typeof FLAGS)[number] };
    }
    return { kind: 'unknown', value: value.slice(0, 40) };
  }
  if (idx < GATE_STAGES.indexOf(min)) return { kind: 'below', stage };
  return { kind: 'ok', stage };
}

/** What one probe saw. */
export interface GateProbe {
  header: string | null;
  status: number;
}

const PROBE_TIMEOUT_MS = 8_000;

/**
 * The signed-out request /api/health sends (publishable key, `organizations`,
 * head, limit 0): the same HTTP request, made here with fetch so that the
 * answer's X-SP-Gate header is readable (a supabase-js call does not hand its
 * headers back) and so that a busy Data API is asked once, with one time
 * limit, not retried. Never throws: a request that got no answer is status 0.
 */
export async function probeGate(): Promise<GateProbe> {
  try {
    const res = await fetch(
      `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/organizations?select=id&limit=0`,
      {
        method: 'HEAD',
        headers: {
          apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          Authorization: `Bearer ${env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
          Prefer: 'count=exact',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      },
    );
    return { header: res.headers.get('x-sp-gate'), status: res.status };
  } catch {
    return { header: null, status: 0 };
  }
}
