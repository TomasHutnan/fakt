import { useLayoutEffect } from "preact/hooks";

/**
 * Scrolls the page back to the top whenever `key` changes (a new card, turn or screen),
 * so a new question always starts with its prompt in view.
 */
export function useScrollTop(key: string): void {
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [key]);
}
