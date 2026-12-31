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
import { dropFormDraft, dropFormDraftOfOthers } from "./form-draft";
import { loginPath } from "./next-path";

export type GithubToken =
  | {
      registered: true;
      last4: string;
      updated_at: string;
      /** 내 프로그램의 저장소가 바뀌었는지 확인할 때도 써도 되는지 (6단계 API 계약 5.3) */
      allow_background_check: boolean;
    }
  | { registered: false; last4: null; updated_at: null; allow_background_check: false };

/** 본인의 용량과, 서버 설정으로 바뀌는 파일 크기 한도 (2단계 API 계약 6) */
export interface Storage {
  used_bytes: number;
  quota_bytes: number;
  max_image_bytes: number;
  max_installer_bytes: number;
}

/** 오늘 남은 자동 정리 횟수. 관리자는 제한이 없어 둘 다 `null`이다 (3단계 API 계약 4.6). */
export type ImportQuota =
  | { remaining_today: number; daily_limit: number }
  | { remaining_today: null; daily_limit: null };

/** `GET /api/me` (API 계약 3.5) */
export interface Me {
  id: string;
  email: string;
  name: string;
  role: "member" | "admin";
  created_at: string;
  github_token: GithubToken;
  storage: Storage;
  imports: ImportQuota;
}

export const roleNames = { member: "회원", admin: "관리자" };

export type Session =
  | { status: "loading" }
  | { status: "visitor" }
  | { status: "member"; me: Me }
  /** 로그인했는지 알 수 없다. 방문자로 단정하지 않는다. */
  | { status: "unknown"; error: unknown; retry: () => void };

/** 로그인이 끝나 화면을 옮기며 전달하는 알림. `logged-out`은 첫 화면이, 나머지는 로그인 화면이 보여 준다. */
export type LoginNotice = "logged-out" | "session-ended" | "password-changed";

const loginNoticeKey = ["login-notice"];

const isUnauthenticated = (error: unknown) =>
  error instanceof ApiError && error.code === "UNAUTHENTICATED";

const isOtherQuery = ({ queryKey }: { queryKey: QueryKey }) => queryKey[0] !== "me";

async function fetchMe(signal?: AbortSignal): Promise<Me | null> {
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
    if (me) dropFormDraftOfOthers(client, me.id);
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
  if (me) dropFormDraftOfOthers(queryClient, me.id);
  queryClient.removeQueries({ predicate: isOtherQuery });
  queryClient.setQueryData(meQuery.queryKey, me);
}

/**
 * 로그인이 이미 끝났을 수 있을 때 다시 확인한다. 회원으로 알고 있을 때만 조회한다.
 * 확인에 실패한 상태에서 다시 조회하면 화면이 '불러오는 중'으로 바뀌어 입력을 잃는다.
 */
export function recheckMember(queryClient: QueryClient) {
  if (!isSignedIn(queryClient)) return;
  void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
}

/**
 * 만료된 쿠키의 조회는 방문자로 처리되어 `UNAUTHENTICATED` 대신 404가 온다(API 계약 2.1).
 * 그래서 404를 받으면 아직 로그인되어 있는지 확인한 뒤에 믿는다.
 */
export async function confirmMember(queryClient: QueryClient) {
  if (!isSignedIn(queryClient)) return;
  await queryClient.refetchQueries({ queryKey: meQuery.queryKey }, { cancelRefetch: false });
}

/**
 * 프로그램 화면을 열 때 로그인이 이미 끝나지 않았는지 확인한다. `trigger`가 바뀌면 다시 확인한다.
 * 화면의 조회와 나란히 부르므로 늦추지 않고, 방문자이면 부르지 않는다.
 */
export function useRecheckMember(trigger?: string) {
  const queryClient = useQueryClient();
  useEffect(() => recheckMember(queryClient), [queryClient, trigger]);
}

export function isSignedIn(queryClient: QueryClient): boolean {
  return Boolean(queryClient.getQueryData(meQuery.queryKey));
}

