import { type FocusEvent, useEffectEvent, useLayoutEffect, useRef } from "react";

/**
 * 목록을 새로 받아 초점이 있던 항목이 사라지면 `onLost`를 부른다. 돌려준 값은 목록에 주고,
 * 항목에는 `data-id`를 둔다.
 */
export function useRemovedFocus(items: { id: string }[] | undefined, onLost: () => void) {
  const focusedId = useRef<string>(undefined);
  const lose = useEffectEvent(onLost);
  useLayoutEffect(() => {
    if (focusedId.current === undefined) return;
    if (items?.some(({ id }) => id === focusedId.current)) return;
    focusedId.current = undefined;
    if (document.activeElement === document.body) lose();
  }, [items]);

  return {
    onFocus: ({ target }: FocusEvent) => {
      focusedId.current = target.closest<HTMLElement>("[data-id]")?.dataset.id;
    },
    onBlur: () => {
      focusedId.current = undefined;
    },
  };
}
