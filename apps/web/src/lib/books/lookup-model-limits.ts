import { checkRateLimit } from '@/lib/rate-limit';

// The model answer behind the ISBN lookup (used only when the four free
// sources find nothing, and never cached, so each miss costs again): a limit
// per member, and a cap per organization per day, shared by every route that
// lets a signed-in member reach it. Only misses are counted: bulk import can
// look up a few hundred codes in one sitting, but only a miss reaches the
// model. Chat allows 1000 a day and the shelf scan 200. The day's count is
// shared with the two bulk paths (bulk import preview and ISBN extraction),
// which look up many codes at once, so it is sized for one preview of 50 rows
// or a large extraction not using the whole day on its own.
const MODEL_PER_MEMBER = 10;
const MODEL_PER_MEMBER_WINDOW_MS = 60_000;
const MODEL_PER_ORG_PER_DAY = 500;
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
