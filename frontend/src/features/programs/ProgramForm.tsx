import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Control, Controller, type FieldPath, useForm, useWatch } from "react-hook-form";
import { Link, useBlocker, useLocation, useNavigate } from "react-router";

import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import { buttonClass, textLinkClass } from "../../components/button-class";
import { Choice, FieldGroup } from "../../components/ChoiceGroup";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { focusFirstError } from "../../components/Field";
import { FormAlert } from "../../components/FormAlert";
import { MarkdownField } from "../../components/MarkdownField";
import { PageHeader } from "../../components/PageHeader";
import { PageHeading } from "../../components/PageHeading";
import { Panel } from "../../components/Panel";
import { SelectField } from "../../components/SelectField";
import { StatusNotice } from "../../components/StatusNotice";
import { SubmitButton } from "../../components/SubmitButton";
import { TextAreaField } from "../../components/TextAreaField";
import { TextField } from "../../components/TextField";
import { setPageNotice, usePageNotice } from "../../page-notice";
import { countCharacters } from "../auth/fields";
import { dropFormDraft, getFormDraft, keepFormDraft } from "../auth/form-draft";
import {
  assertSameMember,
  isSessionLost,
  isSignedIn,
  MemberChangedError,
  type Storage,
} from "../auth/session";
import { refreshAlerts } from "../checks/alerts";
import { ImportPanel, ImportStatusLine } from "../imports/ImportPanel";
import { KeepFocusInPlace } from "../imports/KeepFocusInPlace";
import { ReadmePanel, ReadmeStatusLine } from "../imports/ReadmePanel";
import { type ImportedDraft, useImport } from "../imports/use-import";
import { categoriesQuery } from "./category";
import { CategorySelect } from "./CategorySelect";
import { ConflictAlert } from "./ConflictAlert";
import { DuplicateAlert } from "./DuplicateAlert";
import { checkFiles, formatBytes, type PickedFile } from "./file-rules";
import { type FormLoss, FormLeaveDialog } from "./FormLeaveDialog";
import { FormChecklist } from "./FormChecklist";
import { FileManager } from "./FileManager";
import { FilePicker } from "./FilePicker";
import { ItemsField } from "./ItemsField";
import {
  createProgram,
  DELETE_INSTALLERS_FIRST,
  describeLostProgram,
  fetchProgram,
  type FileKind,
  findDuplicates,
  needsPrivateSourceConfirm,
  operatingSystems,
  osNames,
  type Program,
  programStatuses,
  programTypes,
  type ProgramType,
  statusNames,
  storeNames,
  storeSavedProgram,
  stores,
  typeNames,
  updateProgram,
  versionHistoryState,
  visibilities,
  type Visibility,
  visibilityNames,
} from "./program";
import { makePicks, useProgramFiles } from "./program-files";
import {
  affectedKeys,
  changesFor,
  clean,
  cleanValues,
  type FieldKey,
  fieldListWithParticle,
  fieldsOf,
  findDroppedFields,
  inputFor,
  isAlreadySaved,
  isEdited,
  keepLaterEdits,
  limits,
  type ProgramFormContext,
  type ProgramFormValues,
  programResolver,
  rebaseValues,
  toFormValues,
} from "./program-form";
import { UploadStep } from "./UploadStep";

const typeHelp: Record<ProgramType, string> = {
  website: "주소로 접속해 쓰는 서비스",
  local: "PC에 설치하거나 내려받아 쓰는 프로그램",
  app: "휴대폰이나 태블릿에서 쓰는 앱",
};
const visibilityHelp: Record<Visibility, string> = {
  private: "등록한 회원과 관리자만 볼 수 있습니다.",
  members: "로그인한 회원이 볼 수 있습니다.",
  public: "로그인하지 않은 사람도 볼 수 있습니다. 등록자 이름도 함께 보입니다.",
};
const typePanelTitles: Record<ProgramType, string> = {
  website: "접속 주소",
  local: "설치와 실행",
  app: "앱 받기",
};
const MARKDOWN_HELP =
  "Markdown을 쓸 수 있습니다. HTML과 이미지는 표시되지 않습니다. 문단은 빈 줄로 나눕니다.";
const urlInput = {
  type: "url",
  inputMode: "url",
  autoCapitalize: "none",
  spellCheck: false,
} as const;

/** 로그인이 끝났을 때 남겨 두는 내용. 기준값도 함께 두어 돌아온 뒤에도 충돌을 놓치지 않는다. */
interface Draft {
  values: ProgramFormValues;
  base: Program | undefined;
  unsettled: FieldKey[];
  /** 골랐지만 올리지 못한 파일이 있었는지. 파일은 남기지 않는다. */
  filesLost: boolean;
  imported: ImportedDraft;
}

/** 등록한 뒤 파일을 올리다 로그인이 끝났을 때 남겨 두는 내용 */
export interface CreatedDraft {
  createdId: string;
  /** 올리지 못한 파일이 있었는지 */
  filesLost: boolean;
}

