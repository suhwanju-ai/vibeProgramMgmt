import { type RefObject, useLayoutEffect } from "react";

/**
 * 화면 키보드에 가리지 않는 높이를 `--help-top`과 `--help-height`로 알린다.
 * 키보드가 떠도 `100dvh`는 줄지 않는 브라우저가 있다.
 */
export function useVisibleArea(ref: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    const element = ref.current;
    const viewport = window.visualViewport;
    if (!active || !element || !viewport) return;

    function clear() {
      element!.style.removeProperty("--help-top");
      element!.style.removeProperty("--help-height");
    }
    function update() {
      // 손가락으로 확대한 동안은 보이는 영역이 줄어든 까닭이 키보드가 아니다.
      if (viewport!.scale > 1.01) return clear();
      element!.style.setProperty("--help-top", `${viewport!.offsetTop}px`);
      element!.style.setProperty("--help-height", `${viewport!.height}px`);
    }
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      clear();
    };
  }, [ref, active]);
}
