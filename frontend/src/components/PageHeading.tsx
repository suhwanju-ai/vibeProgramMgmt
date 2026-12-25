import { type ReactNode, useEffect } from "react";

import { PORTAL_NAME } from "../brand";

interface PageHeadingProps {
  /** 브라우저 제목에 쓰는 화면 이름 */
  screenName: string;
  children: ReactNode;
}

/** 화면마다 하나만 두는 h1. 경로가 바뀌면 AppShell이 여기로 초점을 옮긴다. */
export function PageHeading({ screenName, children }: PageHeadingProps) {
  useEffect(() => {
    document.title = `${screenName} | ${PORTAL_NAME}`;
  }, [screenName]);

  return (
    <h1 tabIndex={-1} className="text-title-sm md:text-title">
      {children}
    </h1>
  );
}
