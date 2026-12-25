import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { ApiError } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { SubmitButton } from "../../components/SubmitButton";
import { NEW_PASSWORD_HELP } from "./fields";
import { confirmReset, newPasswordSchema } from "./password-reset";
import { recheckMember, useEndSession } from "./session";

const fieldNames = ["password"] as const;

const isLinkError = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "RESET_TOKEN_INVALID" ||
    (error.code === "VALIDATION_ERROR" && "token" in error.fields));

interface NewPasswordFormProps {
  token: string;
  /** 만료, 이미 사용, 틀린 링크 */
  onLinkUnusable: () => void;
}

export function NewPasswordForm({ token, onLinkUnusable }: NewPasswordFormProps) {
  const queryClient = useQueryClient();
  const endSession = useEndSession();
  const { register, handleSubmit, setError, formState } = useForm({
    resolver: zodResolver(newPasswordSchema),
    defaultValues: { password: "" },
  });
  const mutation = useMutation({
    mutationFn: ({ password }: { password: string }) => confirmReset({ token, password }),
    // 서버가 세션을 모두 지웠으므로 그사이 화면을 떠났어도 로그인 상태를 지운다.
    onSuccess: () => endSession("password-changed", "/login", { replace: true }),
    // 응답만 잃고 저장은 됐을 수 있다. 그러면 로그인도 이미 끝났다.
    onError: () => recheckMember(queryClient),
    // 화면이 바뀐 뒤 비밀번호가 캐시에 남지 않게 한다.
    gcTime: 0,
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      mutation.mutate(input, {
        onError: (error) => {
          if (isLinkError(error)) onLinkUnusable();
          else showFieldErrors(error, fieldNames, setError);
        },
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
      {mutation.isError &&
        !isLinkError(mutation.error) &&
        !isFieldError(mutation.error, fieldNames) && (
          <FormAlert key={mutation.submittedAt} error={mutation.error} />
        )}
      <PasswordField
        label="새 비밀번호"
        help={NEW_PASSWORD_HELP}
        autoComplete="new-password"
        error={formState.errors.password?.message}
        {...register("password")}
      />
      <SubmitButton
        pending={mutation.isPending}
        label="비밀번호 저장"
        pendingLabel="비밀번호 저장 중…"
      />
    </form>
  );
}
