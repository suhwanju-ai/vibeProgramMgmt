import { queryOptions } from "@tanstack/react-query";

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
