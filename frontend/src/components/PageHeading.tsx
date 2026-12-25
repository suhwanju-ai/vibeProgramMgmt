import { type ReactNode, useEffect, useRef } from "react";

import { PORTAL_NAME } from "../brand";

interface PageHeadingProps {
  /** 브라우저 제목에 쓰는 화면 이름 */
  screenName: string;
  /** 경로는 그대로인데 화면 내용이 안내로 바뀔 때 켠다. */
  focusOnMount?: boolean;
  children: ReactNode;
}

/** 화면마다 하나만 두는 h1. 경로가 바뀌면 AppShell이 여기로 초점을 옮긴다. */
export function PageHeading({ screenName, focusOnMount = false, children }: PageHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${screenName} | ${PORTAL_NAME}`;
  }, [screenName]);

  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);

  return (
    <h1 ref={ref} tabIndex={-1} className="text-title-sm md:text-title">
      {children}
    </h1>
  );
}
