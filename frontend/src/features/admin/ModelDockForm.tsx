import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useForm, useWatch } from "react-hook-form";

import { ApiError, describeError, describeRetryTime } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { Choice, FieldGroup } from "../../components/ChoiceGroup";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { focusFirstError } from "../../components/Field";
import { FormAlert } from "../../components/FormAlert";
import { PasswordField } from "../../components/PasswordField";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { formatDateTime } from "../../datetime";
import { assertSameMember, MemberChangedError } from "../auth/session";
import {
  canUseSavedKey,
  type ConnectionResult,
  erasesKey,
  findTestErrors,
  isConfigured,
  isConnectionEdited,
  isDisconnecting,
  isModelDockEdited,
  type KeyMode,
  modelDockFields,
  modelDockSchema,
  type ModelDockSettings,
  type ModelDockValues,
  rebaseModelDock,
  refreshIntegrations,
  type SavedKey,
  testConnection,
  testFields,
  toModelDockInput,
  toModelDockValues,
  useSaveIntegrations,
} from "./integrations";
import { type FormHandle, SaveNotice, type SaveNoticeKind } from "./SaveNotice";

function describeKey(key: SavedKey): string {
  if (!key.registered) return "";
  const last4 = key.last4 === null ? "" : `끝 4자리 ${key.last4} · `;
  return `등록됨 · ${last4}${formatDateTime(key.updated_at)} 저장`;
}

interface ModelDockFormProps {
  memberId: string;
  /** 저장된 값. 다시 받으면 고치지 않은 입력란만 바꾼다. */
  settings: ModelDockSettings;
  ref: Ref<FormHandle>;
}

