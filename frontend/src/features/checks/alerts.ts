import { type QueryClient, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { api } from "../../api/client";

/** 확인할 일의 수 (6단계 API 계약 7.1) */
export interface Alerts {
  /** 본인 프로그램 가운데 저장소가 바뀐 것. 관리자도 본인 것만이다. */
  changed_repositories: number;
  /** 접속 장애. 회원은 본인 것, 관리자는 전체다. 서버가 사이트를 점검하기 전에는 없다(#26). */
  down_sites?: number;
}

const alertsQuery = queryOptions({
  queryKey: ["alerts"],
  queryFn: ({ signal }) => api.get<Alerts>("/api/me/alerts", signal),
});

/** 수가 달라졌을 일을 한 뒤에 부른다. */
export function refreshAlerts(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: alertsQuery.queryKey });
}

/**
 * 수를 부른다. AppShell에서 한 번만 쓴다. 화면을 옮기거나 창에 돌아오면 다시 부르고, 일정 간격으로 묻지 않는다.
 * 부를 때마다 로그인 만료가 미뤄지기 때문이다.
 */
export function useAlertsQuery(enabled: boolean, pathname: string): Alerts | undefined {
  const queryClient = useQueryClient();
  const lastPathname = useRef(pathname);
  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    refreshAlerts(queryClient);
  }, [pathname, queryClient]);
  const { data, isError } = useQuery({ ...alertsQuery, enabled });
  // 다시 부르지 못했으면 옛 수도 보여 주지 않는다.
  return isError ? undefined : data;
}

/** 메뉴가 받은 수를 함께 쓴다. 따로 부르지 않는다. */
export function useAlerts(): Alerts | undefined {
  const { data, isError } = useQuery({ ...alertsQuery, enabled: false });
  return isError ? undefined : data;
}