/**
 * 늦게 온 응답을 화면이나 캐시에 반영해도 되는지. 기다리는 동안 다른 탭에서 로그인한 사람이
 * 바뀌었으면 이전 회원의 내용이므로 버려야 한다.
 */
export function isCurrentMember(queryClient: QueryClient, memberId: string): boolean {
  return queryClient.getQueryData(meQuery.queryKey)?.id === memberId;
}

/** 직접 로그아웃하지 않았는데 로그인이 끝났는지. 이때만 입력하던 내용을 남긴다. */
export function isSessionLost(queryClient: QueryClient): boolean {
  if (queryClient.getQueryData(meQuery.queryKey) !== null) return false;
  const notice = getLoginNotice(queryClient);
  return notice === undefined || notice === "session-ended";
}

/** 화면이 아는 회원과 지금 로그인한 회원이 다르다. */
export class MemberChangedError extends Error {}

/**
 * 회원의 비밀 값이나 프로그램을 바꾸기 직전에 부른다. 다른 창에서 로그인한 사람이 바뀌었어도 쿠키는 함께 쓰므로
 * 그대로 보내면 다른 회원의 계정이 바뀐다. 다르면 지금 로그인한 사람으로 화면을 바꾸고 던진다.
 * 확인과 요청 사이에 바뀌는 짧은 틈은 막지 못한다.
 */
export async function assertSameMember(queryClient: QueryClient, memberId: string) {
  // 캐시를 거치면 취소됐을 때 이전 회원이 돌아올 수 있어 직접 부른다.
  const me = await fetchMe();
  if (me?.id === memberId) return;
  await replaceSession(queryClient, me);
  throw new MemberChangedError();
}

/** 토큰을 바꾼 결과를 회원 정보에 반영한다. 그사이 다른 사람으로 바뀌었으면 버린다. */
export async function updateGithubToken(
  queryClient: QueryClient,
  memberId: string,
  token: GithubToken,
) {
  // 바꾸기 전에 시작한 조회가 나중에 끝나 옛 상태로 되돌리지 않게 한다.
  await queryClient.cancelQueries({ queryKey: meQuery.queryKey });
  queryClient.setQueryData(meQuery.queryKey, (me) =>
    me?.id === memberId ? { ...me, github_token: token } : me,
  );
}

/**
 * 자동 정리를 시작한 결과로 남은 횟수를 고친다. 그사이 다른 사람으로 바뀌었으면 버린다.
 * 결과에는 한도가 없으므로, 관리자가 한도를 바꿨어도 두 값이 맞도록 회원 정보를 다시 부른다.
 */
export async function updateRemainingImports(
  queryClient: QueryClient,
  memberId: string,
  remaining: number,
) {
  // 시작하기 전에 보낸 조회가 나중에 끝나 옛 횟수로 되돌리지 않게 한다.
  await queryClient.cancelQueries({ queryKey: meQuery.queryKey });
  queryClient.setQueryData(meQuery.queryKey, (me) =>
    me?.id === memberId && me.imports.daily_limit !== null
      ? { ...me, imports: { ...me.imports, remaining_today: remaining } }
      : me,
  );
  recheckMember(queryClient);
}

/*
 * 알림은 주소 기록(history.state)이 아니라 메모리에 둔다. 새로고침하면 다시 나오지 않아야 한다.
 * 알림이 남아 있으면 로그인 화면이나 첫 화면으로 이미 옮기는 중이라는 뜻이다. 받은 화면이 지운다.
 */
export function setLoginNotice(queryClient: QueryClient, notice: LoginNotice) {
  if (notice !== "session-ended") dropFormDraft(queryClient);
  queryClient.setQueryData<LoginNotice>(loginNoticeKey, notice);
}

export function getLoginNotice(queryClient: QueryClient): LoginNotice | undefined {
  return queryClient.getQueryData<LoginNotice>(loginNoticeKey);
}

export function clearLoginNotice(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: loginNoticeKey });
}

/** 로그인 정보를 지우고 `to`로 옮긴다. */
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
      if (!isUnauthenticated(error) || !isSignedIn(queryClient)) return;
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
