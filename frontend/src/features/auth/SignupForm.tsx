import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { ApiError } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { TextField } from "../../components/TextField";
import { signup, signupSchema } from "./signup";

/** 화면에 보이는 순서 */
const fieldNames = ["name", "email", "password"] as const;

/** 입력란에 모두 보여 줄 수 있는 오류인지. 아니면 양식 위 알림에도 보여 준다. */
function isFieldError(error: unknown): error is ApiError {
  if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return false;
  const keys = Object.keys(error.fields);
  return keys.length > 0 && keys.every((key) => fieldNames.some((name) => name === key));
}

export function SignupForm({ onSubmitted }: { onSubmitted: () => void }) {
  const { register, handleSubmit, setError, formState } = useForm({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: "", email: "", password: "" },
  });
  // gcTime 0: 화면이 바뀐 뒤 비밀번호가 캐시에 남지 않게 한다.
  const mutation = useMutation({ mutationFn: signup, gcTime: 0 });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  function showFieldErrors(error: unknown) {
    if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return;
    const failed = fieldNames.filter((name) => error.fields[name]);
    failed.forEach((name, index) =>
      setError(
        name,
        { type: "server", message: error.fields[name] },
        { shouldFocus: index === 0 && isFieldError(error) },
      ),
    );
  }

  const submit = handleSubmit(
    (input) => {
      if (sending.current) return;
      sending.current = true;
      mutation.mutate(input, {
        onSuccess: onSubmitted,
        onError: showFieldErrors,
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
      {mutation.isError && !isFieldError(mutation.error) && (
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
        help="10자 이상. 띄어쓰기도 비밀번호에 포함됩니다."
        autoComplete="new-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <button
        type="submit"
        aria-disabled={mutation.isPending}
        className={`${buttonClass("primary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
      >
        {mutation.isPending ? "가입 신청 중…" : "가입 신청"}
      </button>
      <p role="status" className="sr-only">
        {mutation.isPending && "가입 신청을 보내고 있습니다."}
      </p>
    </form>
  );
}