export function ModelDockForm({ memberId, settings, ref }: ModelDockFormProps) {
  const queryClient = useQueryClient();
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    setError,
    clearErrors,
    formState: { errors, submitCount },
  } = useForm<ModelDockValues>({
    resolver: zodResolver(modelDockSchema(settings)),
    defaultValues: toModelDockValues(settings),
    // 키 묶음까지 화면 순서로 찾으려고 직접 옮긴다.
    shouldFocusError: false,
  });
  const values = useWatch({ control }) as ModelDockValues;

  const [notice, setNotice] = useState<SaveNoticeKind>();
  const [confirming, setConfirming] = useState(false);
  /** 저장이 아닌 까닭으로 입력란에 오류를 붙인 횟수 */
  const [otherErrors, setOtherErrors] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  /** 주소가 바뀌어 화면이 `새 키 입력`으로 옮겼는지. 사용자가 고른 것과 나눈다. */
  const movedToNewKey = useRef(false);
  /** 기다리는 동안 시험한 값을 고쳤는지 */
  const testOutdated = useRef(false);
  /** 다시 그리기 전에 연달아 눌러도 저장과 시험을 통틀어 한 번만 보낸다. */
  const busy = useRef(false);

  const save = useSaveIntegrations(memberId, "modeldock", () =>
    toModelDockInput(settings, getValues()),
  );
  const test = useMutation({
    // 키가 캐시에 남지 않게 인자로 받지 않는다.
    mutationFn: async () => {
      const tested = getValues();
      await assertSameMember(queryClient, memberId);
      return testConnection(tested);
    },
  });

  useImperativeHandle(ref, () => ({ isDirty: () => isModelDockEdited(settings, getValues()) }));

  function replaceValues(next: ModelDockValues) {
    const current = getValues();
    for (const name of Object.keys(next) as (keyof ModelDockValues)[]) {
      if (next[name] !== current[name]) setValue(name, next[name]);
    }
  }

  // 창으로 돌아오거나 저장 결과를 확인하려고 다시 받은 값
  const shown = useRef(settings);
  useEffect(() => {
    const previous = shown.current;
    if (previous === settings) return;
    shown.current = settings;
    const current = getValues();
    const next = rebaseModelDock(toModelDockValues(previous), settings, current);
    const testedOther =
      next.base_url !== current.base_url ||
      next.model !== current.model ||
      (current.key_mode === "saved" &&
        settings.api_key.updated_at !== previous.api_key.updated_at);
    replaceValues(next);
    if (testedOther) dropTestResult();
  }, [settings]);

  useEffect(() => {
    if (submitCount > 0 || otherErrors > 0) focusFirstError(formRef.current);
  }, [submitCount, otherErrors]);

  function dropTestResult() {
    if (test.isPending) testOutdated.current = true;
    else test.reset();
  }

  function handleConnectionChange(name: (typeof testFields)[number]) {
    clearErrors(name);
    dropTestResult();
  }

  function handleAddressChange(address: string) {
    handleConnectionChange("base_url");
    // 키의 오류는 앞의 주소를 두고 한 말이다.
    clearErrors("api_key");
    if (canUseSavedKey(settings, address)) {
      if (movedToNewKey.current && getValues("api_key") === "") setValue("key_mode", "saved");
      movedToNewKey.current = false;
    } else if (getValues("key_mode") === "saved") {
      setValue("key_mode", "new");
      movedToNewKey.current = true;
    }
  }

  function chooseKey(mode: KeyMode) {
    movedToNewKey.current = false;
    setValue("key_mode", mode);
    handleConnectionChange("api_key");
  }

  const focusSubmit = () =>
    formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();

  function send() {
    if (busy.current) return;
    busy.current = true;
    const sent = getValues();
    save.mutate(undefined, {
      onSuccess: (saved) => {
        // 기다리는 동안 더 고친 입력은 남긴다. 보낸 키는 여기서 지운다.
        flushSync(() => {
          shown.current = saved;
          movedToNewKey.current = false;
          replaceValues(rebaseModelDock(sent, saved, getValues()));
          setNotice("saved");
        });
        // 키 입력란이 사라지며 초점을 잃은 때
        if (document.activeElement === document.body) focusSubmit();
      },
      onError: (error) => {
        showFieldErrors(error, modelDockFields, setError);
        if (isFieldError(error, modelDockFields)) setOtherErrors((count) => count + 1);
        // 다른 관리자가 그사이 키를 등록했을 수 있다. 다시 받아 그 키를 보여 준다.
        if (error instanceof ApiError && error.fields.api_key) refreshIntegrations(queryClient);
      },
      onSettled: () => {
        busy.current = false;
      },
    });
  }

  const submit = handleSubmit(
    () => {
      save.reset();
      const input = getValues();
      if (!isModelDockEdited(settings, input)) setNotice("unchanged");
      else if (erasesKey(settings, input)) setConfirming(true);
      else send();
    },
    () => save.reset(),
  );

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    setNotice(undefined);
    void submit(event);
  }

  function closeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setConfirming(false));
    focusSubmit();
  }

  function runTest() {
    if (busy.current) return;
    setNotice(undefined);
    test.reset();
    clearErrors([...testFields]);
    const problems = findTestErrors(getValues());
    if (Object.keys(problems).length > 0) {
      for (const name of testFields) {
        if (problems[name]) setError(name, { type: "test", message: problems[name] });
      }
      setOtherErrors((count) => count + 1);
      return;
    }
    busy.current = true;
    testOutdated.current = false;
    test.mutate(undefined, {
      onError: (error) => {
        if (testOutdated.current || !isFieldError(error, testFields)) return;
        showFieldErrors(error, testFields, setError);
        setOtherErrors((count) => count + 1);
      },
      onSettled: () => {
        busy.current = false;
      },
    });
  }

  const disconnecting = isDisconnecting(settings, values.base_url);
  const savedKeyUsable = canUseSavedKey(settings, values.base_url);
  const { registered } = settings.api_key;
  const keyError = errors.api_key?.message;
  const showAlert =
    save.isError &&
    !(save.error instanceof MemberChangedError) &&
    // 연결을 해제하는 중이면 키 묶음이 없어 키의 오류를 보여 줄 곳이 없다.
    (!isFieldError(save.error, modelDockFields) || (disconnecting && keyError !== undefined));

  let testStatus = null;
  if (test.isPending) {
    testStatus = <p>ModelDock의 답을 기다리는 중입니다. 30초까지 걸릴 수 있습니다.</p>;
  } else if (test.isSuccess || test.isError) {
    if (testOutdated.current) {
      testStatus = <p>시험하는 동안 입력이 바뀌었습니다. 다시 시험해 주세요.</p>;
    } else if (test.isSuccess) {
      testStatus = <TestResult result={test.data} unsaved={isConnectionEdited(settings, values)} />;
    } else if (
      !(test.error instanceof MemberChangedError) &&
      !isFieldError(test.error, testFields)
    ) {
      testStatus = <TestFailure key={test.submittedAt} error={test.error} />;
    }
  }

  return (
    <>
      {isConfigured(settings) ? (
        <p>설정되어 있습니다. 동작하는지는 연결 시험으로 확인해 주세요.</p>
      ) : (
        <p className="rounded-control border border-warning bg-warning-bg p-4 text-warning">
          아직 설정되지 않았습니다. 자동 정리는 GitHub 기본 정보만 채웁니다.
        </p>
      )}
      <form
        ref={formRef}
        noValidate
        autoComplete="off"
        className="flex flex-col gap-6"
        onChange={() => setNotice(undefined)}
        onSubmit={handleFormSubmit}
      >
        {showAlert && <FormAlert key={save.submittedAt} error={save.error} />}
        <TextField
          label="ModelDock 주소"
          help="예: https://modeldock.example.com. http는 API 키와 저장소 내용이 암호화되지 않고 전송됩니다."
          type="url"
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          error={errors.base_url?.message}
          {...register("base_url", {
            onChange: (event: { target: { value: string } }) =>
              handleAddressChange(event.target.value),
          })}
        />
        <div className="flex flex-col gap-2">
          {/* 글이 바뀔 때 읽히도록 자리는 항상 둔다. */}
          <div role="status" className="text-warning empty:hidden">
            {disconnecting ? (
              <p>
                저장하면 ModelDock 연결이 해제{registered ? "되고 등록된 키도 지워집니다" : "됩니다"}.
              </p>
            ) : (
              registered &&
              !savedKeyUsable && <p>주소를 바꾸려면 API 키를 다시 입력해 주세요.</p>
            )}
          </div>
          {!disconnecting && (
            <FieldGroup
              legend="API 키"
              radio
              error={values.key_mode === "new" ? undefined : keyError}
            >
              {registered && (
                <Choice
                  type="radio"
                  name="key_mode"
                  label="저장된 키 사용"
                  help={describeKey(settings.api_key)}
                  checked={values.key_mode === "saved"}
                  disabled={!savedKeyUsable}
                  onChange={() => chooseKey("saved")}
                />
              )}
              <Choice
                type="radio"
                name="key_mode"
                label="새 키 입력"
                checked={values.key_mode === "new"}
                onChange={() => chooseKey("new")}
              />
              {values.key_mode === "new" && (
                <div className="py-2 pl-4">
                  <PasswordField
                    label="새 API 키"
                    valueName="API 키"
                    help="저장하면 다시 볼 수 없습니다."
                    autoComplete="off"
                    error={keyError}
                    {...register("api_key", {
                      onChange: () => handleConnectionChange("api_key"),
                    })}
                  />
                </div>
              )}
              <Choice
                type="radio"
                name="key_mode"
                label="키 없이 연결"
                help={`ModelDock 서버의 인증이 꺼져 있을 때만 고릅니다.${registered ? " 저장하면 등록된 키가 지워집니다." : ""}`}
                checked={values.key_mode === "none"}
                onChange={() => chooseKey("none")}
              />
            </FieldGroup>
          )}
        </div>
        <TextField
          label="모델 이름"
          help="ModelDock에 등록된 이름을 그대로 적어 주세요."
          autoCapitalize="none"
          spellCheck={false}
          error={errors.model?.message}
          {...register("model", { onChange: () => handleConnectionChange("model") })}
        />
        <TextField
          label="제한 시간(초)"
          help="10~600초. 요청 한 번을 기다리는 시간입니다."
          inputMode="numeric"
          error={errors.timeout_seconds?.message}
          {...register("timeout_seconds")}
        />
        <div className="flex flex-col gap-2">
          <TextField
            label="입력 길이 상한(글자)"
            help="2,000~200,000자. 모델이 한 번에 읽을 수 있는 길이보다 크면 정리에 실패합니다."
            inputMode="numeric"
            error={errors.max_input_chars?.message}
            {...register("max_input_chars")}
          />
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-label">
              상한을 정하는 방법
            </summary>
            <p className="text-muted">
              (요청 하나의 문맥 토큰 − 4,500) × 1.5를 넘지 않게 정해 주세요. 예: 16,384토큰이면 약
              17,000자, 8,192토큰이면 약 5,500자입니다.
            </p>
          </details>
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 md:flex-row">
            <SubmitButton
              subject="ModelDock 연결"
              pending={save.isPending}
              blocked={test.isPending}
              label="저장"
              pendingLabel="저장 중…"
            />
            <button
              type="button"
              aria-disabled={test.isPending || save.isPending}
              className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
              onClick={runTest}
            >
              {test.isPending ? "시험 중…" : "연결 시험"}
            </button>
          </div>
          <div role="status" className="empty:hidden">
            {testStatus}
          </div>
          <SaveNotice kind={notice} />
        </div>
      </form>
      {confirming && (
        <ConfirmDialog
          title="등록된 API 키를 지울까요?"
          description="지운 키는 되살릴 수 없습니다. 다시 쓰려면 새로 입력해야 합니다."
          confirmLabel="지우고 저장"
          onConfirm={() => {
            closeDialog();
            send();
          }}
          onCancel={closeDialog}
        />
      )}
    </>
  );
}

