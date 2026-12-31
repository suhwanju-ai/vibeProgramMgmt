import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { z } from "zod";

import { api } from "../../api/client";
import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { maxCharacters, requiredText } from "../auth/fields";
import { assertSameMember, confirmMember, isCurrentMember } from "../auth/session";
import { formatBytes } from "../programs/file-rules";
import {
  fetchProgram,
  type Program,
  type ProgramFile,
  programPath,
  programQuery,
  programsKey,
  type RemovedVersion,
  UNNAMED_VERSION,
} from "../programs/program";
import { clean, limits } from "../programs/program-form";

/** 6단계 API 계약 4.1 */
export interface ProgramVersion {
  id: string;
  version: string | null;
  notes: string;
  is_current: boolean;
  /** 이 기능 전부터 있던 버전은 알 수 없어 `null`이다. */
  released_at: string | null;
  /** 설치 파일만 있다. */
  files: ProgramFile[];
  /** 오래된 버전이라 서버가 설치 파일을 지웠는지 */
  files_removed: boolean;
}

interface VersionPage {
  items: ProgramVersion[];
  total: number;
  page: number;
  size: number;
}

export const versionName = ({ version }: { version: string | null }) =>
  version ?? UNNAMED_VERSION;

/** 예: `1.0.0의 설치 파일 2개(2MB)` */
export const describeRemoval = (removed: RemovedVersion) =>
  `${versionName(removed)}의 설치 파일 ${removed.file_count}개(${formatBytes(removed.size)})`;

/** 새 버전 화면. 다시 정리에서 고른 버전 이름은 주소가 아니라 이동 정보로 넘긴다. */
export const newVersionPath = (programId: string) => `/programs/${programId}/versions/new`;
export const newVersionState = (version: string) => ({ version });
export function readVersionState(state: unknown): string {
  const version = (state as Partial<ReturnType<typeof newVersionState>> | null)?.version;
  return typeof version === "string" ? version : "";
}

const versionsPath = (programId: string) => `${programPath(programId)}/versions` as const;

/** 볼 수 없다는 답이 로그인이 끝났기 때문인지 확인한 뒤에 던진다. */
async function fetchVersions(
  queryClient: QueryClient,
  programId: string,
  page: number,
  size: number,
  signal?: AbortSignal,
): Promise<VersionPage> {
  try {
    return await api.get<VersionPage>(
      `${versionsPath(programId)}?page=${page}&size=${size}`,
      signal,
    );
  } catch (error) {
    if (isNotFound(error)) await confirmMember(queryClient);
    throw error;
  }
}

/** 한 번에 받는 수. 파일을 보관하는 버전의 수와 같다. */
const PAGE_SIZE = 5;

export const versionsQuery = (programId: string) =>
  infiniteQueryOptions({
    queryKey: [...programsKey, "versions", programId],
    queryFn: ({ client, pageParam, signal }) =>
      fetchVersions(client, programId, pageParam, PAGE_SIZE, signal),
    initialPageParam: 1,
    getNextPageParam: ({ page, size, total }) => (page * size < total ? page + 1 : undefined),
    // 받는 사이에 버전이 늘면 앞에서 받은 것이 다음 쪽에 다시 온다.
    select: ({ pages }) => [
      ...new Map(pages.flatMap(({ items }) => items).map((item) => [item.id, item])).values(),
    ],
  });

/** 새 버전 양식의 기준값. 저절로 바뀌면 지워질 파일을 확인하지 못한 채 보내게 된다. */
export const programToReleaseQuery = (id: string) =>
  queryOptions({
    queryKey: ["program-to-release", id],
    queryFn: ({ client, signal }) => fetchProgram(client, id, signal),
    staleTime: Infinity,
    gcTime: 0,
  });

const notes = z.string().trim().normalize("NFC").check(maxCharacters(limits.markdown));
const version = requiredText("버전을 입력해 주세요.").check(maxCharacters(limits.version));

/** 문구는 6단계 API 계약 4.3과 같다. */
export const versionSchema = z.object({ version, notes });
/** 이름이 없던 버전은 이름을 비운 채로 변경 내용만 고칠 수 있다. */
export const unnamedVersionSchema = z.object({ version: z.literal("").or(version), notes });
export type VersionValues = z.infer<typeof versionSchema>;
export const versionFields = ["version", "notes"] as const;

/**
 * 입력한 이름이 지금 버전의 이름과 같고 아직 기록이 없는지. 그러면 서버는 새 버전을 만들지 않고
 * 지금 버전의 첫 기록으로 남긴다 (6단계 API 계약 4.3).
 */
export const isFirstRecord = (program: Program, version: string) =>
  program.version_count === 0 &&
  program.version !== null &&
  clean(program.version).toLowerCase() === clean(version).toLowerCase();

