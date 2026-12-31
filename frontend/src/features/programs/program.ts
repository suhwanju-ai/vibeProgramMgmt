import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { api, uploadFile } from "../../api/client";
import { ApiError, isNotFound } from "../../api/errors";
import { confirmMember, isCurrentMember } from "../auth/session";

export const programTypes = ["website", "local", "app"] as const;
export const programStatuses = ["developing", "operating", "stopped"] as const;
/** 화면에 보이는 순서. 기본값인 비공개부터 둔다. */
export const visibilities = ["private", "members", "public"] as const;
export const operatingSystems = ["windows", "macos", "linux", "android", "ios"] as const;
export const stores = ["google_play", "app_store", "other"] as const;

export type ProgramType = (typeof programTypes)[number];
export type ProgramStatus = (typeof programStatuses)[number];
export type Visibility = (typeof visibilities)[number];
export type OperatingSystem = (typeof operatingSystems)[number];
export type StoreUrls = Record<(typeof stores)[number], string | null>;

/** 화면에 쓰는 말 (UX 스펙 3.2) */
export const typeNames: Record<ProgramType, string> = {
  website: "웹사이트",
  local: "로컬 프로그램",
  app: "앱",
};
export const statusNames: Record<ProgramStatus, string> = {
  developing: "개발 중",
  operating: "운영 중",
  stopped: "중단",
};
export const visibilityNames: Record<Visibility, string> = {
  private: "비공개",
  members: "회원 공개",
  public: "전체 공개",
};
export const osNames: Record<OperatingSystem, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
};
export const storeNames: Record<keyof StoreUrls, string> = {
  google_play: "Google Play",
  app_store: "App Store",
  other: "다른 스토어",
};

/** 올리는 순서이기도 하다. */
export const fileKinds = ["icon", "screenshot", "installer"] as const;
export type FileKind = (typeof fileKinds)[number];

/** API 계약 3.1의 파일 형식 */
export interface ProgramFile {
  id: string;
  kind: FileKind;
  original_name: string | null;
  size: number;
  sha256: string;
  created_at: string;
}

/** 등록과 수정으로 보낼 수 있는 값 */
export interface ProgramInput {
  type: ProgramType;
  name: string;
  summary: string;
  status: ProgramStatus;
  visibility: Visibility;
  website_url: string | null;
  supported_os: OperatingSystem[];
  download_url: string | null;
  install_guide: string;
  store_urls: StoreUrls;
  description: string;
  features: string[];
  usage_guide: string;
  category_id: string | null;
  tags: string[];
  tech_stack: string[];
  version: string | null;
  github_url: string | null;
}

/** 누적 합계. 소유자와 관리자가 아니면 서버가 `null`을 준다 (5단계 API 계약 3.3). */
export interface ProgramStats {
  view_count: number;
  /** 포털에 올린 설치 파일만 센다. */
  download_count: number;
  favorite_count: number;
}

/** 웹사이트로 바꿀 수 없는 까닭. 서버의 문구와 같다 (6단계 API 계약 4.5). */
export const DELETE_INSTALLERS_FIRST =
  "이전 버전을 포함해 설치 파일을 먼저 삭제해 주세요.";

/** 이름을 적지 않고 쓰던 버전 */
export const UNNAMED_VERSION = "이름 없는 버전";

/** 새 버전을 만들면 설치 파일이 지워질 버전 (6단계 API 계약 4.5). `size`는 그 파일들의 합계다. */
export interface RemovedVersion {
  id: string;
  version: string | null;
  file_count: number;
  size: number;
}

interface CheckResult {
  /** 마지막으로 확인한 때 */
  checked_at: string | null;
  /** 확인하지 못한 이유. `changed`인 채로 다음 확인이 실패해도 있다. */
  error_code: string | null;
  message: string | null;
}

/** GitHub 저장소가 바뀌었는지 확인한 결과 (6단계 API 계약 5.1) */
export type RepositoryCheck = CheckResult &
  (
    | {
        state: "changed";
        /** 포털이 지금의 최신 커밋을 처음 알아차린 때. 넘길 때 그대로 보낸다. */
        changed_at: string;
      }
    | { state: "pending" | "unchanged" | "unavailable" | "off"; changed_at: string | null }
  );

/** 관리자가 허용할(한) 사내 주소와 IP (6단계 API 계약 6.1) */
export interface SiteApproval {
  approved: boolean;
  website_url: string;
  ip: string;
}