/** `EDIT_CONFLICT`. 최신 내용을 받지 못했으면 `latest`가 없다. */
class ConflictError extends Error {
  readonly latest: Program | undefined;
  constructor(latest: Program | undefined, cause: unknown) {
    super("EDIT_CONFLICT", { cause });
    this.latest = latest;
  }
}

interface SaveRequest {
  values: ProgramFormValues;
  /** `values`의 GitHub 주소가 겹쳐도 된다고 회원이 확인했는지 */
  confirmed: boolean;
  /** 이 값과 작업으로 비공개 저장소의 내용이 공개됨을 회원이 확인했는지 */
  privateConfirmed: boolean;
  /** 양식을 채운 초안의 작업 */
  importJobId: string | undefined;
}

/** 입력할 때마다 양식 전체를 다시 그리지 않게 따로 둔다. */
function CharacterCount({
  control,
  name,
  limit,
}: {
  control: Control<ProgramFormValues>;
  name: "summary" | "description" | "usage_guide" | "install_guide";
  limit: number;
}) {
  const count = countCharacters(useWatch({ control, name }).trim());
  return `${count.toLocaleString("ko-KR")} / ${limit.toLocaleString("ko-KR")}자`;
}

interface ProgramFormProps {
  memberId: string;
  storage: Storage;
  /** 있으면 수정이다. 양식을 연 뒤에 바뀐 값은 쓰지 않는다. */
  program?: Program;
}

