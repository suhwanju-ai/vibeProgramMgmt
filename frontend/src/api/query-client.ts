import { QueryClient } from "@tanstack/react-query";

import { ApiError, NETWORK_ERROR } from "./errors";

/** 조회는 연결 실패와 5xx일 때만 한 번 다시 시도한다. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return (
    failureCount < 1 &&
    error instanceof ApiError &&
    (error.code === NETWORK_ERROR || error.status >= 500)
  );
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // 기본값은 오프라인일 때 요청을 멈췄다가 연결되면 자동으로 보낸다.
      // 연결 실패를 바로 알리고, 변경 요청이 나중에 저절로 나가지 않게 한다.
      queries: { networkMode: "always", retry: shouldRetryQuery },
      mutations: { networkMode: "always", retry: false },
    },
  });
}
