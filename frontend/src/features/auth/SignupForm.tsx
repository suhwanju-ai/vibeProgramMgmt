import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { NEW_PASSWORD_HELP } from "./fields";
import { signup, signupSchema } from "./signup";

/** 화면에 보이는 순서 */
const fieldNames = ["name", "email", "password"] as const;

export function SignupForm({ onSubmitted }: { onSubmitted: () => void }) {
  const { register, handleSubmit, setError, formState } = useForm({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: "", email: "", password: "" },
  });
  // gcTime 0: 화면이 바뀐 뒤 비밀번호가 캐시에 남지 않게 한다.
  const mutation = useMutation({ mutationFn: signup, gcTime: 0 });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      mutation.mutate(input, {
        onSuccess: onSubmitted,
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

  const { errors } = formState;

  return (
    <form noValidate className="flex flex-col gap-6" onSubmit={handleFormSubmit}>
      {mutation.isError && !isFieldError(mutation.error, fieldNames) && (
        <FormAlert key={mutation.submittedAt} error={mutation.error} />
      )}
      <TextField
        label="이름"
        help="다른 회원에게 표시됩니다."
        autoComplete="name"
        error={errors.name?.message}
        {...register("name")}
      />
      <TextField
        label="이메일"
        help="로그인할 때 사용합니다."
        type="email"
        autoComplete="username"
        error={errors.email?.message}
        {...register("email")}
      />
      <PasswordField
        label="비밀번호"
        help={NEW_PASSWORD_HELP}
        autoComplete="new-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <SubmitButton
        pending={mutation.isPending}
        label="가입 신청"
        pendingLabel="가입 신청 중…"
      />
    </form>
  );
}
