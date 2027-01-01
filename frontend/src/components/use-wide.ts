import { useSyncExternalStore } from "react";

/** Tailwind의 `md`와 같다. 모양은 CSS로 바꾸고, 동작이 달라질 때만 이것을 쓴다. */
const WIDE = "(min-width: 48rem)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** 창이 768px 이상인지 */
export const useWide = () =>
  useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
