import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { isNotFound } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { FormAlert } from "../../components/FormAlert";
import { SelectField } from "../../components/SelectField";
import { SubmitButton } from "../../components/SubmitButton";
import { TextAreaField } from "../../components/TextAreaField";
import type { FormHandle } from "../admin/SaveNotice";
import { countCharacters } from "../auth/fields";
import { MemberChangedError } from "../auth/session";
import {
  changesFor,
  cleanText,
  type Feedback,
  type FeedbackChanges,
  feedbackStatuses,
  feedbackStatusNames,
  refreshFeedback,
  respondToFeedback,
  responseSchema,
  storeResponse,
  TEXT_LIMIT_LABEL,
} from "./feedback";
import { useKeepInput, useUnloadWarning } from "./unsent-input";

/** 로그인이 끝났을 때 남겨 두는 내용. 그사이 남이 바꾼 항목을 되돌리지 않게 고친 것만 둔다. */
export interface ReplyDraft {
  id: string;
  changes: FeedbackChanges;
}

const fieldNames = ["status", "reply"] as const;

interface ReplyFormProps {
  ref: Ref<FormHandle>;
  memberId: string;
  feedback: Feedback;
  /** 되살릴 입력. 있으면 초점을 옮기지 않는다. */
  draft?: FeedbackChanges;
  onSaved: (changed: Feedback) => void;
  /** 의견이 없거나 볼 수 없게 됐다. */
  onGone: () => void;
  /** 취소했거나 바뀐 것이 없다. */
  onClose: () => void;
  onCancel: () => void;
}

/** 답변과 상태를 한 번에 저장한다 (5단계 UX 스펙 6.4). */
export function ReplyForm({
  ref,
  memberId,
  feedback,
  draft,
  onSaved,
  onGone,
  onClose,
  onCancel,
}: ReplyFormProps) {
  const queryClient = useQueryClient();
  /** 연 때의 값. 달라진 항목만 보낸다. */
  const [base] = useState(feedback);
  const { register, control, handleSubmit, getValues, setError, setFocus, formState } = useForm({
    resolver: zodResolver(responseSchema),
    defaultValues: {
      status: draft?.status ?? base.status,
      reply: (draft?.reply === undefined ? base.reply : draft.reply) ?? "",
    },
  });
  const { errors } = formState;
  const reply = useWatch({ control, name: "reply" });

  /** 보냈지만 답을 잃은 항목. 저장됐을 수 있어, 처음 값으로 되돌려도 다시 보낸다. */
  const unconfirmed = useRef<FeedbackChanges>({});
  const readChanges = () => changesFor(base, getValues(), unconfirmed.current);
  const hasChanges = () => Object.keys(readChanges()).length > 0;
  /** 떠나면 잃는 입력이 있는지. 되돌린 항목은 잃을 것이 없다. */
  const isDirty = () => Object.keys(changesFor(base, getValues())).length > 0;
  useImperativeHandle(ref, () => ({ isDirty }));
  useUnloadWarning(isDirty);
  useKeepInput(memberId, (): ReplyDraft | undefined =>
    hasChanges() ? { id: base.id, changes: readChanges() } : undefined,
  );

  // 저장됐을지 모르는 채로 닫으면 카드가 옛 값일 수 있다. 열려 있는 동안 부르면 쓰던 카드가 사라질 수 있다.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      if (Object.keys(unconfirmed.current).length > 0) refreshFeedback(queryClient);
    };
  }, [queryClient]);

  const restored = draft !== undefined;
  useEffect(() => {
    if (!restored) setFocus("status");
  }, [restored, setFocus]);

  const mutation = useMutation({
    mutationFn: (changes: FeedbackChanges) =>
      respondToFeedback(queryClient, memberId, base.id, changes, () => {
        unconfirmed.current = { ...unconfirmed.current, ...changes };
        // 답을 기다리는 동안 양식을 떠났다.
        if (closed.current) refreshFeedback(queryClient);
      }),
    onSuccess: (changed) => storeResponse(queryClient, memberId, changed),
    onError: (error) => {
      if (isNotFound(error)) refreshFeedback(queryClient);
    },
  });
  const { error } = mutation;
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  const submit = handleSubmit(
    () => {
      if (!hasChanges()) {
        onClose();
        return;
      }
      sending.current = true;
      mutation.mutate(readChanges(), {
        onSuccess: onSaved,
        onError: (reason) => {
          if (isNotFound(reason)) onGone();
          else showFieldErrors(reason, fieldNames, setError);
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
      noValidate
      autoComplete="off"
      className="flex flex-col gap-5 border-t border-line pt-4"
      onSubmit={handleFormSubmit}
    >
      {error &&
        !isNotFound(error) &&
        !(error instanceof MemberChangedError) &&
        !isFieldError(error, fieldNames) && <FormAlert key={mutation.submittedAt} error={error} />}
      <div className="md:w-56">
        <SelectField label="상태" error={errors.status?.message} {...register("status")}>
          {feedbackStatuses.map((value) => (
            <option key={value} value={value}>
              {feedbackStatusNames[value]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextAreaField
        label="답변"
        help="작성자와 관리자에게도 보입니다. 비우고 저장하면 답변이 지워집니다. 답변을 써도 상태는 저절로 바뀌지 않습니다."
        error={errors.reply?.message}
        counter={`${countCharacters(cleanText(reply)).toLocaleString("ko-KR")} / ${TEXT_LIMIT_LABEL}자`}
        // 보낸 뒤에 고친 글은 저장되지 않는다.
        readOnly={mutation.isPending}
        {...register("reply")}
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
