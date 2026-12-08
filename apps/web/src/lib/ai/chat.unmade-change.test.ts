import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/lib/env';
import type { ServiceContext } from '@/server/services/context';

/**
 * The assistant's reply never says a change was made when no write tool wrote
 * in that turn (docket B118), through both chat loops.
 *
 * The model is a script here: each test lists the rounds it "answers" with.
 * No AI service is called and no key is used. All names and numbers are made
 * up.
 */

vi.mock('@/server/services/audit', () => ({ audit: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/env', () => ({
  env: {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-2.0-flash',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.test',
    NEXT_PUBLIC_APP_URL: 'https://app.stockpilot.test',
  },
}));

import { streamChat, SYSTEM_PROMPT, type ChatStreamEvent, type ChatTurn } from './chat';
import { streamChatClaude } from './chat-claude';
import { ToolRefusal } from './tool-errors';
import { TOOL_CATALOG } from './tools';

/** The approved sentence, word for word (owner, 2026-12-04). */
const SENTENCE = 'I did not make that change. Nothing was changed. Please try again.';

const ctx = {
  organizationId: 'org-1',
  userId: 'user-1',
  role: 'admin',
  supabase: {} as ServiceContext['supabase'],
} as ServiceContext;

/** One round of the scripted model: text pieces, then tool calls (if any). */
interface Round {
  text?: string[];
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
}

function fakeGemini(rounds: Round[]) {
  let round = 0;
  vi.spyOn(GoogleGenerativeAI.prototype, 'getGenerativeModel').mockImplementation((() => ({
    generateContentStream: async () => {
      const now = rounds[round] ?? {};
      round += 1;
      return {
        stream: (async function* () {
          for (const text of now.text ?? []) {
            yield { candidates: [{ content: { role: 'model', parts: [{ text }] } }] };
          }
          for (const call of now.calls ?? []) {
            yield {
              candidates: [{ content: { role: 'model', parts: [{ functionCall: call }] } }],
            };
          }
        })(),
      };
    },
  })) as never);
}

function fakeClaude(rounds: Round[]) {
  let round = 0;
  vi.spyOn(Anthropic.Messages.prototype, 'stream').mockImplementation((() => {
    const now = rounds[round] ?? {};
    round += 1;
    const events: unknown[] = [];
    for (const text of now.text ?? []) {
      events.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
    }
    (now.calls ?? []).forEach((call, i) => {
      events.push({
        type: 'content_block_start',
        index: i + 1,
        content_block: { type: 'tool_use', id: `toolu_example_${round}_${i}`, name: call.name, input: {} },
      });
      events.push({
        type: 'content_block_delta',
        index: i + 1,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.args) },
      });
    });
    events.push({
      type: 'message_delta',
      delta: { stop_reason: (now.calls ?? []).length > 0 ? 'tool_use' : 'end_turn' },
    });
    return (async function* () {
      yield* events;
    })();
  }) as never);
}

const PROVIDERS = [
  { provider: 'Gemini loop', fake: fakeGemini, run: streamChat },
  { provider: 'Claude loop', fake: fakeClaude, run: streamChatClaude },
] as const;

/** Runs one turn; returns the saved reply, the text the person was sent, and the tool badges. */
async function turn(
  p: (typeof PROVIDERS)[number],
  rounds: Round[],
  message: string,
  history: ChatTurn[] = [],
) {
  p.fake(rounds);
  const iter = p.run(history, message, ctx);
  let sentText = '';
  const tools: Array<{ name: string; ok: boolean }> = [];
  for (;;) {
    const next = await iter.next();
    if (next.done) return { reply: next.value.reply, sentText, tools };
    const ev: ChatStreamEvent = next.value;
    if (ev.type === 'text') sentText += ev.delta;
    else tools.push({ name: ev.name, ok: ev.ok });
  }
}

const ITEM_ID = '8f14e45f-ceea-467a-9b9d-c1e0e5f0a1b2';
const REMOVE_ONE = { name: 'adjustStock', args: { itemId: ITEM_ID, delta: -1, reason: 'count fix' } };
const ADD_FIVE = { name: 'adjustStock', args: { itemId: ITEM_ID, delta: 5, reason: 'count fix' } };

