import { queryOptions, useQuery } from "@tanstack/react-query";

import { api } from "../../api/client";

/** API 계약 7.1 */
export interface Category {
  id: string;
  name: string;
  sort_order: number;
}

export const categoriesQuery = queryOptions({
  queryKey: ["categories"],
  queryFn: ({ signal }) => api.get<{ items: Category[] }>("/api/categories", signal),
  select: ({ items }) => items,
});

/** 분류 목록과 고른 분류의 이름. 지워졌거나 목록을 받지 못했으면 `알 수 없음`이다. */
export function useCategories(selectedId: string) {
  const query = useQuery(categoriesQuery);
  const selected = query.data?.find(({ id }) => id === selectedId);
  return {
    ...query,
    selected,
    selectedName: selected?.name ?? (query.isPending ? "불러오는 중…" : "알 수 없음"),
  };
}
