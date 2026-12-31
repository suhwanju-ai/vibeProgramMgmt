import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  matchPath,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";

import { ErrorScreen } from "../../components/ErrorScreen";
import { LoadingScreen } from "../../components/LoadingScreen";
import { ForbiddenPage } from "../../pages/ForbiddenPage";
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
  return (
    <>
      <Navigate to={safeNextPath(next)} replace />
      {/* 갈 화면의 파일을 받는 동안 비어 보이지 않게 한다. */}
      <LoadingScreen />
    </>
  );
}

/**
 * 방문자를 로그인 화면으로 보낸다. `always`가 아니면 보던 중에 로그인이 끝난 때만 보낸다.
 * 보내는 중이면 `true`다.
 */
function useLoginRedirect(always: boolean): boolean {
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [wasMember, setWasMember] = useState(false);
  if (session.status === "member" && !wasMember) setWasMember(true);
  // 직접 로그아웃한 사람은 세션이 끊긴 것이 아니다. 첫 화면으로 옮기는 것은 로그아웃을 처리하는 쪽이 한다.
  if (wasMember && session.status === "visitor" && getLoginNotice(queryClient) === "logged-out") {
    setWasMember(false);
  }

  const redirecting = session.status === "visitor" && (always || wasMember);
  useEffect(() => {
    if (!redirecting) return;
    // 로그아웃이나 세션 만료를 처리하는 쪽이 이미 옮기는 중이다.
    if (getLoginNotice(queryClient)) return;
    if (wasMember) setLoginNotice(queryClient, "session-ended");
    void navigate(loginPath(location), { replace: true });
  }, [redirecting, wasMember, location, navigate, queryClient]);
  return redirecting;
}

/** 회원 화면. 방문자는 로그인한 뒤 돌아온다. */
export function RequireMember() {
  const session = useSession();
  useLoginRedirect(true);

  // 다른 탭에서 사람이 바뀌면 이전 사람이 입력하던 내용도 버린다.
  if (session.status === "member") return <Outlet key={session.me.id} />;
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  return null;
}

/** 관리자 화면. `RequireMember` 아래에 둔다. */
export function RequireAdmin() {
  const session = useSession();
  if (session.status !== "member") return null;
  return session.me.role === "admin" ? <Outlet /> : <ForbiddenPage focusOnMount />;
}

/**
 * 방문자도 볼 수 있지만 보는 사람마다 내용이 다른 화면. 보던 회원의 로그인이 끝나면 방문자용 내용을
 * 말없이 보여 주지 않고 로그인 화면으로 보낸다.
 */
export function OpenToAll() {
  return useLoginRedirect(false) ? <LoadingScreen /> : <Outlet />;
}
