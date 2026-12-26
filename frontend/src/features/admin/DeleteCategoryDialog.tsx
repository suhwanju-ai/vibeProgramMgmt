import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ConfirmDialog } from "../../components/ConfirmDialog";
import { assertSameMember } from "../auth/session";
import type { Category } from "../programs/category";
import { programsKey } from "../programs/program";
import {
  changeCategories,
  countPrograms,
  deleteCategory,
  goneNotice,
  type Notice,
} from "./category-admin";

interface DeleteCategoryDialogProps {
  memberId: string;
  category: Category;
  onDeleted: (notice: Notice) => void;
  onCancel: () => void;
}

/** 분류를 지우기 전의 확인. 프로그램 수를 세지 못해도 막지 않는다. */
export function DeleteCategoryDialog({
  memberId,
  category,
  onDeleted,
  onCancel,
}: DeleteCategoryDialogProps) {
  const { id, name } = category;
  const queryClient = useQueryClient();
  const deletion = useMutation({
    mutationFn: async () => {
      await assertSameMember(queryClient, memberId);
      return deleteCategory(queryClient, id);
    },
    onSuccess: () =>
      changeCategories(queryClient, (items) => items.filter((item) => item.id !== id)),
  });
  const { data: count } = useQuery({
    queryKey: [...programsKey, "category-count", id],
    queryFn: ({ signal }) => countPrograms(queryClient, id, signal),
    // 지운 뒤에 다시 세어 글이 바뀌지 않게 한다.
    enabled: !deletion.isPending && !deletion.isSuccess,
    // 다시 열면 옛 수를 보여 주지 않고 새로 센다.
    gcTime: 0,
  });

  const programs =
    count === undefined ? "프로그램은" : `프로그램 ${count.toLocaleString("ko-KR")}개는`;
  return (
    <ConfirmDialog
      title={`${name} 분류를 삭제할까요?`}
      description={`이 분류의 ${programs} '분류 없음'이 됩니다. 프로그램은 지워지지 않습니다. 되돌릴 수 없습니다.`}
      confirmLabel="분류 삭제"
      pendingLabel="삭제 중…"
      pending={deletion.isPending || deletion.isSuccess}
      failure={
        deletion.isError ? { key: deletion.submittedAt, error: deletion.error } : undefined
      }
      onConfirm={() =>
        deletion.mutate(undefined, {
          onSuccess: (outcome) =>
            onDeleted(
              outcome === "deleted" ? { message: `${name} 분류를 삭제했습니다.` } : goneNotice,
            ),
        })
      }
      onCancel={onCancel}
    />
  );
}
