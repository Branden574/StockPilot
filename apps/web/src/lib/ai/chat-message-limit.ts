/**
 * The longest message the AI Assistant's chat route accepts, in characters
 * (bodySchema in app/api/ai/chat/route.ts). The web chat panel checks a
 * message against the same number before sending it (B76), and
 * components/ai/chat-panel.test.tsx reads the route and fails when the two
 * differ.
 */
export const AI_CHAT_MESSAGE_MAX_CHARS = 2000;

/** What the web chat panel says for a message over the limit (B76). */
export const AI_CHAT_MESSAGE_TOO_LONG =
  'Your message is too long. Keep it to 2,000 characters or fewer.';
