import { createContext, useContext } from "react";

/** 아직 없는 h1이 나타나면 초점을 옮기기로 한 약속 */
interface HeadingFocus {
  expect: () => void;
  cancel: () => void;
  /** 옮길 차례면 `true`이고 약속은 끝난다. 기다리는 동안 사용자가 초점을 옮겼으면 `false`다. */
  take: () => boolean;
}

export function createHeadingFocus(): HeadingFocus {
  let waiting = false;
  let focused: Element | null = null;
  return {
    expect: () => {
      waiting = true;
      focused = document.activeElement;
    },
    cancel: () => {
      waiting = false;
    },
    take: () => {
      const active = document.activeElement;
      const shouldMove = waiting && (active === focused || active === document.body);
      waiting = false;
      return shouldMove;
    },
  };
}

export const HeadingFocusContext = createContext<HeadingFocus | undefined>(undefined);

/** `다시 시도`처럼 누른 버튼이 사라지고 새 h1이 나타날 동작 직전에 부른다. */
export function useExpectHeading(): () => void {
  const headingFocus = useContext(HeadingFocusContext);
  return () => headingFocus?.expect();
}
