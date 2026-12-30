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

/** 보내기 전에 검사하고 글로 읽는다. 파일은 저장하거나 올리지 않는다. */
export async function readReadme(file: File): Promise<string> {
  if (!/\.(md|markdown)$/i.test(file.name)) {
    throw new ReadmeFileError(".md나 .markdown 파일을 골라 주세요.");
  }
  if (file.size > MAX_BYTES) {
    throw new ReadmeFileError(`${formatBytes(MAX_BYTES)}까지 고를 수 있습니다.`);
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    // 고른 뒤에 옮기거나 고친 파일은 읽을 수 없다.
    throw new ReadmeFileError("파일을 읽지 못했습니다. 다시 골라 주세요.");
  }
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
 * 이 결과로 바꿀 수 있는 항목. README로 만들지 않는 항목과, ModelDock이 답하지 못한 항목은
 * GitHub에서 채운 값이 있어도 비우지 않는다.
 */
export function coveredKeys({ status, draft }: ReadmeResult): readonly DraftKey[] {
  if (status === "partial") return draft.name ? ["name"] : [];
  return draftKeys.filter((key) => key !== "version" && key !== "website_url");
}