/** 웹사이트가 열리는지 점검한 결과 (6단계 API 계약 6.1) */
export type SiteCheck = CheckResult & {
  /** `up`이면 마지막으로 성공한 응답, `down`이면 마지막 응답의 코드. 응답을 받지 못했으면 `null`이다. */
  http_status: number | null;
  /** 관리자에게만 있다. 사내 IP가 들어 있다. */
  approval: SiteApproval | null;
} & (
    | {
        state: "down";
        /** 장애로 판단한 때 */
        since: string;
      }
    | { state: "pending" | "up" | "blocked" | "off"; since: string | null }
  );

/** API 계약 3.1. 분류는 ID로 보내고, 이름과 함께 받는다. */
export interface Program extends Omit<ProgramInput, "category_id"> {
  id: string;
  /** `suspended`는 등록한 회원이 정지되어 관리자만 볼 수 있다는 뜻이다 (4단계 API 계약 5.1). */
  owner: { name: string; suspended: boolean };
  category: { id: string; name: string } | null;
  icon: ProgramFile | null;
  screenshots: ProgramFile[];
  /** 지금 버전의 것만 있다. 이전 버전의 파일은 변경 이력에 있다. */
  installers: ProgramFile[];
  /** 기록한 버전의 수. 새 버전을 만든 적이 없으면 0이다. */
  version_count: number;
  /** 이전 버전에 남아 있는 설치 파일의 수 */
  previous_installer_count: number;
  /** 고칠 수 없는 사람에게는 `null`이다. */
  next_removed_version: RemovedVersion | null;
  /** GitHub 주소가 없거나 고칠 수 없는 사람에게는 `null`이다. */
  repository_check: RepositoryCheck | null;
  /** 웹사이트가 아니거나 고칠 수 없는 사람에게는 `null`이다. */
  site_check: SiteCheck | null;
  can_edit: boolean;
  is_owner: boolean;
  /** 방문자에게는 항상 `false`다. */
  is_favorite: boolean;
  stats: ProgramStats | null;
  created_at: string;
  updated_at: string;
}

/** API 계약 3.2 */
export interface ProgramItem
  extends Pick<Program, "id" | "name" | "type" | "summary" | "status" | "visibility">,
    Pick<Program, "owner" | "category" | "tags" | "can_edit" | "updated_at">,
    Pick<Program, "is_favorite" | "stats"> {
  icon_id: string | null;
  /** 확인할 일이 있는지. 고칠 수 없는 프로그램이면 `null`이다 (6단계 API 계약 7.2). */
  alerts: { repository_changed: boolean; site_down: boolean } | null;
}

export interface ProgramList {
  items: ProgramItem[];
  total: number;
  page: number;
  size: number;
}

export const programPath = (id: string) => `/api/programs/${encodeURIComponent(id)}` as const;

/** 상세, 목록, 내 프로그램이 함께 쓰는 앞부분 */
export const programsKey = ["programs"];

/** 볼 수 없다는 답이 로그인이 끝났기 때문인지 확인한 뒤에 던진다. */
export async function fetchProgram(
  queryClient: QueryClient,
  id: string,
  signal?: AbortSignal,
): Promise<Program> {
  try {
    return await api.get<Program>(programPath(id), signal);
  } catch (error) {
    if (isNotFound(error)) await confirmMember(queryClient);
    throw error;
  }
}

export const programQuery = (id: string) =>
  queryOptions({
    queryKey: [...programsKey, "detail", id],
    queryFn: ({ client, signal }) => fetchProgram(client, id, signal),
  });

/** 볼 수 있는 모든 프로그램(`/`), 본인이 등록한 프로그램(`/my/programs`), 프로그램 관리(`/admin/programs`) */
export type ListScope = "all" | "mine" | "admin";

const listEndpoints = {
  all: "/api/programs",
  mine: "/api/me/programs",
  // 관리자에게는 같은 API가 모든 프로그램을 준다.
  admin: "/api/programs",
} as const;

/** `search`는 `toSearch`가 만든 쿼리다. */
export const programsQuery = (scope: ListScope, search: string) =>
  queryOptions({
    queryKey: [...programsKey, "list", scope, search],
    queryFn: ({ signal }) => api.get<ProgramList>(`${listEndpoints[scope]}${search}`, signal),
  });

/** 조건에 맞는 프로그램 수. 목록 API의 `total`만 쓴다. `search`는 `toSearch`가 만든 쿼리다. */
export const programCountQuery = (search = "") =>
  queryOptions({
    queryKey: [...programsKey, "count", search],
    queryFn: ({ signal }) =>
      api.get<ProgramList>(`/api/programs${search ? `${search}&` : "?"}size=1`, signal),
    select: ({ total }) => total,
  });

/**
 * 수정 양식의 기준값. 상세의 캐시와 따로 두고, 양식을 연 뒤에는 다시 부르지 않는다.
 * 저절로 바뀌면 남의 수정을 말없이 덮어쓰게 된다.
 */
