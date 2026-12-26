import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";

import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { FormAlert } from "../../components/FormAlert";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { assertSameMember } from "../auth/session";
import type { Category } from "../programs/category";
import {
  categoryFields,
  type CategoryInput,
  categorySchema,
  changeCategories,
  goneNotice,
  type Notice,
  refreshCategories,
  updateCategory,
} from "./category-admin";

/** 다른 행으로 옮기기 전에 목록이 확인하는 것 */
export interface EditState {
  dirty: boolean;
  saving: boolean;
}

interface EditCategoryFormProps {
  memberId: string;
  /** 고치기 시작했을 때의 값. 목록을 다시 불러도 바꾸지 않는다. */
  category: Category;
  editState: RefObject<EditState>;
  /** 새로 제출하면 이전 알림을 지운다. */
  onSubmit: () => void;
  onClose: (notice?: Notice) => void;
}

/** 목록의 한 행을 대신하는 수정 양식. Enter로 저장하고 Esc로 취소한다. */
export function EditCategoryForm({
  memberId,
  category,
  editState,
  onSubmit,
  onClose,
}: EditCategoryFormProps) {
  const queryClient = useQueryClient();
  const { register, handleSubmit, setError, setFocus, formState } = useForm({
    resolver: zodResolver(categorySchema),
    defaultValues: { name: category.name, sort_order: String(category.sort_order) },
  });
  const { errors, isDirty } = formState;
  const mutation = useMutation({
    mutationFn: async (input: Partial<CategoryInput>) => {
      await assertSameMember(queryClient, memberId);
      return updateCategory(category.id, input);
    },
    onSuccess: (saved) =>
      changeCategories(queryClient, (items) =>
        items.map((item) => (item.id === saved.id ? saved : item)),
      ),
    onError: (error) => {
      if (isNotFound(error) || isOutcomeUnknown(error)) refreshCategories(queryClient);
    },
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);
  /** 응답을 잃은 저장이 있으면 서버의 값을 모르므로, 처음 값으로 되돌렸어도 모두 보낸다. */
  const unsettled = useRef(false);

  useEffect(() => {
    editState.current = { dirty: isDirty, saving: mutation.isPending };
  }, [editState, isDirty, mutation.isPending]);
  useEffect(() => setFocus("name"), [setFocus]);

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      onSubmit();
      const changes: Partial<CategoryInput> = {};
      if (unsettled.current || input.name !== category.name) changes.name = input.name;
      if (unsettled.current || input.sort_order !== category.sort_order) {
        changes.sort_order = input.sort_order;
      }
      if (Object.keys(changes).length === 0) {
        onClose({ message: "바뀐 내용이 없습니다.", tone: "info" });
        return;
      }
      sending.current = true;
      mutation.mutate(changes, {
        onSuccess: ({ name }) => onClose({ message: `${name} 분류를 저장했습니다.` }),
        onError: (error) => {
          sending.current = false;
          if (isOutcomeUnknown(error)) unsettled.current = true;
          if (isNotFound(error)) onClose(goneNotice);
          else showFieldErrors(error, categoryFields, setError);
        },
      });
    },
    () => {
      onSubmit();
      mutation.reset();
    },
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sending.current) void submit(event);
  }

  function cancel() {
    if (!sending.current) onClose();
  }

  return (
    <form
      noValidate
      autoComplete="off"
      aria-label={`${category.name} 수정`}
      className="flex flex-col gap-4"
      onSubmit={handleFormSubmit}
      onKeyDown={(event) => {
        // 한글을 조합하는 중의 Esc는 조합만 끝낸다.
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        cancel();
      }}
    >
      {mutation.isError &&
        !isNotFound(mutation.error) &&
        !isFieldError(mutation.error, categoryFields) && (
          <FormAlert key={mutation.submittedAt} error={mutation.error} />
        )}
      <div className="flex flex-col gap-4 md:flex-row">
        <div className="min-w-0 md:flex-1">
          <TextField
            label="분류 이름"
            required
            error={errors.name?.message}
            {...register("name")}
          />
        </div>
        <div className="md:w-48">
          <TextField
            label="순서"
            required
            help="0~9999"
            inputMode="numeric"
            error={errors.sort_order?.message}
            {...register("sort_order")}
          />
        </div>
      </div>
      <div className="flex flex-col gap-3 md:flex-row">
        <SubmitButton pending={mutation.isPending} label="저장" pendingLabel="저장 중…" />
        <button
          type="button"
          aria-disabled={mutation.isPending}
          className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
          onClick={cancel}
        >
          취소
        </button>
      </div>
    </form>
  );
}
