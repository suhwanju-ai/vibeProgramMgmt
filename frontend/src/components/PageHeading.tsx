import {
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";

import { PORTAL_NAME } from "../brand";
import { HeadingFocusContext } from "./heading-focus";

interface PageHeadingProps {
  /** 브라우저 제목에 쓰는 화면 이름 */
  screenName: string;
  /** 경로는 그대로인데 화면 내용이 안내로 바뀔 때 켠다. */
  focusOnMount?: boolean;
  /** 코드로 초점을 옮길 때 쓴다. */
  ref?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

/** 화면마다 하나만 두는 h1. 경로가 바뀌면 AppShell이 여기로 초점을 옮긴다. 늦게 나타나면 스스로 옮긴다. */
export function PageHeading({
  screenName,
  focusOnMount = false,
  ref: outerRef,
  children,
}: PageHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);
  const headingFocus = useContext(HeadingFocusContext);
  useImperativeHandle(outerRef, () => ref.current!);

  useEffect(() => {
    document.title = `${screenName} | ${PORTAL_NAME}`;
  }, [screenName]);

  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);

  useEffect(() => {
    if (headingFocus?.take()) ref.current?.focus({ preventScroll: true });
  }, [headingFocus]);

  return (
    <h1 ref={ref} tabIndex={-1} className="text-title-sm md:text-title">
      {children}
    </h1>
  );
}
