import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { FormAlert } from "../../components/FormAlert";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { MemberChangedError, recheckMember } from "../auth/session";
import {
  isLimitsEdited,
  limitFields,
  limitSchema,
  type LimitSettings,
  type LimitValues,
  quotaUnits,
  rebaseLimits,
  toLimitInput,
  toLimitValues,
  useSaveIntegrations,
} from "./integrations";
import { type FormHandle, SaveNotice, type SaveNoticeKind } from "./SaveNotice";

interface LimitsFormProps {
  memberId: string;
  /** 저장된 값. 다시 받으면 고치지 않은 입력란만 바꾼다. */
  settings: LimitSettings;
  ref: Ref<FormHandle>;
}

export function LimitsForm({ memberId, settings, ref }: LimitsFormProps) {
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    formState: { errors },
  } = useForm<LimitValues>({
    resolver: zodResolver(limitSchema),
    defaultValues: toLimitValues(settings),
  });
  const [notice, setNotice] = useState<SaveNoticeKind>();
  /** 다시 그리기 전에 연달아 제출해도 한 번만 보낸다. */
  const sending = useRef(false);
  const save = useSaveIntegrations(memberId, "limits", () =>
    toLimitInput(settings, getValues()),
  );

  useImperativeHandle(ref, () => ({ isDirty: () => isLimitsEdited(settings, getValues()) }));

  function replaceValues(next: LimitValues) {
    setValue("import_daily_limit", next.import_daily_limit);
    setValue("storage_user_quota_bytes", next.storage_user_quota_bytes);
    setValue("unit", next.unit);
  }

  const shown = useRef(settings);
  useEffect(() => {
    const previous = shown.current;
    if (previous === settings) return;
    shown.current = settings;
    replaceValues(rebaseLimits(toLimitValues(previous), settings, getValues()));
  }, [settings]);

  const submit = handleSubmit(
    () => {
      save.reset();
      const sent = getValues();
      if (!isLimitsEdited(settings, sent)) {
        setNotice("unchanged");
        return;
      }
      if (sending.current) return;
      sending.current = true;
      save.mutate(undefined, {
        onSuccess: (saved) => {
          shown.current = saved;
          replaceValues(rebaseLimits(sent, saved, getValues()));
          setNotice("saved");
          // 본인의 남은 용량도 이 한도로 계산한다.
          if (saved.storage_user_quota_bytes !== settings.storage_user_quota_bytes) {
            recheckMember(queryClient);
          }
        },
        onError: (error) => showFieldErrors(error, limitFields, setError),
        onSettled: () => {
          sending.current = false;
        },
      });
    },
    () => save.reset(),
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    setNotice(undefined);
    void submit(event);
  }

  return (
    <form
      noValidate
      autoComplete="off"
      className="flex flex-col gap-6"
      onChange={() => setNotice(undefined)}
      onSubmit={handleFormSubmit}
    >
      {save.isError &&
        !(save.error instanceof MemberChangedError) &&
        !isFieldError(save.error, limitFields) && (
          <FormAlert key={save.submittedAt} error={save.error} />
        )}
      <TextField
        label="하루 자동 정리 횟수"
        help="회원 한 명 기준이며 한국 시간 0시에 다시 시작합니다. 0이면 회원은 자동 정리를 쓸 수 없습니다. 관리자는 제한이 없습니다."
        inputMode="numeric"
        error={errors.import_daily_limit?.message}
        trailing={<span className="self-center">회</span>}
        {...register("import_daily_limit")}
      />
      <TextField
        label="회원별 파일 용량"
        help="100MB부터 1TB(1,024GB)까지. 줄여도 이미 올린 파일은 지워지지 않고, 넘은 회원은 새로 올릴 수만 없습니다."
        inputMode="numeric"
        error={errors.storage_user_quota_bytes?.message}
        trailing={
          <select
            aria-label="용량 단위"
            className="min-h-11 shrink-0 rounded-control border border-line-strong bg-surface px-3 text-input"
            {...register("unit", { deps: ["storage_user_quota_bytes"] })}
          >
            {quotaUnits.map((unit) => (
              <option key={unit}>{unit}</option>
            ))}
          </select>
        }
        {...register("storage_user_quota_bytes")}
      />
      <div className="flex flex-col gap-3">
        <div className="flex flex-col md:flex-row">
          <SubmitButton
            subject="사용 한도"
            pending={save.isPending}
            label="저장"
            pendingLabel="저장 중…"
          />
        </div>
        <SaveNotice kind={notice} />
      </div>
    </form>
  );
}
