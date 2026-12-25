import type { QueryClient } from "@tanstack/react-query";

/**
 * 로그인이 끝나 화면을 떠날 때 양식에 입력하던 내용. 이 탭의 메모리에만 하나 둔다(UX 스펙 3.6).
 * 조회 캐시는 로그인한 사람이 바뀔 때 비우므로 따로 둔다.
 */
interface FormDraft {
  memberId: string;
  path: string;
  content: unknown;
}

const drafts = new WeakMap<QueryClient, FormDraft>();

export function keepFormDraft(queryClient: QueryClient, draft: FormDraft) {
  drafts.set(queryClient, draft);
}

/** 같은 회원이 같은 경로로 돌아왔을 때만 준다. `content`의 형식은 경로가 정한다. */
export function getFormDraft<T>(
  queryClient: QueryClient,
  memberId: string,
  path: string,
): T | undefined {
  const draft = drafts.get(queryClient);
  return draft?.memberId === memberId && draft.path === path ? (draft.content as T) : undefined;
}

export function dropFormDraft(queryClient: QueryClient) {
  drafts.delete(queryClient);
}

/** 로그인한 회원의 것이 아니면 버린다. */
export function dropFormDraftOfOthers(queryClient: QueryClient, memberId: string) {
  if (drafts.get(queryClient)?.memberId !== memberId) drafts.delete(queryClient);
}
