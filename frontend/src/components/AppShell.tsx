import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, matchPath, Outlet, ScrollRestoration, useLocation } from "react-router";

import { api } from "../api/client";
import {
  SessionContext,
  useEndSession,
  useSessionExpiry,
  useSessionQuery,
} from "../features/auth/session";
import { useAlertsQuery } from "../features/checks/alerts";
import { newFeedbackQuery } from "../features/feedback/feedback";
import { HelpPanel } from "../features/help/HelpPanel";
import { HelpProvider } from "../features/help/HelpProvider";
import { Brand } from "./Brand";
import { createHeadingFocus, HeadingFocusContext } from "./heading-focus";
import { LoadingScreen } from "./LoadingScreen";
import { menuCounts } from "./menu-counts";
import { MobileTabs, Sidebar, TopBar } from "./MemberNav";

const visitorLinks = [
  { to: "/login", label: "로그인" },
  { to: "/signup", label: "가입" },
];
const homeLinks = [{ to: "/", label: "홈" }];

export function AppShell() {
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const lastPathname = useRef(pathname);
  const retried = useRef(false);
  const [headingFocus] = useState(createHeadingFocus);

  const query = useSessionQuery();
  const session =
    query.status === "unknown"
      ? {
          ...query,
          retry: () => {
            retried.current = true;
            query.retry();
          },
        }
      : query;
  useSessionExpiry();

  const endSession = useEndSession();
  const logout = useMutation({
    mutationFn: () => api.post("/api/auth/logout"),
    onSuccess: () => endSession("logged-out", "/"),
  });
  const { reset: resetLogout } = logout;

  // 화면이 바뀌었거나 `다시 시도`의 결과가 나오면 h1로 초점을 옮긴다. 처음 열 때는 옮기지 않는다.
  // 새 h1과 초점이 함께 바뀌게 useLayoutEffect를 쓴다. PageHeading의 것이 먼저 돈다.
  useLayoutEffect(() => {
    if (session.status === "loading") return;
    if (lastPathname.current === pathname && !retried.current) return;
    lastPathname.current = pathname;
    retried.current = false;
    const heading = mainRef.current?.querySelector("h1");
    if (heading) {
      headingFocus.cancel();
      heading.focus({ preventScroll: true });
    } else {
      // 데이터를 받은 뒤에 h1이 생기는 화면. PageHeading이 나타날 때 이어서 옮긴다.
      headingFocus.expect();
    }
  }, [pathname, session.status, headingFocus]);

  // 로그아웃 실패 알림을 다음 화면까지 끌고 가지 않는다.
  useEffect(() => resetLogout(), [pathname, resetLogout]);

  const isMember = session.status === "member";
  // 재설정 화면은 로그인한 회원에게도 인증 화면의 틀로 보여 준다.
  const showMemberNav = isMember && !matchPath("/reset-password", pathname);
  const newFeedback = useQuery({ ...newFeedbackQuery, enabled: showMemberNav });
  // 다시 부르지 못했으면 옛 수도 보여 주지 않는다.
  const newFeedbackCount = newFeedback.isError ? 0 : (newFeedback.data ?? 0);
  const alerts = useAlertsQuery(showMemberNav, pathname);
  const counts = isMember ? menuCounts(session.me.role, newFeedbackCount, alerts) : {};
  const barLinks = isMember ? homeLinks : session.status === "visitor" ? visitorLinks : [];
  const logoutProps = { loggingOut: logout.isPending, onLogout: () => logout.mutate() };

  return (
    <SessionContext value={session}>
      <HelpProvider memberId={isMember ? session.me.id : undefined} available={showMemberNav}>
        <div className={`flex min-h-dvh flex-col ${showMemberNav ? "md:flex-row" : ""}`}>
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
          {showMemberNav && (
            <Sidebar me={session.me} counts={counts} {...logoutProps} />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {showMemberNav ? (
              <TopBar me={session.me} {...logoutProps} />
            ) : (
              <header className="border-b border-line bg-topbar">
                <div className="mx-auto flex min-h-14 max-w-page flex-wrap items-center justify-between gap-x-4 px-4 md:min-h-17.5 md:px-7 xl:px-10.5">
                  <Brand />
                  {barLinks.length > 0 && (
                    <div className="flex shrink-0">
                      {barLinks
                        .filter(({ to }) => to !== pathname)
                        .map(({ to, label }) => (
                          <Link
                            key={to}
                            to={to}
                            className="inline-flex min-h-11 items-center rounded-control px-3 text-label text-primary transition-colors hover:bg-surface"
                          >
                            {label}
                          </Link>
                        ))}
                    </div>
                  )}
                </div>
              </header>
            )}
            <main
              id="main"
              ref={mainRef}
              tabIndex={-1}
              className={`mx-auto w-full max-w-page min-w-0 flex-1 px-4 pt-6 md:px-7 md:pt-9 md:pb-16 xl:px-10.5 ${
                // 아래쪽 탭 높이와 24px만큼 비운다.
                showMemberNav ? "pb-[calc(5.5rem+env(safe-area-inset-bottom))]" : "pb-8"
              }`}
            >
              {logout.isError && (
                <p
                  role="alert"
                  className="mb-6 rounded-control border border-danger bg-danger-bg p-4 text-danger"
                >
                  로그아웃하지 못했습니다. 다시 시도해 주세요.
                </p>
              )}
              <HeadingFocusContext value={headingFocus}>
                {session.status === "loading" ? <LoadingScreen /> : <Outlet />}
              </HeadingFocusContext>
            </main>
          </div>
          {showMemberNav && <MobileTabs me={session.me} counts={counts} />}
          {showMemberNav && <HelpPanel role={session.me.role} />}
          <ScrollRestoration />
        </div>
      </HelpProvider>
    </SessionContext>
  );
}
