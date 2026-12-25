import {
  type QueryClient,
  type QueryKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createContext, useContext, useEffect } from "react";
import { type NavigateOptions, useLocation, useNavigate } from "react-router";

import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { loginPath } from "./next-path";

/** `GET /api/me` (API 계약 3.5) */
export interface Me {
  id: string;
  email: string;
  name: string;
  role: "member" | "admin";
  created_at: string;
  github_token:
    | { registered: true; last4: string; updated_at: string }
    | { registered: false; last4: null; updated_at: null };
}

export type Session =
  | { status: "loading" }
  | { status: "visitor" }
  | { status: "member"; me: Me }
  /** 로그인했는지 알 수 없다. 방문자로 단정하지 않는다. */
  | { status: "unknown"; error: unknown; retry: () => void };

/** 로그인 화면으로 옮기며 전달하는 알림 */
export type LoginNotice = "logged-out" | "session-ended" | "password-changed";

const loginNoticeKey = ["login-notice"];

const isUnauthenticated = (error: unknown) =>
  error instanceof ApiError && error.code === "UNAUTHENTICATED";

const isOtherQuery = ({ queryKey }: { queryKey: QueryKey }) => queryKey[0] !== "me";

async function fetchMe(signal: AbortSignal): Promise<Me | null> {
  try {
    return await api.get<Me>("/api/me", signal);
  } catch (error) {
    if (isUnauthenticated(error)) return null;
    throw error;
  }
}

const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async ({ client, queryKey, signal }) => {
    const me = await fetchMe(signal);
    const previous = client.getQueryData<Me | null>(queryKey);
    // 다른 탭에서 로그인한 사람이 바뀌었으면 새 사람을 보여 주기 전에 이전 캐시를 버린다.
    if (previous !== undefined && previous?.id !== me?.id) {
      client.removeQueries({ type: "inactive", predicate: isOtherQuery });
      // 열려 있는 화면의 조회는 비우고 새 세션으로 다시 부른다.
      void client.resetQueries({ predicate: isOtherQuery });
    }
    return me;
  },
  // 확인에 실패한 채 양식을 쓰는 동안 다시 조회하면 화면이 '불러오는 중'으로 바뀌어 입력을 잃는다.
  refetchOnWindowFocus: (query) => query.state.data !== undefined,
});

/** AppShell에서 한 번만 부른다. 다른 곳에서는 `useSession`을 쓴다. */
export function useSessionQuery(): Session {
  const { data, isPending, error, refetch } = useQuery(meQuery);

  // 받아 둔 정보가 있으면 다시 조회하다 실패해도 그대로 쓴다.
  if (data) return { status: "member", me: data };
  if (data === null) return { status: "visitor" };
  if (isPending) return { status: "loading" };
  return { status: "unknown", error, retry: () => void refetch() };
}

export const SessionContext = createContext<Session | undefined>(undefined);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("AppShell 안에서만 쓸 수 있습니다.");
  return session;
}

/** 로그인한 사람을 바꾼다. 이전 사람이 보던 캐시는 모두 버린다. */
export async function replaceSession(queryClient: QueryClient, me: Me | null) {
  // 진행 중이던 조회가 나중에 끝나 새 상태를 덮어쓰지 않게 한다.
  await queryClient.cancelQueries();
  queryClient.removeQueries({ predicate: isOtherQuery });
  queryClient.setQueryData(meQuery.queryKey, me);
}

/**
 * 로그인이 이미 끝났을 수 있을 때 다시 확인한다. 회원으로 알고 있을 때만 조회한다.
 * 확인에 실패한 상태에서 다시 조회하면 화면이 '불러오는 중'으로 바뀌어 입력을 잃는다.
 */
export function recheckMember(queryClient: QueryClient) {
  if (!queryClient.getQueryData(meQuery.queryKey)) return;
  void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
}

/*
 * 알림은 주소 기록(history.state)이 아니라 메모리에 둔다. 새로고침하면 다시 나오지 않아야 한다.
 * 알림이 남아 있으면 이미 로그인 화면으로 옮기는 중이라는 뜻이다.
 */
export function setLoginNotice(queryClient: QueryClient, notice: LoginNotice) {
  queryClient.setQueryData<LoginNotice>(loginNoticeKey, notice);
}

export function getLoginNotice(queryClient: QueryClient): LoginNotice | undefined {
  return queryClient.getQueryData<LoginNotice>(loginNoticeKey);
}

export function clearLoginNotice(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: loginNoticeKey });
}

/** 로그인 정보를 지우고 로그인 화면으로 옮긴다. */
export function useEndSession() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return async (notice: LoginNotice, to: string, options?: NavigateOptions) => {
    await replaceSession(queryClient, null);
    setLoginNotice(queryClient, notice);
    await navigate(to, options);
  };
}

/** 로그인한 상태에서 어떤 요청이든 `UNAUTHENTICATED`를 받으면 로그인 화면으로 옮긴다. */
export function useSessionExpiry() {
  const queryClient = useQueryClient();
  const endSession = useEndSession();
  const location = useLocation();

  useEffect(() => {
    function handle(error: unknown) {
      if (!isUnauthenticated(error) || !queryClient.getQueryData(meQuery.queryKey)) return;
      void endSession("session-ended", loginPath(location));
    }
    const unsubscribers = [
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "error") {
          handle(event.action.error);
        }
      }),
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "error") {
          handle(event.action.error);
        }
      }),
    ];
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  });
}
