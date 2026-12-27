import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import { useSearchParams } from "react-router";

import { ApiError, describeError, isOutcomeUnknown } from "../../api/errors";
import { isFieldError, showFieldErrors } from "../../api/field-errors";
import {
  assertSameMember,
  MemberChangedError,
  recheckMember,
  updateRemainingImports,
  useSession,
} from "../auth/session";
import {
  clean,
  type FieldKey,
  GITHUB_URL_MESSAGE,
  parseGithubUrl,
  type ProgramFormValues,
} from "../programs/program-form";
import { type AutoValues, dropEdited, type FillReport, planFill } from "./fill";
import {
  type ActiveStatus,
  fetchImport,
  findImportInProgress,
  type ImportJob,
  importQuery,
  isActive,
  isDailyLimit,
  startImport,
} from "./import-job";

const NOT_FOUND = "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.";
const STOPPED =
  "결과를 양식에 채우지 않습니다. 앞선 정리가 끝난 뒤에 다시 시작할 수 있습니다.";
const SLOW_MS = 60_000;

/** 로그인이 끝났을 때 양식과 함께 남겨 두는 내용. 같은 작업을 두 번 채우지 않는다. */
export interface ImportedDraft {
  auto: AutoValues;
  result: { jobId: string; report: FillReport } | undefined;
  /** GitHub 주소를 이미 맞춘 작업. 그 뒤에 사용자가 비운 주소를 다시 채우지 않는다. */
  addressJobId: string | undefined;
}

export type ImportView =
  | { kind: "idle" }
  | { kind: "notice"; message: string }
  | { kind: "starting" }
  | { kind: "startError"; error: unknown }
  /** 하루 횟수를 다 써서 작업을 만들지 않았다. */
  | { kind: "limit"; message: string }
  /** 다른 저장소의 정리가 진행 중이라 시작하지 못했다. */
  | { kind: "other"; githubUrl: string; finished: boolean }
  /** 새로 연 화면에서 이어 볼 때는 답을 받기 전까지 `status`가 없다. */
  | { kind: "working"; status: ActiveStatus | undefined; slow: boolean; disconnected: boolean }
  | { kind: "consent" }
  | { kind: "filled"; job: ImportJob; report: FillReport }
  | { kind: "failed"; job: ImportJob };

const isUnauthenticated = (error: unknown) =>
  error instanceof ApiError && error.code === "UNAUTHENTICATED";

/** 새 등록용이고 같은 저장소인 작업만 이 양식에서 이어서 본다. */
const continues = (job: ImportJob, url: string) =>
  job.program_id === null &&
  job.github_url.toLowerCase() === `https://github.com/${parseGithubUrl(url)}`.toLowerCase();

/** 시작을 막은 다른 작업과, 서버가 거절한 까닭 */
interface Blocking {
  job: ImportJob;
  error: unknown;
}

/** 초점이 있는 입력란의 항목 이름 */
function focusedField(): string | undefined {
  const active = document.activeElement;
  const group = active?.closest<HTMLElement>("[data-field]");
  return group?.dataset.field ?? active?.getAttribute("name") ?? undefined;
}

interface ImportOptions {
  memberId: string;
  form: UseFormReturn<ProgramFormValues>;
  /** 등록 화면에서만 켠다. */
  enabled: boolean;
  /** 저장하는 중에는 시작하거나 채우지 않는다. */
  paused: boolean;
  restored: ImportedDraft | undefined;
  onFilled: () => void;
}

