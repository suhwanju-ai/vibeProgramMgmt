import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  matchPath,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";

import { ErrorScreen } from "../../components/ErrorScreen";
import { loginPath, safeNextPath } from "./next-path";
import { getLoginNotice, setLoginNotice, useSession } from "./session";

/*
 * 화면의 경로 보호는 편의 기능이다. 권한은 서버가 판단한다.
 * 확인 중일 때는 AppShell이 화면을 그리지 않는다.
 */

/** 가입과 로그인. 로그인한 회원은 내보낸다. 로그인에 성공했을 때의 이동도 여기서 한다. */
export function GuestOnly() {
  const session = useSession();
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();

  if (session.status !== "member") return <Outlet />;
  const next = matchPath("/login", pathname) ? searchParams.get("next") : null;
  return <Navigate to={safeNextPath(next)} replace />;
}

/** 회원 화면. 방문자는 로그인한 뒤 돌아온다. */
export function RequireMember() {
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const wasMember = useRef(false);

  useEffect(() => {
    if (session.status === "member") wasMember.current = true;
    if (session.status !== "visitor") return;
    // 로그아웃이나 세션 만료를 처리하는 쪽이 이미 옮기는 중이다.
    if (getLoginNotice(queryClient)) return;
    if (wasMember.current) setLoginNotice(queryClient, "session-ended");
    void navigate(loginPath(location), { replace: true });
  }, [session.status, location, navigate, queryClient]);

  // 다른 탭에서 사람이 바뀌면 이전 사람이 입력하던 내용도 버린다.
  if (session.status === "member") return <Outlet key={session.me.id} />;
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  return null;
}
