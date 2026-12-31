import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef } from "react";
import { useForm } from "react-hook-form";

import { isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { SubmitButton } from "../../components/SubmitButton";
import {
  assertSameMember,
  MemberChangedError,
  recheckMember,
  updateGithubToken,
} from "../auth/session";
import { githubTokenSchema, saveGithubToken } from "./github-token";

const fieldNames = ["token"] as const;

interface GithubTokenFormProps {
  memberId: string;
  /** 이미 등록했으면 교체다. */
  registered: boolean;
  /** 저장소 확인에 쓰는 것을 허용한 상태. 교체해도 유지된다. */
  allowed: boolean;
  /** 새로 제출할 때. 이전 알림을 지운다. */
  onSubmit: () => void;
  onSaved: (kind: "registered" | "replaced") => void;
}

export function GithubTokenForm({
  memberId,
  registered,
  allowed,
  onSubmit,
  onSaved,
}: GithubTokenFormProps) {
  const queryClient = useQueryClient();
  const { register, handleSubmit, setError, reset, getValues, formState } = useForm({
    resolver: zodResolver(githubTokenSchema),
    defaultValues: { token: "" },
  });
  const mutation = useMutation({
    // 토큰을 mutate의 인자로 넘기면 저장한 뒤에도 캐시에 남으므로 보낼 때 양식에서 읽는다.
    mutationFn: async () => {
      const input = githubTokenSchema.parse(getValues());
      await assertSameMember(queryClient, memberId);
      return saveGithubToken(input);
    },
    // 그사이 화면을 떠났어도 등록 상태는 바꾼다.
    onSuccess: (token) => updateGithubToken(queryClient, memberId, token),
    // 응답만 잃고 저장은 됐을 수 있다.
    onError: (error) => {
      if (isOutcomeUnknown(error)) recheckMember(queryClient);
    },
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    () => {
      if (sending.current) return;
      sending.current = true;
      onSubmit();
      mutation.mutate(undefined, {
        onSuccess: () => {
          reset();
          onSaved(registered ? "replaced" : "registered");
        },
        onError: (error) => {
          if (error instanceof MemberChangedError) reset();
          else showFieldErrors(error, fieldNames, setError);
        },
        onSettled: () => {
          sending.current = false;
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

  const action = registered ? "토큰 교체" : "토큰 등록";

  return (
    <form
      noValidate
      autoComplete="off"
      className="flex flex-col gap-6 md:items-start"
      onSubmit={handleFormSubmit}
    >
      {mutation.isError && !isFieldError(mutation.error, fieldNames) && (
        <FormAlert key={mutation.submittedAt} error={mutation.error} />
      )}
      <div className="w-full">
        <PasswordField
          label={registered ? "새 토큰으로 교체" : "GitHub 토큰"}
          valueName="토큰"
          help={`등록하면 다시 볼 수 없습니다.${allowed ? " 허용은 그대로 유지됩니다." : ""}`}
          autoComplete="off"
          error={formState.errors.token?.message}
          {...register("token")}
        />
      </div>
      <SubmitButton
        pending={mutation.isPending}
        label={action}
        pendingLabel={`${action} 중…`}
      />
    </form>
  );
}