/** 등록 화면의 자동 정리 (UX 스펙 4장). 작업 ID를 주소의 `?import`에 남겨 이어서 본다. */
export function useImport({
  memberId,
  form,
  enabled,
  paused,
  restored,
  onFilled,
}: ImportOptions) {
  const { getValues, setValue, setError, clearErrors, subscribe } = form;
  const queryClient = useQueryClient();
  const session = useSession();
  const imports = session.status === "member" ? session.me.imports : undefined;
  /** 하루 횟수가 있는 회원에게만 있다. 관리자는 제한이 없다. */
  const quota =
    imports && imports.daily_limit !== null
      ? { limit: imports.daily_limit, remaining: imports.remaining_today }
      : undefined;
  /** 관리자가 한도를 0으로 두어 회원은 쓸 수 없다. */
  const unavailable = quota?.limit === 0;
  const [searchParams, setSearchParams] = useSearchParams();
  const [jobId, setJobId] = useState(
    () => (enabled && searchParams.get("import")) || undefined,
  );
  const [blocking, setBlocking] = useState<Blocking>();
  const [notice, setNotice] = useState<string>();
  const [result, setResult] = useState(restored?.result);
  const [auto, setAuto] = useState<AutoValues>(restored?.auto ?? {});
  /** `auto`의 지금 값. 양식이 바뀔 때마다 비교하므로 다시 그리기를 기다리지 않는다. */
  const latestAuto = useRef(auto);
  const filledJobId = useRef(restored?.result?.jobId);
  const addressJobId = useRef(restored?.addressJobId);
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. */
  const starting = useRef(false);

  const query = useQuery({ ...importQuery(jobId ?? ""), enabled: Boolean(jobId) && !paused });
  const other = useQuery({
    ...importQuery(blocking?.job.id ?? ""),
    enabled: Boolean(blocking),
  });
  const job = jobId ? query.data : undefined;

  const mutation = useMutation({
    mutationFn: async (url: string): Promise<{ id: string; blocking?: Blocking }> => {
      await assertSameMember(queryClient, memberId);
      try {
        const { id, remaining_today } = await startImport(url);
        if (remaining_today !== null) {
          await updateRemainingImports(queryClient, memberId, remaining_today);
        }
        return { id };
      } catch (error) {
        if (isDailyLimit(error)) await updateRemainingImports(queryClient, memberId, 0);
        const id = findImportInProgress(error);
        // 응답을 잃은 요청이나 다른 탭에서 시작한 작업도 횟수에 든다.
        if (id || isOutcomeUnknown(error)) recheckMember(queryClient);
        if (!id) throw error;
        let running: ImportJob;
        try {
          running = await fetchImport(id);
        } catch (reason) {
          throw isUnauthenticated(reason) ? reason : error;
        }
        return continues(running, url) ? { id } : { id, blocking: { job: running, error } };
      }
    },
  });

  /** 작업 ID를 바꾸고 주소에도 남긴다. 기록을 늘리거나 스크롤을 옮기지 않는다. */
  function follow(id: string | undefined) {
    setJobId(id);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("import", id);
        else next.delete("import");
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  }

  const isFinished = job?.status === "succeeded" || job?.status === "partial";
  const isWorking =
    jobId !== undefined &&
    (!job || isActive(job.status) || (isFinished && result?.jobId !== job.id));
  /** 주소 입력란을 막고 새로 시작하지 않는 동안 */
  const locked = mutation.isPending || isWorking;

  function start() {
    if (paused || locked || unavailable || starting.current) return;
    const url = clean(getValues("github_url"));
    if (!parseGithubUrl(url)) {
      const message = url ? GITHUB_URL_MESSAGE : "GitHub 저장소 주소를 입력해 주세요.";
      setError("github_url", { type: "import", message }, { shouldFocus: true });
      return;
    }
    clearErrors("github_url");
    setNotice(undefined);
    setBlocking(undefined);
    starting.current = true;
    mutation.mutate(url, {
      onSuccess: ({ id, blocking: other }) => {
        if (other) setBlocking(other);
        else follow(id);
      },
      onError: (error) => showFieldErrors(error, ["github_url"], setError),
      onSettled: () => {
        starting.current = false;
      },
    });
  }

  function stopWaiting() {
    follow(undefined);
    mutation.reset();
    setNotice(STOPPED);
    form.setFocus("github_url");
  }

  function fill(finished: ImportJob, draft: NonNullable<ImportJob["draft"]>) {
    filledJobId.current = finished.id;
    const plan = planFill(getValues(), draft, latestAuto.current, focusedField());
    // 하나씩 넣는 동안 아직 넣지 않은 항목을 사용자가 고친 것으로 보지 않게 한다.
    latestAuto.current = {};
    const keys = Object.keys(plan.changes) as (keyof typeof plan.changes)[];
    for (const key of keys) setValue(key, plan.changes[key]!);
    setValue("github_url", finished.github_url);
    clearErrors([...keys, "github_url"]);
    latestAuto.current = plan.auto;
    setAuto(plan.auto);
    setResult({ jobId: finished.id, report: plan.report });
    onFilled();
  }

  const { error } = query;
  useEffect(() => {
    if (paused || !jobId) return;
    // 로그인이 끝난 것이면 돌아와서 이어 보도록 주소를 그대로 둔다.
    const isLost = error !== null && !isUnauthenticated(error);
    if (isLost || (job && (job.program_id !== null || (isFinished && !job.draft)))) {
      mutation.reset();
      setNotice(NOT_FOUND);
      follow(undefined);
      return;
    }
    if (!job) return;
    // 새로 연 화면은 주소가 비어 있다. 작업을 처음 읽었을 때 한 번만 채운다.
    if (addressJobId.current !== job.id) {
      addressJobId.current = job.id;
      if (!clean(getValues("github_url"))) setValue("github_url", job.github_url);
    }
    if (isFinished && job.draft && filledJobId.current !== job.id) fill(job, job.draft);
  });

  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: () => {
          const next = dropEdited(latestAuto.current, getValues());
          if (next === latestAuto.current) return;
          latestAuto.current = next;
          setAuto(next);
        },
      }),
    [subscribe, getValues],
  );

  const [slowJobId, setSlowJobId] = useState<string>();
  useEffect(() => {
    if (!isWorking) return;
    const timer = setTimeout(() => setSlowJobId(jobId), SLOW_MS);
    return () => clearTimeout(timer);
  }, [isWorking, jobId]);

  function findView(): ImportView {
    if (mutation.isPending) return { kind: "starting" };
    if (blocking) {
      // 다시 읽을 수 없으면 서버가 처음에 준 까닭만 남긴다.
      if (other.error) return { kind: "startError", error: blocking.error };
      const { github_url, status } = other.data ?? blocking.job;
      return { kind: "other", githubUrl: github_url, finished: !isActive(status) };
    }
    if (isDailyLimit(mutation.error)) {
      // 0시가 지났거나 한도가 바뀌었으면 앞의 안내는 맞지 않는다.
      if (!quota || (quota.remaining === 0 && !unavailable)) {
        return { kind: "limit", message: describeError(mutation.error).message };
      }
    } else if (
      mutation.error &&
      !(mutation.error instanceof MemberChangedError) &&
      !isFieldError(mutation.error, ["github_url"])
    ) {
      return { kind: "startError", error: mutation.error };
    }
    if (notice) return { kind: "notice", message: notice };
    if (!jobId) return { kind: "idle" };
    if (isWorking) {
      const started = mutation.data?.id === jobId ? "queued" : undefined;
      const status = job ? (isActive(job.status) ? job.status : "summarizing") : started;
      return {
        kind: "working",
        status,
        slow: slowJobId === jobId,
        disconnected: query.failureCount >= 3,
      };
    }
    if (job!.status === "awaiting_consent") return { kind: "consent" };
    if (isFinished) return { kind: "filled", job: job!, report: result!.report };
    return { kind: "failed", job: job! };
  }
  const view = findView();

  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** 누른 버튼이 사라져 초점을 잃은 것과 사용자가 다른 곳을 누른 것을 나눈다. */
  const hadFocus = useRef(false);
  const last = useRef({ kind: view.kind, unavailable });
  useLayoutEffect(() => {
    const isNewKind = last.current.kind !== view.kind;
    // 한도가 0이 되면 상태는 그대로여도 시작 버튼이 사라진다.
    if (!isNewKind && last.current.unavailable === unavailable) return;
    last.current = { kind: view.kind, unavailable };
    const active = document.activeElement;
    const isResult = isNewKind && ["consent", "filled", "failed"].includes(view.kind);
    if (
      (isResult && panelRef.current?.contains(active)) ||
      (hadFocus.current && active === document.body)
    ) {
      headingRef.current?.focus();
    }
  }, [view.kind, unavailable]);

  return {
    view,
    quota,
    unavailable,
    locked,
    start,
    stopWaiting,
    headingRef,
    panelProps: {
      ref: panelRef,
      onFocus: () => {
        hadFocus.current = true;
      },
      onBlur: () => {
        hadFocus.current = false;
      },
    },
    isAutoFilled: (key: FieldKey) => key in auto,
    /** 이어 보는 작업의 주소를 사용자가 비웠는지. 양식이 비어 있어도 남겨야 다시 채우지 않는다. */
    isAddressCleared: () =>
      jobId !== undefined && addressJobId.current === jobId && !clean(getValues("github_url")),
    /** 로그인이 끝났을 때 양식과 함께 남길 내용 */
    readDraft: (): ImportedDraft => ({
      auto: latestAuto.current,
      result,
      addressJobId: addressJobId.current,
    }),
  };
}

export type ProgramImport = ReturnType<typeof useImport>;