/** The conversation the docket item saw: a confirmed +1, then "now remove 1 unit". */
const EARLIER: ChatTurn[] = [
  { role: 'user', content: 'Add 1 unit to Example Widget' },
  { role: 'assistant', content: "I'll add 1 unit to Example Widget (41 to 42). Confirm?" },
  { role: 'user', content: 'yes, confirm' },
  { role: 'assistant', content: 'Adjustment complete. Example Widget: +1 unit (41 to 42).' },
  { role: 'user', content: 'now remove 1 unit' },
  { role: 'assistant', content: "I'll remove 1 unit from Example Widget (42 to 41). Confirm?" },
];

const savedAnthropicKey = env.ANTHROPIC_API_KEY;
beforeAll(() => {
  (env as { ANTHROPIC_API_KEY: string }).ANTHROPIC_API_KEY = 'test-key';
});
afterAll(() => {
  (env as { ANTHROPIC_API_KEY: string }).ANTHROPIC_API_KEY = savedAnthropicKey;
});

let adjustStock: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  adjustStock = vi
    .spyOn(TOOL_CATALOG.adjustStock!, 'execute')
    .mockResolvedValue({ ok: true, name: 'Example Widget', before: 42, after: 41 });
  vi.spyOn(TOOL_CATALOG.searchInventory!, 'execute').mockResolvedValue({
    total: 1,
    items: [{ id: ITEM_ID, name: 'Example Widget', onHand: 42 }],
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(PROVIDERS)('$provider: a change is only reported when a write tool made it', (p) => {
  it('no write tool ran and the reply says the change is complete: the approved sentence is shown instead', async () => {
    const out = await turn(
      p,
      [{ text: ['Adjustment complete. ', 'Example Widget: -1 unit (42 to 41).'] }],
      'yes, confirm',
      EARLIER,
    );
    expect(adjustStock).not.toHaveBeenCalled();
    expect(out.reply).toBe(SENTENCE);
    expect(out.sentText).toBe(SENTENCE);
    expect(out.tools).toEqual([]);
  });

  it('only a lookup ran and the reply says it removed the unit: the approved sentence is shown instead', async () => {
    const out = await turn(
      p,
      [
        { calls: [{ name: 'searchInventory', args: { query: 'Example Widget' } }] },
        { text: ["I've removed 1 unit from Example Widget. ", 'It now has 41.'] },
      ],
      'yes, confirm',
      EARLIER,
    );
    expect(out.reply).toBe(SENTENCE);
    expect(out.sentText).toBe(SENTENCE);
  });

  it('the write tool refused: the approved sentence and the reason the tool gave, and no claim', async () => {
    adjustStock.mockRejectedValue(new ToolRefusal('Only 0 units of that item are on hand.'));
    const out = await turn(
      p,
      [{ calls: [REMOVE_ONE] }, { text: ['Done. Removed 1 unit from Example Widget (42 to 41).'] }],
      'yes, confirm',
      EARLIER,
    );
    expect(out.tools).toEqual([{ name: 'adjustStock', ok: false }]);
    expect(out.reply).toBe(`${SENTENCE}\n\nOnly 0 units of that item are on hand.`);
    expect(out.sentText).toBe(out.reply);
    expect(out.reply).not.toContain('Removed 1 unit');
  });

  it('the write tool failed with no reason of its own: the approved sentence alone', async () => {
    adjustStock.mockRejectedValue(new Error('made-up failure'));
    const out = await turn(
      p,
      [{ calls: [REMOVE_ONE] }, { text: ['The stock has been adjusted.'] }],
      'yes, confirm',
      EARLIER,
    );
    expect(out.reply).toBe(SENTENCE);
    expect(out.sentText).toBe(SENTENCE);
  });

  it('the write tool refused and the reply says so: the reply is unchanged', async () => {
    adjustStock.mockRejectedValue(new ToolRefusal('Only 0 units of that item are on hand.'));
    const honest = "I couldn't remove it: only 0 units of that item are on hand. Nothing was changed.";
    const out = await turn(p, [{ calls: [REMOVE_ONE] }, { text: [honest] }], 'yes, confirm', EARLIER);
    expect(out.reply).toBe(honest);
    expect(out.sentText).toBe(honest);
  });

  it('the write tool wrote: the reply is unchanged', async () => {
    const done = 'Done. Removed 1 unit from Example Widget (42 to 41).';
    const out = await turn(
      p,
      [{ calls: [REMOVE_ONE] }, { text: ['Done. ', 'Removed 1 unit from Example Widget (42 to 41).'] }],
      'yes, confirm',
      EARLIER,
    );
    expect(adjustStock).toHaveBeenCalledTimes(1);
    expect(out.tools).toEqual([{ name: 'adjustStock', ok: true }]);
    expect(out.reply).toBe(done);
    expect(out.sentText).toBe(done);
  });

  it('a first try that failed and a second that wrote: the reply is unchanged', async () => {
    adjustStock.mockRejectedValueOnce(new Error('made-up failure'));
    const done = "I've removed 1 unit from Example Widget (42 to 41).";
    const out = await turn(
      p,
      [
        { calls: [REMOVE_ONE] },
        { calls: [{ name: 'searchInventory', args: { query: 'Example Widget' } }] },
        { calls: [REMOVE_ONE] },
        { text: [done] },
      ],
      'yes, confirm',
      EARLIER,
    );
    expect(out.reply).toBe(done);
    expect(out.sentText).toBe(done);
  });

  it('a question that only reads: the reply is unchanged, even when it reports a past change', async () => {
    const answer =
      'You have 42 of Example Widget. Order 1042 has been approved and 3 units were removed for it on Monday.';
    const out = await turn(
      p,
      [{ calls: [{ name: 'searchInventory', args: { query: 'Example Widget' } }] }, { text: [answer] }],
      'How many Example Widgets do we have?',
    );
    expect(out.reply).toBe(answer);
    expect(out.sentText).toBe(answer);
  });

  it('a question answered without any tool: the reply is unchanged', async () => {
    const answer = 'I can look up items, stock levels, suppliers and recent activity.';
    const out = await turn(p, [{ text: ['I can look up items, ', 'stock levels, suppliers and recent activity.'] }], 'What can you do?');
    expect(out.reply).toBe(answer);
    expect(out.sentText).toBe(answer);
  });

  it('asking the person to confirm: the reply is unchanged', async () => {
    const ask = "I'll remove 1 unit from Example Widget (42 to 41). Confirm?";
    const out = await turn(p, [{ text: [ask] }], 'now remove 1 unit', EARLIER.slice(0, 4));
    expect(out.reply).toBe(ask);
    expect(out.sentText).toBe(ask);
  });

  describe('a confirmation that was not given (the open purchase order notice)', () => {
    const NOTICE = {
      ok: false,
      needsConfirmation: 'open_purchase_order',
      orders: [{ number: 'PO-1001', supplier: 'Example Supply', quantityExpected: 5, acknowledgeWith: 'PO-1001' }],
      instruction: 'Show the orders and wait.',
    };

    it('the reply says the stock was added: the approved sentence is shown instead', async () => {
      adjustStock.mockResolvedValue(NOTICE);
      const out = await turn(
        p,
        [{ calls: [ADD_FIVE] }, { text: ['Added 5 units to Example Widget.'] }],
        'yes, confirm',
      );
      expect(out.reply).toBe(SENTENCE);
      expect(out.sentText).toBe(SENTENCE);
    });

    it('the reply shows the order and waits: the reply is unchanged', async () => {
      adjustStock.mockResolvedValue(NOTICE);
      const waits =
        'Nothing was added. Example Widget is still expected on PO-1001 (Example Supply, 5 expected). Receiving it on the purchase order is the usual way. Do you want to add it by hand anyway?';
      const out = await turn(p, [{ calls: [ADD_FIVE] }, { text: [waits] }], 'yes, confirm');
      expect(out.reply).toBe(waits);
      expect(out.sentText).toBe(waits);
    });
  });

  it('text before the claim that was already sent stays, and the claim is never sent', async () => {
    adjustStock.mockRejectedValue(new ToolRefusal('Only 0 units of that item are on hand.'));
    const out = await turn(
      p,
      [
        { text: ['One moment.\n'], calls: [REMOVE_ONE] },
        { text: ['Example Widget: ', 'removal complete. ', 'It now has 41.'] },
      ],
      'yes, confirm',
      EARLIER,
    );
    expect(out.sentText).toBe(
      `One moment.\n\n${SENTENCE}\n\nOnly 0 units of that item are on hand.`,
    );
    expect(out.reply).toBe(out.sentText);
  });
});

describe('SYSTEM_PROMPT: a change is stated only from a write tool result', () => {
  it('tells the model never to state a change that no write tool result in the turn confirms', () => {
    expect(SYSTEM_PROMPT).toMatch(
      /Never state that a change was made unless a write tool result in the\s+current turn says it was/,
    );
    expect(SYSTEM_PROMPT).toMatch(/earlier message in the conversation is not\s+a tool result/);
  });
});
