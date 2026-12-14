import { checkRateLimit } from '@/lib/rate-limit';

// The model answer behind the ISBN lookup (used only when the four free
// sources find nothing, and never cached, so each miss costs again): a limit
// per member, and a cap per organization per day, shared by every route that
// lets a signed-in member reach it (the day's count is shared with the two
// bulk paths, bulk import preview and ISBN extraction). Only misses are
// counted. The numbers are there to stop a runaway loop or a misused account,
// not to ration a real intake: 30 a minute is the web lookup's own per-member
// limit, so a bulk import that stays inside that limit never loses a model
// answer to this one, and 5000 a day leaves room for several thousand books
// in a day (one model answer costs a fraction of a cent).
const MODEL_PER_MEMBER = 30;
const MODEL_PER_MEMBER_WINDOW_MS = 60_000;
const MODEL_PER_ORG_PER_DAY = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

async function organizationMayAskModel(organizationId: string): Promise<boolean> {
  const org = await checkRateLimit(
    `books-lookup-model-org:${organizationId}`,
    MODEL_PER_ORG_PER_DAY,
    DAY_MS,
    'closed',
  );
  return org.allowed;
}

/**
 * The `modelFallback` option of lookupIsbn for one signed-in member: asks the
 * member's limit, then the organization's daily cap (so a member who is over
 * their own limit does not use up the organization's count), both closed.
 * False skips the model and the lookup ends as a miss.
 */
export function modelFallbackBound(
  userId: string,
  organizationId: string,
): () => Promise<boolean> {
  return async () => {
    const member = await checkRateLimit(
      `books-lookup-model:user:${userId}`,
      MODEL_PER_MEMBER,
      MODEL_PER_MEMBER_WINDOW_MS,
      'closed',
    );
    if (!member.allowed) return false;
    return organizationMayAskModel(organizationId);
  };
}

/**
 * The same option for the bulk paths, where one import or one extraction
 * legitimately looks up many codes in a minute: only the organization's daily
 * cap applies, not the per-member limit.
 */
export function organizationModelFallbackBound(organizationId: string): () => Promise<boolean> {
  return () => organizationMayAskModel(organizationId);
}
