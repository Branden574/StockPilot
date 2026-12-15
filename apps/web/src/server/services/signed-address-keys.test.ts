import { describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import {
  ITEM_IMAGE_MASTER_SIGNED_KEY,
  ITEM_IMAGE_TRANSFORM_SIGNED_KEY,
} from './item-images';
import {
  ORDER_ATTACHMENT_FULL_SIGNED_KEY,
  ORDER_ATTACHMENT_THUMB_SIGNED_KEY,
} from './order-attachments';
import { PROCEDURE_VIDEO_SIGNED_KEY } from './procedure-videos';

describe('the five stated keys of the cached signed addresses', () => {
  const keys = [
    ITEM_IMAGE_MASTER_SIGNED_KEY,
    ITEM_IMAGE_TRANSFORM_SIGNED_KEY,
    ORDER_ATTACHMENT_FULL_SIGNED_KEY,
    ORDER_ATTACHMENT_THUMB_SIGNED_KEY,
    PROCEDURE_VIDEO_SIGNED_KEY,
  ];

  it('are five different, versioned names (two functions never share one entry)', () => {
    expect(new Set(keys).size).toBe(5);
    for (const k of keys) expect(k).toMatch(/^[a-z]+(-[a-z]+)*-v\d+$/);
  });
});
