import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { requestReset, type ResetRequested, resetRequestSchema } from "./password-reset";

const fieldNames = ["email"] as const;

interface ResetRequestFormProps {
  defaultEmail: string;
  onRequested: (result: ResetRequested, email: string) => void;
}

export function ResetRequestForm({ defaultEmail, onRequested }: ResetRequestFormProps) {
  const { register, handleSubmit, setError, formState } = useForm({
    resolver: zodResolver(resetRequestSchema),
    defaultValues: { email: defaultEmail },
  });
  const mutation = useMutation({ mutationFn: requestReset, gcTime: 0 });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      mutation.mutate(input, {
        onSuccess: (result) => onRequested(result, input.email),
        onError: (error) => showFieldErrors(error, fieldNames, setError),
        onSettled: () => {
          sending.current = false;
        },
      });
    },
    () => mutation.reset(),
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sending.current) void submit(event);
  }

  return (
    <form noValidate className="flex flex-col gap-6" onSubmit={handleFormSubmit}>
      {mutation.isError && !isFieldError(mutation.error, fieldNames) && (
        <FormAlert key={mutation.submittedAt} error={mutation.error} />
      )}
      <TextField
        label="이메일"
        type="email"
        autoComplete="username"
        error={formState.errors.email?.message}
        {...register("email")}
      />
      <SubmitButton
        pending={mutation.isPending}
        label="재설정 요청"
        pendingLabel="재설정 요청 중…"
      />
    </form>
  );
}
