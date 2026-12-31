import { ApiError, describeError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import type { Storage } from "../auth/session";
import { type FileKind, fileKinds, type Program, type ProgramFile } from "./program";

/** 프로그램에 올린 파일 */
export type ProgramFiles = Pick<Program, "icon" | "screenshots" | "installers">;

/** 고른 파일 하나 */
export interface PickedFile {
  key: number;
  kind: FileKind;
  file: File;
}

/** 파일을 올리지 않은 이유. `retryable`이 아니면 다시 해도 결과가 같다. */
export interface Problem {
  reason: string;
  retryable: boolean;
  /** 저장 공간이 모자란 것이면 켠다. 이전 버전의 파일을 지우면 풀릴 수 있다. */
  overQuota?: true;
}

/** 종류마다 올릴 수 있는 수 (API 계약 5.1). 설치 파일은 버전마다 센다. 아이콘은 다시 올리면 바뀐다. */
export const FILE_COUNT_LIMIT = 10;

const imageExtensions = ["png", "jpg", "jpeg", "webp"];
const extensions: Record<FileKind, string[]> = {
  icon: imageExtensions,
  screenshot: imageExtensions,
  installer: [
    "exe",
    "msi",
    "msix",
    "zip",
    "7z",
    "tar.gz",
    "dmg",
    "pkg",
    "deb",
    "rpm",
    "appimage",
    "apk",
    "ipa",
  ],
};
/** 파일 고르기 창에 넘긴다. 설치 파일은 형식을 모르는 기기에서 고를 수 없게 되므로 넘기지 않는다. */
export const imageAccept = imageExtensions.map((extension) => `.${extension}`).join();

const oneDecimal = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });

/** 1,024 단위. 예: `10MB`, `1.4GB` */
export function formatBytes(bytes: number): string {
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  // 반올림해 1,024가 되는 값도 다음 단위로 쓴다.
  while (unit < units.length - 1 && Math.round(value * 10) >= 10_240) {
    value /= 1024;
    unit += 1;
  }
  return oneDecimal.format(value) + units[unit];
}

export const maxBytes = (kind: FileKind, storage: Storage) =>
  kind === "installer" ? storage.max_installer_bytes : storage.max_image_bytes;

export function filesOf(files: ProgramFiles, kind: FileKind): ProgramFile[] {
  if (kind === "icon") return files.icon ? [files.icon] : [];
  return kind === "screenshot" ? files.screenshots : files.installers;
}

/** 서버의 최신 내용을 다시 받기 전에도 맞게 보이도록 올린 파일을 넣는다. */
export function withFile(files: ProgramFiles, file: ProgramFile): ProgramFiles {
  const add = (list: ProgramFile[]) => [...list.filter(({ id }) => id !== file.id), file];
  if (file.kind === "icon") return { ...files, icon: file };
  return file.kind === "screenshot"
    ? { ...files, screenshots: add(files.screenshots) }
    : { ...files, installers: add(files.installers) };
}

export function withoutFile({ icon, screenshots, installers }: ProgramFiles, id: string) {
  const others = (file: ProgramFile) => file.id !== id;
  return {
    icon: icon && others(icon) ? icon : null,
    screenshots: screenshots.filter(others),
    installers: installers.filter(others),
  };
}

interface CheckContext {
  storage: Storage;
  /** 본인 프로그램인지. 남의 프로그램이면 남은 용량을 알 수 없다. */
  isOwner: boolean;
  /** 이미 올린 파일 */
  files: ProgramFiles;
}

/** 올리기 전의 검사(UX 스펙 8.1). 앞의 파일이 올라간다고 보고 차례로 센다. 결과는 `picks`와 순서가 같다. */
export function checkFiles(
  picks: Omit<PickedFile, "key">[],
  { storage, isOwner, files }: CheckContext,
): (Problem | undefined)[] {
  const counts = { screenshot: files.screenshots.length, installer: files.installers.length };
  let remaining = isOwner ? storage.quota_bytes - storage.used_bytes : Infinity;

  return picks.map(({ kind, file }) => {
    const name = file.name.toLowerCase();
    if (!extensions[kind].some((extension) => name.endsWith(`.${extension}`))) {
      return { reason: "올릴 수 없는 파일 형식입니다.", retryable: false };
    }
    if (file.size === 0) return { reason: "빈 파일은 올릴 수 없습니다.", retryable: false };
    const limit = maxBytes(kind, storage);
    if (file.size > limit) {
      return {
        reason: `파일이 너무 큽니다. 최대 ${formatBytes(limit)}까지 올릴 수 있습니다.`,
        retryable: false,
      };
    }
    if (kind === "icon") return undefined;
    if (counts[kind] >= FILE_COUNT_LIMIT) {
      return {
        reason:
          kind === "screenshot"
            ? `스크린샷은 ${FILE_COUNT_LIMIT}장까지 올릴 수 있습니다.`
            : `설치 파일은 ${FILE_COUNT_LIMIT}개까지 올릴 수 있습니다.`,
        retryable: true,
      };
    }
    // 이미지는 변환한 뒤의 크기로 세므로 미리 알 수 없다.
    if (kind === "installer") {
      if (file.size > remaining) {
        const left = formatBytes(Math.max(0, remaining));
        return {
          reason: `저장 공간이 부족합니다. 남은 공간은 ${left}입니다.`,
          retryable: true,
          overQuota: true,
        };
      }
      remaining -= file.size;
    }
    counts[kind] += 1;
    return undefined;
  });
}

/** 차례로 올릴 순서 */
export const inUploadOrder = (picks: PickedFile[]) =>
  fileKinds.flatMap((kind) => picks.filter((pick) => pick.kind === kind));

/** 서버가 올리기를 거절했거나 결과를 모를 때. `stops`는 함께 멈출 기다리는 파일이다(UX 스펙 8.4). */
export function describeFailure(
  error: unknown,
): Problem & { stops: "none" | "same-kind" | "all" } {
  const { message, requestId } = describeError(error);
  const code = error instanceof ApiError ? error.code : undefined;
  switch (code) {
    case "FILE_TOO_LARGE":
    case "FILE_TYPE_NOT_ALLOWED":
      return { reason: message, retryable: false, stops: "none" };
    case "VALIDATION_ERROR": {
      const [reason = message] = Object.values((error as ApiError).fields);
      return { reason, retryable: false, stops: "none" };
    }
    case "QUOTA_EXCEEDED":
      return { reason: message, retryable: true, overQuota: true, stops: "none" };
    case "FILE_COUNT_EXCEEDED":
      return { reason: message, retryable: true, stops: "same-kind" };
  }
  let reason = message;
  if (isNotFound(error)) reason = "삭제되었거나 볼 수 없는 프로그램입니다.";
  if (isOutcomeUnknown(error)) {
    reason = "올리지 못했습니다. 인터넷 연결과 파일을 확인하고 다시 시도해 주세요.";
  }
  if (requestId) reason += ` (오류 번호 ${requestId})`;
  return { reason, retryable: true, stops: "all" };
}
