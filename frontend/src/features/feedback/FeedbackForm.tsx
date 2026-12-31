import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useForm, useWatch } from "react-hook-form";
import { useBlocker } from "react-router";

import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { Choice, FieldGroup } from "../../components/ChoiceGroup";
import { FormAlert } from "../../components/FormAlert";
import { StatusNotice } from "../../components/StatusNotice";
import { SubmitButton } from "../../components/SubmitButton";
import { TextAreaField } from "../../components/TextAreaField";
import { countCharacters } from "../auth/fields";
import { isSignedIn, MemberChangedError } from "../auth/session";
import { describeLostProgram, wasProgramDeleted } from "../programs/program";
import {
  cleanText,
  feedbackKinds,
  kindNames,
  type NewFeedback,
  newFeedbackSchema,
  sendFeedback,
  storeSentFeedback,
  TEXT_LIMIT_LABEL,
  UnconfirmedFeedbackError,
} from "./feedback";
import { LeaveDialog, useKeepInput, useRestoredInput, useUnloadWarning } from "./unsent-input";

const fieldNames = ["kind", "body"] as const;

interface FeedbackFormProps {
  memberId: string;
  programId: string;
  /** 양식을 열고 닫을 때 */
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
}

/** `의견 남기기` 버튼과, 누르면 그 자리에 열리는 양식 (5단계 UX 스펙 5.2) */
export function FeedbackForm({ memberId, programId, onOpenChange, onSent }: FeedbackFormProps) {
  const queryClient = useQueryClient();
  const draft = useRestoredInput<Partial<NewFeedback>>(memberId);
  const [open, setOpen] = useState(draft !== undefined);
  /** 되살린 입력이 아직 양식에 있는지 */
  const [restored, setRestored] = useState(draft !== undefined);
  const [asking, setAsking] = useState(false);
  const formId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);

  const { register, control, handleSubmit, getValues, setError, setFocus, reset, formState } =
    useForm<NewFeedback>({
      resolver: zodResolver(newFeedbackSchema),
      defaultValues: { body: "", ...draft },
    });
  const { errors } = formState;
  const body = useWatch({ control, name: "body" });

  const hasInput = () => open && cleanText(getValues("body")) !== "";
  // 로그인이 끝나 옮길 때는 묻지 않는다. 입력은 아래에서 남긴다.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname &&
      !wasProgramDeleted(nextLocation, programId) &&
      isSignedIn(queryClient) &&
      hasInput(),
  );
  // 보내는 중에 떠나려다 멈춘 이동. 보내져서 양식이 닫혔으면 물을 것이 없으므로 이 화면에 남는다.
  const leaving = open && blocker.state === "blocked";
  useEffect(() => {
    if (!open && blocker.state === "blocked") blocker.reset();
  }, [open, blocker]);
  useUnloadWarning(hasInput);
  useKeepInput(memberId, () => (hasInput() ? getValues() : undefined));
  const reportOpen = useEffectEvent(onOpenChange);
  useEffect(() => reportOpen(open), [open]);

  const mutation = useMutation({
    mutationFn: (values: NewFeedback) => sendFeedback(queryClient, memberId, programId, values),
    onSuccess: (sent) => storeSentFeedback(queryClient, memberId, sent),
  });
  // 다시 그리기 전에 연달아 제출해도 한 번만 보낸다.
  const sending = useRef(false);

  function close() {
    flushSync(() => {
      setAsking(false);
      setOpen(false);
      setRestored(false);
    });
    reset({ body: "" });
    mutation.reset();
  }
  function discard() {
    close();
    toggleRef.current?.focus();
  }
  function cancel() {
    // 이미 보낸 것은 거둘 수 없다.
    if (sending.current) return;
    if (hasInput()) setAsking(true);
    else discard();
  }
  function toggle() {
    if (open) {
      cancel();
      return;
    }
    flushSync(() => setOpen(true));
    setFocus("kind");
  }

  const submit = handleSubmit(
    (values) => {
      sending.current = true;
      mutation.mutate(values, {
        onSuccess: () => {
          close();
          onSent();
        },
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

  const { error } = mutation;
  const unconfirmed = error instanceof UnconfirmedFeedbackError;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? formId : undefined}
          className={buttonClass("secondary")}
          onClick={toggle}
        >
          의견 남기기
        </button>
      </div>
      {open && (
        <form
          id={formId}
          noValidate
          autoComplete="off"
          aria-label="의견 남기기"
          className="flex flex-col gap-5"
          onSubmit={handleFormSubmit}
        >
          {restored && (
            <StatusNotice tone="info">로그인하기 전에 입력하던 내용을 되살렸습니다.</StatusNotice>
          )}
          {error &&
            !(error instanceof MemberChangedError) &&
            !isFieldError(error, fieldNames) && (
              <FormAlert
                key={mutation.submittedAt}
                error={unconfirmed ? error.cause : describeLostProgram(error)}
              >
                {unconfirmed && (
                  <p className="mt-2">
                    이미 보내졌을 수 있습니다. 내가 남긴 의견을 확인한 뒤 다시 보내 주세요.
                  </p>
                )}
              </FormAlert>
            )}
          <FieldGroup legend="종류" required radio error={errors.kind?.message}>
            {feedbackKinds.map((value) => (
              <Choice
                key={value}
                type="radio"
                value={value}
                label={kindNames[value]}
                {...register("kind")}
              />
            ))}
          </FieldGroup>
          <TextAreaField
            label="내용"
            required
            help="이름과 함께 등록자와 관리자에게만 보입니다. 보낸 뒤에는 고칠 수 없습니다. 지우고 다시 쓸 수 있습니다."
            error={errors.body?.message}
            counter={`${countCharacters(cleanText(body)).toLocaleString("ko-KR")} / ${TEXT_LIMIT_LABEL}자`}
            // 보낸 뒤에 고친 글은 보내지지 않는다.
            readOnly={mutation.isPending}
            {...register("body")}
          />
          <div className="flex flex-col gap-3 md:flex-row">
            <SubmitButton pending={mutation.isPending} label="보내기" pendingLabel="보내는 중…" />
            <button
              type="button"
              aria-disabled={mutation.isPending}
              className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
              onClick={cancel}
            >
              취소
            </button>
          </div>
        </form>
      )}
      {(asking || leaving) && (
        <LeaveDialog
          title="보내지 않고 나갈까요?"
          onLeave={() => {
            if (blocker.state === "blocked") blocker.proceed();
            else discard();
          }}
          onStay={() => {
            setAsking(false);
            if (blocker.state === "blocked") blocker.reset();
          }}
        />
      )}
    </div>
  );
}
