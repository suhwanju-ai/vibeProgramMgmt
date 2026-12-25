import { useEffect, useRef } from "react";
import { Link, Outlet, ScrollRestoration, useLocation } from "react-router";

import { PORTAL_NAME } from "../brand";

/**
 * 로그인 전 화면 틀. 로그인·가입 버튼은 그 화면을 만드는 이슈(#2, #3)에서,
 * 로그인 후의 사이드바와 아래쪽 탭은 세션이 생기는 이슈(#3)에서 더한다.
 */
export function AppShell() {
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const lastPathname = useRef(pathname);

  // 처음 열 때는 초점을 옮기지 않는다.
  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    mainRef.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-10 focus:rounded-control focus:bg-surface focus:px-4 focus:py-3 focus:text-label focus:text-primary"
        onClick={(event) => {
          // 재설정 화면이 주소의 # 뒤를 읽으므로 주소를 바꾸지 않는다.
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        본문으로 건너뛰기
      </a>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex min-h-14 max-w-page items-center px-4 md:min-h-16 md:px-8">
          <Link to="/" className="flex min-h-11 items-center gap-3 text-heading">
            <span
              aria-hidden="true"
              className="grid size-8 place-items-center rounded-control bg-side text-label text-accent"
            >
              W
            </span>
            {PORTAL_NAME}
          </Link>
        </div>
      </header>
      <main
        id="main"
        ref={mainRef}
        tabIndex={-1}
        className="mx-auto w-full max-w-page flex-1 px-4 py-8 md:px-8"
      >
        <Outlet />
      </main>
      <ScrollRestoration />
    </div>
  );
}
