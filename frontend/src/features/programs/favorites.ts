import {
  type Query,
  type QueryClient,
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

import { api } from "../../api/client";
import { isNotFound } from "../../api/errors";
import {
  assertSameMember,
  isCurrentMember,
  MemberChangedError,
  useSession,
} from "../auth/session";
import { type Program, type ProgramList, programPath, programQuery, programsKey } from "./program";

/** 즐겨찾기에는 쪽 말고 조건이 없다 (5단계 API 계약 3.2). */
export const favoritesPath = (page = 1) => `/my/favorites${page > 1 ? `?page=${page}` : ""}`;

export const favoritesQuery = (page: number) =>
  queryOptions({
    queryKey: [...programsKey, "list", "favorites", page],
    queryFn: ({ signal }) =>
      api.get<ProgramList>(`/api/me/favorites${page > 1 ? `?page=${page}` : ""}`, signal),
  });

/** `gone`은 이미 없거나 볼 수 없는 프로그램이다. */
export type FavoriteResult = "added" | "removed" | "gone";

export const favoriteMessages: Record<FavoriteResult, string> = {
  added: "즐겨찾기에 추가했습니다.",
  removed: "즐겨찾기에서 뺐습니다.",
  gone: "볼 수 없는 프로그램입니다.",
};

type FavoriteTarget = Pick<Program, "id" | "is_favorite" | "stats">;

/** 받아 둔 상세와 목록을 함께 고친다. */
async function storeFavorite(
  queryClient: QueryClient,
  { id, stats }: FavoriteTarget,
  is_favorite: boolean,
) {
  const detailKey = programQuery(id).queryKey;
  const isDetail = ({ queryKey }: Query) => queryKey[1] === "detail" && queryKey[2] === id;
  const isAffected = (query: Query) => query.queryKey[1] === "list" || isDetail(query);

  // 바꾸기 전에 시작한 조회가 나중에 끝나 옛 값으로 되돌리지 않게 멈추고 다시 부른다.
  // 받아 둔 즐겨찾기 목록은 다시 부르지 않는다. 방금 끈 카드를 바로 다시 켤 수 있어야 한다.
  const interrupted = new Set(
    queryClient
      .getQueryCache()
      .findAll({ queryKey: programsKey, fetchStatus: "fetching", predicate: isAffected })
      .filter(({ queryKey, state }) => queryKey[2] !== "favorites" || state.data === undefined),
  );
  await queryClient.cancelQueries({ queryKey: programsKey, predicate: isAffected });

  queryClient.setQueryData(detailKey, (program) => program && { ...program, is_favorite });
  queryClient.setQueriesData<ProgramList>({ queryKey: [...programsKey, "list"] }, (list) =>
    list?.items.some((item) => item.id === id)
      ? {
          ...list,
          items: list.items.map((item) => (item.id === id ? { ...item, is_favorite } : item)),
        }
      : list,
  );
  void queryClient.invalidateQueries({
    queryKey: programsKey,
    // 통계의 즐겨찾기 수가 달라졌다.
    predicate: (query) => interrupted.has(query) || (stats !== null && isDetail(query)),
  });
}

/** 즐겨찾기 켜고 끄기 (5단계 UX 스펙 3.1). 답을 기다리지 않고 바뀐 모양을 보여 주고, 실패하면 되돌린다. */
export function useFavorite(program: FavoriteTarget, onResult?: (result: FavoriteResult) => void) {
  const queryClient = useQueryClient();
  const session = useSession();
  const memberId = session.status === "member" ? session.me.id : "";
  const { mutate, isPending, variables, error } = useMutation({
    mutationFn: async (favorite: boolean) => {
      await assertSameMember(queryClient, memberId);
      const path = `${programPath(program.id)}/favorite` as const;
      await (favorite ? api.put(path) : api.delete(path));
    },
    onSuccess: async (_, favorite) => {
      if (!isCurrentMember(queryClient, memberId)) return;
      await storeFavorite(queryClient, program, favorite);
      onResult?.(favorite ? "added" : "removed");
    },
    onError: (reason) => {
      if (!isNotFound(reason) || !isCurrentMember(queryClient, memberId)) return;
      onResult?.("gone");
      void queryClient.invalidateQueries({ queryKey: programsKey });
    },
  });

  const pressed = isPending ? variables : program.is_favorite;
  const gone = isNotFound(error);
  const failed = error !== null && !gone && !(error instanceof MemberChangedError);
  return {
    /** 버튼에 준다. */
    buttonProps: {
      type: "button",
      "aria-pressed": pressed,
      "aria-disabled": isPending,
      onClick: () => {
        if (!isPending) mutate(!pressed);
      },
    } as const,
    pressed,
    gone,
    /** 다시 누르면 사라진다. */
    problem: failed ? "즐겨찾기를 바꾸지 못했습니다. 다시 시도해 주세요." : undefined,
  };
}
