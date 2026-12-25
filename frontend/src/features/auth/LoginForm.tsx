import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { ApiError } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { login, type LoginInput, loginSchema } from "./login";
import { replaceSession } from "./session";

/** 화면에 보이는 순서 */
const fieldNames = ["email", "password"] as const;

interface LoginFormProps {
  /** `ACCOUNT_PENDING` */
  onPending: () => void;
  /** 화면 검사나 서버 오류로 로그인하지 못했을 때 */
  onFailure: () => void;
}

/** 성공하면 회원 정보만 바꾼다. 화면 이동은 GuestOnly가 한다. */
export function LoginForm({ onPending, onFailure }: LoginFormProps) {
  const queryClient = useQueryClient();
  const { register, handleSubmit, setError, resetField, formState } = useForm({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });
  const mutation = useMutation({
    mutationFn: async (input: LoginInput) =>
      replaceSession(queryClient, await login(input)),
    // 화면이 바뀐 뒤 비밀번호가 캐시에 남지 않게 한다.
    gcTime: 0,
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  function handleError(error: unknown) {
    onFailure();
    const code = error instanceof ApiError ? error.code : undefined;
    if (code === "ACCOUNT_PENDING") onPending();
    else if (code === "INVALID_CREDENTIALS") resetField("password");
    else showFieldErrors(error, fieldNames, setError);
  }

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      mutation.mutate(input, {
        onError: handleError,
        onSettled: () => {
          sending.current = false;
        },
      });
    },
    () => {
      mutation.reset();
      onFailure();
    },
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sending.current) void submit(event);
  }

  const { errors } = formState;

  return (
    <form noValidate className="flex flex-col gap-6" onSubmit={handleFormSubmit}>
      {mutation.isError && !isFieldError(mutation.error, fieldNames) && (
        <FormAlert key={mutation.submittedAt} error={mutation.error} />
      )}
      <TextField
        label="이메일"
        type="email"
        autoComplete="username"
        error={errors.email?.message}
        {...register("email")}
      />
      <PasswordField
        label="비밀번호"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <SubmitButton
        pending={mutation.isPending}
        label="로그인"
        pendingLabel="로그인 중…"
      />
    </form>
  );
}
