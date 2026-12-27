import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";

import { ApiError, describeError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { isFieldError } from "../../api/field-errors";
import {
  assertSameMember,
  MemberChangedError,
  recheckMember,
  updateRemainingImports,
  useSession,
} from "../auth/session";
import { parseGithubUrl } from "../programs/program-form";
import {
  type ActiveStatus,
  consentToImport,
  fetchImport,
  findImportInProgress,
  type ImportJob,
  importQuery,
  isActive,
  isConsentRejected,
  isDailyLimit,
  startImport,
} from "./import-job";

const NOT_FOUND = "자동 정리 결과를 찾을 수 없습니다. 다시 정리해 주세요.";
const SLOW_MS = 60_000;

/** 등록과 다시 정리가 함께 쓰는 상태. 끝난 결과를 보여 주는 방법만 다르다. */
export type ImportJobView =
  | { kind: "idle" }
  | { kind: "notice"; message: string }
  | { kind: "starting" }
  | { kind: "startError"; error: unknown }
  /** 하루 횟수를 다 써서 작업을 만들지 않았다. */
  | { kind: "limit"; message: string }
  /** 다른 저장소의 정리가 진행 중이라 시작하지 못했다. */
  | { kind: "other"; job: ImportJob; finished: boolean }
  /** 새로 연 화면에서 이어 볼 때는 답을 받기 전까지 `status`가 없다. */
  | { kind: "working"; status: ActiveStatus | undefined; slow: boolean; disconnected: boolean }
  /** `error`는 동의를 보내지 못한 까닭이다. 다시 누를 수 있다. */
  | { kind: "consent"; job: ImportJob; sending: boolean; error: unknown }
  /** 그사이 취소되었거나 끝나 동의할 수 없다. */
  | { kind: "consentRejected"; message: string }
  /** 초안이 있다. */
  | { kind: "done"; job: ImportJob }
  | { kind: "failed"; job: ImportJob };

const isUnauthenticated = (error: unknown) =>
  error instanceof ApiError && error.code === "UNAUTHENTICATED";

/** 이 화면에서 이어서 볼 작업인지. 다시 정리는 저장소 이름이 바뀌어 주소가 달라도 같은 작업이다. */
function continues(job: ImportJob, url: string, programId: string | null): boolean {
  if (job.program_id !== programId) return false;
  return (
    programId !== null ||
    job.github_url.toLowerCase() === `https://github.com/${parseGithubUrl(url)}`.toLowerCase()
  );
}

/** 시작을 막은 다른 작업과, 서버가 거절한 까닭 */
interface Blocking {
  job: ImportJob;
  error: unknown;
}

interface ImportJobOptions {
  memberId: string;
  /** 다시 정리할 프로그램. 새 등록이면 `null`이다. */
  programId: string | null;
  /** 작업 ID를 남길 주소 쿼리의 이름 */
  param: string;
  enabled?: boolean;
  /** 저장하는 중에는 시작하거나 확인하지 않는다. */
  paused: boolean;
  /** 화면에 입력란이 있어, 서버의 오류를 영역이 아니라 거기에 보여 주는 항목 */
  inputFields?: readonly string[];
  /** 끝난 작업의 결과를 화면에 옮겼는지. 그때까지는 진행 중으로 보여 준다. */
  isApplied?: (job: ImportJob) => boolean;
}

/** 자동 정리 작업의 시작, 동의, 상태 확인. 작업 ID를 주소에 남겨 이어서 본다 (UX 스펙 4장). */
export function useImportJob({
  memberId,
  programId,
  param,
  enabled = true,
  paused,
  inputFields = [],
  isApplied = () => true,
}: ImportJobOptions) {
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
  const [jobId, setJobId] = useState(() => (enabled && searchParams.get(param)) || undefined);
  const [blocking, setBlocking] = useState<Blocking>();
  const [notice, setNotice] = useState<string>();
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. */
  const starting = useRef(false);

  const query = useQuery({ ...importQuery(jobId ?? ""), enabled: Boolean(jobId) && !paused });
  const other = useQuery({
    ...importQuery(blocking?.job.id ?? ""),
    enabled: Boolean(blocking),
  });
  const found = jobId ? query.data : undefined;
  const isFinished = found?.status === "succeeded" || found?.status === "partial";
  /** 다른 화면의 작업이거나 초안이 없으면 이 화면에서 쓸 수 없다. */
  const isUsable = found?.program_id === programId && !(isFinished && !found.draft);
  const job = isUsable ? found : undefined;

  const mutation = useMutation({
    mutationFn: async (url: string): Promise<{ id: string; blocking?: Blocking }> => {
      await assertSameMember(queryClient, memberId);
      try {
        const { id, remaining_today } = await startImport(url, programId);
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
        return continues(running, url, programId)
          ? { id }
          : { id, blocking: { job: running, error } };
      }
    },
  });

  const consent = useMutation({
    mutationFn: async (id: string) => {
      await assertSameMember(queryClient, memberId);
      const { queryKey } = importQuery(id);
      /** 지금 상태대로 보여 준다. 다시 읽지 못하면 보던 화면을 남긴다. */
      const reload = async () => {
        try {
          queryClient.setQueryData(queryKey, await fetchImport(id));
        } catch (reason) {
          if (isUnauthenticated(reason)) throw reason;
          // 없는 작업인지는 조회가 로그인한 사람을 확인한 뒤에 판단한다.
          if (isNotFound(reason)) void queryClient.invalidateQueries({ queryKey });
        }
      };
      try {
        const { status } = await consentToImport(id);
        if (isActive(status)) {
          queryClient.setQueryData(queryKey, (current) => current && { ...current, status });
        } else {
          await reload();
        }
      } catch (error) {
        // 응답만 잃고 동의는 됐을 수 있다.
        if (isOutcomeUnknown(error) || isNotFound(error)) await reload();
        throw error;
      }
    },
  });

  /** 작업 ID를 바꾸고 주소에도 남긴다. 기록을 늘리거나 스크롤을 옮기지 않는다. */
  function follow(id: string | undefined) {
    setJobId(id);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set(param, id);
        else next.delete(param);
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  }

  const isWorking =
    jobId !== undefined &&
    (!job || isActive(job.status) || (isFinished && !isApplied(job)));
  /** 주소 입력란을 막고 새로 시작하지 않는 동안 */
  const locked = mutation.isPending || consent.isPending || isWorking;

  /** 저장하거나 답을 기다리는 중이라 새 요청을 보내지 않는지 */
  const isBusy = () => paused || locked || starting.current;

  function start(url: string, onError?: (error: unknown) => void) {
    if (isBusy() || unavailable) return;
    setNotice(undefined);
    setBlocking(undefined);
    starting.current = true;
    mutation.mutate(url, {
      onSuccess: ({ id, blocking: other }) => {
        if (other) setBlocking(other);
        else follow(id);
      },
      onError,
      onSettled: () => {
        starting.current = false;
      },
    });
  }

  function agree() {
    if (isBusy() || job?.status !== "awaiting_consent") return;
    // 앞에서 시작하지 못한 오류가 진행 상태를 가리지 않게 한다.
    mutation.reset();
    starting.current = true;
    consent.mutate(job.id, {
      onSettled: () => {
        starting.current = false;
      },
    });
  }

  /** 보던 작업을 놓고 `message`를 알린다. */
  function release(message: string) {
    follow(undefined);
    mutation.reset();
    setNotice(message);
  }

  // 로그인이 끝난 것이면 돌아와서 이어 보도록 주소를 그대로 둔다.
  const isLost =
    jobId !== undefined &&
    ((query.error !== null && !isUnauthenticated(query.error)) ||
      (found !== undefined && !isUsable));
  useEffect(() => {
    if (isLost && !paused) release(NOT_FOUND);
  });

  const [slowJobId, setSlowJobId] = useState<string>();
  useEffect(() => {
    if (!isWorking) return;
    const timer = setTimeout(() => setSlowJobId(jobId), SLOW_MS);
    return () => clearTimeout(timer);
  }, [isWorking, jobId]);

  /** 영역에 보여 줄 시작 오류. 입력란에 보여 준 것과 이미 맞지 않는 것은 뺀다. */
  function findStartError(): unknown {
    const { error } = mutation;
    if (error instanceof MemberChangedError || isFieldError(error, inputFields)) return null;
    // 0시가 지났거나 한도가 바뀌었으면 앞의 안내는 맞지 않는다.
    if (isDailyLimit(error) && quota && (quota.remaining > 0 || unavailable)) return null;
    return error;
  }

  function findView(): ImportJobView {
    if (mutation.isPending) return { kind: "starting" };
    if (blocking) {
      // 다시 읽을 수 없으면 서버가 처음에 준 까닭만 남긴다.
      if (other.error) return { kind: "startError", error: blocking.error };
      const running = other.data ?? blocking.job;
      return { kind: "other", job: running, finished: !isActive(running.status) };
    }
    const startError = findStartError();
    const rejection = jobId && consent.variables === jobId ? consent.error : null;
    const isRejected = isConsentRejected(rejection);
    if (job?.status === "awaiting_consent" && !isRejected) {
      // 새로 시작하지 못했어도 이 작업에는 아직 동의할 수 있다. 횟수를 다 썼으면 이 길만 남는다.
      const error = rejection instanceof MemberChangedError ? null : (rejection ?? startError);
      return { kind: "consent", job, sending: consent.isPending, error };
    }
    if (startError) {
      return isDailyLimit(startError)
        ? { kind: "limit", message: describeError(startError).message }
        : { kind: "startError", error: startError };
    }
    if (job?.status === "awaiting_consent") {
      return { kind: "consentRejected", message: describeError(rejection).message };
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
    if (isFinished) return { kind: "done", job: job! };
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
    const isResult = isNewKind && ["consent", "done", "failed"].includes(view.kind);
    if (
      (isResult && panelRef.current?.contains(active)) ||
      (hadFocus.current && active === document.body)
    ) {
      headingRef.current?.focus();
    }
  }, [view.kind, unavailable]);

  return {
    view,
    /** 보고 있는 작업. 이 화면의 것이 아니면 없다. */
    job,
    jobId,
    quota,
    unavailable,
    locked,
    isBusy,
    start,
    agree,
    release,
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
  };
}

export type ImportJobControl = ReturnType<typeof useImportJob>;
