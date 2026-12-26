import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { api } from "../../api/client";
import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { maxCharacters, requiredText } from "../auth/fields";
import { confirmMember } from "../auth/session";
import { categoriesQuery, type Category } from "../programs/category";
import { type ProgramList, programsKey } from "../programs/program";

/** 화면 위에 보여 주는 결과 */
export interface Notice {
  message: string;
  tone?: "success" | "info";
}

export const goneNotice: Notice = { message: "이미 삭제된 분류입니다.", tone: "info" };

/** 화면에 보이는 순서 */
export const categoryFields = ["name", "sort_order"] as const;

const MAX_ORDER = 9999;
const ORDER_MESSAGE = `0~${MAX_ORDER} 사이의 정수를 입력해 주세요.`;
const isOrder = (value: string) => /^\d+$/.test(value) && Number(value) <= MAX_ORDER;
const name = requiredText("분류 이름을 입력해 주세요.").check(maxCharacters(50));

/** 순서를 비우면 보내지 않고, 서버가 맨 뒤에 놓는다. */
export const newCategorySchema = z.object({
  name,
  sort_order: z
    .string()
    .trim()
    .refine((value) => value === "" || isOrder(value), ORDER_MESSAGE)
    .transform((value) => (value === "" ? undefined : Number(value))),
});
export const categorySchema = z.object({
  name,
  sort_order: z
    .string()
    .trim()
    .min(1, { error: "순서를 입력해 주세요.", abort: true })
    .refine(isOrder, ORDER_MESSAGE)
    .transform(Number),
});

export type NewCategory = z.output<typeof newCategorySchema>;
export type CategoryInput = z.output<typeof categorySchema>;

const categoryPath = (id: string) => `/api/admin/categories/${encodeURIComponent(id)}` as const;

export function createCategory(input: NewCategory): Promise<Category> {
  return api.post("/api/admin/categories", input);
}

export function updateCategory(id: string, input: Partial<CategoryInput>): Promise<Category> {
  return api.patch(categoryPath(id), input);
}

/** 응답만 잃고 지워졌을 수 있으므로 목록을 다시 받아 확인한다. 이미 없으면 `gone`이다. */
export async function deleteCategory(
  queryClient: QueryClient,
  id: string,
): Promise<"deleted" | "gone"> {
  try {
    await api.delete(categoryPath(id));
    return "deleted";
  } catch (error) {
    if (isNotFound(error)) return "gone";
    if (!isOutcomeUnknown(error)) throw error;
    const items = await queryClient.fetchQuery(categoriesQuery).then(
      (list) => list.items,
      () => undefined,
    );
    if (items && !items.some((category) => category.id === id)) return "gone";
    throw error;
  }
}

/** 이 분류의 프로그램 수. 만료된 쿠키로는 공개 프로그램만 세므로 먼저 로그인을 확인한다. */
export async function countPrograms(
  queryClient: QueryClient,
  id: string,
  signal: AbortSignal,
): Promise<number> {
  await confirmMember(queryClient);
  const query = new URLSearchParams({ category_id: id, size: "1" });
  const { total } = await api.get<ProgramList>(`/api/programs?${query}`, signal);
  return total;
}

/** 분류와, 분류 이름이 들어 있는 프로그램을 다시 부른다. */
export function refreshCategories(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: categoriesQuery.queryKey });
  void queryClient.invalidateQueries({ queryKey: programsKey });
}

/** 바뀐 결과를 바로 보여 주고 서버의 목록을 다시 부른다. 마지막 순서는 서버가 정한다. */
export function changeCategories(
  queryClient: QueryClient,
  change: (items: Category[]) => Category[],
) {
  queryClient.setQueryData(
    categoriesQuery.queryKey,
    (list) =>
      list && {
        items: change(list.items).sort(
          (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, "ko"),
        ),
      },
  );
  refreshCategories(queryClient);
}