/**
 * 서버가 첫 기록으로 남겼는지. 서버는 전각과 반각도 같은 이름으로 보므로 보내기 전의 판단과 다를 수 있다.
 * 새 버전이면 지금 버전도 함께 기록되어 둘이 된다.
 */
export const wasFirstRecord = (base: Program, result: Program) =>
  base.version_count === 0 && base.version !== null && result.version_count === 1;

/** `EDIT_CONFLICT`. 최신 내용을 받지 못했으면 `latest`가 없다. */
export class ReleaseConflictError extends Error {
  readonly latest: Program | undefined;
  constructor(latest: Program | undefined, cause: unknown) {
    super("EDIT_CONFLICT", { cause });
    this.latest = latest;
  }
}

/**
 * 지금 버전이 방금 보낸 것인지. 만들어졌는데 응답만 잃었다는 뜻이다. 기록의 수도 늘어야 한다.
 * 그사이 다른 곳에서 지금 버전의 이름만 같은 이름으로 고쳤을 수 있다. 첫 기록도 0에서 1로 는다.
 */
async function findReleased(
  queryClient: QueryClient,
  base: Program,
  values: VersionValues,
): Promise<{ latest: Program; released: boolean }> {
  const [latest, { items }] = await Promise.all([
    fetchProgram(queryClient, base.id),
    fetchVersions(queryClient, base.id, 1, 1),
  ]);
  const current = items.find((item) => item.is_current);
  return {
    latest,
    released:
      latest.version_count > base.version_count &&
      current?.version === values.version &&
      clean(current.notes) === values.notes,
  };
}

/** `values`는 `versionSchema`가 다듬은 값이다. */
export async function releaseVersion(
  queryClient: QueryClient,
  memberId: string,
  base: Program,
  values: VersionValues,
): Promise<Program> {
  await assertSameMember(queryClient, memberId);
  try {
    return await api.post<Program>(versionsPath(base.id), {
      ...values,
      expected_updated_at: base.updated_at,
    });
  } catch (error) {
    const isConflict = error instanceof ApiError && error.code === "EDIT_CONFLICT";
    if (!isConflict && !isOutcomeUnknown(error)) throw error;
    let found: Awaited<ReturnType<typeof findReleased>>;
    try {
      found = await findReleased(queryClient, base, values);
    } catch (reason) {
      if (!isOutcomeUnknown(reason)) throw reason;
      throw isConflict ? new ReleaseConflictError(undefined, error) : error;
    }
    if (found.released) return found.latest;
    throw isConflict ? new ReleaseConflictError(found.latest, error) : error;
  }
}

/** 바꿀 항목만 담는다. */
export type VersionChanges = Partial<VersionValues>;

/** 연 때의 값과 달라진 항목. 보냈지만 답을 잃은 항목(`unconfirmed`)은 같아도 담는다. */
export function versionChanges(
  base: ProgramVersion,
  values: VersionValues,
  unconfirmed: VersionChanges = {},
): VersionChanges {
  const name = clean(values.version);
  const text = clean(values.notes);
  return {
    ...((name !== (base.version ?? "") || "version" in unconfirmed) && { version: name }),
    ...((text !== clean(base.notes) || "notes" in unconfirmed) && { notes: text }),
  };
}

export function updateVersion(
  programId: string,
  versionId: string,
  changes: VersionChanges,
): Promise<ProgramVersion> {
  return api.patch(`${versionsPath(programId)}/${encodeURIComponent(versionId)}`, changes);
}

/** 받아 둔 이력에서 버전 하나를 바꾼다. */
export function changeVersion(
  queryClient: QueryClient,
  programId: string,
  versionId: string,
  change: (version: ProgramVersion) => ProgramVersion,
) {
  queryClient.setQueryData(
    versionsQuery(programId).queryKey,
    (data: InfiniteData<VersionPage, number> | undefined) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: page.items.map((item) => (item.id === versionId ? change(item) : item)),
        })),
      },
  );
}

/** 상세와 목록에 보이는 값이 바뀌었다. 열려 있는 상세는 바로 다시 부른다. */
export function refreshProgram(queryClient: QueryClient, programId: string) {
  void queryClient.invalidateQueries({ queryKey: programsKey, refetchType: "none" });
  void queryClient.invalidateQueries({ queryKey: programQuery(programId).queryKey });
}

/** 새 버전을 만든 뒤 상세를 열 때 옛 이력이 잠깐 보이지 않게 버린다. */
export function dropVersions(queryClient: QueryClient, memberId: string, programId: string) {
  if (!isCurrentMember(queryClient, memberId)) return;
  queryClient.removeQueries({ queryKey: versionsQuery(programId).queryKey });
}
