import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { api } from "../../api/client";
import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { confirmMember } from "../auth/session";
import type { ProgramType } from "../programs/program";

const activeStatuses = ["queued", "fetching", "summarizing"] as const;
export type ActiveStatus = (typeof activeStatuses)[number];
type ImportStatus =
  | ActiveStatus
  | "awaiting_consent"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled";

/** `null`과 `[]`는 '확인되지 않음'이다 (3단계 API 계약 4.1). */
export interface ImportDraft {
  name: string | null;
  type: ProgramType | null;
  summary: string | null;
  description: string | null;
  features: string[];
  tech_stack: string[];
  install_guide: string | null;
  /** 이 항목이 생기기 전에 만든 초안도 서버가 `null`로 채워 준다. */
  usage_guide: string | null;
  tags: string[];
  version: string | null;
  website_url: string | null;
}

/** 3단계 API 계약 4.1 */
export interface ImportJob {
  id: string;
  status: ImportStatus;
  github_url: string;
  /** 있으면 새 등록이 아니라 다시 정리다. */
  program_id: string | null;
  is_private: boolean | null;
  error_code: string | null;
  message: string | null;
  retry_at: string | null;
  draft: ImportDraft | null;
  created_at: string;
  finished_at: string | null;
}

interface StartedImport {
  id: string;
  status: ImportStatus;
  remaining_today: number | null;
}

export const isActive = (status: ImportStatus): status is ActiveStatus =>
  (activeStatuses as readonly string[]).includes(status);

/** 더는 바뀌지 않는 상태 */
const isFinal = (status: ImportStatus) => !isActive(status) && status !== "awaiting_consent";

const POLL_MS = 2_000;

/** `programId`가 있으면 그 프로그램을 다시 정리한다. 이때 주소는 저장된 것과 같아야 한다. */
export const startImport = (githubUrl: string, programId: string | null) =>
  api.post<StartedImport>("/api/imports", {
    github_url: githubUrl,
    ...(programId !== null && { program_id: programId }),
  });

/** 이 작업의 자료를 읽어 보내는 데 동의한다. 두 번 보내도 안전하다 (3단계 API 계약 4.4). */
export const consentToImport = (id: string) =>
  api.post<StartedImport>(`/api/imports/${encodeURIComponent(id)}/consent`);

export const fetchImport = (id: string, signal?: AbortSignal) =>
  api.get<ImportJob>(`/api/imports/${encodeURIComponent(id)}`, signal);

/** 끝날 때까지 2초마다 확인한다. 연결 실패는 작업의 실패가 아니므로 멈추지 않고 다시 확인한다. */
export const importQuery = (id: string) =>
  queryOptions({
    queryKey: ["imports", id],
    queryFn: async ({ client, signal }) => {
      try {
        return await fetchImport(id, signal);
      } catch (error) {
        // 다른 탭에서 로그인한 사람이 바뀌었으면 남의 작업이 되어 404가 온다.
        if (isNotFound(error)) await confirmMember(client);
        throw error;
      }
    },
    // 끝난 작업은 바뀌지 않는다. 적용한 뒤 다시 읽으면 그사이 지워진 프로그램의 작업이 새 등록용으로 보인다.
    staleTime: ({ state: { data } }) => (data && isFinal(data.status) ? Infinity : 0),
    retry: (_, error) => isOutcomeUnknown(error),
    retryDelay: POLL_MS,
    refetchInterval: ({ state: { data, status } }) =>
      status !== "error" && (!data || isActive(data.status)) ? POLL_MS : false,
    refetchOnWindowFocus: ({ state: { data } }) => !data || isActive(data.status),
  });

const progressDetails = z.object({ import_id: z.string() });

/** `IMPORT_IN_PROGRESS`가 알려 주는 진행 중인 작업 */
export function findImportInProgress(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.code !== "IMPORT_IN_PROGRESS") return undefined;
  return progressDetails.safeParse(error.details).data?.import_id;
}

export const isDailyLimit = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "IMPORT_DAILY_LIMIT";

/** 취소되었거나 이미 끝나 동의할 수 없는 작업 */
export const isConsentRejected = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "IMPORT_NOT_AWAITING_CONSENT";

const MINUTE_MS = 60_000;
const seoulParts = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  hour12: true,
});

/** 예: `내일 오전 1시 20분부터 다시 할 수 있습니다.` 분은 올린다. 이미 지났으면 `undefined`다. */
export function describeRetryAt(iso: string | null, now: Date): string | undefined {
  if (iso === null || !(Date.parse(iso) > now.getTime())) return undefined;
  const partsOf = (time: number) =>
    Object.fromEntries(seoulParts.formatToParts(time).map(({ type, value }) => [type, value]));
  const at = partsOf(Math.ceil(Date.parse(iso) / MINUTE_MS) * MINUTE_MS);
  const day = at.day === partsOf(now.getTime()).day ? "" : "내일 ";
  const minute = Number(at.minute) === 0 ? "" : ` ${Number(at.minute)}분`;
  return `${day}${at.dayPeriod} ${at.hour}시${minute}부터 다시 할 수 있습니다.`;
}
