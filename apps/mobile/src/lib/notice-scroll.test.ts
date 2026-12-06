import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NOTICE_SCROLL_FOLLOW_MS, createNoticeScroller } from './notice-scroll';

/**
 * The delete sheet's answer line is the last thing in its scroll view. After
 * a refusal the field it is about takes the focus and the keyboard covers the
 * end of the sheet, so the line was below the fold (REVIEW-1 S1): this brings
 * the end into view when a line appears, and again while the layout settles.
 */

describe('createNoticeScroller', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a line that appears brings the end of the sheet into view at once', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.noticeShown(scrollToEnd);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it('while the layout settles (the keyboard, the line itself), each change keeps the end in view', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.noticeShown(scrollToEnd);
    s.layoutChanged(scrollToEnd);
    vi.advanceTimersByTime(NOTICE_SCROLL_FOLLOW_MS - 1);
    s.layoutChanged(scrollToEnd);
    expect(scrollToEnd).toHaveBeenCalledTimes(3);
  });

  it('after that, a layout change leaves the scroll where the person put it', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.noticeShown(scrollToEnd);
    vi.advanceTimersByTime(NOTICE_SCROLL_FOLLOW_MS);
    s.layoutChanged(scrollToEnd);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it('with no line shown, a layout change (typing, the keyboard) does not scroll', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.layoutChanged(scrollToEnd);
    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('a second line restarts the window', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.noticeShown(scrollToEnd);
    vi.advanceTimersByTime(NOTICE_SCROLL_FOLLOW_MS - 100);
    s.noticeShown(scrollToEnd);
    vi.advanceTimersByTime(200);
    s.layoutChanged(scrollToEnd);
    expect(scrollToEnd).toHaveBeenCalledTimes(3);
  });

  it('dispose stops following and leaves no timer', () => {
    const scrollToEnd = vi.fn();
    const s = createNoticeScroller();
    s.noticeShown(scrollToEnd);
    s.dispose();
    s.layoutChanged(scrollToEnd);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