/** 등록과 수정이 함께 쓰는 화면 */
export function ProgramForm({ memberId, storage, program }: ProgramFormProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [path] = useState(location.pathname);

  const [draft] = useState(() => getFormDraft<Draft>(queryClient, memberId, path));
  const [base, setBase] = useState(draft ? draft.base : program);
  /** 수정을 보냈지만 저장됐는지 모르는 항목. 최신 내용을 기준값으로 삼을 때까지 다시 보낸다. */
  const [unsettled, setUnsettled] = useState(draft?.unsettled ?? []);
  const pageNotice = usePageNotice();
  const [notice, setNotice] = useState(
    draft
      ? `로그인하기 전에 입력하던 내용을 되살렸습니다.${draft.filesLost ? " 파일은 다시 골라 주세요." : ""}`
      : pageNotice?.message,
  );
  const [unchanged, setUnchanged] = useState(false);
  /** 종류를 바꾸면 지워지는 값이 있어 묻는 중. 그 앞에서 확인한 GitHub 주소를 들고 있는다. */
  const [typeQuestion, setTypeQuestion] = useState<{ confirmedUrl?: string }>();
  /** 비공개 저장소의 내용이 공개되어 묻는 중. 확인하면 이 요청을 그대로 다시 보낸다 (UX 스펙 6장). */
  const [privateQuestion, setPrivateQuestion] = useState<SaveRequest>();
  const [serverErrors, setServerErrors] = useState(0);

  // 되살린 기준값은 옛것일 수 있으므로 파일은 방금 받은 내용으로 시작한다.
  const fileControl = useProgramFiles({ memberId, storage, program });
  /** 등록하기 전에 고른 파일 */
  const [picks, setPicks] = useState<PickedFile[]>([]);
  /** 방금 등록했고 파일을 올리는 중인 프로그램 */
  const [created, setCreated] = useState<Program>();

  const form = useForm<ProgramFormValues, ProgramFormContext>({
    resolver: programResolver,
    context: {
      requiresVersion: base !== undefined && base.version_count > 0 && base.version !== null,
    },
    defaultValues: draft?.values ?? toFormValues(base),
    // 묶음과 항목 입력까지 화면 순서로 찾으려고 직접 옮긴다.
    shouldFocusError: false,
  });
  const {
    control,
    register,
    handleSubmit,
    setError,
    setFocus,
    clearErrors,
    getValues,
    setValue,
    reset,
  } = form;
  const { errors, submitCount } = form.formState;
  const type = useWatch({ control, name: "type" });
  const supportedOs = useWatch({ control, name: "supported_os" });
  const visibility = useWatch({ control, name: "visibility" });

  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const filesHeadingRef = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const duplicateRef = useRef<HTMLDivElement>(null);
  /** 다시 그리기 전에 연달아 제출해도 한 번만 보낸다. 저장한 뒤에는 옮길 때까지 풀지 않는다. */
  const sending = useRef(false);
  /** 저장해서 떠나는 중이면 묻거나 남기지 않는다. */
  const saved = useRef(false);
  /** 저장 요청이 실제로 나갔는지. 그 앞의 회원 확인에서 실패한 것과 나눈다. */
  const requested = useRef(false);
  /** 응답을 기다리는 수정이 바꿀 항목. 기다리는 중에 화면을 떠나도 남긴다. */
  const inFlight = useRef<FieldKey[]>([]);
  /** 화면을 옮기려다 막힌 순간에 잃을 것. 묻는 동안 올리기가 끝나도 물은 글을 그대로 둔다. */
  const leaveLoses = useRef<FormLoss>({ uploads: false, input: false });

  const mutation = useMutation({
    mutationFn: async (request: SaveRequest): Promise<Program> => {
      const { values, confirmed, privateConfirmed, importJobId } = request;
      requested.current = false;
      await assertSameMember(queryClient, memberId);
      requested.current = true;
      const options = {
        ...(confirmed && { confirm_duplicate: true as const }),
        ...(privateConfirmed && { confirm_private_source: true as const }),
        ...(importJobId && { import_job_id: importJobId }),
      };
      if (!base) return createProgram({ ...inputFor(values), ...options });
      const changes = changesFor(base, values, unsettled);
      const affected = affectedKeys(base, values, changes);
      inFlight.current = affected;
      try {
        return await updateProgram(base.id, {
          ...changes,
          ...options,
          expected_updated_at: base.updated_at,
        });
      } catch (error) {
        inFlight.current = [];
        if (isOutcomeUnknown(error)) setUnsettled((keys) => [...new Set([...keys, ...affected])]);
        if (!(error instanceof ApiError) || error.code !== "EDIT_CONFLICT") throw error;
        let latest: Program;
        try {
          latest = await fetchProgram(queryClient, base.id);
        } catch (reason) {
          if (isNotFound(reason)) throw reason;
          throw new ConflictError(undefined, error);
        }
        // 앞선 저장이 됐는데 응답만 잃은 것이다.
        if (isAlreadySaved(latest, values)) return latest;
        throw new ConflictError(latest, error);
      }
    },
    onSuccess: (result) => {
      storeSavedProgram(queryClient, memberId, result);
      // 주소나 상태가 바뀌면 확인할 일의 수도 달라진다.
      refreshAlerts(queryClient);
    },
  });
  const conflict =
    mutation.error instanceof ConflictError && mutation.error.latest && base
      ? { base, latest: mutation.error.latest, values: mutation.variables!.values, unsettled }
      : undefined;
  const duplicates = findDuplicates(mutation.error);
  const pending = mutation.isPending || mutation.isSuccess;

  const importer = useImport({
    memberId,
    form,
    enabled: !base,
    // 묻는 동안 초안이 채워지면 물은 내용과 달라진다.
    paused: pending || privateQuestion !== undefined,
    restored: draft?.imported,
    // 앞의 안내는 자동 정리가 바꾸기 전 주소의 것이다.
    onFilled: () => {
      if (duplicates) mutation.reset();
    },
  });
  const { isAutoFilled } = importer;

  const hasUnsavedInput = () =>
    !saved.current &&
    (unsettled.length > 0 ||
      picks.length > 0 ||
      inFlight.current.length > 0 ||
      isEdited(toFormValues(base), getValues()));

  // 로그인이 끝나 옮길 때는 묻지 않는다. 입력은 아래에서 남긴다.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => {
      if (currentLocation.pathname === nextLocation.pathname) return false;
      if (!isSignedIn(queryClient)) return false;
      const loses = { uploads: fileControl.isUploading(), input: hasUnsavedInput() };
      leaveLoses.current = loses;
      return loses.uploads || loses.input;
    },
  );

  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (fileControl.isUploading() || hasUnsavedInput()) event.preventDefault();
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  });

  // 되살린 내용은 한 번만 쓴다.
  useEffect(() => {
    if (draft) dropFormDraft(queryClient);
  }, [draft, queryClient]);

  const keepInput = useRef(() => {});
  useLayoutEffect(() => {
    keepInput.current = () => {
      if (!isSessionLost(queryClient)) return;
      if (created) {
        // 양식을 다시 열면 두 번 등록하게 되므로 파일의 결과와 관계없이 남긴다.
        const content: CreatedDraft = {
          createdId: created.id,
          filesLost: fileControl.uploads.some(({ state }) => state.status !== "done"),
        };
        keepFormDraft(queryClient, { memberId, path, content });
        return;
      }
      const filesLost = picks.length > 0 || fileControl.hasUnfinished();
      if (!filesLost && !hasUnsavedInput() && !importer.isAddressCleared()) return;
      const content: Draft = {
        values: getValues(),
        base,
        unsettled: [...new Set([...unsettled, ...inFlight.current])],
        filesLost,
        imported: importer.readDraft(),
      };
      keepFormDraft(queryClient, { memberId, path, content });
    };
  });
  useLayoutEffect(() => () => keepInput.current(), []);

  useEffect(() => {
    if (submitCount > 0 || serverErrors > 0) focusFirstError(formRef.current);
  }, [submitCount, serverErrors]);

  const visibleFields = fieldsOf(type);

  // 하나를 빼면 개수와 용량에 걸렸던 것이 풀릴 수 있어 그릴 때마다 검사한다.
  const problems = checkFiles(picks, { storage, isOwner: true, files: fileControl.files });
  const checkedPicks = picks.map((pick, index) => ({ ...pick, problem: problems[index] }));
  const allowsInstallers = type === "local" || type === "app";
  const picksInstallers = checkedPicks.some(
    ({ kind, problem }) => kind === "installer" && !problem,
  );
  const hasInstallers = fileControl.files.installers.length > 0;
  const { previousInstallers } = fileControl;
  /** 이전 버전의 것까지 설치 파일을 먼저 지워야 웹사이트로 바꿀 수 있다. */
  const mustDeleteInstallers =
    base !== undefined && type === "website" && (hasInstallers || previousInstallers > 0);

  function pickFiles(kind: FileKind, files: File[]) {
    setPicks((current) => [
      ...current.filter((pick) => kind !== "icon" || pick.kind !== "icon"),
      ...makePicks(kind, files),
    ]);
  }

  /** 응답을 기다리는 동안 바꾼 것까지 담도록 저장이 끝난 순간의 것을 읽는다. */
  const picksToUpload = useRef<PickedFile[]>([]);
  useLayoutEffect(() => {
    picksToUpload.current = checkedPicks.filter(
      ({ kind, problem }) => !problem && (kind !== "installer" || allowsInstallers),
    );
  });

  /** 파일을 올리는 중에 저장했으면 떠나지 않고 저장된 내용을 새 기준값으로 삼는다. */
  function stayAfterSave(result: Program, sent: ProgramFormValues) {
    const active = document.activeElement;
    sending.current = false;
    inFlight.current = [];
    flushSync(() => {
      setBase(result);
      setUnsettled([]);
      reset(keepLaterEdits(result, sent, getValues()));
      mutation.reset();
      setNotice("저장했습니다. 파일을 올리는 동안 이 화면에 머뭅니다.");
    });
    // 기다리는 동안 다른 곳으로 옮긴 초점은 그대로 둔다.
    if (active === document.body || (active as HTMLButtonElement).type === "submit") {
      noticeRef.current?.focus();
    }
  }

  /** `confirmedUrl`은 겹쳐도 된다고 회원이 확인한 GitHub 주소. 지금 입력과 다르면 확인으로 보지 않는다. */
  function send(confirmedUrl?: string) {
    if (sending.current) return;
    // 보내는 동안 막히는 라디오나 사라지는 알림에 초점이 있으면 잃지 않게 옮긴다.
    const focused = document.activeElement;
    if (
      (focused instanceof HTMLInputElement && focused.name === "visibility") ||
      duplicateRef.current?.contains(focused)
    ) {
      formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
    }
    const values = getValues();
    const confirmed =
      confirmedUrl !== undefined && cleanValues(values).github_url === confirmedUrl;
    save({
      values,
      confirmed,
      privateConfirmed: false,
      importJobId: importer.readSourceJob()?.id,
    });
  }

  function save(request: SaveRequest) {
    sending.current = true;
    const { values } = request;
    mutation.mutate(request, {
      onSuccess: (result) => {
        if (base && fileControl.isUploading()) {
          stayAfterSave(result, values);
          return;
        }
        saved.current = true;
        if (!base && picksToUpload.current.length > 0) {
          setCreated(result);
          fileControl.start(result, picksToUpload.current);
          return;
        }
        setPageNotice(queryClient, {
          memberId,
          message: base ? "저장했습니다." : "프로그램을 등록했습니다.",
        });
        void navigate(`/programs/${result.id}`, { replace: true });
      },
      onError: (error) => {
        sending.current = false;
        if (needsPrivateSourceConfirm(error)) setPrivateQuestion(request);
        showFieldErrors(error, visibleFields as FieldPath<ProgramFormValues>[], setError);
        if (isFieldError(error, visibleFields)) setServerErrors((count) => count + 1);
        // 다른 곳에서 설치 파일을 올렸을 수 있다.
        if (base && error instanceof ApiError && error.fields.type) void fileControl.refresh();
        // 고른 분류를 관리자가 그사이 지웠다.
        if (error instanceof ApiError && error.fields.category_id) {
          void queryClient.invalidateQueries({ queryKey: categoriesQuery.queryKey });
        }
      },
    });
  }

  /** 입력을 검사하고, 지워지는 값이 있으면 물은 뒤 보낸다. */
  function submit(confirmedUrl?: string) {
    setNotice(undefined);
    setUnchanged(false);
    void handleSubmit(
      () => {
        // 이유는 종류 아래에 있고, 초점은 첫 오류로 옮겨진다.
        if (mustDeleteInstallers) {
          mutation.reset();
        } else if (base && Object.keys(changesFor(base, getValues(), unsettled)).length === 0) {
          mutation.reset();
          setUnchanged(true);
        } else if (base && findDroppedFields(base, getValues()).erased.length > 0) {
          setTypeQuestion({ confirmedUrl });
        } else {
          send(confirmedUrl);
        }
      },
      () => mutation.reset(),
    )();
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    if (conflict) {
      conflictRef.current?.focus();
      return;
    }
    submit();
  }

  function confirmDuplicate() {
    if (sending.current) return;
    // 알림이 말하는 주소는 지금 입력이 아니라 보냈던 주소다.
    submit(cleanValues(mutation.variables!.values).github_url ?? undefined);
  }

  function closeTypeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setTypeQuestion(undefined));
    formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }

  function confirmPrivateSource(request: SaveRequest) {
    // 먼저 보내야 대화 상자를 닫는 사이에 기다리던 초안이 채워지지 않는다.
    save({ ...request, privateConfirmed: true });
    flushSync(() => setPrivateQuestion(undefined));
    formRef.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }

  function cancelPrivateSource() {
    flushSync(() => {
      setPrivateQuestion(undefined);
      mutation.reset();
    });
    formRef.current?.querySelector<HTMLElement>("[name=visibility]:checked")?.focus();
  }

  function resolveConflict(latest: Program, values: ProgramFormValues, message?: string) {
    flushSync(() => {
      setBase(latest);
      setUnsettled([]);
      reset(values);
      mutation.reset();
      setNotice(message);
    });
    (message ? noticeRef : headingRef).current?.focus();
  }

  function cancelNew() {
    // 주소로 바로 열었거나 로그인을 거쳐 온 첫 화면이면 돌아갈 곳이 없다.
    const index = (window.history.state as { idx?: number } | null)?.idx;
    if (location.key === "default" || index === 0) void navigate("/my/programs");
    else void navigate(-1);
  }

  const markdownField = (name: "description" | "usage_guide" | "install_guide", label: string) => (
    <MarkdownField
      label={label}
      help={MARKDOWN_HELP}
      rows={8}
      readValue={() => clean(getValues(name))}
      attempts={submitCount + serverErrors}
      error={errors[name]?.message}
      autoFilled={isAutoFilled(name)}
      counter={<CharacterCount control={control} name={name} limit={limits.markdown} />}
      {...register(name)}
    />
  );

  /** 등록 화면에서는 자동 정리 영역에, 수정 화면에서는 추가 정보에 둔다. */
  const githubField = (
    <TextField
      label="GitHub 주소"
      help={
        base
          ? "예: https://github.com/소유자/저장소. 다시 정리하려면 저장한 뒤 프로그램 상세에서 '다시 정리'를 눌러 주세요."
          : "예: https://github.com/소유자/저장소. 자동 정리를 하지 않고 주소만 등록할 수도 있습니다."
      }
      error={errors.github_url?.message}
      {...urlInput}
      {...register("github_url", {
        onChange: () => {
          // 고치면 앞의 안내와 확인은 이 주소의 것이 아니다.
          if (duplicates) mutation.reset();
          // 자동 정리를 시작할 때 붙인 오류는 양식이 다시 검사하기 전에는 지워지지 않는다.
          if (errors.github_url) clearErrors("github_url");
        },
      })}
      onKeyDown={(event) => {
        if (base || event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        importer.start();
      }}
      // 보낸 주소와 다른 주소 옆에 안내가 나타나지 않게 한다. 초점은 남는다.
      readOnly={pending || importer.locked}
    />
  );

  const filesLink = (
    <a
      href="#files"
      className={textLinkClass}
      onClick={(event) => {
        event.preventDefault();
        filesHeadingRef.current?.focus();
      }}
    >
      파일 관리로 이동
    </a>
  );

  const versionsLink = (label: string) =>
    base && (
      <Link
        to={`/programs/${base.id}`}
        state={versionHistoryState}
        className={textLinkClass}
      >
        {label}
      </Link>
    );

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

  if (created) {
    return (
      <>
        <UploadStep
          memberId={memberId}
          program={created}
          control={fileControl}
          paused={blocker.state !== "unblocked"}
        />
        {leaveDialog}
      </>
    );
  }

  const { error } = mutation;
  const showAlert =
    error !== null &&
    !conflict &&
    !duplicates &&
    !needsPrivateSourceConfirm(error) &&
    !(error instanceof MemberChangedError) &&
    !isFieldError(error, visibleFields);
  const title = base ? "프로그램 수정" : "프로그램 등록";

  return (
    <div className="flex flex-col gap-6">
      <KeepFocusInPlace
        revision={JSON.stringify([importer.view, importer.readme.view, importer.quota])}
      />
      <div className="flex flex-col gap-2">
        <PageHeader
          eyebrow={base ? "EDIT LISTING" : "NEW LISTING"}
          description={
            base ? (
              <bdi>{base.name}</bdi>
            ) : (
              "GitHub 주소나 README.md로 초안을 만들거나 직접 채워 주세요. '필수' 표시가 있는 항목만 채워도 등록할 수 있습니다."
            )
          }
        >
          <PageHeading ref={headingRef} screenName={title}>
            {title}
          </PageHeading>
        </PageHeader>
        {base && <div>{filesLink}</div>}
      </div>
      {notice && (
        <StatusNotice ref={noticeRef} tone="info">
          {notice}
        </StatusNotice>
      )}
      <form
        ref={formRef}
        noValidate
        autoComplete="off"
        className="flex flex-col gap-6"
        onSubmit={handleFormSubmit}
      >
        {conflict && (
          <ConflictAlert
            key={mutation.submittedAt}
            ref={conflictRef}
            {...conflict}
            onKeep={() =>
              resolveConflict(
                conflict.latest,
                rebaseValues(conflict.base, conflict.latest, getValues(), unsettled),
                "확인한 뒤 저장을 눌러 주세요.",
              )
            }
            onDiscard={() => resolveConflict(conflict.latest, toFormValues(conflict.latest))}
          />
        )}
        {duplicates && (
          <DuplicateAlert
            key={mutation.submittedAt}
            ref={duplicateRef}
            programs={duplicates}
            editing={base !== undefined}
            onConfirm={confirmDuplicate}
            onFix={() => setFocus("github_url")}
          />
        )}
        {showAlert && (
          <FormAlert
            key={mutation.submittedAt}
            error={
              error instanceof ConflictError
                ? error.cause
                : describeLostImport(base ? describeLostProgram(error) : error)
            }
          >
            {error instanceof ConflictError && (
              <div className="mt-2 flex flex-col gap-3">
                <p>최신 내용을 불러오지 못했습니다. 입력한 내용은 그대로 있습니다.</p>
                <div>
                  <button type="button" className={buttonClass("secondary")} onClick={() => send()}>
                    다시 시도
                  </button>
                </div>
              </div>
            )}
            {!base && requested.current && isOutcomeUnknown(error) && (
              <div className="mt-2">
                <p>
                  이미 등록되었을 수 있습니다. 다시 누르기 전에 내 프로그램에서 확인해 주세요.
                </p>
                <a
                  href="/my/programs"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={textLinkClass}
                >
                  내 프로그램 열기(새 탭)
                </a>
              </div>
            )}
          </FormAlert>
        )}

        <div className="grid items-start gap-4.5 lg:grid-cols-[minmax(0,1fr)_18.75rem]">
          <div className="flex min-w-0 flex-col gap-4">
            {!base && <ImportPanel importer={importer}>{githubField}</ImportPanel>}
            {!base && <ReadmePanel importer={importer} />}

            <Panel title="기본 정보" description="목록과 검색에 표시되는 정보입니다.">
              <div className="flex flex-col gap-2">
                <FieldGroup
                  legend="종류"
                  required
                  radio
                  row
                  autoFilled={isAutoFilled("type")}
                  error={
                    mustDeleteInstallers ? DELETE_INSTALLERS_FIRST : errors.type?.message
                  }
                >
                  {programTypes.map((value) => (
                    <Choice
                      key={value}
                      type="radio"
                      value={value}
                      label={typeNames[value]}
                      help={typeHelp[value]}
                      {...register("type")}
                    />
                  ))}
                </FieldGroup>
                {mustDeleteInstallers && (
                  <div className="flex flex-wrap gap-x-4">
                    {hasInstallers && filesLink}
                    {previousInstallers > 0 &&
                      versionsLink(`변경 이력에서 ${previousInstallers}개 지우기`)}
                  </div>
                )}
                <DroppedFields
                  control={control}
                  base={base}
                  getValues={getValues}
                  picksInstallers={picksInstallers}
                />
              </div>
              <TextField
                label="이름"
                required
                error={errors.name?.message}
                autoFilled={isAutoFilled("name")}
                {...register("name")}
              />
              <TextField
                label="한 줄 소개"
                required
                help="목록과 검색에 표시됩니다."
                error={errors.summary?.message}
                autoFilled={isAutoFilled("summary")}
                counter={<CharacterCount control={control} name="summary" limit={limits.summary} />}
                {...register("summary")}
              />
              <div className="grid gap-5 md:grid-cols-2">
                <SelectField
                  label="상태"
                  required
                  error={errors.status?.message}
                  {...register("status")}
                >
                  <option value="">선택해 주세요</option>
                  {programStatuses.map((value) => (
                    <option key={value} value={value}>
                      {statusNames[value]}
                    </option>
                  ))}
                </SelectField>
                {/* 목록이 양식보다 늦게 와도 고른 값이 보이게 값을 직접 넘긴다. */}
                <Controller
                  control={control}
                  name="category_id"
                  render={({ field, fieldState }) => (
                    <CategorySelect
                      ref={field.ref}
                      value={field.value}
                      emptyLabel="분류 없음"
                      error={fieldState.error?.message}
                      onChange={field.onChange}
                    />
                  )}
                />
              </div>
              <div>
                <FieldGroup
                  legend="공개 범위"
                  required
                  radio
                  row
                  help="관리자는 운영을 위해 비공개 프로그램도 볼 수 있습니다."
                  error={errors.visibility?.message}
                  note={
                    importer.readSourceJob()?.isPrivate
                      ? "비공개 저장소에서 정리한 내용이 들어 있습니다. 공개하기 전에 확인해 주세요."
                      : undefined
                  }
                >
                  {visibilities.map((value) => (
                    <Choice
                      key={value}
                      type="radio"
                      value={value}
                      label={visibilityNames[value]}
                      help={visibilityHelp[value]}
                      {...register("visibility")}
                      // 보낸 뒤에 바꾼 선택은 저장되지 않으므로 막는다.
                      disabled={pending}
                    />
                  ))}
                </FieldGroup>
                <p role="status" className="mt-2 text-caption text-warning empty:hidden">
                  {describeWiderVersions(base, visibility, previousInstallers)}
                </p>
              </div>
            </Panel>

            {type === "" ? (
              <p className="text-muted">종류를 고르면 필요한 항목이 나타납니다.</p>
            ) : (
              <Panel title={typePanelTitles[type]}>
                {type === "website" ? (
                  <TextField
                    key="website_url"
                    label="접속 주소"
                    required
                    help="운영 중이면 포털 서버가 10분마다 이 주소가 열리는지 점검합니다. 다른 주소로 옮겨지면 마지막 주소를 넣어 주세요."
                    error={errors.website_url?.message}
                    autoFilled={isAutoFilled("website_url")}
                    {...urlInput}
                    {...register("website_url")}
                  />
                ) : (
                  <FieldGroup legend="지원 OS" error={errors.supported_os?.message}>
                    {operatingSystems.map((os) => (
                      <Choice
                        key={os}
                        type="checkbox"
                        name="supported_os"
                        value={os}
                        label={osNames[os]}
                        checked={supportedOs.includes(os)}
                        onChange={() =>
                          setValue(
                            "supported_os",
                            operatingSystems.filter(
                              (other) => supportedOs.includes(other) !== (other === os),
                            ),
                          )
                        }
                      />
                    ))}
                  </FieldGroup>
                )}
                {type === "local" && (
                  <>
                    <TextField
                      key="download_url"
                      label="다운로드 주소"
                      help="설치 파일을 올리는 대신 받을 수 있는 페이지를 적을 수 있습니다."
                      error={errors.download_url?.message}
                      {...urlInput}
                      {...register("download_url")}
                    />
                    {markdownField("install_guide", "설치와 실행 방법")}
                  </>
                )}
                {type === "app" && (
                  <FieldGroup legend="스토어 주소" error={errors.store_urls?.message}>
                    <div className="flex flex-col gap-6">
                      {stores.map((store) => (
                        <TextField
                          key={store}
                          label={`${storeNames[store]} 주소`}
                          error={errors.store_urls?.[store]?.message}
                          {...urlInput}
                          {...register(`store_urls.${store}`, {
                            // 서버 오류는 묶음에 하나로 온다. 어느 것이든 고치면 지운다.
                            onChange: () => {
                              if (errors.store_urls?.message) clearErrors("store_urls");
                            },
                          })}
                        />
                      ))}
                    </div>
                  </FieldGroup>
                )}
              </Panel>
            )}

            <Panel title="소개와 사용 정보" description="상세 화면에 표시되는 내용입니다.">
              {markdownField("description", "상세 소개")}
              <TextAreaField
                label="주요 기능"
                help="한 줄에 하나씩, 20개까지 적어 주세요."
                error={errors.features?.message}
                autoFilled={isAutoFilled("features")}
                {...register("features")}
              />
              {markdownField("usage_guide", "사용법")}
              <div className="grid items-start gap-5 md:grid-cols-2">
                <ItemsField
                  form={form}
                  name="tags"
                  help="10개까지. 대소문자만 다르면 같은 태그입니다."
                  autoFilled={isAutoFilled("tags")}
                />
                <ItemsField
                  form={form}
                  name="tech_stack"
                  help="30개까지. 예: React"
                  autoFilled={isAutoFilled("tech_stack")}
                />
              </div>
              <div className="grid items-start gap-5 md:grid-cols-2">
                <div>
                  <TextField
                    label="버전"
                    help={
                      base
                        ? "지금 버전의 이름만 고칩니다. 새로 낼 때는 새 버전을 만들어 주세요."
                        : "예: 1.2.0"
                    }
                    error={errors.version?.message}
                    autoFilled={isAutoFilled("version")}
                    {...register("version")}
                  />
                  {base && (
                    <Link to={`/programs/${base.id}/versions/new`} className={textLinkClass}>
                      새 버전 만들기
                    </Link>
                  )}
                </div>
                {base && githubField}
              </div>
            </Panel>
          </div>

          <aside
            aria-label={base ? "저장 전 확인과 파일" : "등록 전 확인과 파일"}
            className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-5"
          >
            <FormChecklist control={control} editing={base !== undefined}>
              {!base && (
                <p className="rounded-control border-l-3 border-dot-developing bg-warning-bg px-3 py-2 text-caption text-warning">
                  회원 용량 한도 {formatBytes(storage.quota_bytes)} 중{" "}
                  {formatBytes(storage.used_bytes)} 사용 중
                </p>
              )}
            </FormChecklist>
            {base && program ? (
              <FileManager
                memberId={memberId}
                storage={storage}
                isOwner={program.is_owner}
                savedType={base.type}
                selectedType={type}
                control={fileControl}
                version={base.version}
                previousFilesLink={versionsLink("이전 버전의 파일 지우기")}
                onInstallersCleared={() => clearErrors("type")}
                headingRef={filesHeadingRef}
              />
            ) : (
              <FilePicker
                storage={storage}
                picks={checkedPicks}
                allowsInstallers={allowsInstallers}
                onPick={pickFiles}
                onRemove={(key) => setPicks(picks.filter((pick) => pick.key !== key))}
              />
            )}
            {!base && <ImportStatusLine importer={importer} />}
            {!base && <ReadmeStatusLine importer={importer} />}
            <div className="flex flex-col gap-3 md:flex-row md:items-center lg:flex-col lg:items-stretch lg:[&>:is(a,button)]:w-full">
              <SubmitButton
                pending={pending}
                label={base ? "저장" : "프로그램 등록"}
                pendingLabel={base ? "저장 중…" : "프로그램 등록 중…"}
              />
              {base ? (
                <Link to={`/programs/${base.id}`} replace className={buttonClass("secondary")}>
                  취소
                </Link>
              ) : (
                <button type="button" className={buttonClass("secondary")} onClick={cancelNew}>
                  취소
                </button>
              )}
              <p role="status" className="text-muted">
                {unchanged && "바뀐 내용이 없습니다."}
              </p>
            </div>
          </aside>
        </div>
      </form>

      {typeQuestion && (
        <ConfirmDialog
          title="종류를 바꿔 저장할까요?"
          description={`${fieldListWithParticle(findDroppedFields(base, getValues()).erased)} 지워지며 되돌릴 수 없습니다.`}
          confirmLabel="바꿔서 저장"
          onConfirm={() => {
            closeTypeDialog();
            send(typeQuestion.confirmedUrl);
          }}
          onCancel={closeTypeDialog}
        />
      )}
      {privateQuestion && (
        <ConfirmDialog
          title="비공개 저장소의 내용을 공개할까요?"
          description={[
            `이 프로그램에는 비공개 저장소에서 정리한 내용이 들어 있습니다. ${base ? "저장하면" : "등록하면"} ${privateQuestion.values.visibility === "public" ? "로그인하지 않은 사람도" : "로그인한 회원이"} 저장소 주소와 정리한 내용을 볼 수 있습니다.`,
            describeWiderVersions(base, privateQuestion.values.visibility, previousInstallers),
          ]
            .filter(Boolean)
            .join(" ")}
          confirmLabel={base ? "확인하고 저장" : "확인하고 등록"}
          onConfirm={() => confirmPrivateSource(privateQuestion)}
          onCancel={cancelPrivateSource}
        />
      )}
      {leaveDialog}
    </div>
  );
}

