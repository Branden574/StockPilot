/**
 * KEEPS A SHEET'S ANSWER LINE IN VIEW. The delete sheet's answer line
 * ("That password is not correct. ...") is the last thing in its scroll view.
 * After a refusal the field it is about takes the focus and the keyboard
 * covers the end of the sheet, so the line was below the fold (REVIEW-1 S1).
 *
 * When a line appears this scrolls to the end at once, and for
 * NOTICE_SCROLL_FOLLOW_MS after it again on every layout change (the line's
 * own height, the keyboard shrinking the sheet). Outside that window a layout
 * change leaves the scroll where the person put it.
 *
 * PURE: no react-native. Each call is handed the scroll (the sheet's
 * ScrollView scrollToEnd, read from its ref in an effect or a handler, never
 * during render).
 */

/** How long after a line appears the layout changes keep it in view. */
export const NOTICE_SCROLL_FOLLOW_MS = 1000;

export interface NoticeScroller {
  /** A new answer line is shown. */
  noticeShown: (scrollToEnd: () => void) => void;
  /** The scroll view's content or frame changed (onContentSizeChange, onLayout). */
  layoutChanged: (scrollToEnd: () => void) => void;
  /** The sheet is going: stop following, clear the timer. */
  dispose: () => void;
}

export function createNoticeScroller(): NoticeScroller {
  let following = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    following = false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    noticeShown(scrollToEnd) {
      stop();
      following = true;
      scrollToEnd();
      timer = setTimeout(stop, NOTICE_SCROLL_FOLLOW_MS);
    },
    layoutChanged(scrollToEnd) {
      if (following) scrollToEnd();
    },
    dispose: stop,
  };
}