export const programToEditQuery = (id: string) =>
  queryOptions({
    queryKey: ["program-to-edit", id],
    queryFn: ({ client, signal }) => fetchProgram(client, id, signal),
    staleTime: Infinity,
    gcTime: 0,
  });

/** `DUPLICATE_GITHUB_URL`이 알려 주는 프로그램은 이 수까지다 (API 계약 4.4). */
export const DUPLICATE_LIMIT = 5;

const duplicateDetails = z.object({
  programs: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      type: z.enum(programTypes),
      owner: z.object({ name: z.string() }),
    }),
  ),
});
export type DuplicateProgram = z.infer<typeof duplicateDetails>["programs"][number];

/** 같은 GitHub 주소를 쓰는, 내가 볼 수 있는 프로그램. 다른 오류면 `undefined`다. */
export function findDuplicates(error: unknown): DuplicateProgram[] | undefined {
  if (!(error instanceof ApiError) || error.code !== "DUPLICATE_GITHUB_URL") return undefined;
  const parsed = duplicateDetails.safeParse(error.details);
  // 목록을 읽지 못해도 확인은 받아야 한다.
  return parsed.success ? parsed.data.programs : [];
}

/** 저장하거나 다시 읽으려던 프로그램이 없으면 그렇게 알린다. */
export const describeLostProgram = (error: unknown): unknown =>
  isNotFound(error)
    ? new ApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "삭제되었거나 볼 수 없는 프로그램입니다.",
      })
    : error;

/** 비공개 저장소의 내용이 공개되므로 확인해 달라는 답인지 (3단계 API 계약 4.5) */
export const needsPrivateSourceConfirm = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "PRIVATE_SOURCE_CONFIRM_REQUIRED";

/** 저장할 값과 함께 보내는 것 */
interface SaveOptions {
  /** 같은 GitHub 주소를 써도 된다고 회원이 확인했을 때만 넣는다. */
  confirm_duplicate?: true;
  /** 비공개 저장소의 내용이 공개됨을 회원이 확인했을 때만 넣는다. */
  confirm_private_source?: true;
  /** 이 저장에 쓴 초안의 작업 */
  import_job_id?: string;
}

export function createProgram(
  input: Partial<ProgramInput> & SaveOptions,
): Promise<Program> {
  return api.post("/api/programs", input);
}

export function updateProgram(
  id: string,
  input: Partial<ProgramInput> & SaveOptions & { expected_updated_at: string },
): Promise<Program> {
  return api.patch(programPath(id), input);
}

export function deleteProgram(id: string): Promise<void> {
  return api.delete(programPath(id));
}

/**
 * 지운 프로그램의 상세에서 떠나는 이동에 붙인다. 그 화면에 쓰던 의견이 있어도 붙잡지 않는다.
 * 주소 기록에 남으므로, 다른 프로그램에서 그 기록으로 돌아가는 이동과 구분하게 ID를 둔다.
 */
export const programDeletedState = (id: string) => ({ deletedProgramId: id });

export const wasProgramDeleted = ({ state }: { state: unknown }, id: string): boolean =>
  (state as Partial<ReturnType<typeof programDeletedState>> | null)?.deletedProgramId === id;

/** 상세의 변경 이력으로 바로 가는 링크에 붙인다. */
export const versionHistoryState = { showVersions: true };

export const asksForVersions = ({ state }: { state: unknown }): boolean =>
  (state as Partial<typeof versionHistoryState> | null)?.showVersions === true;

/** 상세를 열었다고 알린다. 세지 못해도 화면에는 영향이 없다 (5단계 API 계약 3.4). */
export function reportView(id: string) {
  api.post(`${programPath(id)}/views`).catch(() => {});
}

export function uploadProgramFile(
  programId: string,
  kind: FileKind,
  file: File,
  options: Parameters<typeof uploadFile>[2],
): Promise<ProgramFile> {
  const query = new URLSearchParams({ kind, filename: file.name });
  return uploadFile(`${programPath(programId)}/files?${query}`, file, options);
}

export const filePath = (id: string) => `/api/files/${encodeURIComponent(id)}` as const;

export function deleteFile(id: string): Promise<void> {
  return api.delete(filePath(id));
}

/**
 * 저장한 결과로 상세를 바꾸고, 목록은 다음에 열 때 다시 부르게 한다.
 * 그사이 다른 사람으로 바뀌었으면 버린다.
 */
export function storeSavedProgram(
  queryClient: QueryClient,
  memberId: string,
  program: Program,
) {
  if (!isCurrentMember(queryClient, memberId)) return;
  void queryClient.invalidateQueries({ queryKey: programsKey, refetchType: "none" });
  queryClient.setQueryData(programQuery(program.id).queryKey, program);
}
