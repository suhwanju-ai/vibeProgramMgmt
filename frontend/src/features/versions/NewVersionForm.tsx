import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useForm, useWatch } from "react-hook-form";
import { Link, useBlocker, useLocation, useNavigate } from "react-router";

import { ApiError } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { focusFirstError } from "../../components/Field";
import { FormAlert } from "../../components/FormAlert";
import { MarkdownField } from "../../components/MarkdownField";
import { PageHeader } from "../../components/PageHeader";
import { PageHeading } from "../../components/PageHeading";
import { StatusNotice } from "../../components/StatusNotice";
import { SubmitButton } from "../../components/SubmitButton";
import { TextField } from "../../components/TextField";
import { setPageNotice, usePageNotice } from "../../page-notice";
import { isSignedIn, type Me, MemberChangedError, recheckMember } from "../auth/session";
import { useKeepInput, useRestoredInput, useUnloadWarning } from "../feedback/unsent-input";
import { FilePicker } from "../programs/FilePicker";
import { checkFiles, formatBytes, type PickedFile } from "../programs/file-rules";
import { type FormLoss, FormLeaveDialog } from "../programs/FormLeaveDialog";
import {
  describeLostProgram,
  type Program,
  type RemovedVersion,
  storeSavedProgram,
  visibilityNames,
} from "../programs/program";
import { clean } from "../programs/program-form";
import { makePicks, useProgramFiles } from "../programs/program-files";
import { StorageUsage } from "../programs/StorageUsage";
import { UploadStep, type UploadStepTexts } from "../programs/UploadStep";
import { NOTES_HELP, NotesCount } from "./VersionForm";
import {
  describeRemoval,
  dropVersions,
  isFirstRecord,
  readVersionState,
  ReleaseConflictError,
  releaseVersion,
  versionFields,
  versionSchema,
  type VersionValues,
  wasFirstRecord,
} from "./versions";

/** 로그인이 끝났을 때 남겨 두는 내용. 파일은 남기지 않는다. */
interface Draft {
  values: VersionValues;
  /** 골랐지만 올리지 못한 파일이 있었는지 */
  filesLost: boolean;
}

/** 만든 뒤 파일을 올리다 로그인이 끝났을 때 남겨 두는 내용 */
export interface ReleasedDraft {
  /** 이미 끝난 일 */
  released: string;
  filesLost: boolean;
}

/** 만들고 난 뒤의 문구. 첫 기록은 새 버전이 아니다. */
interface Release {
  program: Program;
  kept: string;
  texts: UploadStepTexts;
}

function describeRelease(program: Program, first: boolean, version: string): Release {
  const kept = first ? "변경 내용은 기록되었습니다." : `${version} 버전은 만들어졌습니다.`;
  const did = first
    ? { alone: "변경 내용을 기록했습니다.", with: "변경 내용을 기록하고" }
    : { alone: `${version} 버전을 만들었습니다.`, with: `${version} 버전을 만들고` };
  return {
    program,
    kept,
    texts: {
      title: first ? "변경 내용을 기록했습니다" : "새 버전을 만들었습니다",
      kept,
      done: (count) => (count > 0 ? `${did.with} 파일 ${count}개를 올렸습니다.` : did.alone),
    },
  };
}

const conflictError = new ApiError({
  status: 409,
  code: "EDIT_CONFLICT",
  message: "그사이 프로그램이 바뀌었습니다. 아래 안내를 확인한 뒤 다시 눌러 주세요.",
});

const infoClass = "rounded-control border border-info bg-info-bg p-4 text-info";
const Info = ({ children }: { children: ReactNode }) => <p className={infoClass}>{children}</p>;

interface NewVersionFormProps {
  me: Me;
  /** 화면을 열 때의 프로그램 */
  program: Program;
}

