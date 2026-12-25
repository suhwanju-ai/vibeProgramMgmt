import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useSession } from "./features/auth/session";

interface PageNotice {
  /** 이 회원에게만 보여 준다. 비공개 프로그램의 이름이 들어 있을 수 있다. */
  memberId: string;
  message: string;
  tone?: "success" | "info";
}

const pageNoticeKey = ["page-notice"];

/**
 * 다음 화면에서 한 번 보여 줄 알림. 화면을 옮기기 직전에 부른다.
 * 새로고침하면 다시 나오지 않게 주소 기록이 아니라 메모리에 둔다.
 */
export function setPageNotice(queryClient: QueryClient, notice: PageNotice) {
  queryClient.setQueryData<PageNotice>(pageNoticeKey, notice);
}

/** 옮겨 오며 받은 알림. 이 화면이 열려 있고 같은 회원인 동안만 보인다. */
export function usePageNotice(): PageNotice | undefined {
  const queryClient = useQueryClient();
  const session = useSession();
  const [notice] = useState(() => queryClient.getQueryData<PageNotice>(pageNoticeKey));
  useEffect(() => queryClient.removeQueries({ queryKey: pageNoticeKey }), [queryClient]);
  const isForMe = session.status === "member" && session.me.id === notice?.memberId;
  return isForMe ? notice : undefined;
}