const resultClass = "rounded-control border p-4";
const failureClass = `${resultClass} border-danger bg-danger-bg text-danger`;

function TestResult({ result, unsaved }: { result: ConnectionResult; unsaved: boolean }) {
  if (!result.ok) return <p className={failureClass}>오류: {result.message}</p>;
  // 아주 빠른 답도 0.0초로 보이지 않게 한다.
  const seconds = Math.max(0.1, result.duration_ms / 1000).toFixed(1);
  return (
    <p className={`${resultClass} border-success bg-success-bg text-success`}>
      연결되었습니다. 응답 시간 {seconds}초.{unsaved && " 아직 저장하지 않았습니다."}
    </p>
  );
}

/** 시험을 하지 못했다. 이미 `role="status"` 안이라 초점을 옮기는 `FormAlert`를 쓰지 않는다. */
function TestFailure({ error }: { error: unknown }) {
  // 다시 그려도 시각이 밀리지 않게 한 번만 계산한다.
  const [retryTime] = useState(() => describeRetryTime(error, new Date()));
  const { message, requestId } = describeError(error);
  return (
    <div className={failureClass}>
      <p>
        오류: {message}
        {retryTime && ` ${retryTime}`}
      </p>
      {requestId && (
        <p className="mt-2 text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </p>
      )}
    </div>
  );
}