/** 저장된 것보다 넓게 공개하면 이전 버전도 함께 보이게 됨을 알린다. */
function describeWiderVersions(
  base: Program | undefined,
  visibility: Visibility,
  previousInstallers: number,
): string | undefined {
  if (!base || base.version_count < 2) return undefined;
  // 좁은 것부터 놓여 있다.
  if (visibilities.indexOf(visibility) <= visibilities.indexOf(base.visibility)) return undefined;
  return previousInstallers > 0
    ? `이전 버전의 변경 내용과 설치 파일 ${previousInstallers}개도 함께 보이게 됩니다.`
    : "이전 버전의 변경 내용도 함께 보이게 됩니다.";
}

/** 초안의 작업을 가리키는 입력란이 없으므로 그 문구를 양식 위 알림에 보여 준다. */
function describeLostImport(error: unknown): unknown {
  const message = error instanceof ApiError ? error.fields.import_job_id : undefined;
  return message ? new ApiError({ status: 422, code: "VALIDATION_ERROR", message }) : error;
}

/** 고른 종류에 맞지 않아 저장되지 않는 값을 저장하기 전에 알린다. */
function DroppedFields({
  control,
  base,
  getValues,
  picksInstallers,
}: {
  control: Control<ProgramFormValues>;
  base: Program | undefined;
  getValues: () => ProgramFormValues;
  /** 등록하며 올릴 설치 파일을 골랐는지 */
  picksInstallers: boolean;
}) {
  useWatch({ control });
  const values = getValues();
  const { erased, unsaved } = findDroppedFields(base, values);
  return (
    <div role="status" className="text-caption text-warning">
      {erased.length > 0 && <p>저장하면 {fieldListWithParticle(erased)} 지워집니다.</p>}
      {unsaved.length > 0 && values.type !== "" && (
        <p>
          {typeNames[values.type]}에는 {fieldListWithParticle(unsaved)} 저장되지 않습니다.
        </p>
      )}
      {picksInstallers && values.type === "website" && (
        <p>고른 설치 파일은 올리지 않습니다.</p>
      )}
    </div>
  );
}
