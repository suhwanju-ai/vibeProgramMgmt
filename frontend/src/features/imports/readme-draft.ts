import { api } from "../../api/client";
import { countCharacters } from "../auth/fields";
import { formatBytes } from "../programs/file-rules";
import { type DraftKey, draftKeys } from "./fill";
import type { ImportDraft } from "./import-job";

const MAX_BYTES = 512 * 1024;
const MAX_CHARACTERS = 100_000;
export const readmeAccept = ".md,.markdown,text/markdown";
export const README_RULES = `.md, .markdown. ${formatBytes(MAX_BYTES)}, ${MAX_CHARACTERS.toLocaleString("ko-KR")}자까지`;

/** 고른 파일로는 정리할 수 없는 까닭. 서버에 보내지 않았다. */
export class ReadmeFileError extends Error {}

/** F25 API 계약의 응답. `version`과 `website_url`은 만들지 않는다. */
export interface ReadmeResult {
  status: "succeeded" | "partial";
  error_code: string | null;
  message: string | null;
  draft: Omit<ImportDraft, "version" | "website_url">;
  remaining_today: number | null;
}

const NOT_UTF8 = "글자가 깨져 읽을 수 없습니다. UTF-8로 저장한 뒤 다시 골라 주세요.";

/** 다른 인코딩(CP949, UTF-16)의 글이 깨진 채 나가지 않게 한다. */
function decodeUtf8(bytes: ArrayBuffer): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ReadmeFileError(NOT_UTF8);
  }
  // BOM이 없는 UTF-16의 영문은 UTF-8로도 읽히지만 글자 사이에 NUL이 있다.
  if (text.includes("\0")) throw new ReadmeFileError(NOT_UTF8);
  return text;
}

/** 보내기 전에 검사하고 글로 읽는다. 파일은 저장하거나 올리지 않는다. */
export async function readReadme(file: File): Promise<string> {
  if (!/\.(md|markdown)$/i.test(file.name)) {
    throw new ReadmeFileError(".md나 .markdown 파일을 골라 주세요.");
  }
  if (file.size > MAX_BYTES) {
    throw new ReadmeFileError(`${formatBytes(MAX_BYTES)}까지 고를 수 있습니다.`);
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    // 고른 뒤에 옮기거나 고친 파일은 읽을 수 없다.
    throw new ReadmeFileError("파일을 읽지 못했습니다. 다시 골라 주세요.");
  }
  const text = decodeUtf8(bytes);
  if (!text.trim()) throw new ReadmeFileError("README 내용이 비어 있습니다.");
  if (countCharacters(text) > MAX_CHARACTERS) {
    throw new ReadmeFileError("README는 100,000자까지 처리할 수 있습니다.");
  }
  return text;
}

/** ModelDock의 답까지 기다리므로 몇 분 걸릴 수 있다. 화면에서는 시간을 제한하지 않는다. */
export const draftFromReadme = (readme: string, signal: AbortSignal) =>
  api.post<ReadmeResult>("/api/imports/readme", { readme }, signal);

/** 양식이 쓰는 모양으로 바꾼다. */
export const toImportDraft = ({ draft }: ReadmeResult): ImportDraft => ({
  ...draft,
  version: null,
  website_url: null,
});

/**
 * 이 결과로 바꿀 수 있는 항목. README로 만들지 않는 항목, ModelDock이 답하지 못한 항목,
 * README에 제목이 없어 비어 있는 이름은 GitHub에서 채운 값이 있어도 비우지 않는다.
 */
export function coveredKeys({ status, draft }: ReadmeResult): readonly DraftKey[] {
  return draftKeys.filter((key) => {
    if (key === "name") return Boolean(draft.name);
    return status === "succeeded" && key !== "version" && key !== "website_url";
  });
}
