import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { type Control, useForm, useWatch } from "react-hook-form";

import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { focusFirstError } from "../../components/Field";
import { FormAlert } from "../../components/FormAlert";
import { MarkdownField } from "../../components/MarkdownField";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import type { FormHandle } from "../admin/SaveNotice";
import { countCharacters } from "../auth/fields";
import { assertSameMember, isCurrentMember, MemberChangedError } from "../auth/session";
import { useKeepInput, useUnloadWarning } from "../feedback/unsent-input";
import { clean, limits } from "../programs/program-form";
import {
  changeVersion,
  type ProgramVersion,
  refreshProgram,
  unnamedVersionSchema,
  updateVersion,
  type VersionChanges,
  versionChanges,
  versionFields,
  versionName,
  versionSchema,
  versionsQuery,
  type VersionValues,
} from "./versions";

/** 상세에는 의견 양식도 있어 남긴 입력을 나눈다. */
export const DRAFT_PART = "version";

/** 로그인이 끝났을 때 남겨 두는 내용. 연 때의 값도 두어 고친 항목만 보낸다. */
export interface VersionDraft {
  base: ProgramVersion;
  values: VersionValues;
}

export const NOTES_HELP =
  "Markdown을 쓸 수 있습니다. HTML과 이미지는 표시되지 않습니다. 문단은 빈 줄로 나눕니다.";

/** 입력할 때마다 양식 전체를 다시 그리지 않게 따로 둔다. */
export function NotesCount({ control }: { control: Control<VersionValues> }) {
  const count = countCharacters(clean(useWatch({ control, name: "notes" })));
  return `${count.toLocaleString("ko-KR")} / ${limits.markdown.toLocaleString("ko-KR")}자`;
}

const describeLostVersion = (error: unknown): unknown =>
  isNotFound(error)
    ? new ApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "삭제되었거나 볼 수 없는 버전입니다.",
      })
    : error;

interface VersionFormProps {
  ref: Ref<FormHandle>;
  memberId: string;
  programId: string;
  /** 연 때의 버전. 그 뒤에 바뀐 값은 쓰지 않는다. */
  version: ProgramVersion;
  /** 되살릴 입력 */
  draft?: VersionValues;
  onSaved: () => void;
  /** 취소했거나 바뀐 것이 없다. */
  onClose: () => void;
  onCancel: () => void;
}

/** 버전 이름과 변경 내용을 그 자리에서 고친다 (6단계 UX 스펙 3.2). */
export function VersionForm({
  ref,
  memberId,
  programId,
  version,
  draft,
  onSaved,
  onClose,
  onCancel,
}: VersionFormProps) {
  const queryClient = useQueryClient();
  const [base] = useState(version);
  const { register, control, handleSubmit, getValues, setError, setFocus, formState } =
    useForm<VersionValues>({
      resolver: zodResolver(base.version === null ? unnamedVersionSchema : versionSchema),
      defaultValues: draft ?? { version: base.version ?? "", notes: base.notes },
      // 미리보기로 숨은 입력란이 다시 보인 뒤에 직접 옮긴다.
      shouldFocusError: false,
    });
  const { errors, submitCount } = formState;
  const [serverErrors, setServerErrors] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (submitCount + serverErrors > 0) focusFirstError(formRef.current);
  }, [submitCount, serverErrors]);

  /** 보냈지만 답을 잃은 항목. 저장됐을 수 있어, 처음 값으로 되돌려도 다시 보낸다. */
  const unconfirmed = useRef<VersionChanges>({});
  const isDirty = () => Object.keys(versionChanges(base, getValues())).length > 0;
  useImperativeHandle(ref, () => ({ isDirty }));
  useUnloadWarning(isDirty);
  useKeepInput(
    memberId,
    (): VersionDraft | undefined => (isDirty() ? { base, values: getValues() } : undefined),
    DRAFT_PART,
  );
  // 화면을 열며 되살렸으면 h1에 둔 초점을 빼앗지 않는다.
  const restored = draft !== undefined;
  useEffect(() => {
    if (!restored) setFocus("version");
  }, [restored, setFocus]);

  // 저장됐을지 모르는 채로 닫으면 화면이 옛 값일 수 있다.
  useEffect(
    () => () => {
      if (Object.keys(unconfirmed.current).length === 0) return;
      void queryClient.invalidateQueries({ queryKey: versionsQuery(programId).queryKey });
      refreshProgram(queryClient, programId);
    },
    [queryClient, programId],
  );

  const mutation = useMutation({
    mutationFn: async (changes: VersionChanges) => {
      await assertSameMember(queryClient, memberId);
      try {
        return await updateVersion(programId, base.id, changes);
      } catch (error) {
        if (isOutcomeUnknown(error)) {
          unconfirmed.current = { ...unconfirmed.current, ...changes };
        }
        throw error;
      }
    },
    onSuccess: (saved, changes) => {
      unconfirmed.current = {};
      if (!isCurrentMember(queryClient, memberId)) return;
      changeVersion(queryClient, programId, saved.id, () => saved);
      // 상세의 버전과 수정 시각도 함께 바뀌었다.
      if (saved.is_current && changes.version !== undefined) refreshProgram(queryClient, programId);
    },
  });
  const { error } = mutation;
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    () => {
      const changes = versionChanges(base, getValues(), unconfirmed.current);
      if (Object.keys(changes).length === 0) {
        onClose();
        return;
      }
      sending.current = true;
      mutation.mutate(changes, {
        onSuccess: onSaved,
        onError: (reason) => {
          if (isFieldError(reason, versionFields)) setServerErrors((count) => count + 1);
          showFieldErrors(reason, versionFields, setError);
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
    <form
      ref={formRef}
      noValidate
      autoComplete="off"
      aria-label={`${versionName(base)} 고치기`}
      className="flex flex-col gap-5"
      onSubmit={handleFormSubmit}
    >
      {error && !(error instanceof MemberChangedError) && !isFieldError(error, versionFields) && (
        <FormAlert key={mutation.submittedAt} error={describeLostVersion(error)} />
      )}
      <TextField
        label="버전"
        required={base.version !== null}
        help={base.is_current ? "이름을 고쳐도 새 버전이 생기지 않습니다." : undefined}
        error={errors.version?.message}
        // 보낸 뒤에 고친 글은 저장되지 않는다.
        readOnly={mutation.isPending}
        {...register("version")}
      />
      <MarkdownField
        label="변경 내용"
        help={NOTES_HELP}
        rows={8}
        readValue={() => clean(getValues("notes"))}
        attempts={submitCount + serverErrors}
        error={errors.notes?.message}
        counter={<NotesCount control={control} />}
        readOnly={mutation.isPending}
        {...register("notes")}
      />
      <div className="flex flex-col gap-3 md:flex-row">
        <SubmitButton pending={mutation.isPending} label="저장" pendingLabel="저장 중…" />
        <button
          type="button"
          aria-disabled={mutation.isPending}
          className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
          onClick={() => {
            if (!sending.current) onCancel();
          }}
        >
          취소
        </button>
      </div>
    </form>
  );
}