/** 새 버전 화면 (6단계 UX 스펙 3.3) */
export function NewVersionForm({ me, program }: NewVersionFormProps) {
  const memberId = me.id;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  /** 안내와 충돌 확인의 기준. 충돌했을 때만 최신 내용으로 바꾼다. */
  const [base, setBase] = useState(program);
  const [initialVersion] = useState(() => readVersionState(location.state));
  const draft = useRestoredInput<Draft>(memberId);
  const pageNotice = usePageNotice();
  const notice = draft
    ? `로그인하기 전에 입력하던 내용을 되살렸습니다.${draft.filesLost ? " 파일은 다시 골라 주세요." : ""}`
    : pageNotice?.message;

  const { register, control, handleSubmit, getValues, setError, formState } =
    useForm<VersionValues>({
      resolver: zodResolver(versionSchema),
      defaultValues: draft?.values ?? { version: initialVersion, notes: "" },
      // 미리보기로 숨은 입력란이 다시 보인 뒤에 직접 옮긴다.
      shouldFocusError: false,
    });
  const { errors, submitCount } = formState;
  const [serverErrors, setServerErrors] = useState(0);
  const [picks, setPicks] = useState<PickedFile[]>([]);
  const [asked, setAsked] = useState<{ removed: RemovedVersion; values: VersionValues }>();
  const [release, setRelease] = useState<Release>();
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (submitCount + serverErrors > 0) focusFirstError(formRef.current);
  }, [submitCount, serverErrors]);

  const first = isFirstRecord(base, useWatch({ control, name: "version" }));
  const removed = first ? null : base.next_removed_version;
  const isWebsite = base.type === "website";

  // 만들면 비는 만큼 더 받는다. 만든 뒤 회원 정보를 다시 받으면 서버의 값에 이미 빠져 있다.
  const [usedBefore, setUsedBefore] = useState<number>();
  const isFreed = usedBefore !== undefined && usedBefore !== me.storage.used_bytes;
  const storage =
    removed && !isFreed
      ? { ...me.storage, used_bytes: Math.max(0, me.storage.used_bytes - removed.size) }
      : me.storage;
  const fileControl = useProgramFiles({ memberId, storage, program: undefined });

  const problems = checkFiles(picks, {
    storage,
    isOwner: base.is_owner,
    // 새 버전의 파일은 0개부터 센다.
    files: { icon: null, screenshots: [], installers: first ? base.installers : [] },
  });
  const checkedPicks = picks.map((pick, index) => ({ ...pick, problem: problems[index] }));
  /** 응답을 기다리는 동안 바꾼 것까지 담도록 만들어진 순간의 것을 읽는다. */
  const picksToUpload = useRef<PickedFile[]>([]);
  useLayoutEffect(() => {
    picksToUpload.current = isWebsite ? [] : checkedPicks.filter(({ problem }) => !problem);
  });

  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. 만든 뒤에는 옮길 때까지 풀지 않는다. */
  const sending = useRef(false);
  const released = useRef(false);
  const hasInput = () => {
    if (released.current) return false;
    const { version, notes } = getValues();
    return clean(version) !== clean(initialVersion) || clean(notes) !== "" || picks.length > 0;
  };
  const leaveLoses = useRef<FormLoss>({ uploads: false, input: false });
  // 로그인이 끝나 옮길 때는 묻지 않는다. 입력은 아래에서 남긴다.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (currentLocation.pathname === nextLocation.pathname) return false;
    if (!isSignedIn(queryClient)) return false;
    const loses = { uploads: fileControl.isUploading(), input: hasInput() };
    leaveLoses.current = loses;
    return loses.uploads || loses.input;
  });
  useUnloadWarning(() => fileControl.isUploading() || hasInput());
  useKeepInput(memberId, (): Draft | ReleasedDraft | undefined => {
    if (release) {
      // 양식을 다시 열면 두 번 만들게 되므로 파일의 결과와 관계없이 남긴다.
      return {
        released: release.kept,
        filesLost: fileControl.uploads.some(({ state }) => state.status !== "done"),
      };
    }
    // 다시 정리에서 받은 이름은 돌아올 때 이동 정보가 사라지므로 고치지 않았어도 남긴다.
    if (!hasInput() && initialVersion === "") return undefined;
    return { values: getValues(), filesLost: picks.length > 0 };
  });

  const mutation = useMutation({
    mutationFn: (values: VersionValues) => releaseVersion(queryClient, memberId, base, values),
    onSuccess: (result) => {
      storeSavedProgram(queryClient, memberId, result);
      dropVersions(queryClient, memberId, base.id);
    },
  });
  const { error } = mutation;
  const pending = mutation.isPending || mutation.isSuccess;

  function send(values: VersionValues) {
    if (sending.current) return;
    sending.current = true;
    mutation.mutate(values, {
      onSuccess: (result) => {
        released.current = true;
        const done = describeRelease(result, wasFirstRecord(base, result), values.version);
        if (removed) {
          setUsedBefore(me.storage.used_bytes);
          recheckMember(queryClient);
        }
        if (picksToUpload.current.length > 0) {
          setRelease(done);
          fileControl.start(result, picksToUpload.current);
          return;
        }
        setPageNotice(queryClient, { memberId, message: done.texts.done(0) });
        void navigate(`/programs/${result.id}`, { replace: true });
      },
      onError: (reason) => {
        sending.current = false;
        if (reason instanceof ReleaseConflictError && reason.latest) setBase(reason.latest);
        if (isFieldError(reason, versionFields)) setServerErrors((count) => count + 1);
        showFieldErrors(reason, versionFields, setError);
      },
    });
  }

  const submit = handleSubmit(
    (values) => {
      // 지운 파일은 되돌릴 수 없으므로 한 번 더 묻는다.
      if (removed) setAsked({ removed, values });
      else send(values);
    },
    () => mutation.reset(),
  );
  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sending.current) void submit(event);
  }
  function closeQuestion() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setAsked(undefined));
    formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }

  const leaveDialog = blocker.state === "blocked" && (
    <FormLeaveDialog
      loses={leaveLoses.current}
      onLeave={() => {
        fileControl.stopAll();
        blocker.proceed();
      }}
      onStay={() => blocker.reset()}
    />
  );

  if (release) {
    return (
      <>
        <UploadStep
          texts={release.texts}
          memberId={memberId}
          program={release.program}
          control={fileControl}
          paused={blocker.state !== "unblocked"}
        />
        {leaveDialog}
      </>
    );
  }

  const current = base.version === null ? "지금 버전" : `지금 버전 ${base.version}`;
  const conflict = error instanceof ReleaseConflictError ? error : undefined;

  return (
    <div className="flex max-w-settings flex-col gap-6">
      <PageHeader eyebrow="NEW VERSION" description={<bdi>{base.name}</bdi>}>
        <PageHeading screenName="새 버전">새 버전</PageHeading>
      </PageHeader>
      {notice && <StatusNotice tone="info">{notice}</StatusNotice>}
      <form
        ref={formRef}
        noValidate
        autoComplete="off"
        className="flex flex-col gap-6"
        onSubmit={handleFormSubmit}
      >
        {error &&
          !(error instanceof MemberChangedError) &&
          !isFieldError(error, versionFields) && (
            <FormAlert
              key={mutation.submittedAt}
              error={
                conflict
                  ? conflict.latest
                    ? conflictError
                    : conflict.cause
                  : describeLostProgram(error)
              }
            >
              {conflict && !conflict.latest && (
                <p className="mt-2">
                  최신 내용을 불러오지 못했습니다. 입력한 내용은 그대로 있습니다. 다시 눌러
                  주세요.
                </p>
              )}
            </FormAlert>
          )}
        {/* 이름을 입력하다 바뀔 때만 읽는다. 처음부터 있는 안내에는 역할을 주지 않는다. */}
        <div role="status" className="empty:hidden">
          {first && (
            <Info>
              {current}의 변경 내용으로 기록합니다. 설치 파일은 지금 버전에 그대로 남습니다.
            </Info>
          )}
        </div>
        {!first && base.installers.length > 0 && (
          <Info>
            {current}의 설치 파일 {base.installers.length}개는 이전 버전으로 보관됩니다.
          </Info>
        )}
        {removed && (
          <p className="rounded-control border border-warning bg-warning-bg p-4 text-warning">
            만들면 {describeRemoval(removed)}가 지워집니다. 최근 5개 버전의 파일만 보관합니다. 변경
            내용은 남습니다.
          </p>
        )}
        <TextField
          label="버전"
          required
          help="예: 1.3.0"
          error={errors.version?.message}
          // 보낸 뒤에 고친 글은 저장되지 않는다.
          readOnly={pending}
          {...register("version")}
        />
        <MarkdownField
          label="변경 내용"
          help={`${NOTES_HELP} 이 프로그램을 볼 수 있는 사람(${visibilityNames[base.visibility]})이 이전 버전의 변경 내용과 파일도 볼 수 있습니다.`}
          rows={8}
          readValue={() => clean(getValues("notes"))}
          attempts={submitCount + serverErrors}
          error={errors.notes?.message}
          counter={<NotesCount control={control} />}
          readOnly={pending}
          {...register("notes")}
        />
        {isWebsite ? (
          <p className="text-muted">웹사이트는 변경 내용만 남습니다.</p>
        ) : (
          <FilePicker
            only="installer"
            description="나중에 수정 화면에서 올릴 수도 있습니다."
            storage={storage}
            picks={checkedPicks}
            allowsInstallers
            onPick={(kind, files) => setPicks((list) => [...list, ...makePicks(kind, files)])}
            onRemove={(key) => setPicks((list) => list.filter((pick) => pick.key !== key))}
          >
            {base.is_owner && (
              <div className="flex flex-col gap-2">
                <StorageUsage storage={me.storage} />
                {removed && (
                  <p className="text-caption">만들면 {formatBytes(removed.size)}가 비워집니다.</p>
                )}
              </div>
            )}
          </FilePicker>
        )}
        <div className="flex flex-col gap-3 md:flex-row">
          <SubmitButton
            pending={pending}
            label={first ? "변경 내용 기록" : "새 버전 만들기"}
            pendingLabel={first ? "기록하는 중…" : "만드는 중…"}
          />
          <Link to={`/programs/${base.id}`} replace className={buttonClass("secondary")}>
            취소
          </Link>
        </div>
      </form>
      {asked && (
        <ConfirmDialog
          title="이전 파일을 지우고 새 버전을 만들까요?"
          description={`${describeRemoval(asked.removed)}가 지워지며 되돌릴 수 없습니다.`}
          confirmLabel="지우고 만들기"
          onConfirm={() => {
            closeQuestion();
            send(asked.values);
          }}
          onCancel={closeQuestion}
        />
      )}
      {leaveDialog}
    </div>
  );
}
