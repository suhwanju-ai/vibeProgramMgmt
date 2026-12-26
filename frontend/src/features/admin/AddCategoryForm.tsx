import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { assertSameMember } from "../auth/session";
import {
  categoryFields,
  changeCategories,
  createCategory,
  type NewCategory,
  newCategorySchema,
  type Notice,
  refreshCategories,
} from "./category-admin";

interface AddCategoryFormProps {
  memberId: string;
  /** 새로 제출하면 이전 알림을 지운다. */
  onNotice: (notice: Notice | undefined) => void;
}

export function AddCategoryForm({ memberId, onNotice }: AddCategoryFormProps) {
  const queryClient = useQueryClient();
  const { register, handleSubmit, setError, setFocus, reset, formState } = useForm({
    resolver: zodResolver(newCategorySchema),
    defaultValues: { name: "", sort_order: "" },
  });
  const mutation = useMutation({
    mutationFn: async (input: NewCategory) => {
      await assertSameMember(queryClient, memberId);
      return createCategory(input);
    },
    onSuccess: (added) =>
      changeCategories(queryClient, (items) => [
        ...items.filter(({ id }) => id !== added.id),
        added,
      ]),
    // 응답만 잃고 추가는 됐을 수 있다.
    onError: (error) => {
      if (isOutcomeUnknown(error)) refreshCategories(queryClient);
    },
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      onNotice(undefined);
      mutation.mutate(input, {
        onSuccess: ({ name }) => {
          reset();
          onNotice({ message: `${name} 분류를 추가했습니다.` });
          setFocus("name");
        },
        onError: (error) => showFieldErrors(error, categoryFields, setError),
        onSettled: () => {
          sending.current = false;
        },
      });
    },
    () => {
      onNotice(undefined);
      mutation.reset();
    },
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sending.current) void submit(event);
  }

  return (
    <form
      noValidate
      autoComplete="off"
      className="flex flex-col gap-6 md:items-start"
      onSubmit={handleFormSubmit}
    >
      {mutation.isError && !isFieldError(mutation.error, categoryFields) && (
        <FormAlert key={mutation.submittedAt} error={mutation.error} />
      )}
      <div className="flex w-full flex-col gap-6">
        <TextField
          label="분류 이름"
          required
          error={formState.errors.name?.message}
          {...register("name")}
        />
        <TextField
          label="순서"
          help="0~9999. 비워 두면 맨 뒤에 놓입니다."
          inputMode="numeric"
          error={formState.errors.sort_order?.message}
          {...register("sort_order")}
        />
      </div>
      <SubmitButton pending={mutation.isPending} label="추가" pendingLabel="추가 중…" />
    </form>
  );
}
