import { useLayoutEffect, useRef } from "react";

/**
 * 영역의 상태가 바뀔 때 초점을 잃지 않게 한다. 영역 안에 있던 초점은 결과(`resultKinds`)가 나오면 제목으로 옮기고,
 * 초점이 있던 버튼이 사라져도 제목으로 옮긴다. 다른 곳을 입력하고 있으면 그대로 둔다.
 */
export function usePanelFocus(
  kind: string,
  resultKinds: readonly string[],
  unavailable: boolean,
) {
  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** 누른 버튼이 사라져 초점을 잃은 것과 사용자가 다른 곳을 누른 것을 나눈다. */
  const hadFocus = useRef(false);
  const last = useRef({ kind, unavailable });
  useLayoutEffect(() => {
    const isNewKind = last.current.kind !== kind;
    if (!isNewKind && last.current.unavailable === unavailable) return;
    last.current = { kind, unavailable };
    const active = document.activeElement;
    const isResult = isNewKind && resultKinds.includes(kind);
    if (
      (isResult && panelRef.current?.contains(active)) ||
      (hadFocus.current && active === document.body)
    ) {
      headingRef.current?.focus();
    }
  }, [kind, resultKinds, unavailable]);

  return {
    headingRef,
    panelProps: {
      ref: panelRef,
      onFocus: () => {
        hadFocus.current = true;
      },
      onBlur: () => {
        hadFocus.current = false;
      },
    },
  };
}
